import { assert, test } from 'orca/testing'
import { applyRound, freshStatus, isDue, LOGGED_OUT_INTERVAL_MS, summarize, type EntryStatus } from './status'

const ok = { kind: 'ok' as const, detail: null }
const failed = { kind: 'failed' as const, exitCode: 1, message: 'expired' }

function run(statuses: Map<string, EntryStatus>, results: [string, typeof ok | typeof failed][], reason: 'poll' | 'manual' | 'login' = 'poll') {
  return applyRound(statuses, results.map(([id, outcome]) => ({ id, outcome })), reason, 1000)
}

test('notifies after two failed polls, only if it was logged in', () => {
  let s = run(new Map(), [['a', ok], ['b', ok]]).statuses
  let r = run(s, [['a', failed], ['b', ok]])
  assert.deepEqual(r.expired, [])
  assert.equal(r.statuses.get('a')!.state, 'logged-out')
  r = run(r.statuses, [['a', failed], ['b', ok]])
  assert.deepEqual(r.expired, ['a'])
  r = run(r.statuses, [['a', failed], ['b', ok]])
  assert.deepEqual(r.expired, [], 'only once')
})

test('never notifies for something that was never logged in', () => {
  let r = run(new Map(), [['a', failed], ['b', ok]])
  r = run(r.statuses, [['a', failed], ['b', ok]])
  r = run(r.statuses, [['a', failed], ['b', ok]])
  assert.deepEqual(r.expired, [])
})

test('everything failing at once is offline, not logged out', () => {
  let s = run(new Map(), [['a', ok], ['b', ok]]).statuses
  for (let i = 0; i < 3; i++) {
    const r = run(s, [['a', failed], ['b', failed]])
    assert.equal(r.statuses.get('a')!.state, 'offline')
    assert.deepEqual(r.expired, [])
    s = r.statuses
  }
})

test('manual and login checks never notify', () => {
  let s = run(new Map(), [['a', ok], ['b', ok]]).statuses
  s = run(s, [['a', failed]], 'manual').statuses
  const r = run(s, [['a', failed]], 'login')
  assert.deepEqual(r.expired, [])
  assert.equal(r.statuses.get('a')!.state, 'logged-out')
})

test('logged-out entries are polled less often', () => {
  const st: EntryStatus = { ...freshStatus(), state: 'logged-out', checkedAt: 0, failStreak: 2 }
  assert.equal(isDue({ ...st, failStreak: 1 }, 5 * 60_000, 5 * 60_000), true, 'not confirmed yet')
  assert.equal(isDue(st, 5 * 60_000, 5 * 60_000), false)
  assert.equal(isDue(st, LOGGED_OUT_INTERVAL_MS, 5 * 60_000), true)
  assert.equal(isDue({ ...st, state: 'ok' }, 5 * 60_000, 5 * 60_000), true)
  assert.equal(isDue(undefined, 0, 5 * 60_000), true)
})

test('summary tone', () => {
  assert.equal(summarize([]).tone, 'neutral')
  assert.equal(summarize([{ name: 'a', state: 'ok' }]).tone, 'success')
  assert.equal(summarize([{ name: 'a', state: 'ok' }, { name: 'b', state: 'logged-out' }]).tone, 'danger')
  assert.equal(summarize([{ name: 'a', state: 'ok' }, { name: 'b', state: 'logged-out' }]).text, '1/2')
  assert.equal(summarize([{ name: 'a', state: 'offline' }]).tone, 'warning')
})
