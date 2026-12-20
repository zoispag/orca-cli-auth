// The plugin's worker: wires the controller to Orca and Node. Orca keeps it running while the
// plugin is enabled because the plugin has a status bar item, so polling lives here.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Controller } from './controller'
import { ValidationError } from './model'
import { resolveShell, runCheck, CHECK_TIMEOUT_MS } from './runner'
import type { Summary } from './status'
import './protocol'

const PANEL_ID = 'status'
const PLUGIN_NAME = 'CLI Auth Status'

const ICONS = { success: 'check', danger: 'error', warning: 'warning', neutral: 'plug', accent: 'plug' } as const

let controller: Controller | null = null

/** Orca's own CLI inside the app bundle (never whatever `orca` is on PATH: on Linux that is
 *  usually the GNOME screen reader). */
function trustedFile(path: string): boolean {
  try {
    const st = statSync(path)
    const uid = process.getuid?.() ?? -1
    // A regular file, owned by root or by this user, that nobody else can write.
    return st.isFile() && (st.uid === 0 || st.uid === uid) && (st.mode & 0o022) === 0
  } catch {
    return false
  }
}

function orcaCli(): string | null {
  // Only look inside the app: a few levels up from the worker's executable, which may be
  // Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS on macOS.
  let dir = dirname(process.execPath)
  for (let level = 0; level < 6; level++) {
    for (const candidate of [join(dir, 'Resources', 'bin', 'orca'), join(dir, 'resources', 'bin', 'orca-ide'), join(dir, 'resources', 'bin', 'orca')]) {
      if (trustedFile(candidate)) return candidate
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function execJson(file: string, args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = { HOME: process.env.HOME ?? '', PATH: '/usr/bin:/bin' }
    // Talk to the same Orca instance (profile) the plugin runs in.
    if (process.env.ORCA_USER_DATA_PATH) env.ORCA_USER_DATA_PATH = process.env.ORCA_USER_DATA_PATH
    execFile(file, args, { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, env }, (error, stdout) => {
      if (error) return reject(error)
      try {
        resolve(JSON.parse(stdout))
      } catch (e) {
        reject(e)
      }
    })
  })
}

let pluginKey: string | null = null

/** Shows this plugin's panel. Plugins have no API for that, so this asks Orca's CLI, and falls
 *  back to toggling the right sidebar. */
async function openPanel(orca: OrcaWorkerApi): Promise<void> {
  const cli = orcaCli()
  if (cli) {
    try {
      if (!pluginKey) {
        const list = (await execJson(cli, ['plugin', 'list', '--json'])) as { result?: { plugins?: { pluginKey?: string; name?: string; status?: string }[] } }
        const mine = (list.result?.plugins ?? []).filter((p) => p.name === PLUGIN_NAME && (p.status === 'running' || p.status === 'idle'))
        pluginKey = mine.length === 1 && typeof mine[0].pluginKey === 'string' ? mine[0].pluginKey : null
      }
      if (pluginKey) {
        await execJson(cli, ['plugin', 'open', pluginKey, '--panel', PANEL_ID, '--json'])
        return
      }
    } catch (error) {
      pluginKey = null
      orca.log(`Could not open the panel through the Orca CLI: ${error instanceof Error ? error.message.split('\n')[0] : 'error'}`)
    }
  }
  if (orca.host.has('commands.run')) await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const host = orca.host
  controller = new Controller(
    {
      storageGet: (key) => orca.storage.get(key),
      storageSet: (key, value) => orca.storage.set(key, value as never),
      readSettings: () => orca.settings.get(),
      run: (command, opts) => runCheck(command, opts),
      resolveShell,
      focusedWorkspaceId: async () => (await host.call('workspace.readContext'))?.workspaceId ?? null,
      listWorkspaces: async () => (await host.call('workspace.list')).workspaces.map((w) => ({ id: w.id, hostId: w.hostId })),
      createTerminal: async (workspaceId, title, command) => (await host.call('terminal.create', { workspaceId, title, command })).terminalId,
      focusTerminal: async (terminalId) => {
        if (host.has('terminal.focus')) await host.call('terminal.focus', { terminalId })
      },
      notify: async (title, body) => {
        await host.call('notifications.show', { title, body })
      },
      updateStatusBar: async (summary: Summary) => {
        await host.call('statusBar.update', { id: 'summary', text: summary.text, tone: summary.tone, tooltip: summary.tooltip, icon: ICONS[summary.tone] })
      },
      post: (snapshot) => orca.panels.post('auth.changed', snapshot),
      newId: () => randomUUID(),
      now: () => Date.now(),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      log: (message) => orca.log(message)
    },
    CHECK_TIMEOUT_MS / 1000
  )
  const c = controller

  orca.settings.onDidChange(() => void c.reloadSettings())

  orca.panels.handle('auth.snapshot', () => c.snapshot())
  orca.panels.handle('auth.refresh', ({ id }) => ({ queued: c.refresh(typeof id === 'string' ? id : undefined) }))
  orca.panels.handle('auth.login', ({ id }) => c.login(String(id)))
  orca.panels.handle('auth.save', async ({ draft }) => {
    try {
      return { id: await c.save(draft) }
    } catch (error) {
      if (error instanceof ValidationError) throw Object.assign(new Error(error.message), { code: 'invalid_params' })
      throw error
    }
  })
  orca.panels.handle('auth.delete', async ({ id }) => ({ deleted: await c.remove(String(id)) }))
  orca.panels.handle('auth.move', async ({ id, by }) => ({ moved: await c.move(String(id), by === -1 ? -1 : 1) }))

  orca.commands.register('cli-auth-status.open', () => openPanel(orca))
  orca.commands.register('cli-auth-status.refresh', () => {
    c.refresh()
    return 'Checking all CLIs.'
  })

  if (!orcaCli()) orca.log('Orca CLI not found next to the app: the status bar will toggle the right sidebar instead of opening the panel.')
  await c.start()
}

export function deactivate(): void {
  controller?.stop()
  controller = null
}
