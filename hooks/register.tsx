import { atom, read, update } from 'claude-code'
import type { Hook, HttpInit, Register } from 'claude-code'

import type { AskLoad, AskSnapshot, Extra, ExtraSnapshot, Limit, Snapshot } from '../types'

const reading = atom({ plugin: 'usage-band', key: 'reading' } as const, null)

const LABELS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
  spend_limit: 'spend',
}

const REFRESH_MS = 30_000
const API_MIN_MS = 600_000
const API_MAX_BACKOFF_MS = 1_800_000
const API_URL = 'https://api.anthropic.com/api/oauth/usage'
const API_KINDS = ['five_hour', 'seven_day'] as const

// Codex, Cursor and Antigravity limits come from `quota-axi` and are shown in every session, next to the
// firstmate fleet's live-worker dots, because the fleet dispatches work on them. Only providers that
// quota-axi currently reports with usable windows are shown, so a provider that is not connected
// leaves no column.
const DEFAULT_FIRSTMATE_SUBPATH = 'git/firstmate'
const EXTRA_COMMAND = ['quota-axi', '--full', '--json'] as const
const EXTRA_MIN_MS = 300_000
const EXTRA_MAX_BACKOFF_MS = 1_800_000
const EXTRA_TIMEOUT_MS = 30_000
// llm-ask always uses gemma-4-26B-A4B-it through the local llm-home-lab gateway.
// Show live busy/total slots, cached for 5s with a 1s timeout so it never slows the prompt.
const ASK_MODEL = 'gemma-4-26B-A4B-it'
const DEFAULT_ORCHESTRATOR_BASE_URL = 'http://127.0.0.1:8080'
const ASK_KEY_SUBPATH = '.config/llm-home-lab/llm-ask.key'
const ASK_MIN_MS = 5_000
const ASK_TIMEOUT_MS = 1_000
const CODEX_LABELS: Record<string, string> = { five_hour: '5h', weekly: '7d' }
// Antigravity has two model tiers, Gemini and Claude/GPT-OSS, each with a 5-hour and a weekly window
// (quota-axi can list the same window twice). The band treats agy as Gemini only: Claude/GPT-OSS
// there is a last resort once the Google pool is spent, and its usage must not read as agy's total.
// One 5h and one 7d bar, like Codex, each the fullest Gemini window.
const AGY_LABELS: Record<string, string> = {
  gemini_5h: '5h',
  gemini_weekly: '7d',
}

// A dot before a provider's limits means the fleet has live workers on it right now: `●` for one,
// `●3` for three. The dot only precedes the data, so every figure stays readable.
const AGENT_COLORS: Record<string, string> = {
  claude: 'claude',
  codex: 'suggestion',
  cursor: 'remember',
  agy: 'warning',
  // OpenCode has no quota column of its own, so this theme key colours its label and dots.
  opencode: 'ide',
}
// Grok Build signs in with the Cursor account and `cursor-agent` is now the same program as `grok`, so a
// worker on the `grok` runtime spends Cursor's limits and gets the Cursor dot.
const PROVIDER_OF_HARNESS: Record<string, string> = { grok: 'cursor' }
// A worker whose last status line is one of these is waiting or finished, not using its provider.
const NOT_WORKING = new Set(['done', 'failed', 'needs-decision', 'blocked', 'paused'])
// A worker parked on `paused` while its no-mistakes pipeline (review, tests, CI, push) runs is still using
// its provider through that run, so it gets the half-filled circle `◐` next to the working `●`.
const VALIDATING = /no-mistakes|validation|pipeline/i
// Any other worker that is stopped on purpose, waiting for tests, for CI, for a script it started, or for the
// captain's decision or answer, gets the pause icon `⏸︎`. A `needs-decision` status is a wait for the captain too.
const WAITING = /\btests?\b|\bCI\b|\brunning\b|benchmark|decision|captain|answer|question|decyzj/i

type Ctx = Parameters<Hook<'session.start'>>[0]
type ApiResult = { limits: Limit[] } | { error: string; retryAfterMs: number }
type ExtraResult = { extras: Extra[] } | { error: string }
type QuotaWindow = { id?: string; kind?: string; percentUsed?: number; resetsAt?: string }
type QuotaProvider = { provider?: string; windows?: QuotaWindow[] }

const toLimits = (rateLimits: Limit[]): Limit[] =>
  rateLimits.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt }))

const resetIn = (resetsAt: string | undefined, now: number): string => {
  if (!resetsAt) {
    return ''
  }
  const minutes = Math.max(0, Math.round((Date.parse(resetsAt) - now) / 60000))
  if (minutes < 60) {
    return ` ↻${minutes}m`
  }
  if (minutes < 60 * 48) {
    return ` ↻${Math.round(minutes / 60)}h`
  }

  return ` ↻${Math.round(minutes / 1440)}d`
}

const colorFor = (percent: number) =>
  percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'success'

const age = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))

  return seconds < 90 ? `${seconds}s` : `${Math.round(seconds / 60)}m`
}

const retryAfterMs = (headers: Record<string, string>): number => {
  const key = Object.keys(headers).find(name => name.toLowerCase() === 'retry-after')
  const seconds = key === undefined ? NaN : Number(headers[key])

  return Number.isFinite(seconds) ? seconds * 1000 : 0
}

const fetchApi = async ($: Ctx): Promise<ApiResult> => {
  try {
    const auth = await $.session.authorize()
    if (auth === null) {
      return { error: 'no login', retryAfterMs: 0 }
    }
    const response = await $.http.fetch(API_URL, {
      auth: auth.handle,
      headers: { 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json' },
    })
    if (!response.ok) {
      return { error: `HTTP ${response.status}`, retryAfterMs: retryAfterMs(response.headers) }
    }
    const body = JSON.parse(response.text)
    const limits: Limit[] = []
    for (const kind of API_KINDS) {
      const window = body[kind]
      if (window && typeof window.utilization === 'number') {
        limits.push({
          kind,
          percentUsed: window.utilization,
          resetsAt: window.resets_at ?? undefined,
        })
      }
    }

    return limits.length === 0
      ? { error: 'no windows in reply', retryAfterMs: 0 }
      : { limits }
  } catch (error) {
    return { error: String(error).slice(0, 40), retryAfterMs: 0 }
  }
}

const toExtras = (providers: QuotaProvider[]): Extra[] => {
  const extras: Extra[] = []
  for (const provider of providers) {
    const windows = provider.windows ?? []
    if (provider.provider === 'codex') {
      for (const window of windows) {
        const label = window.id === undefined ? undefined : CODEX_LABELS[window.id]
        if (label !== undefined && typeof window.percentUsed === 'number') {
          extras.push({
            provider: 'codex',
            label,
            percentUsed: window.percentUsed,
            resetsAt: window.resetsAt,
          })
        }
      }
    }
    if (provider.provider === 'agy') {
      // Two cells, 5h and 7d, from the Gemini tier only: more cells would push the band into the
      // barless layouts.
      const fullest = new Map<string, QuotaWindow>()
      for (const window of windows) {
        const label = window.id === undefined ? undefined : AGY_LABELS[window.id]
        if (label !== undefined && typeof window.percentUsed === 'number') {
          const held = fullest.get(label)
          if (held === undefined || window.percentUsed > (held.percentUsed ?? 0)) {
            fullest.set(label, window)
          }
        }
      }
      for (const label of ['5h', '7d']) {
        const window = fullest.get(label)
        if (window !== undefined) {
          extras.push({
            provider: 'agy',
            label,
            percentUsed: window.percentUsed ?? 0,
            resetsAt: window.resetsAt,
          })
        }
      }
    }
    if (provider.provider === 'cursor') {
      // included_usage is Cursor's own total across its Auto and API pools, so it is the one figure
      // that sums every Cursor limit. Without it, fall back to the fullest monthly window.
      let fullest: QuotaWindow | undefined
      for (const window of windows) {
        if (window.kind === 'monthly' && typeof window.percentUsed === 'number') {
          if (fullest === undefined || window.percentUsed > (fullest.percentUsed ?? 0)) {
            fullest = window
          }
        }
      }
      const total = windows.find(
        window => window.id === 'included_usage' && typeof window.percentUsed === 'number',
      )
      const shown = total ?? fullest
      if (shown !== undefined) {
        extras.push({
          provider: 'cursor',
          label: 'mo',
          percentUsed: shown.percentUsed ?? 0,
          resetsAt: shown.resetsAt,
        })
      }
    }
  }

  return extras
}

const fetchExtras = async ($: Ctx): Promise<ExtraResult> => {
  try {
    const { exitCode, stdout } = await $.process.run(EXTRA_COMMAND, { timeoutMs: EXTRA_TIMEOUT_MS })
    if (exitCode !== 0) {
      return { error: `quota-axi exit ${exitCode}` }
    }
    const body = JSON.parse(stdout)
    const extras = toExtras(Array.isArray(body.providers) ? body.providers : [])

    return extras.length === 0 ? { error: 'no codex/cursor/agy windows' } : { extras }
  } catch (error) {
    return { error: String(error).slice(0, 40) }
  }
}

const resolveFirstmateRoot = async ($: Ctx): Promise<string | undefined> => {
  const fmHome = (await $.env.get('FM_HOME').catch(() => undefined))?.trim()
  if (fmHome) {
    return fmHome.replace(/\/+$/, '')
  }
  const home = (await $.env.get('HOME').catch(() => undefined))?.trim()

  return home ? `${home.replace(/\/+$/, '')}/${DEFAULT_FIRSTMATE_SUBPATH}` : undefined
}

const resolveAskBaseUrl = async ($: Ctx): Promise<string> => {
  const raw = (await $.env.get('ORCHESTRATOR_BASE_URL').catch(() => undefined))?.trim()
  const base = raw ? raw.replace(/\/+$/, '').replace(/\/v1$/, '') : ''

  return base || DEFAULT_ORCHESTRATOR_BASE_URL
}

// The same lookup as llm-ask. Only a missing file means "no key": any other read failure rejects, so
// a broken key file sends no request instead of a steady stream of 401s.
const resolveAskKey = async ($: Ctx): Promise<string | undefined> => {
  const fromEnv = (await $.env.get('ORCHESTRATOR_API_KEY').catch(() => undefined))?.trim()
  if (fromEnv) {
    return fromEnv
  }
  const home = (await $.env.get('HOME').catch(() => undefined))?.trim()
  if (!home) {
    return undefined
  }
  const text = await $.fs
    .read(`${home.replace(/\/+$/, '')}/${ASK_KEY_SUBPATH}`)
    .catch((error: unknown) => {
      if (/\bENOENT\b/.test(String(error))) {
        return ''
      }
      throw error
    })

  return text.trim() || undefined
}

const askRequest = (key: string | undefined): HttpInit => {
  if (key === undefined) {
    return { timeoutMs: ASK_TIMEOUT_MS }
  }
  // `fetch` quotes an invalid header value in the error it throws; refused here, no error holds the key.
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error('the llm-ask API key is not a valid header value')
  }

  // A followed redirect could carry the key to another host.
  return {
    timeoutMs: ASK_TIMEOUT_MS,
    headers: { Authorization: `Bearer ${key}` },
    redirect: 'manual',
  }
}

const fetchAsk = async ($: Ctx): Promise<AskLoad | null> => {
  try {
    const baseUrl = await resolveAskBaseUrl($)
    const init = askRequest(await resolveAskKey($))
    const [capacityRes, nodesRes] = await Promise.all([
      $.http.fetch(`${baseUrl}/v1/capacity?model=${ASK_MODEL}`, init),
      $.http.fetch(`${baseUrl}/v1/nodes`, init),
    ])
    if (!capacityRes.ok || !nodesRes.ok) {
      return null
    }
    const capacityBody = JSON.parse(capacityRes.text)
    const rawTotal = capacityBody?.total_max_concurrent_requests
    if (typeof rawTotal !== 'number' || !Number.isFinite(rawTotal)) {
      return null
    }
    const total = Math.max(0, Math.floor(rawTotal))

    const nodesBody = JSON.parse(nodesRes.text)
    const nodes = nodesBody?.nodes
    if (!Array.isArray(nodes)) {
      return null
    }
    let busy = 0
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') {
        continue
      }
      if (node.status !== 'online' || node.lease != null) {
        continue
      }
      const limits = node.model_limits
      if (limits === null || typeof limits !== 'object' || !(ASK_MODEL in limits)) {
        continue
      }
      const count = node.in_flight_by_model?.[ASK_MODEL]
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        busy += Math.floor(count)
      }
    }

    return { busy, total }
  } catch {
    return null
  }
}

const metaField = (meta: string, name: string): string | undefined => {
  const line = meta.split('\n').find(row => row.startsWith(`${name}=`))

  return line === undefined ? undefined : line.slice(name.length + 1).trim()
}

const lastLine = (status: string): string => {
  const lines = status.split('\n').filter(row => row.trim() !== '')

  return lines[lines.length - 1] ?? ''
}

const lastState = (status: string): string | undefined => {
  const match = /^([a-z-]+)/.exec(lastLine(status))

  return match === null ? undefined : match[1]
}

// `v1 gen=<token> seq=<n> state=<busy|idle|unknown> ...`, written by firstmate's adapter hooks; a record
// whose gen is not the task's current `.busy-gen` is a stale incarnation and counts as not busy.
const isBusy = async ($: Ctx, id: string, dir: string): Promise<boolean> => {
  const record = await $.fs.read(`${dir}/${id}.busy-state`).catch(() => '')
  const gen = await $.fs.read(`${dir}/${id}.busy-gen`).catch(() => '')
  const recordGen = /\bgen=(\S+)/.exec(record)?.[1]

  return recordGen !== undefined && recordGen === gen.trim() && /\bstate=busy\b/.test(record)
}

type AgentCounts = {
  working: Record<string, number>
  validating: Record<string, number>
  paused: Record<string, number>
}

// The engine reports the width of the transcript area, which a docked pane narrows, but this row runs
// under the pane across the whole terminal. Read the terminal's own width from the tty of the Claude
// process so the band uses the room it really has; absent, the reported width stays in charge.
let termColumns: number | undefined

const readTermColumns = async ($: Ctx): Promise<number | undefined> => {
  try {
    const { exitCode, stdout } = await $.process.run(
      ['sh', '-c', 'stty -f "/dev/$(ps -o tty= -p $PPID | tr -d " ")" size'],
      { timeoutMs: 3_000 },
    )
    const match = exitCode === 0 ? /^\d+\s+(\d+)\s*$/.exec(stdout.trim()) : null

    return match === null ? undefined : Number(match[1])
  } catch {
    return undefined
  }
}

const CREW_STATE_SUBPATH = 'bin/fm-crew-state.sh'
const CREW_STATE_TIMEOUT_MS = 8_000

// agy writes no live busy record and only sparse status lines, so its status log alone misses a
// worker that is busy right now. Ask firstmate's own current-state reader, which looks at the pane.
const isLiveWorking = async ($: Ctx, id: string, root: string): Promise<boolean> => {
  try {
    const { exitCode, stdout } = await $.process.run([`${root}/${CREW_STATE_SUBPATH}`, id], {
      timeoutMs: CREW_STATE_TIMEOUT_MS,
    })

    return exitCode === 0 && /^state:\s*working\b/m.test(stdout)
  } catch {
    return false
  }
}

// Counts one state directory's task records into `counts`; the homes of any second mates found there
// are returned so their own workers (a mate keeps its own state directory) can be counted the same way.
const countDir = async (
  $: Ctx,
  dir: string,
  counts: AgentCounts,
  root: string,
  stateDir: string,
): Promise<string[]> => {
  const homes: string[] = []
  for (const entry of await $.fs.list(dir)) {
    if (!entry.name.endsWith('.meta')) {
      continue
    }
    const meta = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    const rawHarness = metaField(meta, 'harness')
    if (rawHarness === undefined) {
      continue
    }
    const harness = PROVIDER_OF_HARNESS[rawHarness] ?? rawHarness
    const id = entry.name.slice(0, -'.meta'.length)
    if (metaField(meta, 'kind') === 'secondmate') {
      const home = metaField(meta, 'home')
      if (home !== undefined && home !== '') {
        homes.push(home)
      }
      // A second mate's status log is sparse routed events that can end on `working` while it sits
      // idle, so its live busy record is the truth: busy now, from the current incarnation.
      if (await isBusy($, id, dir)) {
        counts.working[harness] = (counts.working[harness] ?? 0) + 1
      }
      continue
    }
    const status = await $.fs.read(`${dir}/${id}.status`).catch(() => '')
    const state = lastState(status)
    if (state === undefined || !NOT_WORKING.has(state)) {
      counts.working[harness] = (counts.working[harness] ?? 0) + 1
    } else if (state === 'paused' && VALIDATING.test(lastLine(status))) {
      counts.validating[harness] = (counts.validating[harness] ?? 0) + 1
    } else if (state === 'needs-decision' || (state === 'paused' && WAITING.test(lastLine(status)))) {
      counts.paused[harness] = (counts.paused[harness] ?? 0) + 1
    } else if (harness === 'agy' && dir === stateDir && (await isLiveWorking($, id, root))) {
      counts.working[harness] = (counts.working[harness] ?? 0) + 1
    }
  }

  return homes
}

const countAgents = async ($: Ctx): Promise<AgentCounts> => {
  const counts: AgentCounts = { working: {}, validating: {}, paused: {} }
  try {
    const root = await resolveFirstmateRoot($)
    if (root === undefined) {
      return counts
    }
    const stateDir = `${root}/state`
    for (const home of await countDir($, stateDir, counts, root, stateDir)) {
      try {
        await countDir($, `${home}/state`, counts, root, stateDir)
      } catch {
        // a mate's home unreadable for a moment: count the rest
      }
    }
  } catch {
    return { working: {}, validating: {}, paused: {} }
  }

  return counts
}

const saveSnapshot = async ($: Ctx, snapshot: Snapshot) => {
  const current = (await $.store.get('snapshot')) as Snapshot | undefined
  if (current === undefined || snapshot.at >= current.at) {
    await $.store.set('snapshot', snapshot)
  }
}

const refresh = async ($: Ctx) => {
  const now = await $.clock.now()
  const usage = await $.session.usage()
  const nextFetchAt = Number((await $.store.get('nextFetchAt')) ?? 0)
  let error = (await $.store.get('lastError')) as string | undefined
  if (now >= nextFetchAt) {
    await $.store.set('nextFetchAt', now + API_MIN_MS)
    const result = await fetchApi($)
    if ('limits' in result) {
      await saveSnapshot($, { limits: result.limits, at: now, source: 'api' })
      await $.store.set('failures', 0)
      await $.store.delete('lastError')
      error = undefined
    } else {
      const failures = Number((await $.store.get('failures')) ?? 0) + 1
      const backoff = Math.max(
        result.retryAfterMs,
        Math.min(API_MIN_MS * 2 ** (failures - 1), API_MAX_BACKOFF_MS),
      )
      error = `${result.error}, retry ${Math.round(backoff / 60000)}m`
      await $.store.set('failures', failures)
      await $.store.set('nextFetchAt', now + backoff)
      await $.store.set('lastError', error)
    }
  }
  const snapshot = (await $.store.get('snapshot')) as Snapshot | undefined
  const source = snapshot === undefined ? 'sess' : `${snapshot.source} ${age(now - snapshot.at)}`
  const extraSnapshot = (await $.store.get('extras')) as ExtraSnapshot | undefined
  const askSnapshot = (await $.store.get('ask')) as AskSnapshot | undefined
  const active = await countAgents($)
  termColumns = await readTermColumns($)
  await update($, reading, () => ({
    limits: snapshot?.limits ?? toLimits(usage.rateLimits),
    status: error === undefined ? source : `${source} (${error})`,
    extras: extraSnapshot?.extras ?? [],
    active: active.working,
    validating: active.validating,
    paused: active.paused,
    ask: askSnapshot?.load,
  }))
  $.ui.invalidate('ui.render')
}

// quota-axi takes a few seconds, so this never runs on the prompt path: callers do not await it.
const refreshExtras = async ($: Ctx) => {
  const now = await $.clock.now()
  const nextFetchAt = Number((await $.store.get('nextExtraFetchAt')) ?? 0)
  if (now < nextFetchAt) {
    return
  }
  await $.store.set('nextExtraFetchAt', now + EXTRA_MIN_MS)
  const result = await fetchExtras($)
  if ('extras' in result) {
    await $.store.set('extras', { extras: result.extras, at: now } satisfies ExtraSnapshot)
    await $.store.set('extraFailures', 0)
  } else {
    const failures = Number((await $.store.get('extraFailures')) ?? 0) + 1
    await $.store.set('extraFailures', failures)
    await $.store.set(
      'nextExtraFetchAt',
      now + Math.min(EXTRA_MIN_MS * 2 ** (failures - 1), EXTRA_MAX_BACKOFF_MS),
    )
  }
  await refresh($)
}

const refreshAsk = async ($: Ctx) => {
  const now = await $.clock.now()
  const nextFetchAt = Number((await $.store.get('nextAskFetchAt')) ?? 0)
  if (now < nextFetchAt) {
    return
  }
  await $.store.set('nextAskFetchAt', now + ASK_MIN_MS)
  const load = await fetchAsk($)
  await $.store.set('ask', { load, at: now } satisfies AskSnapshot)
  await refresh($)
}

// The band picks the richest tier whose estimated width fits the viewport, so a narrow terminal
// loses the status, then bar length, then the bars themselves, and only then the reset times,
// the provider names and finally the window labels and mode text (in that order) before it
// loses any provider. The reset countdown outlasts the bars on purpose.
// The last tier is about 60 columns wide; only below that are providers dropped, last one first.
// OpenCode is not part of that choice: it is drawn only when the tier that already fits the
// limit columns and the ask cell still has room, so it is the first thing to disappear.
type Tier = {
  bar: number
  resets: boolean
  status: boolean
  modes: boolean
  short: boolean
  labels: boolean
}
const FULL = { modes: true, short: false, labels: true } as const
const TIERS: Tier[] = [
  { bar: 8, resets: true, status: true, ...FULL },
  { bar: 8, resets: true, status: false, ...FULL },
  { bar: 6, resets: true, status: false, ...FULL },
  { bar: 4, resets: true, status: false, ...FULL },
  { bar: 3, resets: true, status: false, ...FULL },
  { bar: 0, resets: true, status: false, ...FULL },
  { bar: 0, resets: false, status: false, ...FULL },
  { bar: 0, resets: false, status: false, modes: true, short: true, labels: true },
  { bar: 0, resets: false, status: false, modes: false, short: true, labels: true },
  { bar: 0, resets: false, status: false, modes: false, short: true, labels: false },
]
// Provider names are three letters in every layout but the narrowest, which uses two.
const NAMES: Record<string, string> = {
  claude: 'cla',
  codex: 'cod',
  cursor: 'grk',
  agy: 'agy',
  opencode: 'opc',
}
const SHORT_NAMES: Record<string, string> = {
  claude: 'cl',
  codex: 'cx',
  cursor: 'gk',
  agy: 'ag',
  opencode: 'oc',
}
const FIT_MARGIN = 6
const UNKNOWN_COLUMNS = 1000

type Cell = { name: string; percentUsed: number; resetsAt?: string }
type Group = { harness: string; cells: Cell[] }

const dotPart = (glyph: string, count: number): string =>
  count === 0 ? '' : count > 1 ? `${glyph}${count} ` : `${glyph} `

// `●` is a worker running, `◐` one whose no-mistakes validation is running, `⏸︎` one paused for tests, CI or the
// captain's decision; all can show at once.
const dotText = (count: number, validating = 0, paused = 0): string =>
  `${dotPart('●', count)}${dotPart('◐', validating)}${dotPart('⏸︎', paused)}`

const harnessName = (harness: string, tier: Tier): string =>
  tier.short ? (SHORT_NAMES[harness] ?? harness.slice(0, 2)) : (NAMES[harness] ?? harness.slice(0, 3))
const cellWidth = (cell: Cell, tier: Tier, now: number): number =>
  (tier.labels ? cell.name.length + 1 : 0) +
  (tier.bar > 0 ? tier.bar + 1 : 0) +
  `${Math.round(cell.percentUsed)}%`.length +
  (tier.resets ? resetIn(cell.resetsAt, now).length : 0) +
  2

const groupWidth = (
  group: Group,
  tier: Tier,
  now: number,
  count: number,
  validating: number,
  paused: number,
): number =>
  1 +
  dotText(count, validating, paused).length +
  harnessName(group.harness, tier).length +
  1 +
  group.cells.reduce((sum, cell) => sum + cellWidth(cell, tier, now), 0) +
  // A limit cell's trailing gap is estimated one column high, which cancels the divider
  // being estimated one column low. A cell-less group has no such gap, so count that column here.
  (group.cells.length === 0 ? 1 : 0)

const askText = (ask: AskLoad | null | undefined): string =>
  ask !== null && ask !== undefined ? `${ask.busy}/${ask.total}` : '-'

const askColor = (ask: AskLoad | null | undefined): 'success' | 'warning' | undefined => {
  if (ask === null || ask === undefined || ask.total <= 0) {
    return undefined
  }
  const free = Math.max(0, ask.total - ask.busy)

  return free > 0 ? 'success' : 'warning'
}

const askWidth = (tier: Tier, ask: AskLoad | null | undefined): number =>
  2 + (tier.short ? 3 : 4) + askText(ask).length + 1

let timer: { cancel: () => void } | undefined

// Runs at session start and again after a `/clear`, which fires no `session.start`: it ends the
// session and the session-scoped reading goes with it, so the band must be filled and re-armed.
async function start($: Ctx) {
  timer?.cancel()
  await refresh($)
  refreshExtras($).catch(() => {})
  refreshAsk($).catch(() => {})
  timer = $.clock.every(REFRESH_MS, () => {
    refresh($).catch(() => {})
    refreshExtras($).catch(() => {})
    refreshAsk($).catch(() => {})
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await start($)

    return next(e)
  })

  on('classic.SessionStart', async ($, e, next) => {
    if (e.source === 'clear') {
      await start($).catch(() => {})
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    refreshAsk($).catch(() => {})
    await refresh($).catch(() => {})

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const limits = toLimits(e.rateLimits)
    if (limits.length > 0) {
      const now = await $.clock.now()
      await saveSnapshot($, { limits, at: now, source: 'hdr' })
    }
    await refresh($).catch(() => {})

    return next(e)
  })

  // The band is drawn in the hint line's own component, always on the row below the engine's line, so it
  // can no longer swap places with it (as it did when it floated in the footer's mode labels).
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const current = await read($, reading)
    if (current === null || current.limits.length === 0) {
      return next(e)
    }

    const now = await $.clock.now()
    const columns = Math.max(e.viewport?.columns ?? UNKNOWN_COLUMNS, termColumns ?? 0)
    const { Box, Text } = $.ui.resolve(e)
    const active = current.active ?? {}
    const validating = current.validating ?? {}
    const paused = current.paused ?? {}
    const extras = (current.extras ?? []).filter(extra => extra.provider !== undefined)
    const modes = ''

    const groups: Group[] = [
      {
        harness: 'claude',
        cells: current.limits.map(limit => ({
          name: LABELS[limit.kind] ?? limit.kind,
          percentUsed: limit.percentUsed,
          resetsAt: limit.resetsAt,
        })),
      },
    ]
    // One group per provider that quota-axi reported, in the order the extras were built, so a
    // provider that is not connected simply has no group. OpenCode is not one of these: it has
    // no quota, and its column is added only after a tier is chosen.
    for (const provider of new Set(extras.map(extra => extra.provider))) {
      const cells = extras
        .filter(extra => extra.provider === provider)
        .map(({ label, percentUsed, resetsAt }) => ({ name: label, percentUsed, resetsAt }))
      if (provider !== undefined && cells.length > 0) {
        groups.push({ harness: provider, cells })
      }
    }
    const opencode: Group = { harness: 'opencode', cells: [] }

    const hasAsk = current.ask !== undefined
    const widthAt = (tier: Tier, list: Group[] = groups, includeAsk = hasAsk): number =>
      (modes === '' || !tier.modes ? 0 : modes.length + 2) +
      list.reduce(
        (sum, group) =>
          sum +
          groupWidth(
            group,
            tier,
            now,
            active[group.harness] ?? 0,
            validating[group.harness] ?? 0,
            paused[group.harness] ?? 0,
          ),
        0,
      ) +
      (includeAsk ? askWidth(tier, current.ask) : 0) +
      3 +
      (tier.status ? current.status.length : 0)
    const fitting = TIERS.find(tier => widthAt(tier) + FIT_MARGIN <= columns)
    const tier = fitting ?? TIERS[TIERS.length - 1]
    // When even the smallest tier does not fit every provider, drop the ask cell first, then
    // providers from the end until the rest fit, so Claude is always the last one standing.
    // OpenCode is already absent here: it is only added when this tier still has room for it,
    // which is before the ask cell and before any provider that has limits.
    let shown = groups
    let showAsk = hasAsk
    if (fitting === undefined) {
      if (showAsk && widthAt(tier, shown, true) + FIT_MARGIN > columns) {
        showAsk = false
      }
      let count = shown.length
      while (count > 1 && widthAt(tier, shown.slice(0, count), showAsk) + FIT_MARGIN > columns) {
        count -= 1
      }
      shown = shown.slice(0, count)
    }
    if (fitting !== undefined && widthAt(tier, [...shown, opencode], showAsk) + FIT_MARGIN <= columns) {
      shown = [...shown, opencode]
    }

    const row = (
      <Box>
        {modes === '' || !tier.modes ? null : <Text dimColor>{modes}  </Text>}
        {shown.map(group => {
          const count = active[group.harness] ?? 0
          const checking = validating[group.harness] ?? 0
          const waiting = paused[group.harness] ?? 0
          const label = `${dotText(count, checking, waiting)}${harnessName(group.harness, tier)} `
          // No live OpenCode worker: the column is only its name, dimmed, with no bars behind it.
          const idleOpencode = group.harness === 'opencode' && count + checking + waiting === 0

          return (
            <Text key={group.harness}>
              <Text dimColor>│ </Text>
              {idleOpencode ? (
                <Text dimColor>{label}</Text>
              ) : (
                <Text bold color={AGENT_COLORS[group.harness]}>
                  {label}
                </Text>
              )}
              {group.cells.map((cell, index) => {
                // One space before the next provider's divider, two between a provider's own windows.
                const gap = index === group.cells.length - 1 ? ' ' : '  '
                const percent = Math.min(100, Math.max(0, cell.percentUsed))
                const filled = Math.round((percent / 100) * tier.bar)

                return (
                  <Text key={cell.name}>
                    {tier.labels ? <Text dimColor>{cell.name} </Text> : null}
                    {tier.bar > 0 ? (
                      <Text>
                        <Text color={colorFor(percent)}>{'█'.repeat(filled)}</Text>
                        <Text dimColor>{'░'.repeat(tier.bar - filled)} </Text>
                      </Text>
                    ) : null}
                    <Text color={colorFor(percent)}>{Math.round(cell.percentUsed)}%</Text>
                    <Text dimColor>{`${tier.resets ? resetIn(cell.resetsAt, now) : ''}${gap}`}</Text>
                  </Text>
                )
              })}
            </Text>
          )
        })}
        {showAsk ? (
          <Text key="ask">
            <Text dimColor>│ </Text>
            <Text dimColor>{tier.short ? 'ak ' : 'ask '}</Text>
            {askColor(current.ask) !== undefined ? (
              <Text color={askColor(current.ask)}>{askText(current.ask)}</Text>
            ) : (
              <Text dimColor>{askText(current.ask)}</Text>
            )}
            <Text dimColor> </Text>
          </Text>
        ) : null}
        <Text dimColor>│  </Text>
        {tier.status ? <Text dimColor>{current.status}</Text> : null}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {await next(e)}
        {row}
      </Box>
    )
  })
}
