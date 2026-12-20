// The list of CLIs the person configured, as stored with `storage.set`, plus its validation and
// migrations. Pure: no Node or Orca imports.

import { checkParams, findTemplate, type TemplateId } from './templates'

export const SCHEMA_VERSION = 1
export const STORAGE_KEY = 'config'
export const MAX_ENTRIES = 40
export const MAX_NAME = 60
export const MAX_COMMAND = 2000

export type Entry = {
  id: string
  name: string
  /** Built-in template, or null for a custom entry. */
  template: TemplateId | null
  /** Template parameters (empty for custom entries). */
  params: Record<string, string>
  statusCommand: string
  loginCommand: string
  enabled: boolean
}

export type StoredConfig = { schemaVersion: number; entries: Entry[] }

/** What the panel sends to create or change an entry. */
export type EntryDraft = {
  id?: string
  name: string
  template: TemplateId | null
  params?: Record<string, string>
  statusCommand?: string
  loginCommand?: string
  enabled?: boolean
}

export type DraftErrors = Record<string, string>

export class ValidationError extends Error {
  readonly code = 'invalid_params'
  constructor(readonly errors: DraftErrors) {
    super(Object.values(errors).join(' '))
  }
}

/** Control characters other than tab never belong in a one-line command or name. */
const CONTROL_RE = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > max || CONTROL_RE.test(text)) return null
  return text
}

/** Turns a draft into an entry, or throws a ValidationError naming the bad fields. */
export function entryFromDraft(draft: EntryDraft, id: string): Entry {
  const errors: DraftErrors = {}
  const name = cleanText(draft.name, MAX_NAME)
  if (!name) errors.name = `Name is required (at most ${MAX_NAME} characters, one line).`

  if (draft.template !== null) {
    const template = findTemplate(draft.template)
    if (!template) throw new ValidationError({ template: 'Unknown template.' })
    const { params, errors: paramErrors } = checkParams(template, draft.params ?? {})
    Object.assign(errors, paramErrors)
    if (Object.keys(errors).length) throw new ValidationError(errors)
    const { statusCommand, loginCommand } = template.build(params)
    return { id, name: name!, template: template.id, params, statusCommand, loginCommand, enabled: draft.enabled !== false }
  }

  const statusCommand = cleanText(draft.statusCommand, MAX_COMMAND)
  const loginCommand = cleanText(draft.loginCommand, MAX_COMMAND)
  if (!statusCommand) errors.statusCommand = `Status command is required (one line, at most ${MAX_COMMAND} characters).`
  if (!loginCommand) errors.loginCommand = `Login command is required (one line, at most ${MAX_COMMAND} characters).`
  if (Object.keys(errors).length) throw new ValidationError(errors)
  return { id, name: name!, template: null, params: {}, statusCommand: statusCommand!, loginCommand: loginCommand!, enabled: draft.enabled !== false }
}

const ID_RE = /^[A-Za-z0-9-]{1,64}$/

/** Re-validates one stored entry; drops it (null) if it no longer passes. Template entries
 *  have their commands rebuilt from their parameters, so a stored command can't drift from
 *  what the template would produce. */
function reviveEntry(raw: unknown): Entry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null
  // A template this version no longer has (1Password was removed in 0.1.0) becomes a custom
  // entry with the commands it had, paused, so the person sees it and decides.
  const removedTemplate = r.template !== null && r.template !== undefined && !findTemplate(r.template as string)
  try {
    return entryFromDraft(
      {
        name: r.name as string,
        template: removedTemplate ? null : ((r.template ?? null) as TemplateId | null),
        params: (r.params && typeof r.params === 'object' ? r.params : {}) as Record<string, string>,
        statusCommand: r.statusCommand as string,
        loginCommand: r.loginCommand as string,
        enabled: removedTemplate ? false : r.enabled !== false
      },
      r.id
    )
  } catch {
    return null
  }
}

/** Migrations keyed by the version they upgrade FROM. Add one per schema bump. */
const MIGRATIONS: Record<number, (value: Record<string, unknown>) => Record<string, unknown>> = {}

/** Reads whatever is in storage into the current schema. Unknown or newer data is not thrown
 *  away silently: `readOnly` tells the worker not to overwrite it. */
export function loadConfig(raw: unknown): { config: StoredConfig; dropped: number; readOnly: boolean } {
  if (raw === null || raw === undefined) return { config: { schemaVersion: SCHEMA_VERSION, entries: [] }, dropped: 0, readOnly: false }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { config: { schemaVersion: SCHEMA_VERSION, entries: [] }, dropped: 0, readOnly: false }
  let value = raw as Record<string, unknown>
  let version = typeof value.schemaVersion === 'number' ? value.schemaVersion : 0
  if (version > SCHEMA_VERSION) {
    // Written by a newer version of the plugin: show what we can, change nothing.
    const entries = Array.isArray(value.entries) ? value.entries.slice(0, MAX_ENTRIES).map(reviveEntry).filter((e): e is Entry => !!e) : []
    return { config: { schemaVersion: version, entries }, dropped: 0, readOnly: true }
  }
  while (version < SCHEMA_VERSION) {
    const migrate = MIGRATIONS[version]
    if (!migrate) break
    value = migrate(value)
    version += 1
  }
  const rawEntries = Array.isArray(value.entries) ? value.entries.slice(0, MAX_ENTRIES) : []
  const entries: Entry[] = []
  const seen = new Set<string>()
  for (const raw of rawEntries) {
    const entry = reviveEntry(raw)
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id)
      entries.push(entry)
    }
  }
  const total = Array.isArray(value.entries) ? value.entries.length : 0
  return { config: { schemaVersion: SCHEMA_VERSION, entries }, dropped: total - entries.length, readOnly: false }
}
