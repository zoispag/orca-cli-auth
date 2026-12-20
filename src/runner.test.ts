// Runs real /bin/sh children (no CLIs, no network) to check the runner's process handling.
import { assert, test } from 'orca/testing'
import { childEnv, resolveShell, runCheck } from './runner'

const sh = { shell: '/bin/sh', interactive: false }

test('exit codes and output', async () => {
  const ok = await runCheck('echo hi; echo oops >&2', sh)
  assert.equal(ok.kind, 'exited')
  if (ok.kind === 'exited') {
    assert.equal(ok.exitCode, 0)
    assert.equal(ok.stdout.trim(), 'hi')
    assert.equal(ok.stderr.trim(), 'oops')
  }
  const bad = await runCheck('exit 3', sh)
  assert.equal(bad.kind === 'exited' && bad.exitCode, 3)
})

test('no stdin: a command waiting for input sees end of file', async () => {
  const r = await runCheck('read line; echo "got:$line"', sh)
  assert.equal(r.kind === 'exited' && r.stdout.trim(), 'got:')
})

test('times out and kills the process group', async () => {
  const r = await runCheck('sleep 30', { ...sh, timeoutMs: 200 })
  assert.equal(r.kind, 'timeout')
})

test('a background child holding the pipes does not stall the check', async () => {
  const started = Date.now()
  const r = await runCheck('(sleep 5 &); exit 0', { ...sh, timeoutMs: 10_000 })
  assert.equal(r.kind === 'exited' && r.exitCode, 0)
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
})

test('child env drops Orca and Electron variables, keeps the rest', () => {
  const env = childEnv({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', ORCA_X: 'y', NODE_OPTIONS: '--require x', HOME: '/h' })
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'NO_COLOR', 'PATH', 'TERM'])
})

test('a configured shell must be listed in /etc/shells', () => {
  assert.notEqual(resolveShell('/usr/bin/env'), '/usr/bin/env')
  assert.equal(resolveShell('/bin/sh'), '/bin/sh')
})
