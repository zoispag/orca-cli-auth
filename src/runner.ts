// Runs one status command in the person's shell. Node only (worker side).

import { spawn } from 'node:child_process'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { isAbsolute } from 'node:path'

export const CHECK_TIMEOUT_MS = 20_000
const KILL_GRACE_MS = 2_000
const EXIT_GRACE_MS = 500
const MAX_STDOUT = 64 * 1024
const MAX_STDERR = 16 * 1024

export type RunResult =
  | { kind: 'exited'; exitCode: number; stdout: string; stderr: string; ms: number }
  | { kind: 'timeout'; ms: number }
  | { kind: 'spawn-error'; message: string }

export type RunOptions = { shell: string; interactive: boolean; timeoutMs?: number; signal?: AbortSignal }

function isExecutableFile(path: string): boolean {
  try {
    if (!isAbsolute(path) || !statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Shells listed in /etc/shells; null if that file can't be read. */
function listedShells(): Set<string> | null {
  try {
    return new Set(
      readFileSync('/etc/shells', 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('/'))
    )
  } catch {
    return null
  }
}

/** The configured shell if it is listed in /etc/shells and executable, else the login shell
 *  from the user database (Orca does not pass $SHELL to plugin workers), else a system shell. */
export function resolveShell(configured: unknown): string {
  const wanted = typeof configured === 'string' ? configured.trim() : ''
  const listed = wanted ? listedShells() : null
  const candidates = [
    wanted && listed?.has(wanted) ? wanted : '',
    (() => {
      try {
        return userInfo().shell ?? ''
      } catch {
        return ''
      }
    })(),
    '/bin/zsh',
    '/bin/bash',
    '/bin/sh'
  ]
  return candidates.find((c) => c && isExecutableFile(c)) ?? '/bin/sh'
}

/** Orca's worker environment minus what would confuse a child process. Browser-related
 *  variables are left alone: CLIs may open a browser and that must keep working. */
export function childEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue
    if (key === 'ELECTRON_RUN_AS_NODE' || key === 'NODE_OPTIONS' || key.startsWith('ORCA_')) continue
    env[key] = value
  }
  env.NO_COLOR = '1'
  if (!env.TERM) env.TERM = 'dumb'
  return env
}

function appendCapped(current: string, chunk: string, max: number, keepTail: boolean): string {
  const next = current + chunk
  if (next.length <= max) return next
  return keepTail ? next.slice(next.length - max) : next.slice(0, max)
}

/** Runs `command` as `<shell> -lc command` (or `-ilc`), with no stdin, in its own process
 *  group so a timeout kills everything it started. */
export function runCheck(command: string, opts: RunOptions): Promise<RunResult> {
  const started = Date.now()
  const timeoutMs = opts.timeoutMs ?? CHECK_TIMEOUT_MS
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(opts.shell, [opts.interactive ? '-ilc' : '-lc', command], {
        cwd: homedir(),
        env: childEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
        windowsHide: true
      })
    } catch (error) {
      resolve({ kind: 'spawn-error', message: error instanceof Error ? error.message : String(error) })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => (stdout = appendCapped(stdout, d, MAX_STDOUT, false)))
    child.stderr?.on('data', (d: string) => (stderr = appendCapped(stderr, d, MAX_STDERR, true)))

    const killGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, signal)
      } catch {
        try {
          child.kill(signal)
        } catch {
          // already gone
        }
      }
    }
    const finish = (result: RunResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      // A grandchild that escaped the process group (setsid, a daemon it started) may still
      // hold the pipes open; stop reading so this check can't keep the queue waiting.
      child.stdout?.destroy()
      child.stderr?.destroy()
      resolve(result)
    }
    const stop = () => {
      if (settled) return
      timedOut = true
      killGroup('SIGTERM')
      const hard = setTimeout(() => {
        killGroup('SIGKILL')
        finish({ kind: 'timeout', ms: Date.now() - started })
      }, KILL_GRACE_MS)
      hard.unref?.()
    }
    const timer = setTimeout(stop, timeoutMs)
    const onAbort = () => stop()
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', (error) => finish({ kind: 'spawn-error', message: error.message }))
    // 'close' waits for the pipes as well as the process; 'exit' doesn't. Wait for whichever
    // comes first, giving buffered output a moment to arrive after 'exit'.
    const done = (code: number | null) => {
      const ms = Date.now() - started
      if (timedOut) finish({ kind: 'timeout', ms })
      else finish({ kind: 'exited', exitCode: code ?? 1, stdout, stderr, ms })
    }
    child.on('close', (code) => done(code))
    child.on('exit', (code) => {
      const grace = setTimeout(() => done(code), EXIT_GRACE_MS)
      grace.unref?.()
    })
  })
}
