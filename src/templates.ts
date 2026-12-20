// Built-in templates for CLIs whose sessions expire. Shared by the worker (which builds the
// commands) and the panel (which shows the form). Pure: no Node or Orca imports.

export type TemplateId =
  | 'aws-sso'
  | 'tsh'
  | 'gcloud'
  | 'gcloud-adc'
  | 'az'
  | 'azd'
  | 'vault'
  | 'argocd'
  | 'kargo'
  | 'kubectl'
  | 'cloudflared'
  | 'oc'
  | 'databricks'
  | 'kerberos'

export type TemplateParam = {
  key: string
  label: string
  required: boolean
  placeholder: string
  help?: string
  /** A yes/no option shown as a switch; stored as 'yes' when on, absent when off. */
  flag?: boolean
  /** For flags: on when a new entry is created. */
  defaultOn?: boolean
}

export type Template = {
  id: TemplateId
  title: string
  /** PNG in the plugin folder, or null for an initials badge. */
  icon: string | null
  params: TemplateParam[]
  help?: string
  build(p: Record<string, string>): { statusCommand: string; loginCommand: string }
}

/** Values are restricted to this set and then single-quoted, so they can never break out of
 *  the command they are placed in. Covers profile names, hostnames, URLs and ports. */
const PARAM_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+=,-]{0,199}$/

export function validateParam(value: string): boolean {
  return PARAM_RE.test(value)
}

/** POSIX single-quote escaping. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

const q = shellQuote

export const TEMPLATES: readonly Template[] = [
  {
    id: 'aws-sso',
    title: 'AWS SSO',
    icon: 'icons/aws.png',
    params: [
      { key: 'profile', label: 'Profile', required: true, placeholder: 'my-profile', help: 'The profile the check runs as.' },
      { key: 'session', label: 'SSO session', required: false, placeholder: 'my-sso', help: 'If set, login uses --sso-session; otherwise it logs in through the profile.' }
    ],
    build: (p) => ({
      statusCommand: `aws sts get-caller-identity --profile ${q(p.profile)} --output json`,
      loginCommand: p.session ? `aws sso login --sso-session ${q(p.session)}` : `aws sso login --profile ${q(p.profile)}`
    })
  },
  {
    id: 'tsh',
    title: 'Teleport',
    icon: 'icons/teleport.png',
    params: [
      { key: 'proxy', label: 'Proxy', required: false, placeholder: 'teleport.example.com:443' },
      { key: 'user', label: 'User', required: false, placeholder: 'jane@example.com' },
      { key: 'auth', label: 'Auth connector', required: false, placeholder: 'passwordless' }
    ],
    build: (p) => {
      const proxy = p.proxy ? ` --proxy=${q(p.proxy)}` : ''
      const user = p.user ? ` --user=${q(p.user)}` : ''
      const auth = p.auth ? ` --auth=${q(p.auth)}` : ''
      return {
        statusCommand: `tsh status${proxy}`,
        loginCommand: `tsh login${proxy}${user}${auth}`
      }
    }
  },
  {
    id: 'gcloud',
    title: 'Google Cloud',
    icon: 'icons/googlecloud.png',
    params: [],
    // The access token goes to /dev/null: the plugin never reads it.
    build: () => ({
      statusCommand: 'gcloud auth print-access-token --quiet >/dev/null',
      loginCommand: 'gcloud auth login'
    })
  },
  {
    id: 'az',
    title: 'Azure',
    icon: 'icons/azure.png',
    params: [
      { key: 'tenant', label: 'Tenant', required: false, placeholder: 'contoso.onmicrosoft.com' },
      { key: 'scope', label: 'Scope', required: false, placeholder: 'https://management.core.windows.net//.default' }
    ],
    // The same tenant and scope are used for the check, so it tests the token Log in gets.
    build: (p) => {
      const tenant = p.tenant ? ` --tenant ${q(p.tenant)}` : ''
      const scope = p.scope ? ` --scope ${q(p.scope)}` : ''
      return {
        statusCommand: `az account get-access-token${tenant}${scope} --output none`,
        loginCommand: `az login${tenant}${scope}`
      }
    }
  },
  {
    id: 'vault',
    title: 'Vault',
    icon: 'icons/vault.png',
    params: [
      { key: 'addr', label: 'Address', required: false, placeholder: 'https://vault.example.com', help: 'Sets VAULT_ADDR for the check and the login.' },
      { key: 'method', label: 'Login method', required: false, placeholder: 'oidc' }
    ],
    build: (p) => {
      const env = p.addr ? `VAULT_ADDR=${q(p.addr)} ` : ''
      return {
        // `token lookup` prints the token id, so its output is thrown away.
        statusCommand: `${env}vault token lookup >/dev/null`,
        loginCommand: `${env}vault login -method=${q(p.method || 'oidc')}`
      }
    }
  },
  {
    id: 'argocd',
    title: 'Argo CD',
    icon: 'icons/argocd.png',
    params: [
      { key: 'server', label: 'Server', required: true, placeholder: 'argocd.example.com' },
      { key: 'sso', label: 'Log in with SSO (--sso)', required: false, placeholder: '', flag: true, defaultOn: true }
    ],
    // `get-user-info` succeeds even when logged out, so the check looks at what it prints.
    build: (p) => ({
      statusCommand: `argocd account get-user-info --server ${q(p.server)} | grep -q 'Logged In: true'`,
      loginCommand: `argocd login ${q(p.server)}${p.sso === 'yes' ? ' --sso' : ''}`
    })
  },
  {
    id: 'kargo',
    title: 'Kargo',
    icon: 'icons/kargo.png',
    params: [
      { key: 'server', label: 'Server', required: true, placeholder: 'kargo.example.com' },
      { key: 'sso', label: 'Log in with SSO (--sso)', required: false, placeholder: '', flag: true, defaultOn: true }
    ],
    build: (p) => ({
      statusCommand: 'kargo get projects >/dev/null',
      loginCommand: `kargo login ${q(`https://${p.server.replace(/^https?:\/\//, '')}`)}${p.sso === 'yes' ? ' --sso' : ''}`
    })
  },
  {
    id: 'gcloud-adc',
    title: 'Google Cloud ADC',
    icon: 'icons/googlecloud.png',
    params: [],
    help: 'Application Default Credentials: a separate login from `gcloud auth login`, used by Terraform and the Google SDKs.',
    // The access token goes to /dev/null: the plugin never reads it.
    build: () => ({
      statusCommand: 'gcloud auth application-default print-access-token >/dev/null',
      loginCommand: 'gcloud auth application-default login'
    })
  },
  {
    id: 'azd',
    title: 'Azure Developer CLI',
    icon: 'icons/azure.png',
    params: [],
    // `--check-status` always exits 0, so the check looks at what it prints.
    build: () => ({
      statusCommand: "azd auth login --check-status | grep -q '^Logged in'",
      loginCommand: 'azd auth login'
    })
  },
  {
    id: 'kubectl',
    title: 'Kubernetes (OIDC)',
    icon: 'icons/kubernetes.png',
    params: [{ key: 'context', label: 'Context', required: false, placeholder: 'my-cluster', help: 'Leave empty for the current context.' }],
    help: 'For clusters whose kubeconfig logs in through an exec plugin (kubelogin, EKS/GKE/AKS SSO, Teleport). The check may open a browser to refresh the token; that is expected.',
    build: (p) => {
      const ctx = p.context ? ` --context ${q(p.context)}` : ''
      return {
        statusCommand: `kubectl${ctx} auth whoami >/dev/null`,
        // Any authenticated call runs the exec plugin, which does the interactive login.
        loginCommand: `kubectl${ctx} auth whoami`
      }
    }
  },
  {
    id: 'cloudflared',
    title: 'Cloudflare Access',
    icon: 'icons/cloudflare.png',
    params: [{ key: 'app', label: 'Application URL', required: true, placeholder: 'https://app.example.com' }],
    // The token goes to /dev/null: the plugin never reads it.
    build: (p) => ({
      statusCommand: `cloudflared access token -app=${q(p.app)} >/dev/null`,
      loginCommand: `cloudflared access login ${q(p.app)}`
    })
  },
  {
    id: 'oc',
    title: 'OpenShift',
    icon: 'icons/openshift.png',
    params: [
      { key: 'server', label: 'API server', required: true, placeholder: 'https://api.cluster.example.com:6443' },
      { key: 'context', label: 'Context', required: false, placeholder: 'my-context', help: 'Leave empty for the current context.' }
    ],
    // `command` skips shell functions and aliases: `oc` is a common alias for other tools.
    build: (p) => ({
      statusCommand: `command oc${p.context ? ` --context ${q(p.context)}` : ''} whoami`,
      loginCommand: `command oc login --web ${q(p.server)}`
    })
  },
  {
    id: 'databricks',
    title: 'Databricks',
    icon: 'icons/databricks.png',
    params: [
      { key: 'profile', label: 'Profile', required: true, placeholder: 'DEFAULT' },
      { key: 'host', label: 'Workspace URL', required: false, placeholder: 'https://dbc-123.cloud.databricks.com', help: 'Only needed the first time, to create the profile.' }
    ],
    // `auth token` prints the token, so its output is thrown away.
    build: (p) => ({
      statusCommand: `databricks auth token --profile ${q(p.profile)} >/dev/null`,
      loginCommand: `databricks auth login --profile ${q(p.profile)}${p.host ? ` --host ${q(p.host)}` : ''}`
    })
  },
  {
    id: 'kerberos',
    title: 'Kerberos',
    icon: null,
    params: [{ key: 'principal', label: 'Principal', required: false, placeholder: 'me@EXAMPLE.COM' }],
    build: (p) => ({
      statusCommand: 'klist -s',
      loginCommand: p.principal ? `kinit ${q(p.principal)}` : 'kinit'
    })
  }
]

/** Parameters a new entry of this template starts with (flags that default to on). */
export function defaultParams(template: Template): Record<string, string> {
  return Object.fromEntries(template.params.filter((p) => p.flag && p.defaultOn).map((p) => [p.key, 'yes']))
}

export function findTemplate(id: string | undefined | null): Template | undefined {
  return TEMPLATES.find((t) => t.id === id)
}

export type ParamErrors = Record<string, string>

/** Checks and trims a template's parameters; throws nothing. */
export function checkParams(
  template: Template,
  raw: Record<string, unknown>
): { params: Record<string, string>; errors: ParamErrors } {
  const params: Record<string, string> = {}
  const errors: ParamErrors = {}
  for (const def of template.params) {
    if (def.flag) {
      if (raw[def.key] === 'yes') params[def.key] = 'yes'
      continue
    }
    const value = typeof raw[def.key] === 'string' ? (raw[def.key] as string).trim() : ''
    if (!value) {
      if (def.required) errors[def.key] = `${def.label} is required.`
      continue
    }
    if (!validateParam(value)) {
      errors[def.key] = `${def.label} may only use letters, digits and . _ : / @ + = , -`
      continue
    }
    params[def.key] = value
  }
  return { params, errors }
}

/** Up to two letters for an initials badge: "Argo CD" -> "AC", "kargo" -> "KA". */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s_-]+/gu, ' ').trim().split(/[\s_-]+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}
