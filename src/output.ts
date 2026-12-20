// Turning what a status command printed into the little text the panel shows. Command output can
// hold secrets, so only template-specific fields are picked out, and error lines are redacted.
// Pure: no Node or Orca imports.

import type { TemplateId } from './templates'

const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*(\u0007|\u001b\\)/g
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
/** Best-effort redaction. Rules run in order; each replaces only the secret part. */
const SECRET_WORD = String.raw`(?:[a-z0-9]+[_-])*(?:token|secret|password|passwd|pwd|passphrase|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|cookie)`
const REDACTIONS: [RegExp, string][] = [
  // Everything after an Authorization header.
  [/\b(authorization|proxy-authorization)(\s*[:=]\s*).*/gi, '$1$2[redacted]'],
  // Bearer / Basic credentials.
  [/\b(bearer|basic)(\s+)\S+/gi, '$1$2[redacted]'],
  // URL user info: https://user:pass@host
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@'],
  // --password x, --token=x, --client-secret x
  [new RegExp(String.raw`(--?${SECRET_WORD})(=|\s+)("[^"]*"|'[^']*'|\S+)`, 'gi'), '$1$2[redacted]'],
  // token: x, "refresh_token":"x", client_secret=x
  [new RegExp(String.raw`(["']?${SECRET_WORD}["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)`, 'gi'), '$1[redacted]'],
  // Known token shapes: AWS key ids, Vault tokens, GitHub tokens, JWTs.
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted]'],
  [/\b(?:hv[sbr]|[sb])\.[A-Za-z0-9_-]{20,}/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*){0,2}/g, '[redacted]'],
  // Any other long run of token-like characters.
  [/[A-Za-z0-9+/_=.-]{24,}/g, '[redacted]']
]

export function clean(text: string, max: number): string {
  const one = text.replace(ANSI_RE, '').replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

export function redact(text: string): string {
  return REDACTIONS.reduce((out, [re, to]) => out.replace(re, to), text)
}

/** The last non-empty line of stderr, redacted and shortened, to explain a failure. */
export function failureMessage(stderr: string): string | null {
  const lines = stderr.replace(ANSI_RE, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (!lines.length) return null
  // Drop log prefixes such as "[ERROR] 2026/12/20 19:04:14 " (1Password) or "ERROR: ".
  const last = lines[lines.length - 1]
    .replace(/^\[?(error|warn(ing)?|fatal)\]?:?\s*/i, '')
    .replace(/^\d{4}[/-]\d\d[/-]\d\d[ T]\d\d:\d\d:\d\d(\.\d+)?Z?\s*/, '')
  return clean(redact(last), 160) || null
}

function line(stdout: string, label: RegExp): string | null {
  for (const raw of stdout.split(/\r?\n/)) {
    const m = raw.replace(ANSI_RE, '').match(label)
    if (m && m[1]) return m[1].trim()
  }
  return null
}

/**
 * The short "who am I" text under an entry's name. Only for templates whose output is known
 * and safe to show; null for everything else, custom entries included.
 */
export function detailFor(template: TemplateId | null, stdout: string): string | null {
  let value: string | null = null
  switch (template) {
    case 'aws-sso': {
      try {
        const json = JSON.parse(stdout) as { Account?: unknown; Arn?: unknown }
        const account = typeof json.Account === 'string' && /^\d{12}$/.test(json.Account) ? json.Account : null
        const arn = typeof json.Arn === 'string' ? json.Arn : ''
        // arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_Admin_0123abcd/someone
        const role = arn.match(/:assumed-role\/(?:AWSReservedSSO_)?([^/]+?)(?:_[0-9a-f]{16})?\//)?.[1] ?? null
        value = [account, role].filter(Boolean).join(' · ') || null
      } catch {
        value = null
      }
      break
    }
    case 'tsh':
      value = line(stdout, /^\s*Logged in as:\s*(.+)$/)
      break
    case 'oc':
      // `oc whoami` prints just the user name.
      value = line(stdout, /^\s*(\S+)\s*$/)
      break
    default:
      value = null
  }
  return value ? clean(redact(value), 80) || null : null
}
