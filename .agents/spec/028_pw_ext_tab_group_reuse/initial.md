# pw --ext tab group reuse across sessions, in the active window — Initial Notes

## Purpose
A pw --ext tab group survives dg agent close. The next dg agent start in the same folder with the same agent name adopts its open tabs, so pw --ext tabs lists them. New agent tabs open in the background in the active window, not in a separate agent window.

## Scope
### Included
- A stable group key (cwd + agent name) sent by the daemon on session-adopt
- Extension group records keyed by group key that survive close, adoption on start, and recovery by title after a browser restart
- Site allowlist kept per group key
- No separate agent window; background tab in the last-focused normal window
- A paired ADR that replaces the window rule of ADR 0060, and docs/pw.md
### Excluded
- type or press after click, snapshot depth and modals, contenteditable fill, the 25 MiB upload cap, eval under CSP, goto and -s docs
