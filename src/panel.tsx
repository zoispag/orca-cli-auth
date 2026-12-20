// The right-sidebar panel. Orca transpiles it on load: no build step.
// It never runs commands itself: it asks the worker, and login is requested by entry id only.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  EmptyState,
  Heading,
  IconButton,
  Image,
  Input,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import { entryFromDraft, ValidationError, type EntryDraft } from './model'
import type { EntryView, Snapshot } from './protocol'
import type { CheckState } from './status'
import { checkParams, defaultParams, findTemplate, initials, TEMPLATES, type TemplateId } from './templates'
import './protocol'

type Form = {
  id: string | null
  template: TemplateId | 'custom'
  name: string
  params: Record<string, string>
  statusCommand: string
  loginCommand: string
  enabled: boolean
}

const snapshot = atom<Snapshot | null>(null)
const form = atom<Form | null>(null)
const formErrors = atom<Record<string, string>>({})
const notice = atom<{ tone: Tone; text: string } | null>(null)
const confirmingDelete = atom<string | null>(null)
const busy = atom(false)
const ICON_SIZE = 28

const STATE_LABEL: Record<CheckState, string> = {
  ok: 'Logged in',
  'logged-out': 'Logged out',
  error: 'Check failed',
  offline: 'Offline',
  unknown: 'Not checked yet'
}
const STATE_TONE: Record<CheckState, Tone | 'muted'> = {
  ok: 'success',
  'logged-out': 'danger',
  error: 'warning',
  offline: 'muted',
  unknown: 'muted'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}

async function call<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn()
  } catch (error) {
    set(notice, { tone: 'danger', text: messageOf(error) })
    return null
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('auth.changed', (payload) => set(snapshot, payload)))
  void call(() => plugin.request('auth.snapshot')).then((s) => s && set(snapshot, s))
}

// ---- actions -----------------------------------------------------------------------------------

function newForm(): Form {
  return { id: null, template: 'aws-sso', name: '', params: defaultParams(findTemplate('aws-sso')!), statusCommand: '', loginCommand: '', enabled: true }
}

function editForm(entry: EntryView): Form {
  return {
    id: entry.id,
    template: entry.template ?? 'custom',
    name: entry.name,
    params: { ...entry.params },
    statusCommand: entry.statusCommand,
    loginCommand: entry.loginCommand,
    enabled: entry.enabled
  }
}

function openForm(value: Form): void {
  set(formErrors, {})
  set(notice, null)
  set(confirmingDelete, null)
  set(form, value)
}

function draftOf(f: Form): EntryDraft {
  const template = f.template === 'custom' ? null : f.template
  const name = f.name.trim() || (template ? findTemplate(template)!.title : '')
  // No `undefined` fields: Orca refuses a request whose input isn't plain JSON.
  const idPart = f.id ? { id: f.id } : {}
  return template
    ? { ...idPart, name, template, params: f.params, enabled: f.enabled }
    : { ...idPart, name, template: null, statusCommand: f.statusCommand, loginCommand: f.loginCommand, enabled: f.enabled }
}

async function save(): Promise<void> {
  const f = read(form)
  if (!f || read(busy)) return
  const draft = draftOf(f)
  try {
    entryFromDraft(draft, 'preview')
  } catch (error) {
    if (error instanceof ValidationError) {
      set(formErrors, error.errors)
      return
    }
  }
  set(formErrors, {})
  set(busy, true)
  const result = await call(() => plugin.request('auth.save', { draft }))
  set(busy, false)
  if (result) {
    set(form, null)
    set(notice, null)
  }
}

async function remove(id: string): Promise<void> {
  set(busy, true)
  await call(() => plugin.request('auth.delete', { id }))
  set(busy, false)
  set(confirmingDelete, null)
  set(form, null)
}

async function login(entry: EntryView): Promise<void> {
  const result = await call(() => plugin.request('auth.login', { id: entry.id }))
  if (result && !result.started) set(notice, { tone: 'warning', text: result.message ?? 'Could not start the login.' })
  else if (result) set(notice, null)
}

// ---- pieces ------------------------------------------------------------------------------------

function EntryIcon(props: { template: TemplateId | null; name: string }) {
  const icon = findTemplate(props.template)?.icon
  if (icon) {
    return (
      <Box width={ICON_SIZE} height={ICON_SIZE} shrink={false}>
        <Image src={icon} alt={findTemplate(props.template)!.title} size="full" fit="contain" />
      </Box>
    )
  }
  return (
    <Box width={ICON_SIZE} height={ICON_SIZE} radius="md" border background="muted" align="center" justify="center" shrink={false}>
      <Text size="xs" weight="semibold">
        {initials(props.name)}
      </Text>
    </Box>
  )
}

function Dot(props: { state: CheckState; enabled: boolean }) {
  const tone = props.enabled ? STATE_TONE[props.state] : 'muted'
  return tone === 'muted' ? (
    <Text size="xs" muted>
      ●
    </Text>
  ) : (
    <Text size="xs" tone={tone}>
      ●
    </Text>
  )
}

function EntryRow(props: { entry: EntryView }) {
  const e = props.entry
  const needsLogin = e.enabled && (e.state === 'logged-out' || e.state === 'error')
  const sub = !e.enabled ? 'Paused' : e.state === 'ok' ? e.detail ?? STATE_LABEL.ok : e.message ?? STATE_LABEL[e.state]
  return (
    <Box border radius="md" padding="sm" gap="xs">
      <Row gap="sm" align="center">
        <EntryIcon template={e.template} name={e.name} />
        <Box grow gap="none" minWidth={0}>
          <Row gap="xs" align="center">
            <Dot state={e.state} enabled={e.enabled} />
            <Text weight="medium" truncate>
              {e.name}
            </Text>
          </Row>
          <Text size="xs" muted truncate>
            {sub}
          </Text>
        </Box>
        {e.checking ? <Spinner label={`Checking ${e.name}`} labelHidden /> : null}
      </Row>
      <Row gap="xs" align="center" justify="between">
        <Text size="xs" muted>
          {e.checkedAt ? <RelativeTime at={e.checkedAt} format="short" muted /> : e.enabled ? 'not checked yet' : ''}
        </Text>
        <Row gap="xs">
          <Button size="xs" variant={needsLogin ? 'solid' : 'ghost'} tone={needsLogin ? 'accent' : 'neutral'} icon="terminal" onPress={() => login(e)} tooltip={e.loginCommand}>
            Log in
          </Button>
          <IconButton icon="refresh" label={`Check ${e.name} now`} size="xs" variant="ghost" disabled={!e.enabled || e.checking} onPress={() => plugin.request('auth.refresh', { id: e.id })} />
          <IconButton icon="edit" label={`Edit ${e.name}`} size="xs" variant="ghost" disabled={read(snapshot)?.readOnly} onPress={() => openForm(editForm(e))} />
        </Row>
      </Row>
    </Box>
  )
}

function ListView() {
  const s = read(snapshot)
  const n = read(notice)
  if (!s) return <Spinner label="Loading" />
  const enabled = s.entries.filter((e) => e.enabled)
  const ok = enabled.filter((e) => e.state === 'ok').length
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={3}>CLI Auth</Heading>
          {enabled.length ? <Badge tone={ok === enabled.length ? 'success' : enabled.some((e) => e.state === 'logged-out') ? 'danger' : 'warning'}>{`${ok}/${enabled.length}`}</Badge> : null}
        </Row>
        <Row gap="xs">
          <IconButton icon="refresh" label="Check all now" size="sm" variant="ghost" disabled={!enabled.length} onPress={() => plugin.request('auth.refresh', {})} />
          <IconButton icon="add" label="Add a CLI" size="sm" variant="ghost" disabled={s.readOnly} onPress={() => openForm(newForm())} />
        </Row>
      </Row>
      {n ? <Callout tone={n.tone}>{n.text}</Callout> : null}
      {s.readOnly ? <Callout tone="warning">These entries were saved by a newer version of the plugin. Update it to change them.</Callout> : null}
      {s.dropped ? <Callout tone="warning">{`${s.dropped} saved entr${s.dropped === 1 ? 'y was' : 'ies were'} invalid and left out.`}</Callout> : null}
      {s.entries.length === 0 ? (
        <EmptyState title="No CLIs yet" description="Add the CLIs whose logins expire, like AWS SSO, Teleport or gcloud. Each one gets a status check and a one-click login." icon="plug">
          <Button icon="add" onPress={() => openForm(newForm())}>
            Add a CLI
          </Button>
        </EmptyState>
      ) : (
        <Stack gap="xs">
          {s.entries.map((e) => (
            <EntryRow key={e.id} entry={e} />
          ))}
        </Stack>
      )}
    </Stack>
  )
}

function FormView(props: { f: Form }) {
  const f = props.f
  const errors = read(formErrors)
  const n = read(notice)
  const template = f.template === 'custom' ? null : findTemplate(f.template)!
  const patch = (changes: Partial<Form>) => update(form, (prev) => (prev ? { ...prev, ...changes } : prev))
  let preview: { statusCommand: string; loginCommand: string } | null = null
  if (template) {
    const { params, errors: paramErrors } = checkParams(template, f.params)
    if (!Object.keys(paramErrors).length) preview = template.build(params)
  }
  const confirming = read(confirmingDelete) === f.id && f.id !== null
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={3}>{f.id ? 'Edit CLI' : 'Add a CLI'}</Heading>
        <IconButton icon="close" label="Cancel" size="sm" variant="ghost" onPress={() => set(form, null)} />
      </Row>
      {n ? <Callout tone={n.tone}>{n.text}</Callout> : null}
      <Select
        label="Type"
        value={f.template}
        options={[...TEMPLATES.map((t) => ({ value: t.id, label: t.title })), { value: 'custom', label: 'Custom command' }]}
        onChange={(value) => {
          set(formErrors, {})
          const next = findTemplate(value)
          patch({ template: value as Form['template'], params: next ? defaultParams(next) : {} })
        }}
      />
      <Input label="Name" value={f.name} placeholder={template ? template.title : 'My CLI'} maxLength={60} invalid={!!errors.name} onChange={(name) => patch({ name })} />
      {errors.name ? <Text size="xs" tone="danger">{errors.name}</Text> : null}
      {template?.help ? <Callout tone="neutral">{template.help}</Callout> : null}
      {template
        ? template.params.map((p) =>
            p.flag ? (
              <Switch
                key={p.key}
                label={p.label}
                checked={f.params[p.key] === 'yes'}
                onChange={(on) => {
                  const params = { ...f.params }
                  if (on) params[p.key] = 'yes'
                  else delete params[p.key]
                  patch({ params })
                }}
              />
            ) : (
            <Stack gap="xs" key={p.key}>
              <Input
                label={p.required ? p.label : `${p.label} (optional)`}
                value={f.params[p.key] ?? ''}
                placeholder={p.placeholder}
                maxLength={200}
                invalid={!!errors[p.key]}
                onChange={(value) => patch({ params: { ...f.params, [p.key]: value } })}
              />
              {errors[p.key] ? <Text size="xs" tone="danger">{errors[p.key]}</Text> : p.help ? <Text size="xs" muted>{p.help}</Text> : null}
            </Stack>
            )
          )
        : null}
      {template ? (
        preview ? (
          <Stack gap="xs">
            <Text size="xs" muted>Status check</Text>
            <Code block>{preview.statusCommand}</Code>
            <Text size="xs" muted>Login</Text>
            <Code block>{preview.loginCommand}</Code>
          </Stack>
        ) : null
      ) : (
        <Stack gap="xs">
          <Input label="Status command" value={f.statusCommand} placeholder="mycli auth status" maxLength={2000} invalid={!!errors.statusCommand} onChange={(statusCommand) => patch({ statusCommand })} />
          <Text size="xs" tone={errors.statusCommand ? 'danger' : undefined} muted={!errors.statusCommand}>
            {errors.statusCommand ?? 'Runs in your login shell with no input. Exit code 0 means logged in. Its output is never shown.'}
          </Text>
          <Input label="Login command" value={f.loginCommand} placeholder="mycli auth login" maxLength={2000} invalid={!!errors.loginCommand} onChange={(loginCommand) => patch({ loginCommand })} />
          <Text size="xs" tone={errors.loginCommand ? 'danger' : undefined} muted={!errors.loginCommand}>
            {errors.loginCommand ?? 'Runs in a new Orca terminal, so it can prompt and open a browser.'}
          </Text>
        </Stack>
      )}
      <Switch label="Check this CLI" checked={f.enabled} onChange={(enabled) => patch({ enabled })} />
      <Row gap="xs" justify="between">
        <Row gap="xs">
          <Button onPress={save} disabled={read(busy)}>
            Save
          </Button>
          <Button variant="ghost" onPress={() => set(form, null)}>
            Cancel
          </Button>
        </Row>
        {f.id ? (
          confirming ? (
            <Button tone="danger" icon="delete" onPress={() => remove(f.id!)} disabled={read(busy)}>
              Really delete
            </Button>
          ) : (
            <IconButton icon="delete" label="Delete" tone="danger" variant="ghost" onPress={() => set(confirmingDelete, f.id)} />
          )
        ) : null}
      </Row>
      {f.id ? (
        <Row gap="xs">
          <Button size="xs" variant="ghost" icon="collapse" onPress={() => plugin.request('auth.move', { id: f.id!, by: -1 })}>
            Move up
          </Button>
          <Button size="xs" variant="ghost" icon="expand" onPress={() => plugin.request('auth.move', { id: f.id!, by: 1 })}>
            Move down
          </Button>
        </Row>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const f = read(form)
  return f ? <FormView f={f} /> : <ListView />
}
