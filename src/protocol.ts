// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { EntryDraft } from './model'
import type { CheckState } from './status'
import type { TemplateId } from './templates'

export type EntryView = {
  id: string
  name: string
  template: TemplateId | null
  params: Record<string, string>
  statusCommand: string
  loginCommand: string
  enabled: boolean
  state: CheckState
  checking: boolean
  checkedAt: number | null
  detail: string | null
  message: string | null
}

export type Snapshot = {
  entries: EntryView[]
  /** Entries were written by a newer version of the plugin: editing is disabled. */
  readOnly: boolean
  /** Stored entries that failed validation and were left out. */
  dropped: number
}

export type LoginResult = { started: boolean; message?: string }

declare module 'orca' {
  interface PluginRequests {
    'auth.snapshot': { output: Snapshot }
    'auth.refresh': { input: { id?: string }; output: { queued: boolean } }
    'auth.login': { input: { id: string }; output: LoginResult }
    'auth.save': { input: { draft: EntryDraft }; output: { id: string } }
    'auth.delete': { input: { id: string }; output: { deleted: boolean } }
    'auth.move': { input: { id: string; by: -1 | 1 }; output: { moved: boolean } }
  }
  interface PluginPanelEvents {
    'auth.changed': Snapshot
  }
}
