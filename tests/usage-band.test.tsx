import { test, expect, mock } from 'claude-code/testing'

const empty = ($: any, e: any) => {
  const { Box } = $.ui.resolve(e)

  return <Box />
}

const hintProps = { isDraft: false, isWorking: false, hint: '? for shortcuts' } as never
const start = { cwd: '/tmp', surface: 'terminal', isInteractive: true } as never
const NOW = Date.parse('2026-10-09T12:00:00Z')

const usageAt = (percentUsed: number) => ({
  context: {},
  rateLimits: [{ kind: 'five_hour', percentUsed }],
  cost: { usd: 1.234 },
})

const account = JSON.stringify({
  five_hour: { utilization: 63, resets_at: '2026-10-09T15:00:00Z' },
  seven_day: { utilization: 12, resets_at: '2026-10-14T12:00:00Z' },
})

const accountOk = { value: { status: 200, ok: true, headers: {}, text: account } } as never
const throttled = { value: { status: 429, ok: false, headers: {}, text: '' } } as never

const footer = ($: any) =>
  $.ui.mount({
    plugin: 'usage-band',
    surface: 'terminal',
    component: 'PromptHint',
    props: hintProps,
  })

test('the band shows bars and percentages under the hint line, and never a dollar amount', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('session.usage', () => ({ value: usageAt(0) }) as never)
  on('ui.render', empty)
  await $.session.measure({
    context: {},
    rateLimits: [
      { kind: 'five_hour', percentUsed: 42 },
      { kind: 'seven_day', percentUsed: 91.5 },
    ],
    cost: { usd: 1.234 },
    changed: ['rateLimits', 'cost'],
  } as never)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /42%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /92%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /█/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\$/ })).toBeUndefined()
  await ui.unmount()
})

test('footer is left to the engine before the first measurement', async ($, on) => {
  mock.store(on)
  on('ui.render', empty)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /%/ })).toBeUndefined()
  await ui.unmount()
})

test('footer shows what another session saved to the shared store, and re-reads it every 30s', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const entries: Record<string, unknown> = {
    snapshot: { limits: [{ kind: 'five_hour', percentUsed: 30 }], at: NOW, source: 'hdr' },
    nextFetchAt: NOW + 3_600_000,
  }
  on('store.get', (_$, e) => ({ value: entries[e.key] }) as never)
  on('store.set', (_$, e) => {
    entries[e.key] = e.value

    return { value: undefined } as never
  })
  on('store.delete', (_$, e) => {
    delete entries[e.key]

    return { value: undefined } as never
  })
  on('session.usage', () => ({ value: usageAt(5) }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  entries.snapshot = {
    limits: [{ kind: 'five_hour', percentUsed: 58 }],
    at: NOW + 10_000,
    source: 'hdr',
  }
  await clock.advance(30_000)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /58%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /hdr/ })).toBeDefined()
  await ui.unmount()
})

test('footer re-reads usage when a prompt is submitted', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, { nextFetchAt: NOW + 3_600_000 })
  let percent = 10
  on('session.usage', () => ({ value: usageAt(percent) }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  on('prompt.submit', () => ({ text: 'hello' }) as never)
  await $.session.start(start)

  percent = 77
  await $.prompt.submit({ text: 'hello' } as never)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /77%/ })).toBeDefined()
  await ui.unmount()
})

test('footer shows account-wide limits from the usage endpoint, not this session', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
  on('http.fetch', () => accountOk)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /63%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /12%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /10%/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /api/ })).toBeDefined()
  await ui.unmount()
})

test('a newer reading from response headers replaces the endpoint figures', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
  on('http.fetch', () => accountOk)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  await clock.advance(5_000)
  await $.session.measure({
    context: {},
    rateLimits: [{ kind: 'five_hour', percentUsed: 66 }],
    changed: ['rateLimits'],
  } as never)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /66%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /63%/ })).toBeUndefined()
  await ui.unmount()
})

test('footer falls back to this session when the endpoint fails and nothing is saved', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
  on('http.fetch', () => throttled)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /10%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /429/ })).toBeDefined()
  await ui.unmount()
})

test('footer keeps the last saved figures while the endpoint answers 429', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  let isThrottled = false
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
  on('http.fetch', () => (isThrottled ? throttled : accountOk))
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  isThrottled = true
  await clock.advance(630_000)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /63%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /429/ })).toBeDefined()
  await ui.unmount()
})

test('the endpoint is asked at most once per 10 minutes, however often the footer refreshes', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  let calls = 0
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
  on('http.fetch', (_$, e) => {
    if (!e.url.includes('api.anthropic.com')) {
      return { value: { status: 404, ok: false, headers: {}, text: '' } } as never
    }
    calls += 1

    return accountOk
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  await clock.advance(570_000)

  expect(calls).toBe(1)
})

test('the endpoint is not asked again before the Retry-After the server sent', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  let calls = 0
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }) as never)
  on('http.fetch', (_$, e) => {
    if (!e.url.includes('api.anthropic.com')) {
      return { value: { status: 404, ok: false, headers: {}, text: '' } } as never
    }
    calls += 1

    return { value: { status: 429, ok: false, headers: { 'Retry-After': '3000' }, text: '' } } as never
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)

  await clock.advance(1_500_000)

  expect(calls).toBe(1)
})

const FIRSTMATE_ROOT = '/home/user/git/firstmate'

const quotaJson = JSON.stringify({
  providers: [
    {
      provider: 'codex',
      windows: [
        { id: 'five_hour', kind: 'session', percentUsed: 1, resetsAt: '2026-10-09T15:00:00Z' },
        { id: 'weekly', kind: 'weekly', percentUsed: 18, resetsAt: '2026-10-14T12:00:00Z' },
      ],
    },
    {
      provider: 'cursor',
      windows: [
        { id: 'included_usage', kind: 'monthly', percentUsed: 5, resetsAt: '2026-10-12T12:00:00Z' },
        { id: 'auto_usage', kind: 'monthly', percentUsed: 6, resetsAt: '2026-10-12T12:00:00Z' },
        { id: 'api_usage', kind: 'monthly', percentUsed: 51, resetsAt: '2026-10-12T12:00:00Z' },
        { id: 'grok_bot', kind: 'weekly', percentUsed: 77 },
      ],
    },
    {
      provider: 'agy',
      windows: [
        { id: 'gemini_5h', kind: 'session', percentUsed: 12, resetsAt: '2026-10-16T17:00:00Z' },
        { id: 'gemini_weekly', kind: 'weekly', percentUsed: 33, resetsAt: '2026-10-23T12:00:00Z' },
        { id: 'gemini_weekly', kind: 'weekly', percentUsed: 33, resetsAt: '2026-10-23T12:00:00Z' },
        { id: 'claude_gpt_5h', kind: 'session', percentUsed: 20, resetsAt: '2026-10-16T17:00:00Z' },
        { id: 'claude_gpt_weekly', kind: 'weekly', percentUsed: 88, resetsAt: '2026-10-23T12:00:00Z' },
      ],
    },
  ],
})

test('inside firstmate the band shows Codex, Cursor and agy from quota-axi', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /18%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^grk/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^5%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^6%$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^51%$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /77%/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^agy/ })).toBeDefined()
  // agy is Gemini only: one 5h and one 7d bar from the Gemini tier; Claude/GPT-OSS usage never shows
  expect(await ui.find({ type: 'Text', text: /^12%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^20%$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^33%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^88%$/ })).toBeUndefined()
  await ui.unmount()
})

test('outside firstmate the band shows the same providers', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: '/home/user/git/other' }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /10%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^grk/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^agy/ })).toBeDefined()
  await ui.unmount()
})

test('a provider that quota-axi does not report leaves no column', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  const codexOnly = JSON.stringify({
    providers: [
      {
        provider: 'codex',
        windows: [{ id: 'five_hour', kind: 'session', percentUsed: 7, resetsAt: '2026-10-09T15:00:00Z' }],
      },
    ],
  })
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: codexOnly, stderr: '' } }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^grk/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^agy/ })).toBeUndefined()
  await ui.unmount()
})

test('a failing quota-axi leaves the Claude limits in place and no Codex or Cursor', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'boom' } }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /10%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /cod/ })).toBeUndefined()
  await ui.unmount()
})

const STATE = `${FIRSTMATE_ROOT}/state`

const fleet = (
  files: Record<string, string>,
): ((on: any) => void) => on => {
  on('fs.list', () => ({
    value: Object.keys(files)
      .filter(name => name.endsWith('.meta'))
      .map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }) as never)
  on('fs.read', (_$: any, e: any) => {
    const text = files[e.path.slice(STATE.length + 1)]

    return text === undefined ? { deny: 'ENOENT' } : ({ value: text } as never)
  })
}

const insideFirstmate = ($: any, on: any) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, { HOME: '/home/user' })
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
}

test('a dot with a count marks the providers that live workers are using right now', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=claude\nkind=scout\n',
    'a.status': 'working [at=1]: reading',
    'b.meta': 'harness=codex\nkind=ship\n',
    'c.meta': 'harness=codex\nkind=ship\n',
    'c.status': 'working [at=1]: coding\nworking [at=2]: more coding',
    'd.meta': 'harness=claude\nkind=scout\n',
    'd.status': 'done [at=2]: finished',
    'e.meta': 'harness=claude\nkind=secondmate\n',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^● cla/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^●2 cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /●3/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /63%|10%/ })).toBeDefined()
  await ui.unmount()
})

test('a worker on the grok runtime counts toward Cursor, whose account Grok Build spends', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=grok\nkind=ship\n',
    'a.status': 'working [at=1]: coding',
    'b.meta': 'harness=cursor\nkind=ship\n',
    'b.status': 'working [at=1]: reviewing',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^●2 grk/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /grok/i })).toBeUndefined()
  await ui.unmount()
})

test('a worker paused for its benchmark scripts and one waiting for the captain both get the pause icon', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=codex\nkind=scout\n',
    'a.status': 'paused [at=1]: three node benchmark scripts running; resumes as each completes',
    'b.meta': 'harness=cursor\nkind=ship\n',
    'b.status': 'paused [at=1]: waiting for the captain to answer a question',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^⏸︎ cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^⏸︎ grk/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● grk|◐ grk/ })).toBeUndefined()
  await ui.unmount()
})

test('a worker waiting for CI or tests, or reporting needs-decision, gets the pause icon, not the half circle', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=codex\nkind=ship\n',
    'a.status': 'paused [at=1]: waiting for CI checks on the PR',
    'b.meta': 'harness=claude\nkind=ship\n',
    'b.status': 'needs-decision [at=1] [key=k]: pick option A or B',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^⏸︎ cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^⏸︎ cla/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /◐/ })).toBeUndefined()
  await ui.unmount()
})

test('an agy worker busy in its pane gets the dot though its status log says done', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, { HOME: '/home/user' })
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', (_$: any, e: any) => {
    const crewState = Array.isArray(e.argv) && String(e.argv[0]).endsWith('fm-crew-state.sh')

    return crewState
      ? ({ value: { exitCode: 0, stdout: 'state: working · source: pane\n', stderr: '' } } as never)
      : ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } } as never)
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  fleet({
    'a.meta': 'harness=agy\nkind=ship\n',
    'a.status': 'done [at=1]: ready',
    'b.meta': 'harness=codex\nkind=ship\n',
    'b.status': 'done [at=1]: ready',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^● agy/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /●.*cod/ })).toBeUndefined()
  await ui.unmount()
})

test('a second mate gets the dot while its live busy record says busy, and only then', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=claude\nkind=secondmate\n',
    'a.busy-gen': 'g1',
    'a.busy-state': 'v1 gen=g1 seq=3 state=busy source=claude-hook event=prompt ts=1',
    'a.status': 'done [at=1]: idle awaiting routed tasks',
    'b.meta': 'harness=codex\nkind=secondmate\n',
    'b.busy-gen': 'g2',
    'b.busy-state': 'v1 gen=g2 seq=4 state=idle source=claude-hook event=stop ts=1',
    'b.status': 'working [at=1]: idle awaiting routed tasks',
    'c.meta': 'harness=cursor\nkind=secondmate\n',
    'c.busy-gen': 'g4',
    'c.busy-state': 'v1 gen=g3 seq=9 state=busy source=claude-hook event=prompt ts=1',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^● cla/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /●.*cod/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /●.*grk/ })).toBeUndefined()
  await ui.unmount()
})

test('no dot when every worker is finished, waiting, or an idle second mate', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=claude\nkind=scout\n',
    'a.status': 'needs-decision [at=1]: pick one',
    'b.meta': 'harness=codex\nkind=ship\n',
    'b.status': 'done [at=2]: shipped',
    'c.meta': 'harness=cursor\nkind=secondmate\n',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /●/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /10%/ })).toBeDefined()
  await ui.unmount()
})

test('a half-filled circle marks workers whose no-mistakes validation is running, next to the working dot', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=codex\nkind=ship\n',
    'a.status': 'working [at=1]: coding\npaused [at=2]: no-mistakes run in progress; resumes on gate/outcome',
    'b.meta': 'harness=codex\nkind=ship\n',
    'b.status': 'working [at=1]: coding',
    'c.meta': 'harness=claude\nkind=ship\n',
    'c.status': 'paused [at=1]: waiting for the captain to answer a question',
  })(on)
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^● ◐ cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /◐ cla|● cla/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /⏸︎ cod/ })).toBeUndefined()
  await ui.unmount()
})

const footerAt = ($: any, columns: number) =>
  $.ui.mount({
    plugin: 'usage-band',
    surface: 'terminal',
    component: 'PromptHint',
    props: hintProps,
    viewport: { columns, rows: 40 },
  })

test('a narrow viewport drops detail before it drops a provider, so every provider stays visible', async ($, on) => {
  insideFirstmate($, on)
  fleet({})(on)
  await $.session.start(start)

  const wide = await footerAt($, 200)
  expect(await wide.find({ type: 'Text', text: /cla/ })).toBeDefined()
  expect(await wide.find({ type: 'Text', text: /cod/ })).toBeDefined()
  expect(await wide.find({ type: 'Text', text: /grk/ })).toBeDefined()
  expect(await wide.find({ type: 'Text', text: /agy/ })).toBeDefined()
  expect(await wide.find({ type: 'Text', text: /↻/ })).toBeDefined()
  await wide.unmount()

  const medium = await footerAt($, 85)
  expect(await medium.find({ type: 'Text', text: /cod/ })).toBeDefined()
  expect(await medium.find({ type: 'Text', text: /grk/ })).toBeDefined()
  expect(await medium.find({ type: 'Text', text: /agy/ })).toBeDefined()
  expect(await medium.find({ type: 'Text', text: /↻/ })).toBeUndefined()
  await medium.unmount()

  const narrow = await footerAt($, 60)
  expect(await narrow.find({ type: 'Text', text: /^cl/ })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /^cx/ })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /^gk/ })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /^ag/ })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /10%/ })).toBeDefined()
  await narrow.unmount()
})

test('below the smallest layout providers are dropped from the end and Claude stays', async ($, on) => {
  insideFirstmate($, on)
  fleet({})(on)
  await $.session.start(start)

  const tiny = await footerAt($, 30)

  expect(await tiny.find({ type: 'Text', text: /^cl/ })).toBeDefined()
  expect(await tiny.find({ type: 'Text', text: /^gk/ })).toBeUndefined()
  await tiny.unmount()
})

test("a second mate's own workers get their provider's dot, read from the mate's home", async ($, on) => {
  insideFirstmate($, on)
  const main: Record<string, string> = {
    'fq.meta': 'harness=claude\nkind=secondmate\nhome=/mate\n',
    'fq.busy-gen': 'g1',
    'fq.busy-state': 'v1 gen=g1 seq=3 state=idle source=claude-hook event=stop ts=1',
  }
  const mate: Record<string, string> = {
    'w1.meta': 'harness=codex\nkind=ship\n',
    'w1.status': 'working [at=1]: coding',
    'w2.meta': 'harness=codex\nkind=scout\n',
    'w2.status': 'working [at=1]: reading',
    'w3.meta': 'harness=cursor\nkind=ship\n',
    'w3.status': 'done [at=1]: PR ready',
  }
  const listing = (files: Record<string, string>) =>
    Object.keys(files)
      .filter(name => name.endsWith('.meta'))
      .map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false }))
  on('fs.list', (_$: any, e: any) => ({ value: listing(e.path === '/mate/state' ? mate : main) }) as never)
  on('fs.read', (_$: any, e: any) => {
    const files = e.path.startsWith('/mate/state/') ? mate : main
    const text = files[e.path.slice(e.path.lastIndexOf('/') + 1)]

    return text === undefined ? { deny: 'ENOENT' } : ({ value: text } as never)
  })
  await $.session.start(start)

  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /^●2 cod/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /●.*grk/ })).toBeUndefined()
  await ui.unmount()
})

test('a /clear fills the footer again, because no session.start follows it', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(37) }) as never)
  on('classic.SessionStart', () => ({}) as never)
  on('ui.render', empty)

  await $.classic.SessionStart({ source: 'clear' } as never)

  const ui = await footer($)
  expect(await ui.find({ type: 'Text', text: /37%/ })).toBeDefined()
  await ui.unmount()
})

const askNodesJson = (
  nodes: Array<{
    status?: string
    lease?: unknown
    model_limits?: Record<string, unknown> | null
    in_flight_by_model?: Record<string, number>
  }>,
) => JSON.stringify({ nodes })

const mockGateway = (
  total: number,
  nodes: Array<{
    status?: string
    lease?: unknown
    model_limits?: Record<string, unknown> | null
    in_flight_by_model?: Record<string, number>
  }>,
) => (url: string) => {
  if (url.includes('127.0.0.1:8080/v1/capacity')) {
    return {
      value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ total_max_concurrent_requests: total }) },
    } as never
  }
  if (url.includes('127.0.0.1:8080/v1/nodes')) {
    return { value: { status: 200, ok: true, headers: {}, text: askNodesJson(nodes) } } as never
  }

  return { value: { status: 404, ok: false, headers: {}, text: '' } } as never
}

test('the band shows llm-ask helper live busy/total load from the local gateway', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  const gateway = mockGateway(9, [
    // online, unleased, lists gemma-4-26B-A4B-it -> 2 counted
    { status: 'online', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 2, 'other-model': 5 } },
    // online, unleased, lists gemma-4-26B-A4B-it -> 1 counted
    { status: 'online', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 1 } },
    // offline -> ignored
    { status: 'offline', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 4 } },
    // leased -> ignored
    { status: 'online', lease: { owner: 'agent' }, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 3 } },
    // missing gemma-4-26B-A4B-it in model_limits -> ignored
    { status: 'online', lease: null, model_limits: { 'other-model': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 2 } },
  ])
  on('http.fetch', (_$, e) => gateway(e.url))
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const ui = await footer($)
  const texts = (await ui.findAll({ type: 'Text' })).map((node: any) => node.text)

  expect(texts.join('')).toContain('ask 3/9')
  const countNode = await ui.find({ type: 'Text', text: /^3\/9$/ })
  expect(countNode?.props?.color).toBe('success')
  await ui.unmount()
})

test('the llm-ask cell turns warning when busy equals total and grey on 0 or unreachable', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  let mode: 'full' | 'zero' | 'down' = 'full'
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('http.fetch', (_$, e) => {
    if (!e.url.includes('127.0.0.1:8080')) {
      return { value: { status: 404, ok: false, headers: {}, text: '' } } as never
    }
    if (mode === 'down') {
      throw new Error('ECONNREFUSED')
    }
    if (mode === 'zero') {
      return mockGateway(0, [])(e.url)
    }

    return mockGateway(9, [
      { status: 'online', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 9 } },
    ])(e.url)
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const fullUi = await footer($)
  const fullNode = await fullUi.find({ type: 'Text', text: /^9\/9$/ })
  expect(fullNode?.props?.color).toBe('warning')
  await fullUi.unmount()

  mode = 'zero'
  await clock.advance(30_000)

  const zeroUi = await footer($)
  const zeroNode = await zeroUi.find({ type: 'Text', text: /^0\/0$/ })
  expect(zeroNode?.props?.dimColor).toBe(true)
  expect(zeroNode?.props?.color).toBeUndefined()
  await zeroUi.unmount()

  mode = 'down'
  await clock.advance(30_000)

  const downUi = await footer($)
  const downTexts = (await downUi.findAll({ type: 'Text' })).map((node: any) => node.text)
  expect(downTexts.join('')).toContain('ask -')
  const dashNode = await downUi.find({ type: 'Text', text: /^-$/ })
  expect(dashNode?.props?.dimColor).toBe(true)
  expect(dashNode?.props?.color).toBeUndefined()
  await downUi.unmount()
})

test('the llm-ask live load is cached for 5s across prompt submits', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  let capacityCalls = 0
  let nodesCalls = 0
  const gateway = mockGateway(9, [
    { status: 'online', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 1 } },
  ])
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('http.fetch', (_$, e) => {
    if (e.url.includes('127.0.0.1:8080/v1/capacity')) {
      capacityCalls += 1
    } else if (e.url.includes('127.0.0.1:8080/v1/nodes')) {
      nodesCalls += 1
    }

    return gateway(e.url)
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  on('prompt.submit', () => ({ text: 'hello' }) as never)
  await $.session.start(start)

  await $.prompt.submit({ text: 'hello' } as never)
  await $.prompt.submit({ text: 'again' } as never)
  expect(capacityCalls).toBe(1)
  expect(nodesCalls).toBe(1)

  await clock.advance(5_000)
  await $.prompt.submit({ text: 'after-5s' } as never)
  expect(capacityCalls).toBe(2)
  expect(nodesCalls).toBe(2)
})

test('the llm-ask cell shortens to ak at narrow widths and drops before providers at tiny widths', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  const gateway = mockGateway(9, [
    { status: 'online', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 3 } },
  ])
  on('http.fetch', (_$, e) => gateway(e.url))
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  fleet({})(on)
  await $.session.start(start)
  await clock.advance(30_000)

  const narrow = await footerAt($, 65)
  const narrowText = (await narrow.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  expect(narrowText).toContain('ak 3/9')
  expect(narrowText).toContain('ag ')
  await narrow.unmount()

  const droppedAsk = await footerAt($, 55)
  const droppedAskText = (await droppedAsk.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  expect(droppedAskText).toContain('ag ')
  expect(droppedAskText).not.toContain('ak 3/9')
  expect(droppedAskText).not.toContain('ask 3/9')
  await droppedAsk.unmount()

  const tiny = await footerAt($, 30)
  const tinyText = (await tiny.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  expect(tinyText).toContain('cl ')
  expect(tinyText).not.toContain('ak 3/9')
  expect(tinyText).not.toContain('ask 3/9')
  await tiny.unmount()
})

test('opencode sits before ask with working, validating and waiting dots and no limit bars', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, { HOME: '/home/user' })
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  const gateway = mockGateway(9, [
    {
      status: 'online',
      lease: null,
      model_limits: { 'gemma-4-26B-A4B-it': {} },
      in_flight_by_model: { 'gemma-4-26B-A4B-it': 1 },
    },
  ])
  on('http.fetch', (_$, e) => gateway(e.url))
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  const main: Record<string, string> = {
    'a.meta': 'harness=opencode\nkind=ship\n',
    'a.status': 'working [at=1]: coding',
    'b.meta': 'harness=opencode\nkind=ship\n',
    'b.status': 'paused [at=1]: no-mistakes run in progress',
    'sm.meta': 'harness=opencode\nkind=secondmate\nhome=/mate\n',
    'sm.busy-gen': 'g1',
    'sm.busy-state': 'v1 gen=g1 seq=1 state=idle source=opencode-hook event=stop ts=1',
  }
  const mate: Record<string, string> = {
    'w.meta': 'harness=opencode\nkind=ship\n',
    'w.status': 'paused [at=1]: waiting for CI checks on the PR',
  }
  const listing = (files: Record<string, string>) =>
    Object.keys(files)
      .filter(name => name.endsWith('.meta'))
      .map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false }))
  on('fs.list', (_$: any, e: any) => ({ value: listing(e.path === '/mate/state' ? mate : main) }) as never)
  on('fs.read', (_$: any, e: any) => {
    const files = e.path.startsWith('/mate/state/') ? mate : main
    const text = files[e.path.slice(e.path.lastIndexOf('/') + 1)]

    return text === undefined ? { deny: 'ENOENT' } : ({ value: text } as never)
  })

  await $.session.start(start)
  await clock.advance(30_000)
  const ui = await footer($)
  const texts = (await ui.findAll({ type: 'Text' })).map((node: any) => node.text)
  const band = texts.join('')
  const opc = await ui.find({ type: 'Text', text: /^● ◐ ⏸︎ opc/ })

  expect(opc).toBeDefined()
  expect(opc?.props?.color).toBe('ide')
  expect(opc?.text).not.toMatch(/%|█|↻/)
  expect(band.indexOf('opc')).toBeGreaterThan(band.indexOf('agy'))
  expect(band.indexOf('opc')).toBeLessThan(band.indexOf('ask'))
  await ui.unmount()
})

test('opencode is the dimmed label when no opencode worker is live', async ($, on) => {
  insideFirstmate($, on)
  fleet({
    'a.meta': 'harness=claude\nkind=ship\n',
    'a.status': 'working [at=1]: coding',
  })(on)

  await $.session.start(start)
  const ui = await footer($)
  const opc = await ui.find({ type: 'Text', text: /^opc / })

  expect(opc).toBeDefined()
  expect(opc?.props?.dimColor).toBe(true)
  expect(opc?.props?.color).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /●.*opc|◐.*opc|⏸︎.*opc/ })).toBeUndefined()
  await ui.unmount()
})

test('opencode stays in place when quota-axi fails', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'boom' } }) as never)
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  fleet({})(on)

  await $.session.start(start)
  await clock.advance(30_000)
  const ui = await footer($)

  expect(await ui.find({ type: 'Text', text: /10%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^opc / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /cod/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /grk/ })).toBeUndefined()
  await ui.unmount()
})

test('a narrow viewport drops opencode before ask and before providers with limits, and Claude stays', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, { HOME: '/home/user' })
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('session.root', () => ({ value: FIRSTMATE_ROOT }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  const gateway = mockGateway(9, [
    {
      status: 'online',
      lease: null,
      model_limits: { 'gemma-4-26B-A4B-it': {} },
      in_flight_by_model: { 'gemma-4-26B-A4B-it': 1 },
    },
  ])
  on('http.fetch', (_$, e) => gateway(e.url))
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  fleet({})(on)

  await $.session.start(start)
  await clock.advance(30_000)
  const wide = await footerAt($, 400)
  const wideText = (await wide.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  await wide.unmount()
  const tight = await footerAt($, 65)
  const tightText = (await tight.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  await tight.unmount()
  const tiny = await footerAt($, 30)
  const tinyText = (await tiny.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  await tiny.unmount()

  expect(wideText.indexOf('opc')).toBeGreaterThan(wideText.indexOf('agy'))
  expect(wideText.indexOf('opc')).toBeLessThan(wideText.indexOf('ask'))
  expect(tightText).not.toContain('opc')
  expect(tightText).not.toContain('oc ')
  expect(tightText).toContain('ak ')
  expect(tightText).toContain('ag ')
  expect(tightText).toContain('cl ')
  expect(tinyText).toContain('cl ')
  expect(tinyText).not.toContain('opc')
  expect(tinyText).not.toContain('oc ')
  expect(tinyText).not.toContain('ak ')
})

test('FM_HOME and ORCHESTRATOR_BASE_URL override the default firstmate path and gateway URL', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, {
    HOME: '/home/user',
    FM_HOME: '/custom/fm',
    ORCHESTRATOR_BASE_URL: 'http://127.0.0.1:9090/v1',
  })
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('process.run', () => ({ value: { exitCode: 0, stdout: quotaJson, stderr: '' } }) as never)
  on('fs.list', (_$, e) =>
    ({
      value:
        e.path === '/custom/fm/state'
          ? [{ name: 'w1.meta', kind: 'file', size: 1, mtimeMs: 0, isLink: false }]
          : [],
    }) as never,
  )
  on('fs.read', (_$, e) =>
    e.path === '/custom/fm/state/w1.meta'
      ? ({ value: 'harness=codex\nkind=ship\n' } as never)
      : ({ deny: 'ENOENT' } as never),
  )
  on('http.fetch', (_$, e) => {
    if (e.url === 'http://127.0.0.1:9090/v1/capacity?model=gemma-4-26B-A4B-it') {
      return {
        value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ total_max_concurrent_requests: 6 }) },
      } as never
    }
    if (e.url === 'http://127.0.0.1:9090/v1/nodes') {
      return {
        value: {
          status: 200,
          ok: true,
          headers: {},
          text: askNodesJson([
            {
              status: 'online',
              lease: null,
              model_limits: { 'gemma-4-26B-A4B-it': {} },
              in_flight_by_model: { 'gemma-4-26B-A4B-it': 2 },
            },
          ]),
        },
      } as never
    }

    return { value: { status: 404, ok: false, headers: {}, text: '' } } as never
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)

  const ui = await footer($)
  const texts = (await ui.findAll({ type: 'Text' })).map((node: any) => node.text).join('')

  expect(await ui.find({ type: 'Text', text: /^● cod/ })).toBeDefined()
  expect(texts).toContain('ask 2/6')
  await ui.unmount()
})

const KEY_FILE = '/home/user/.config/llm-home-lab/llm-ask.key'

// Runs one session against the gateway and returns what it was sent, with the band's text.
const askSession = async (
  $: any,
  on: any,
  { env, readKeyFile }: { env: Record<string, string>; readKeyFile: () => unknown },
) => {
  const requests: Array<{ url: string; authorization?: string }> = []
  const gateway = mockGateway(9, [
    { status: 'online', lease: null, model_limits: { 'gemma-4-26B-A4B-it': {} }, in_flight_by_model: { 'gemma-4-26B-A4B-it': 3 } },
  ])
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  mock.env(on, env)
  on('fs.read', (_$: any, e: any) => (e.path === KEY_FILE ? readKeyFile() : { deny: 'ENOENT' }) as never)
  on('session.usage', () => ({ value: usageAt(10) }) as never)
  on('http.fetch', (_$: any, e: any) => {
    if (e.url.startsWith('http://127.0.0.1:8080/')) {
      requests.push({ url: e.url, authorization: e.init?.headers?.Authorization })
    }

    return gateway(e.url)
  })
  on('ui.render', empty)
  on('session.start', () => ({ cwd: '/tmp' }) as never)
  await $.session.start(start)
  await clock.advance(30_000)
  const ui = await footer($)
  const band = (await ui.findAll({ type: 'Text' })).map((node: any) => node.text).join('')
  await ui.unmount()

  return { requests, band }
}

// Intent for the four tests below: the approved request that the ask cell finds its key as llm-ask does
// (ORCHESTRATOR_API_KEY, then the key file, then no key) so a gateway with keys on never answers 401.
test('the ask cell sends the key from the llm-ask key file on both requests, at start and on refresh', async ($, on) => {
  const { requests, band } = await askSession($, on, {
    env: { HOME: '/home/user' },
    readKeyFile: () => ({ value: 'file-key\n' }),
  })

  const capacity = 'http://127.0.0.1:8080/v1/capacity?model=gemma-4-26B-A4B-it'
  const nodes = 'http://127.0.0.1:8080/v1/nodes'
  expect(requests).toEqual([
    { url: capacity, authorization: 'Bearer file-key' },
    { url: nodes, authorization: 'Bearer file-key' },
    { url: capacity, authorization: 'Bearer file-key' },
    { url: nodes, authorization: 'Bearer file-key' },
  ])
  expect(band).toContain('ask 3/9')
  expect(band).not.toContain('file-key')
})

test('ORCHESTRATOR_API_KEY wins over the llm-ask key file', async ($, on) => {
  const { requests } = await askSession($, on, {
    env: { HOME: '/home/user', ORCHESTRATOR_API_KEY: ' env-key ' },
    readKeyFile: () => ({ value: 'file-key\n' }),
  })

  expect(requests.map(request => request.authorization)).toEqual(Array(4).fill('Bearer env-key'))
})

test('without a key anywhere the ask cell still asks, with no Authorization header', async ($, on) => {
  const { requests, band } = await askSession($, on, {
    env: { HOME: '/home/user', ORCHESTRATOR_API_KEY: '' },
    readKeyFile: () => ({ deny: 'ENOENT' }),
  })

  expect(requests.map(request => request.authorization)).toEqual(Array(4).fill(undefined))
  expect(band).toContain('ask 3/9')
})

test('a key file that cannot be read or sent makes no request and leaves the cell at ask -', async ($, on) => {
  const answers = [{ deny: 'EACCES' }, { value: 'broken\nfile-key\n' }]
  const { requests, band } = await askSession($, on, {
    env: { HOME: '/home/user' },
    readKeyFile: () => answers.shift(),
  })

  expect(answers).toEqual([])
  expect(requests).toEqual([])
  expect(band).toContain('ask -')
  expect(band).not.toContain('file-key')
})
