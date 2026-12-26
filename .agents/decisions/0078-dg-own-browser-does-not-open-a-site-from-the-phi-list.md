---
covers: ["pkg/common/src/phi-sites.ts","pkg/skills-cli/src/pw/core/phi.ts","pkg/skills-cli/src/pw/core/phi-guard.ts","pkg/skills-cli/src/pw/core/session.ts","pkg/skills-cli/src/pw/core/browser.ts","pkg/skills-cli/src/pw/core/dispatch.ts","pkg/skills-cli/src/pw/core/routes.ts","pkg/skills-cli/src/pw/core/windows.ts","pkg/skills-cli/src/pw/daemon.ts","pkg/skills-cli/src/pw/commands/attach/run.ts"]
---

[ADR 0078](../../docs/adr/0078-dg-own-browser-does-not-open-a-site-from-the-phi-list.md)

- A listed host and its subdomains never load in a browser that dg starts, on any scheme or port. Decide an address in `phiOrigin` and the flag in `phiHostRules`, from the same list. Add no second decision.
- Keep both layers: `--host-resolver-rules` at launch (`phiLaunchArgs`, `buildStartArgs`) and `installPhiGuard` (route abort, `framenavigated` cut, `enforce`). The flag misses the cache, a service worker and a proxy; the route misses WebSockets.
- Start a session through `openSession`, so the daemon and the tests share one assembly. Do not call `start` and `attach` by hand in new code.
- A browser that dg cannot guard (`attach`, Firefox, WebKit) refuses to start while the list is not empty, and `dispatch` refuses every verb when `unguarded` and the list grows.
- `run-code` is refused while the list is not empty. A verb that returns cookies or a state file filters with `visibleCookies` or `visibleState`.
- An agent route goes through `addRoute`, which sends a listed request on to the abort.
- Add an allowance for a listed site in `phiOrigin` and `phiHostRules` together, and relaunch the browser, because the flag is read once at launch.
- Cover each new path with a probe in `__tests__/pw/e2e/phi-local-browser.spec.ts`; the probe must leak with no block.
