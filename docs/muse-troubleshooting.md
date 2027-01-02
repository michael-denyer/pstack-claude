# Muse: install and hook-approval troubleshooting

## Install
```sh
git clone https://github.com/michael-denyer/pstack-claude
cd pstack-claude
muse plugins install ./plugins/pstack
muse plugins approve pstack
```
Or without a clone: `npx open-pstack --only muse`.

## Why the approve step matters
Muse runs the bundle's SessionStart hook and agent definitions only
after approval. If skills list but routing never fires, approval is the
first thing to check: run `muse plugins approve pstack`, then start a
new session.

## Verify
```sh
muse plugins validate plugins/pstack
```
Invoke a skill with `/<name>`, for example `/poteto-mode`.

## Common failures
- Skills visible, no routing: hook not approved, or old session. Approve,
  restart session.
- Stale behaviour after update: staged copy under
  `~/.local/share/open-pstack/pstack` refreshes only when the installer
  reruns. Upgrade the installer, rerun it, restart session.
- Skills listed twice: shared `~/.agents/skills` copy plus plugin bundle.
  Keep one.
- Update: `npm update -g open-pstack` then rerun, or pull the checkout
  and reinstall the bundle.

## Uninstall
Remove the plugin through Muse's plugin commands and delete the staged
copy if the installer created one.
