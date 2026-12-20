# Changelog

All notable changes to this plugin. Versions follow [semver](https://semver.org).

## 0.1.2 — 2026-12-20

- Teleport: optional user and auth connector (`--user`, `--auth`) for login.
- Azure: optional tenant and scope (`--tenant`, `--scope`), used by both the check and login.

## 0.1.1 — 2026-12-20

- Listing images: a plugin icon, a cover and a screenshot (made with demo data) for Orca's
  plugin directory. No code changes.

## 0.1.0 — 2026-12-20

- First version: status checks for CLIs with expiring sessions, a status bar summary, a sidebar
  panel with one-click login in an Orca terminal, and built-in templates for AWS SSO, Teleport,
  Google Cloud, Google Cloud ADC, Azure, Azure Developer CLI, Vault, Argo CD, Kargo, Kubernetes
  (OIDC), Cloudflare Access, OpenShift, Databricks and Kerberos.
- Argo CD and Kargo log in with `--sso` by default (a switch per entry).
