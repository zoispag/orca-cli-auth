# CLI Auth Status for Orca

An [Orca](https://github.com/stablyai/orca) plugin that shows which of your CLIs are logged in,
and starts their login in an Orca terminal with one click. It's for the tools whose sessions
expire quietly: AWS SSO, Teleport, gcloud, Azure, Vault, Argo CD, Kargo, Kubernetes OIDC,
Cloudflare Access, OpenShift, Databricks, Kerberos, or anything else with a "who am I" command.

- **Status bar:** `4/6` means 4 of 6 CLIs are logged in. Green when all are, red when one is
  logged out, amber when a check failed or you're offline. Hover for which; click to open the panel.
- **Sidebar panel (CLI Auth):** one row per CLI with its status, who you're logged in as (where
  that's safe to show) and when it was last checked. **Log in** opens a terminal in your current
  workspace and runs the login command there, so browser and device-code flows work as usual.
  The row turns green by itself once you're done.
- **Notifications:** a desktop notification when a CLI that was logged in fails two background
  checks in a row.

## Install

```sh
orca plugin install zoispag/orca-cli-auth
```

Orca asks you to approve what the plugin may do (see [Permissions](#permissions)). Then open
**CLI Auth** in the right sidebar and add your CLIs.

For automatic updates, install it from the catalog instead: Settings → Plugins → ⋯ →
**Catalog sources…** → add `https://github.com/zoispag/orca-catalog.git`, then install
CLI Auth Status from there. Update with `orca plugin update` otherwise.

## Adding CLIs

Pick a template and fill in what it asks for, or choose **Custom command**.

| Template | You fill in | Status check | Login |
|---|---|---|---|
| AWS SSO | profile, optional SSO session | `aws sts get-caller-identity --profile …` | `aws sso login --sso-session …` (or `--profile …`) |
| Teleport | optional proxy, user, auth connector | `tsh status` | `tsh login --proxy=… --user=… --auth=…` |
| Google Cloud | – | `gcloud auth print-access-token --quiet >/dev/null` | `gcloud auth login` |
| Azure | optional tenant, scope | `az account get-access-token --tenant … --scope … --output none` | `az login --tenant … --scope …` |
| Vault | optional address, login method | `vault token lookup >/dev/null` | `vault login -method=oidc` |
| Argo CD | server, SSO on/off | `argocd account get-user-info --server … \| grep -q 'Logged In: true'` | `argocd login … --sso` (SSO is on by default) |
| Kargo | server, SSO on/off | `kargo get projects >/dev/null` | `kargo login https://… --sso` (SSO is on by default) |
| Google Cloud ADC | – | `gcloud auth application-default print-access-token >/dev/null` | `gcloud auth application-default login` |
| Azure Developer CLI | – | `azd auth login --check-status \| grep -q '^Logged in'` | `azd auth login` |
| Kubernetes (OIDC) | optional context | `kubectl --context … auth whoami >/dev/null` | `kubectl --context … auth whoami` (the exec plugin logs you in) |
| Cloudflare Access | application URL | `cloudflared access token -app=… >/dev/null` | `cloudflared access login …` |
| OpenShift | API server, optional context | `command oc whoami` | `command oc login --web …` |
| Databricks | profile, optional workspace URL | `databricks auth token --profile … >/dev/null` | `databricks auth login --profile …` |
| Kerberos | optional principal | `klist -s` | `kinit` |

A **custom** entry is a name, a status command and a login command:

- The **status command** runs in your login shell with no input. Exit code 0 means logged in,
  anything else means logged out. Its output is never shown; a failure shows only its exit code.
  (For templates the panel shows the CLI's last error line, with a best-effort redaction of
  anything that looks like a credential.)
- Don't put secrets in commands: they're stored in plain text in Orca's plugin storage and shown
  in the panel.
- The **login command** runs in a new Orca terminal, so it can prompt you and open a browser.

Checks that would print a token send it to `/dev/null`. OpenShift uses `command oc` so a shell
alias or function called `oc` doesn't run instead. Template values (profile names, servers) may only contain letters, digits and `. _ : / @ + = , -`,
and are quoted, so they can't change the command they're put in.

## How checks run

- Every 5 minutes by default (Settings → Plugins → CLI Auth Status), one CLI at a time, each with
  a 20 second limit. A CLI that background checks found logged out is re-checked every 30 minutes
  at most, so a check that opens a browser doesn't keep doing it.
- If every check in a round fails at once, the plugin assumes you're offline or off the VPN and
  shows **Offline** instead of logging everything out (and doesn't notify).
- Checks run as `<your login shell> -lc '<command>'`. Orca doesn't give plugins your full
  terminal environment, so if your CLIs or variables like `AWS_PROFILE` only get set up in
  `~/.zshrc`/`~/.bashrc`, turn on **Load interactive shell config** (it makes checks slower).
- Browsers are never blocked: CLIs that open a browser and finish on their own (AWS SSO with a
  valid session, Argo CD, Kargo) work as usual. On Linux, plugin workers may not get `DISPLAY`,
  so a *check* can't open a browser there; the login terminal can.

## Caveats

- **Checks have side effects.** Every check really talks to the provider: an AWS
  `GetCallerIdentity` call in CloudTrail every few minutes, gcloud and Azure minting an access
  token, and possibly a Touch ID or browser prompt you didn't start. Don't approve a prompt
  unless you know which check triggered it; lengthen the interval or pause a CLI if it's noisy.
- **No 1Password template.** With the desktop app integration, a CLI sign-in only counts in
  the terminal it happened in, so a background check can't see it, and any check that needs
  access would prompt for Touch ID every few minutes.
- **Login needs a workspace on this machine.** If only remote (SSH) workspaces are open, the
  plugin tells you instead of running the login on the remote host.
- **macOS and Linux only.**
- Clicking the status bar opens the panel through Orca's own CLI (plugins have no API for that).
  If that fails it toggles the right sidebar instead.

## Permissions

| Orca capability | Why |
|---|---|
| Runs its own code (trusted worker) | Runs the status commands in your shell. |
| `storage:own`, `settings:own` | Keeps your list of CLIs and the check settings. |
| `workspace:read` | Finds a local workspace to open the login terminal in. |
| `workspace:write` | Focuses the login terminal. Orca's grant is broader (open and rename workspaces, run built-in commands such as toggling the sidebar); the plugin uses only focus and the sidebar toggle. |
| `terminal:send` | Opens the login terminal and runs the login command in it. Orca's grant covers typing into any of your terminals, local and SSH; the plugin only uses terminals it opens. |
| `notifications:show` | Tells you when a session expires. |

The plugin sends nothing anywhere, has no telemetry and stores no credentials. The CLIs manage
their own sessions.

### What you're trusting

- **The plugin runs your commands unattended.** Whatever is in its stored list runs every few
  minutes as you. Only this plugin can write that list, but anything already running as your
  user could change it, as it could your shell profile.
- **Updates run with the access you approved.** Orca asks again only when an update needs new
  access; otherwise it installs updates (automatically, if you installed from a catalog).
  Whoever controls this GitHub repo can therefore run code on every machine that has it. If that
  worries you, turn off automatic plugin updates, or install a tagged release you've read
  (`orca plugin install zoispag/orca-cli-auth@v0.1.0`).

## Develop

```sh
npm install              # TypeScript and Node typings, for type-checking only
orca plugin types .      # Orca's typings into .orca/types
npm run typecheck
npm test                 # orca plugin test .
orca plugin check .      # renders the panel scenarios
orca plugin dev watch .  # loads this folder into Orca with hot reload
```

Orca transpiles the TypeScript when it loads it; there's no build step. See
[RELEASING.md](RELEASING.md) for releases.

## License

MIT. Logos: see [icons/NOTICE.md](icons/NOTICE.md).
