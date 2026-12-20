import { assert, test } from 'orca/testing'
import { Controller, LOGIN_RECHECK_MS, TICK_MS, type Deps, type Workspace } from './controller'
import { STORAGE_KEY } from './model'
import type { Snapshot } from './protocol'
import type { RunResult } from './runner'
import type { Summary } from './status'

type Fake = {
  deps: Deps
  storage: Map<string, unknown>
  ran: string[]
  terminals: { workspaceId: string; title: string; command: string }[]
  notifications: string[]
  snapshots: Snapshot[]
  bars: Summary[]
  timers: Map<number, { fn: () => void; ms: number }>
  results: Map<string, RunResult>
  clock: { now: number }
  workspaces: Workspace[]
  focused: string | null
  fireTimers(ms: number): void
}

function fake(initial?: unknown): Fake {
  const f: Fake = {
    storage: new Map(initial ? [[STORAGE_KEY, initial]] : []),
    ran: [],
    terminals: [],
    notifications: [],
    snapshots: [],
    bars: [],
    timers: new Map(),
    results: new Map(),
    clock: { now: 1_000_000 },
    workspaces: [{ id: 'ws-local', hostId: 'local' }],
    focused: 'ws-local',
    fireTimers(ms: number) {
      for (const t of [...f.timers.values()]) if (t.ms === ms) t.fn()
    },
    deps: undefined as unknown as Deps
  }
  let nextId = 0
  let nextTimer = 0
  f.deps = {
    storageGet: async (key) => f.storage.get(key) ?? null,
    storageSet: async (key, value) => void f.storage.set(key, JSON.parse(JSON.stringify(value))),
    readSettings: async () => ({ intervalMinutes: 5, notifyOnExpiry: true, loadInteractiveConfig: false, shell: '' }),
    run: async (command) => {
      f.ran.push(command)
      return f.results.get(command) ?? { kind: 'exited', exitCode: 0, stdout: '', stderr: '', ms: 1 }
    },
    resolveShell: () => '/bin/sh',
    focusedWorkspaceId: async () => f.focused,
    listWorkspaces: async () => f.workspaces,
    createTerminal: async (workspaceId, title, command) => {
      f.terminals.push({ workspaceId, title, command })
      return 'term-1'
    },
    focusTerminal: async () => undefined,
    notify: async (title) => void f.notifications.push(title),
    updateStatusBar: async (s) => void f.bars.push(s),
    post: (s) => void f.snapshots.push(s),
    newId: () => `id-${++nextId}`,
    now: () => f.clock.now,
    setInterval: (fn, ms) => {
      const id = ++nextTimer
      f.timers.set(id, { fn, ms })
      return id
    },
    clearInterval: (h) => void f.timers.delete(h as number),
    log: () => undefined
  }
  return f
}

const fail: RunResult = { kind: 'exited', exitCode: 1, stdout: '', stderr: 'Error: session expired', ms: 1 }

test('adds an entry, checks it, and shows it in the status bar', async () => {
  const f = fake()
  const c = new Controller(f.deps)
  await c.start()
  const id = await c.save({ name: 'AWS dev', template: 'aws-sso', params: { profile: 'dev' } })
  await c.whenIdle()
  assert.deepEqual(f.ran, ["aws sts get-caller-identity --profile 'dev' --output json"])
  assert.equal(c.snapshot().entries[0].state, 'ok')
  assert.equal(f.bars.at(-1)!.text, '1/1')
  assert.equal(id, 'id-1')
  assert.equal((f.storage.get(STORAGE_KEY) as { entries: unknown[] }).entries.length, 1)
  c.stop()
})

test('notifies once after an expiry seen by two background polls', async () => {
  const f = fake()
  const c = new Controller(f.deps)
  await c.start()
  await c.save({ name: 'A', template: null, statusCommand: 'a-status', loginCommand: 'a-login' })
  await c.save({ name: 'B', template: null, statusCommand: 'b-status', loginCommand: 'b-login' })
  await c.whenIdle()
  f.results.set('a-status', fail)
  for (let i = 0; i < 3; i++) {
    f.clock.now += 5 * 60_000
    f.fireTimers(TICK_MS)
    await c.whenIdle()
  }
  assert.deepEqual(f.notifications, ['A is logged out'])
  const a = c.snapshot().entries[0]
  assert.equal(a.state, 'logged-out')
  assert.equal(a.message, 'Exited with code 1.', 'custom entries never show stderr')
  c.stop()
})

test('login runs the stored command in a local workspace and re-checks until logged in', async () => {
  const f = fake()
  f.workspaces = [{ id: 'ws-ssh', hostId: 'ssh:box' }, { id: 'ws-local', hostId: 'local' }]
  f.focused = 'ws-ssh'
  const c = new Controller(f.deps)
  await c.start()
  const id = await c.save({ name: 'A', template: null, statusCommand: 'a-status', loginCommand: 'a-login' })
  f.results.set('a-status', fail)
  await c.whenIdle()
  const result = await c.login(id)
  assert.deepEqual(result, { started: true })
  assert.deepEqual(f.terminals, [{ workspaceId: 'ws-local', title: 'Login: A', command: 'a-login' }])
  f.results.delete('a-status')
  f.fireTimers(LOGIN_RECHECK_MS)
  await c.whenIdle()
  assert.equal(c.snapshot().entries[0].state, 'ok')
  assert.equal([...f.timers.values()].filter((t) => t.ms === LOGIN_RECHECK_MS).length, 0, 'watch stops once logged in')
  c.stop()
})

test('login refuses when only remote workspaces are open', async () => {
  const f = fake()
  f.workspaces = [{ id: 'ws-ssh', hostId: 'ssh:box' }]
  f.focused = 'ws-ssh'
  const c = new Controller(f.deps)
  await c.start()
  const id = await c.save({ name: 'A', template: null, statusCommand: 'a', loginCommand: 'b' })
  const result = await c.login(id)
  assert.equal(result.started, false)
  assert.equal(f.terminals.length, 0)
  c.stop()
})

test('unknown ids do nothing', async () => {
  const f = fake()
  const c = new Controller(f.deps)
  await c.start()
  assert.equal((await c.login('nope')).started, false)
  assert.equal(await c.remove('nope'), false)
  await assert.rejects(() => c.save({ id: 'nope', name: 'x', template: null, statusCommand: 'a', loginCommand: 'b' }))
  c.stop()
})

test('stored data from a newer version is shown but never overwritten', async () => {
  const stored = { schemaVersion: 99, entries: [{ id: 'a', name: 'A', template: null, statusCommand: 'a', loginCommand: 'b', enabled: true }] }
  const f = fake(stored)
  const c = new Controller(f.deps)
  await c.start()
  assert.equal(c.snapshot().readOnly, true)
  assert.equal(c.snapshot().entries.length, 1)
  await assert.rejects(() => c.save({ name: 'x', template: null, statusCommand: 'a', loginCommand: 'b' }))
  await assert.rejects(() => c.remove('a'))
  assert.deepEqual(f.storage.get(STORAGE_KEY), stored)
  c.stop()
})

test('a timed-out check counts as logged out, a missing CLI as an error', async () => {
  const f = fake()
  const c = new Controller(f.deps)
  await c.start()
  f.results.set('slow', { kind: 'timeout', ms: 20_000 })
  f.results.set('missing', { kind: 'exited', exitCode: 127, stdout: '', stderr: 'zsh: command not found: nope', ms: 1 })
  await c.save({ name: 'Slow', template: null, statusCommand: 'slow', loginCommand: 'x' })
  await c.whenIdle()
  await c.save({ name: 'Missing', template: null, statusCommand: 'missing', loginCommand: 'x' })
  await c.whenIdle()
  const [slow, missing] = c.snapshot().entries
  assert.equal(slow.state, 'logged-out')
  assert.equal(missing.state, 'error')
  c.stop()
})
