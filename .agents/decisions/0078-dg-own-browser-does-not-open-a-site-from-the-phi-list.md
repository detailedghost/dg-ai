---
covers: ["pkg/common/src/phi-sites.ts","pkg/skills-cli/src/pw/core/phi.ts","pkg/skills-cli/src/pw/core/phi-guard.ts","pkg/skills-cli/src/pw/core/session.ts","pkg/skills-cli/src/pw/core/browser.ts","pkg/skills-cli/src/pw/core/dispatch.ts","pkg/skills-cli/src/pw/core/routes.ts","pkg/skills-cli/src/pw/core/windows.ts","pkg/skills-cli/src/utils/phi-block.ts","pkg/skills-cli/src/utils/phi-probe.ts","pkg/skills-cli/src/utils/phi-config.ts","pkg/skills-cli/src/pw/core/cookies.ts","pkg/skills-cli/src/pw/core/client.ts","pkg/skills-cli/src/pw/core/events.ts","pkg/skills-cli/src/pw/daemon.ts","pkg/skills-cli/src/pw/commands/attach/run.ts","pkg/skills-cli/src/demo/verify-local.ts","pkg/skills-cli/src/demo/player-process.ts","pkg/skills-cli/src/demo/local.ts","pkg/skills-cli/src/utils/stored-pages.ts","pkg/skills-cli/src/commands/demo.ts","pkg/skills-cli/src/utils/cdp-harness.ts","pkg/skills-cli/src/ssms/cli.ts","pkg/skills-cli/src/verify/playwright-capturer.ts"]
---

[ADR 0078](../../docs/adr/0078-dg-own-browser-does-not-open-a-site-from-the-phi-list.md)

- A listed host and its subdomains never load in a browser that dg starts, on any scheme or port, also written with a trailing dot, in upper case or as an IPv4-mapped IPv6 address. Decide an address in `phiOrigin` and the flag in `phiHostRules`, from the same list. Add no second decision.
- The launch flag is the block. The route and the guard are help: the route does not see a redirect, a SharedWorker request or a Worker WebSocket, and the guard cuts after a page loaded. Do not write that a layer alone stops a path unless a test with the other layer off shows it.
- Every launcher of a local browser (`start`, `startWindowsBrowser`, the demo and verify browsers, `launchCdpBrowser`) takes the flag and the environment from `phiBlock`, and a Playwright launcher also calls `proveBlock` with the context it got. A new launcher does the same.
- Start a pw session through `openSession`, and run each verb through `prepareVerb`, so the daemon and the tests share one assembly. Do not call `start` and `attach` by hand in new code.
- The session keeps the hosts the flag holds. A live list with a host they do not cover (`phiHostsMissing`) refuses every verb but `close` (client-side verbs are not routed). A new host never gets a "takes effect within a second" claim.
- A proxy from the environment skips every listed host through `no_proxy`. Any other proxy fails the start through the probe. Do not use `--proxy-bypass-list` or `--host-rules` for this: they do nothing here.
- A daemon record without `GUARD_VERSION` is refused by the CLI while the list is not empty. Change `GUARD_VERSION` when the guard gains a check that an old daemon lacks.
- A browser that dg cannot guard (`attach`, Firefox, WebKit) refuses to start while the list is not empty, and `dispatch` refuses every verb when `unguarded` and the list grows.
- `run-code` is refused while the list is not empty. A verb that returns cookies or a state file filters with `visibleCookies` or `visibleState`. A route handler that calls `route.fetch` must abort a listed address first, because that request leaves from dg.
- An agent route goes through `addRoute`, which sends a listed request on to the abort.
- Add an allowance for a listed site in `phiOrigin`, the flag, `launchSites` and the probe together, and relaunch the browser through `openSession`, because the flag is read once at launch.
- Cover each new path with a probe in `__tests__/pw/e2e/phi-local-browser-review.spec.ts` or `phi-local-browser-surfaces.spec.ts`. Count connections, datagrams and requests at the listed server, not page text. The probe must leak with no block.
- Add a host spelling to `phiSpellings`, not to one caller: the skips in `no_proxy` and the probe read it. Check every start path of the table in ADR 0078 for the new spelling.
- `phiSites` is a required member everywhere a browser starts or a verb runs. Do not add a default, `?? []` or an optional field: a missing list must be a type error.
- `dispatch` reads the list again after the handler (`recheck`), so a new host never gets data from a verb that began before it. The new tab page that the person opened stays open and stays unread (`hiddenPage`); `goto` and `tab-new` refuse it.
- A persistent browser that starts while the list is not empty gets a new empty `--disk-cache-dir` (`freshCache`) that its close deletes; do not wipe a profile that a caller names. The recorder and `ssms`, which have no guard, still delete the service worker stores of their own profile (`forgetStoredPages`). `pw open --windows` has no fresh cache directory yet.
- A failed read of `config.toml` is `PhiList.failure()`. It reaches `dispatch` as `configError`, and `earlyRefusal` checks it before the empty-list shortcut. A new verb path that reads the list must handle it.
- `proveBlock` (in `utils/phi-probe.ts`, kept out of the demo chunk) and `proveBlockCdp` share `probeUrls` and `probeVerdict`. Keep the canary rule (`CANARY_HOST`) in `phiLaunchArgs` and in `no_proxy`, and load the exact host on port 5 only.
- A verb that starts a recording sets `recordsPages`; the guard calls `onNewTab` so the session discards a running one.
- `enforce` clears shared parent-domain logins (`clearSharedLogins` in `core/cookies.ts`) and notes it. The later site request step asks the person before one stays; it needs the cookies held in daemon memory first, never on disk.
- A job argv never carries `profile` or `phiSites`; `servePlayer` drops both.
- Change `GUARD_VERSION` for each check that an old daemon lacks (it is 2).
