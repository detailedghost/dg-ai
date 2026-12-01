---
name: inbox-cleanup
description: Review and clean Proton Mail, Gmail, or Outlook through dg with redacted batches and reviewed changes.
---

# Inbox cleanup

The executable is `dg`.
On first use, the block installs the CLI when it is missing and prints an upgrade hint when it is too old. It needs no Bun at runtime:

```sh
dg inbox --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" inbox --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh
if dg inbox --help >/dev/null 2>&1; then dg inbox --help; else "${DG_HOME:-$HOME/.local}/bin/dg" inbox --help; fi
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor inbox install require-extension.

For PowerShell, use the repository's raw bootstrap.ps1. Read [provider setup](references/providers.md)
and [the cleanup workflow](references/workflow.md) before planning changes.

Profiles and OAuth caches use dg-ai's encrypted database. Explicit fixture
datasets work without a daemon, extension, or credentials. Default state lives
under DG_HOME/inbox and remains stable when the working directory changes.

Gmail and Outlook run locally. Proton runs locally through a pw-managed profile
under DG_HOME/inbox. When a Proton command exits 4, run `dg inbox proton sign-in`.
It first checks the saved session headless and finishes with no window when the
profile is still signed in. Only when it prints that the human should sign in in
the browser window does it need them: it opens the profile on Proton Mail (on WSL
it uses the Windows browser through pw), waits, and closes it. Ask the human
before the first sign-in on a new profile. Later commands run the
profile headless. A signed-out profile exits 4 and names the sign-in command. `dg doctor inbox` reports the transport and
whether the profile is signed in. Pass `--ext` to `dg inbox` to use the
extension instead. Never run pw commands on the `inbox-proton` session
and never read `DG_HOME/inbox/proton-profile`: they hold the signed-in session.
The pw and pw-code commands refuse that session, except `close`, `delete-data`
and `tab-list`.
Gate the extension path with this line, and run only the
command after the colon:

```text
--ext only: dg require-extension inbox-cleanup || exit 1
```

For Proton with `--ext`, use the extension in a signed-in mail tab. Its fixed JavaScript
operations return metadata through the daemon as CLI JSON for the current model.
Reload the tab when asked to observe session headers. Tab/account hints resolve
multiple tabs; cookies and headers stay in page memory. Keep a
`mail.proton.me/u/N` tab open. Do filter and account settings in a separate tab:
if the only mail tab goes to `account.proton.me`, the extension drops the session
and the next inbox call reports that the mail tab navigated away. `inbox status`
names the failed check (no peer, no `/u/N` tab, or missing `x-pm-uid`) without
clearing local decisions.

Inspect existing folders and filters before suggesting routes. Use full paths
or IDs for ambiguous names. Classify redacted groups with the current model;
prefer an adequate inexpensive model for optional classification. Keep unresolved
actionable messages unread and record handled messages' read intent in decisions.

Inspect review and dry-run output before confirming changes under the user's
authorization. Refresh stale plans, reuse compatible filters, preserve unrelated
conditions, and keep account-specific results in a workspace-root results.md.
Local cleanup preserves login metadata; it removes disposable reports and audit
artifacts, so summarize results before cleanup.
