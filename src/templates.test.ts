import { assert, test } from 'orca/testing'
import { checkParams, defaultParams, findTemplate, initials, shellQuote, TEMPLATES, validateParam } from './templates'

test('shell-quotes values', () => {
  assert.equal(shellQuote("a'b"), `'a'\\''b'`)
})

test('refuses parameters that could change the command', () => {
  for (const bad of ['a b', 'a;rm -rf ~', '$(id)', '`id`', 'a|b', "a'b", 'a"b', 'a&&b', '-o', '--help', 'a\nb', '']) {
    assert.equal(validateParam(bad), false, bad)
  }
  for (const good of ['my-profile', 'teleport.example.com:443', 'https://vault.example.com', 'user@example.com', 'sso_dev']) {
    assert.equal(validateParam(good), true, good)
  }
})

test('every template builds quoted commands from valid params', () => {
  for (const t of TEMPLATES) {
    const raw: Record<string, string> = {}
    for (const p of t.params) raw[p.key] = p.flag ? 'yes' : 'value-1'
    const { params, errors } = checkParams(t, raw)
    assert.deepEqual(errors, {})
    const built = t.build(params)
    assert.ok(built.statusCommand.length > 0 && built.loginCommand.length > 0)
    if (t.params.length) assert.match(built.statusCommand + built.loginCommand, /'(https:\/\/)?value-1'/)
  }
})

test('requires required params and reports bad ones', () => {
  const aws = findTemplate('aws-sso')!
  assert.deepEqual(Object.keys(checkParams(aws, {}).errors), ['profile'])
  assert.deepEqual(Object.keys(checkParams(aws, { profile: 'x;y' }).errors), ['profile'])
})

test('aws login uses the sso session when given', () => {
  const aws = findTemplate('aws-sso')!
  assert.equal(aws.build({ profile: 'p' }).loginCommand, "aws sso login --profile 'p'")
  assert.equal(aws.build({ profile: 'p', session: 's' }).loginCommand, "aws sso login --sso-session 's'")
})

test('token-printing checks discard their output', () => {
  assert.match(findTemplate('gcloud')!.build({}).statusCommand, />\/dev\/null$/)
  assert.match(findTemplate('vault')!.build({}).statusCommand, />\/dev\/null$/)
  assert.match(findTemplate('az')!.build({}).statusCommand, /--output none$/)
})

test('initials', () => {
  assert.equal(initials('Argo CD'), 'AC')
  assert.equal(initials('kargo'), 'KA')
  assert.equal(initials('  '), '?')
  assert.equal(initials('AWS (sso)'), 'AS')
})

test('argo cd and kargo log in with --sso unless it is switched off', () => {
  for (const id of ['argocd', 'kargo'] as const) {
    const t = findTemplate(id)!
    const on = checkParams(t, { server: 'x.example.com', ...defaultParams(t) }).params
    assert.match(t.build(on).loginCommand, / --sso$/)
    const off = checkParams(t, { server: 'x.example.com', sso: 'no' }).params
    assert.equal(t.build(off).loginCommand.includes('--sso'), false)
  }
})

test('new templates build the expected commands', () => {
  const build = (id: string, raw: Record<string, string> = {}) => {
    const t = findTemplate(id)!
    const { params, errors } = checkParams(t, raw)
    assert.deepEqual(errors, {})
    return t.build(params)
  }
  assert.equal(build('kubectl', { context: 'prod' }).statusCommand, "kubectl --context 'prod' auth whoami >/dev/null")
  assert.equal(build('kubectl').loginCommand, 'kubectl auth whoami')
  assert.equal(build('cloudflared', { app: 'https://app.example.com' }).statusCommand, "cloudflared access token -app='https://app.example.com' >/dev/null")
  assert.equal(build('oc', { server: 'https://api.c:6443' }).loginCommand, "command oc login --web 'https://api.c:6443'")
  assert.equal(build('databricks', { profile: 'DEFAULT' }).statusCommand, "databricks auth token --profile 'DEFAULT' >/dev/null")
  assert.equal(build('kerberos').statusCommand, 'klist -s')
  assert.match(build('azd').statusCommand, /grep -q '\^Logged in'$/)
})

test('tsh login passes user and auth connector', () => {
  const t = findTemplate('tsh')!
  const { params, errors } = checkParams(t, { proxy: 'teleport.example.com:443', user: 'jane@example.com', auth: 'passwordless' })
  assert.deepEqual(errors, {})
  const c = t.build(params)
  assert.equal(c.statusCommand, "tsh status --proxy='teleport.example.com:443'")
  assert.equal(c.loginCommand, "tsh login --proxy='teleport.example.com:443' --user='jane@example.com' --auth='passwordless'")
  assert.equal(t.build(checkParams(t, {}).params).loginCommand, 'tsh login')
})

test('az passes tenant and scope to check and login', () => {
  const t = findTemplate('az')!
  const { params, errors } = checkParams(t, { tenant: 'contoso.onmicrosoft.com', scope: 'https://management.core.windows.net//.default' })
  assert.deepEqual(errors, {})
  const c = t.build(params)
  assert.equal(c.statusCommand, "az account get-access-token --tenant 'contoso.onmicrosoft.com' --scope 'https://management.core.windows.net//.default' --output none")
  assert.equal(c.loginCommand, "az login --tenant 'contoso.onmicrosoft.com' --scope 'https://management.core.windows.net//.default'")
  assert.equal(t.build(checkParams(t, {}).params).statusCommand, 'az account get-access-token --output none')
})
