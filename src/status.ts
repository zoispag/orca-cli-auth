// What the plugin knows about each entry's session, and how a round of checks changes it.
// Pure: no Node or Orca imports, so it is tested directly.

export type CheckState = 'unknown' | 'ok' | 'logged-out' | 'error' | 'offline'

/** What one run of a status command came to. */
export type CheckOutcome =
  | { kind: 'ok'; detail: string | null }
  | { kind: 'failed'; exitCode: number; message: string | null }
  | { kind: 'error'; message: string }

export type EntryStatus = {
  state: CheckState
  checkedAt: number | null
  detail: string | null
  message: string | null
  /** Background polls in a row that ended `failed`. */
  failStreak: number
  /** Logged in at some point since the last notification, so an expiry is news. */
  armed: boolean
}

export type CheckReason = 'poll' | 'manual' | 'login' | 'save'

export const LOGGED_OUT_INTERVAL_MS = 30 * 60_000
export const NOTIFY_AFTER_FAILURES = 2

export function freshStatus(): EntryStatus {
  return { state: 'unknown', checkedAt: null, detail: null, message: null, failStreak: 0, armed: false }
}

export type RoundResult = { id: string; outcome: CheckOutcome }

/**
 * Applies one round of results. A round of two or more checks in which nothing succeeded is
 * taken as "offline": no entry is marked logged out and nobody is notified, because a dropped
 * network or VPN makes every CLI fail at once. Notifications only come from background polls.
 */
export function applyRound(
  statuses: ReadonlyMap<string, EntryStatus>,
  results: readonly RoundResult[],
  reason: CheckReason,
  now: number
): { statuses: Map<string, EntryStatus>; expired: string[] } {
  const next = new Map(statuses)
  const expired: string[] = []
  const offline =
    (reason === 'poll' || reason === 'manual') && results.length >= 2 && results.every((r) => r.outcome.kind !== 'ok')

  for (const { id, outcome } of results) {
    const prev = next.get(id) ?? freshStatus()
    const s: EntryStatus = { ...prev, checkedAt: now }
    if (outcome.kind === 'ok') {
      s.state = 'ok'
      s.detail = outcome.detail
      s.message = null
      s.failStreak = 0
      s.armed = true
    } else if (offline) {
      s.state = 'offline'
      s.message = 'Every check failed at once, so this looks like a network problem.'
    } else if (outcome.kind === 'error') {
      s.state = 'error'
      s.detail = null
      s.message = outcome.message
    } else {
      s.state = 'logged-out'
      s.detail = null
      s.message = outcome.message
      if (reason === 'poll') {
        s.failStreak = prev.failStreak + 1
        if (s.armed && s.failStreak >= NOTIFY_AFTER_FAILURES) {
          expired.push(id)
          s.armed = false
        }
      }
    }
    next.set(id, s)
  }
  return { statuses: next, expired }
}

/** Whether a background poll should check this entry now. Once background polls have confirmed
 *  a logout, it is checked at most every 30 minutes, so a check that opens a browser doesn't. */
export function isDue(status: EntryStatus | undefined, now: number, intervalMs: number): boolean {
  if (!status || status.checkedAt === null) return true
  const confirmedOut = status.state === 'logged-out' && status.failStreak >= NOTIFY_AFTER_FAILURES
  const wait = confirmedOut ? Math.max(intervalMs, LOGGED_OUT_INTERVAL_MS) : intervalMs
  return now - status.checkedAt >= wait
}

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
export type Summary = { text: string; tone: Tone; tooltip: string }

export function summarize(entries: readonly { name: string; state: CheckState }[]): Summary {
  if (entries.length === 0) return { text: 'CLI auth', tone: 'neutral', tooltip: 'No CLIs configured yet. Click to add one.' }
  const ok = entries.filter((e) => e.state === 'ok').length
  const out = entries.filter((e) => e.state === 'logged-out')
  const other = entries.filter((e) => e.state !== 'ok' && e.state !== 'logged-out')
  const text = `${ok}/${entries.length}`
  if (out.length) {
    return { text, tone: 'danger', tooltip: `Logged out: ${out.map((e) => e.name).join(', ')}` }
  }
  if (other.length) {
    const offline = other.every((e) => e.state === 'offline')
    return {
      text,
      tone: 'warning',
      tooltip: offline ? 'Offline: checks could not reach anything.' : `Unknown or failing: ${other.map((e) => e.name).join(', ')}`
    }
  }
  return { text, tone: 'success', tooltip: 'All CLIs logged in.' }
}
