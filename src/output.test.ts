import { assert, test } from 'orca/testing'
import { detailFor, failureMessage, redact } from './output'

test('aws detail shows account and role, nothing else', () => {
  const stdout = JSON.stringify({ UserId: 'AROAXXXX:me', Account: '123456789012', Arn: 'arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_AdministratorAccess_0123456789abcdef/me@example.com' })
  assert.equal(detailFor('aws-sso', stdout), '123456789012 · AdministratorAccess')
  assert.equal(detailFor('aws-sso', 'not json'), null)
})

test('tsh detail', () => {
  assert.equal(detailFor('tsh', '> Profile URL: https://t:443\n  Logged in as:       zois\n'), 'zois')
})

test('no detail for templates that print tokens, or for custom entries', () => {
  assert.equal(detailFor('gcloud', 'ya29.a0AfH6SMBx'), null)
  assert.equal(detailFor('az', '{"accessToken":"eyJ0eXAi"}'), null)
  assert.equal(detailFor(null, 'anything'), null)
})

test('redacts tokens and labelled secrets', () => {
  const cases: [string, string][] = [
    ['token: abc123', 'abc123'],
    ['Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc', 'eyJhbGci'],
    ['Authorization: Bearer abc123shorttoken', 'abc123shorttoken'],
    ['{"token":"s.AbCdEfGh"}', 'AbCdEfGh'],
    ['invalid token s.AbCdEfGhIjKlMnOpQrStUv12', 'AbCdEfGhIjKlMnOpQrStUv12'],
    ['client_secret: abc123', 'abc123'],
    ['refresh_token=r1x2y3', 'r1x2y3'],
    ['--password hunter2', 'hunter2'],
    ['--client-secret=hunter2', 'hunter2'],
    ['fetch https://admin:hunter2@host/x failed', 'hunter2'],
    ['key AKIAIOSFODNN7EXAMPLE is invalid', 'AKIAIOSFODNN7EXAMPLE'],
    ['bad ghp_abcdefghijklmnopqrstuvwxyz0123', 'ghp_abcdefghijklmnopqrstuvwxyz0123'],
    ["password='p a s s'", 'p a s s']
  ]
  for (const [input, secret] of cases) {
    const out = redact(input)
    assert.equal(out.includes(secret), false, `${input} -> ${out}`)
    assert.match(out, /\[redacted\]/)
  }
  assert.equal(redact('The SSO session has expired'), 'The SSO session has expired')
  assert.equal(redact('account is not signed in'), 'account is not signed in')
})

test('failure message is the last stderr line, cleaned', () => {
  assert.equal(failureMessage('warn\n\u001b[31mError: The SSO session has expired\u001b[0m\n'), 'The SSO session has expired')
  assert.equal(failureMessage(''), null)
  assert.equal(failureMessage('[ERROR] 2026/12/20 19:04:14 account is not signed in'), 'account is not signed in')
})

test('oc detail is the user name only', () => {
  assert.equal(detailFor('oc', 'kube:admin\n'), 'kube:admin')
  assert.equal(detailFor('oc', 'jane\n'), 'jane')
})
