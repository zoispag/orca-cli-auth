// The worker's logic, with every outside effect passed in, so tests drive it with fakes.
// src/worker.ts wires it to Orca and Node.

import { entryFromDraft, loadConfig, SCHEMA_VERSION, STORAGE_KEY, ValidationError, type Entry, type EntryDraft, type StoredConfig } from './model'
import { detailFor, failureMessage } from './output'
import type { EntryView, LoginResult, Snapshot } from './protocol'
import type { RunResult } from './runner'
import { applyRound, freshStatus, isDue, summarize, type CheckOutcome, type CheckReason, type EntryStatus, type RoundResult, type Summary } from './status'

export const TICK_MS = 30_000
export const LOGIN_RECHECK_MS = 10_000
export const LOGIN_WATCH_MS = 5 * 60_000

export type Settings = { intervalMinutes: number; notifyOnExpiry: boolean; loadInteractiveConfig: boolean; shell: string }

export type Workspace = { id: string; hostId: string | null }

export type Deps = {
  storageGet(key: string): Promise<unknown>
  storageSet(key: string, value: unknown): Promise<void>
  readSettings(): Promise<Record<string, unknown>>
  run(command: string, opts: { shell: string; interactive: boolean; signal: AbortSignal }): Promise<RunResult>
  resolveShell(configured: string): string
  focusedWorkspaceId(): Promise<string | null>
  listWorkspaces(): Promise<Workspace[]>
  createTerminal(workspaceId: string, title: string, command: string): Promise<string>
  focusTerminal(terminalId: string): Promise<void>
  notify(title: string, body: string): Promise<void>
  updateStatusBar(summary: Summary): Promise<void>
  post(snapshot: Snapshot): void
  newId(): string
  now(): number
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  log(message: string): void
}

function readSettings(raw: Record<string, unknown>): Settings {
  const minutes = typeof raw.intervalMinutes === 'number' && Number.isFinite(raw.intervalMinutes) ? Math.round(raw.intervalMinutes) : 5
  return {
    intervalMinutes: Math.min(60, Math.max(1, minutes)),
    notifyOnExpiry: raw.notifyOnExpiry !== false,
    loadInteractiveConfig: raw.loadInteractiveConfig === true,
    shell: typeof raw.shell === 'string' ? raw.shell : ''
  }
}

function hostErrorCode(error: unknown): string | null {
  return error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : null
}

export function outcomeOf(entry: Entry, result: RunResult, timeoutSeconds: number): CheckOutcome {
  switch (result.kind) {
    case 'exited':
      if (result.exitCode === 0) return { kind: 'ok', detail: detailFor(entry.template, result.stdout) }
      if (result.exitCode === 127) return { kind: 'error', message: 'Command not found. Is the CLI installed and on your login shell\'s PATH?' }
      // Error text is only shown for templates, whose CLIs' messages are known. A custom
      // command could print anything, credentials included.
      return {
        kind: 'failed',
        exitCode: result.exitCode,
        message: (entry.template ? failureMessage(result.stderr) : null) ?? `Exited with code ${result.exitCode}.`
      }
    case 'timeout':
      return { kind: 'failed', exitCode: -1, message: `No answer within ${timeoutSeconds} s. It may be waiting for a login in the browser.` }
    case 'spawn-error':
      return { kind: 'error', message: `Could not start the shell: ${result.message}` }
  }
}

type Job = { ids: string[]; reason: CheckReason }

export class Controller {
  private config: StoredConfig = { schemaVersion: SCHEMA_VERSION, entries: [] }
  private readOnly = false
  private dropped = 0
  private settings: Settings = readSettings({})
  private statuses = new Map<string, EntryStatus>()
  private queue: Job[] = []
  private pending = new Set<string>()
  private checking: string | null = null
  private draining = false
  private ticker: unknown = null
  private loginWatches = new Map<string, { handle: unknown; until: number }>()
  private abort = new AbortController()
  private stopped = false
  /** Resolves when the queue is empty; for tests and orderly shutdown. */
  private idleWaiters: (() => void)[] = []

  constructor(private readonly deps: Deps, private readonly timeoutSeconds = 20) {}

  async start(): Promise<void> {
    await this.reloadSettings()
    const loaded = loadConfig(await this.deps.storageGet(STORAGE_KEY))
    this.config = loaded.config
    this.readOnly = loaded.readOnly
    this.dropped = loaded.dropped
    if (loaded.dropped) this.deps.log(`Left out ${loaded.dropped} stored entr${loaded.dropped === 1 ? 'y' : 'ies'} that did not pass validation.`)
    this.publish()
    this.ticker = this.deps.setInterval(() => this.tick(), TICK_MS)
    this.tick()
  }

  stop(): void {
    this.stopped = true
    this.abort.abort()
    if (this.ticker !== null) this.deps.clearInterval(this.ticker)
    for (const watch of this.loginWatches.values()) this.deps.clearInterval(watch.handle)
    this.loginWatches.clear()
    this.queue = []
    this.pending.clear()
  }

  async reloadSettings(): Promise<void> {
    try {
      this.settings = readSettings(await this.deps.readSettings())
    } catch (error) {
      this.deps.log(`Could not read settings: ${hostErrorCode(error) ?? 'error'}`)
    }
  }

  // ---- what the panel asks for -------------------------------------------------------------

  snapshot(): Snapshot {
    const entries: EntryView[] = this.config.entries.map((e) => {
      const s = this.statuses.get(e.id) ?? freshStatus()
      return {
        id: e.id,
        name: e.name,
        template: e.template,
        params: e.params,
        statusCommand: e.statusCommand,
        loginCommand: e.loginCommand,
        enabled: e.enabled,
        state: e.enabled ? s.state : 'unknown',
        checking: this.checking === e.id,
        checkedAt: s.checkedAt,
        detail: s.detail,
        message: s.message
      }
    })
    return { entries, readOnly: this.readOnly, dropped: this.dropped }
  }

  refresh(id?: string): boolean {
    const ids = id ? this.config.entries.filter((e) => e.id === id && e.enabled).map((e) => e.id) : this.enabledIds()
    return this.enqueue(ids, 'manual')
  }

  async save(draft: EntryDraft): Promise<string> {
    this.assertWritable()
    const existing = draft.id ? this.config.entries.find((e) => e.id === draft.id) : undefined
    if (draft.id && !existing) throw Object.assign(new Error('That entry no longer exists.'), { code: 'conflict' })
    if (!existing && this.config.entries.length >= 40) throw new ValidationError({ name: 'You can have at most 40 entries.' })
    const id = existing?.id ?? this.deps.newId()
    const entry = entryFromDraft(draft, id)
    const entries = existing ? this.config.entries.map((e) => (e.id === id ? entry : e)) : [...this.config.entries, entry]
    await this.persist(entries)
    const changedCommand = !existing || existing.statusCommand !== entry.statusCommand
    if (changedCommand) this.statuses.delete(id)
    if (!entry.enabled) this.cancelLoginWatch(id)
    this.publish()
    if (entry.enabled && (changedCommand || !existing?.enabled)) this.enqueue([id], 'save')
    return id
  }

  async remove(id: string): Promise<boolean> {
    this.assertWritable()
    if (!this.config.entries.some((e) => e.id === id)) return false
    await this.persist(this.config.entries.filter((e) => e.id !== id))
    this.statuses.delete(id)
    this.cancelLoginWatch(id)
    this.publish()
    return true
  }

  async move(id: string, by: -1 | 1): Promise<boolean> {
    this.assertWritable()
    const from = this.config.entries.findIndex((e) => e.id === id)
    const to = from + by
    if (from < 0 || to < 0 || to >= this.config.entries.length) return false
    const entries = [...this.config.entries]
    ;[entries[from], entries[to]] = [entries[to], entries[from]]
    await this.persist(entries)
    this.publish()
    return true
  }

  /** Opens a terminal in a workspace on this machine and runs the entry's login command there.
   *  Only ids are accepted from the panel: the command always comes from the stored entry. */
  async login(id: string): Promise<LoginResult> {
    const entry = this.config.entries.find((e) => e.id === id)
    if (!entry) return { started: false, message: 'That entry no longer exists.' }
    const workspaceId = await this.localWorkspace()
    if (!workspaceId) {
      const message = 'Open a workspace on this machine first: the login runs in one of its terminals.'
      await this.deps.notify('Can\'t start the login', message).catch(() => undefined)
      return { started: false, message }
    }
    const terminalId = await this.deps.createTerminal(workspaceId, `Login: ${entry.name}`, entry.loginCommand)
    await this.deps.focusTerminal(terminalId).catch((error) => this.deps.log(`Could not focus the login terminal: ${hostErrorCode(error) ?? 'error'}`))
    if (entry.enabled) this.watchLogin(id)
    return { started: true }
  }

  // ---- internals -----------------------------------------------------------------------------

  private assertWritable(): void {
    if (this.readOnly) {
      throw Object.assign(new Error('These settings were saved by a newer version of CLI Auth Status. Update the plugin to change them.'), { code: 'conflict' })
    }
  }

  private async persist(entries: Entry[]): Promise<void> {
    const config: StoredConfig = { schemaVersion: SCHEMA_VERSION, entries }
    await this.deps.storageSet(STORAGE_KEY, config)
    this.config = config
  }

  private enabledIds(): string[] {
    return this.config.entries.filter((e) => e.enabled).map((e) => e.id)
  }

  private async localWorkspace(): Promise<string | null> {
    const [focused, all] = await Promise.all([this.deps.focusedWorkspaceId().catch(() => null), this.deps.listWorkspaces().catch(() => [])])
    const isLocal = (w: Workspace) => w.hostId === 'local' || w.hostId === null
    if (focused) {
      const match = all.find((w) => w.id === focused)
      if (match && isLocal(match)) return focused
    }
    return all.find(isLocal)?.id ?? null
  }

  private watchLogin(id: string): void {
    this.cancelLoginWatch(id)
    const until = this.deps.now() + LOGIN_WATCH_MS
    const handle = this.deps.setInterval(() => {
      const status = this.statuses.get(id)
      if (this.deps.now() > until || status?.state === 'ok') {
        this.cancelLoginWatch(id)
        return
      }
      this.enqueue([id], 'login')
    }, LOGIN_RECHECK_MS)
    this.loginWatches.set(id, { handle, until })
  }

  private cancelLoginWatch(id: string): void {
    const watch = this.loginWatches.get(id)
    if (watch) this.deps.clearInterval(watch.handle)
    this.loginWatches.delete(id)
  }

  private tick(): void {
    if (this.stopped || this.draining) return
    const now = this.deps.now()
    const intervalMs = this.settings.intervalMinutes * 60_000
    const due = this.config.entries.filter((e) => e.enabled && isDue(this.statuses.get(e.id), now, intervalMs)).map((e) => e.id)
    this.enqueue(due, 'poll')
  }

  private enqueue(ids: string[], reason: CheckReason): boolean {
    if (this.stopped) return false
    const fresh = ids.filter((id) => !this.pending.has(id))
    if (!fresh.length) return false
    fresh.forEach((id) => this.pending.add(id))
    this.queue.push({ ids: fresh, reason })
    void this.drain()
    return true
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.queue.length && !this.stopped) {
        const job = this.queue.shift()!
        await this.runJob(job)
      }
    } finally {
      this.draining = false
      this.checking = null
      const waiters = this.idleWaiters.splice(0)
      waiters.forEach((w) => w())
    }
  }

  /** Resolves once every queued check has finished. */
  whenIdle(): Promise<void> {
    if (!this.draining && !this.queue.length) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private async runJob(job: Job): Promise<void> {
    const results: RoundResult[] = []
    const shell = this.deps.resolveShell(this.settings.shell)
    for (const id of job.ids) {
      this.pending.delete(id)
      const entry = this.config.entries.find((e) => e.id === id)
      if (!entry || !entry.enabled) continue
      this.checking = id
      this.publish()
      let outcome: CheckOutcome
      try {
        const result = await this.deps.run(entry.statusCommand, { shell, interactive: this.settings.loadInteractiveConfig, signal: this.abort.signal })
        outcome = outcomeOf(entry, result, this.timeoutSeconds)
      } catch (error) {
        outcome = { kind: 'error', message: error instanceof Error ? error.message : 'The check failed.' }
      }
      if (this.stopped) return
      // The entry may have changed while its check ran; only keep results for the same command.
      const current = this.config.entries.find((e) => e.id === id)
      if (current && current.statusCommand === entry.statusCommand) results.push({ id, outcome })
    }
    this.checking = null
    const { statuses, expired } = applyRound(this.statuses, results, job.reason, this.deps.now())
    this.statuses = statuses
    for (const id of results.filter((r) => r.outcome.kind === 'ok').map((r) => r.id)) this.cancelLoginWatch(id)
    this.publish()
    if (this.settings.notifyOnExpiry) {
      for (const id of expired) {
        const entry = this.config.entries.find((e) => e.id === id)
        if (entry) await this.deps.notify(`${entry.name} is logged out`, 'Open CLI Auth in the right sidebar to log in again.').catch(() => undefined)
      }
    }
  }

  private publish(): void {
    const snapshot = this.snapshot()
    this.deps.post(snapshot)
    const enabled = snapshot.entries.filter((e) => e.enabled)
    void this.deps.updateStatusBar(summarize(enabled)).catch((error) => this.deps.log(`Status bar update failed: ${hostErrorCode(error) ?? 'error'}`))
  }
}
