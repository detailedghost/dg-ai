---
covers: ["pkg/extension/lib/background/trusted-input.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/wxt.config.ts","pkg/extension/entrypoints/approve/main.ts"]
---

[ADR 0063](../../docs/adr/0063-pw-ext-trusted-input-through-the-debugger.md)

- List `debugger` in `permissions` on Chromium only (Chrome forbids it as optional); the guards are the per-call `--trusted` flag and the approval popup. Store users see its install and update warning.
- Send trusted input only for `--trusted` on click, dblclick, hover, type and press. Never use the debugger for script evaluation, network or page data.
- Ask once per input kind (mouse: click, dblclick, hover, wheel; keyboard: type, press), site and session; keep page and iframe approvals apart; end them on `trusted --off`, `unmask --off` or tab group close.
- One action attaches, sends Input.* commands and detaches in finally; rerun every guard before the attach and before each command.
- Compute the point in the top viewport and refuse an element that is not visible.
- Allow `--at x,y` only with `--trusted`, never with a target; refuse points outside the top viewport or over an iframe; read only tag, id, role and label at the point.
