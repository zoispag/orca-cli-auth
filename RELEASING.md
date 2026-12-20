# Releasing

1. Update `version` in `orca-plugin.json` (semver) and add a section to `CHANGELOG.md`.
   Anything that adds a capability, panel, command, event or shortcut makes every user approve
   the update again: call that out in the changelog.
2. If the stored config changes shape, bump `SCHEMA_VERSION` in `src/model.ts` and add a
   migration to `MIGRATIONS` (keyed by the version it upgrades from), with a test.
3. Check: `npm run typecheck && npm test && orca plugin check . && orca plugin validate .`
4. Commit, then tag: `git tag -a vX.Y.Z -m "vX.Y.Z" && git push origin main vX.Y.Z`.
5. `gh release create vX.Y.Z --notes-file <(sed -n '/## X.Y.Z/,/^## /p' CHANGELOG.md)`.

People who installed with `orca plugin install zoispag/orca-cli-auth` update with
`orca plugin update`.

## Listing

- Orca's public directory: tag a release and add the `orca-plugin` topic
  (`gh repo edit zoispag/orca-cli-auth --add-topic orca-plugin`). It then shows at
  `https://orca.dev/plugins/zoispag/orca-cli-auth`.
- Auto-updates need a catalog: an `orca-catalog.json` at the root of its own repo (for example
  `zoispag/orca-catalog`; keeping it out of this repo keeps it out of the plugin's content hash).
  For each release, run `orca plugin release-entry .` here and paste its output as the newest
  entry under `releases`; never hand-write `commit` or `contentHash`. Users add the catalog under
  Settings → Plugins → ⋯ → Catalog sources…
- Listing images (catalog): `icons/plugin-icon.png` (256×256) is the icon. Vendor logos must
  not be used as the plugin's icon, cover or name (Orca's listing policy).

## Keeping the release channel safe

Every installed copy runs whatever this repo releases, as its user. Keep 2FA on the GitHub
account, protect `main` and `v*` tags (no force pushes or deletes), and sign release tags
(`git tag -s`).
