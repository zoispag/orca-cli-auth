import type { JsonValue } from 'orca/host'
import { defineCheck } from 'orca/testing'

const entries: JsonValue[] = [
  { id: 'a', name: 'AWS (dev)', template: 'aws-sso', params: { profile: 'dev' }, statusCommand: "aws sts get-caller-identity --profile 'dev' --output json", loginCommand: "aws sso login --profile 'dev'", enabled: true },
  { id: 'b', name: 'Vault', template: 'vault', params: {}, statusCommand: 'vault token lookup >/dev/null', loginCommand: "vault login -method='oidc'", enabled: true },
  { id: 'c', name: 'GitHub', template: null, params: {}, statusCommand: 'gh auth status', loginCommand: 'gh auth login', enabled: false }
]

export default defineCheck({
  empty: {},
  configured: { storage: { config: { schemaVersion: 1, entries } } }
})
