export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Snapshot = { limits: Limit[]; at: number; source: 'api' | 'hdr' }
export type Extra = {
  provider: 'codex' | 'cursor' | 'agy'
  label: string
  percentUsed: number
  resetsAt?: string
}
export type ExtraSnapshot = { extras: Extra[]; at: number }
export type AskLoad = { busy: number; total: number }
export type AskSnapshot = { load: AskLoad | null; at: number }
export type Reading = {
  limits: Limit[]
  status: string
  extras: Extra[]
  /** Live crewmates and scouts in the firstmate home, counted per harness name. */
  active: Record<string, number>
  /** Workers parked on a running no-mistakes validation, counted per harness name. */
  validating: Record<string, number>
  /** Workers stopped for tests, CI, a script they started or the captain's decision, per harness name. */
  paused?: Record<string, number>
  /** Live busy and total concurrent request slots for llm-ask's helper model, or null when unreachable. */
  ask?: AskLoad | null
}

declare module 'claude-code' {
  interface PluginState {
    'usage-band': { reading: Reading | null }
  }
}
