import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot } from './protocol'

const base = { template: null, params: {}, statusCommand: 's', loginCommand: 'l', enabled: true, checking: false, checkedAt: 1, detail: null, message: null }
const snap: Snapshot = {
  readOnly: false,
  dropped: 0,
  entries: [
    { ...base, id: 'a', name: 'GitHub', state: 'ok', detail: 'me' },
    { ...base, id: 'b', name: 'Vault', template: 'vault', state: 'logged-out', message: 'permission denied' }
  ]
}

test('lists entries and logs in by id only', async () => {
  const logins: unknown[] = []
  const host = mockHost({
    requests: {
      'auth.snapshot': snap,
      'auth.login': (input) => {
        logins.push(input)
        return { started: true }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'GitHub' }))
  assert.ok(view.find({ text: 'permission denied' }))
  assert.ok(view.find({ text: '1/2' }))
  const buttons = view.findAll({ text: 'Log in' })
  await view.press(buttons[1])
  assert.deepEqual(logins, [{ id: 'b' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('add form validates before saving', async () => {
  const saved: unknown[] = []
  const host = mockHost({
    requests: {
      'auth.snapshot': { ...snap, entries: [] },
      'auth.save': (input) => {
        saved.push(input)
        return { id: 'n' }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Add a CLI' })
  await view.press({ text: 'Save' })
  assert.equal(saved.length, 0, 'AWS needs a profile')
  assert.ok(view.find({ text: 'Profile is required.' }))
  await view.type({ label: 'Profile' }, 'dev')
  await view.press({ text: 'Save' })
  assert.deepEqual(saved, [{ draft: { name: 'AWS SSO', template: 'aws-sso', params: { profile: 'dev' }, enabled: true } }])
  await view.unmount()
})
