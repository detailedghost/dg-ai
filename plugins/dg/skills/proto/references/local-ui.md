# UI variations

Generate **several radically different UI variations** on one route, switchable from a floating bottom bar. The user flips between variants in the browser, picks one (or steals bits from each), then throws the rest away.

If the question is about logic or state rather than looks, use [local-logic.md](local-logic.md).

## When this is the right shape

- "What should this page look like?"
- "I want a few options for this dashboard before committing."
- "Try a different layout for the settings screen."
- Any time the user would otherwise spend a day picking between vague mockups in their head.

## Two sub-shapes

A UI prototype is much easier to judge when it butts up against the rest of the app: real header, real sidebar, real data, real density. A route on its own is a vacuum where every variant looks fine. Use sub-shape A whenever a plausible host page exists. Use sub-shape B only when the prototype has no nearby home.

**Never substitute a standalone HTML look-alike for an app page.** A manifest or plan served by `prototype ui` is for prototypes with no host app, or for an explicit `--self-contained`. If the prototype is part of a web app in the repo, the variants run inside that app with its real components, styles, and layout. Before handing over, compare a screenshot of the prototype with the real page. If the header, navigation, fonts, or grid differ, it is not mounted in the app and is not done.

### When the app is hard to run

Each blocker has a fixed answer. None of them is a reason to build a standalone page.

- **The app's worktree is busy** (another agent is rebasing or editing it, or it has uncommitted work): create a throwaway detached worktree from the same ref (`git worktree add --detach <path> <ref>`), mount the variants there, and remove it when the prototype is done. Never write prototype files into a worktree another agent owns.
- **No backend or database locally**: point the app's API base URL at a small local mock server (Bun) that serves every endpoint the page calls on load, with fake data and a little latency so loading states show. Keep the mock under `.agents/prototype/<name>/`.
- **Auth blocks the page**: find how the app loads its session (URL tokens, local storage, cookies) and give the mock fake tokens and an admin user. Hand the user one sign-in URL that lands on the page with `?variant=` set.
- **A default port is taken**: pick a free port. Never kill a process you did not start.

### Sub-shape A: adjustment to an existing page (preferred)

The route exists. Variants render **on the same route**, gated by a `?variant=` search parameter. Data fetching, params, and auth stay. Only the rendering swaps. If the route needs a login, the acceptance record needs a sign-in page too. See `--sign-in` under "Claim an outstanding pick". If the prototype is for something that has no page yet but would live inside one (a new section, a new card, a new step in a flow), that is still sub-shape A: mount the variants inside the host page.

### Sub-shape B: a new page (last resort)

Use it only when the thing has no existing page to live in, such as a new top-level surface. Create a throwaway route that follows the project's routing convention. Name it so it is obviously a prototype (the word `prototype` in the path or filename). Use the same `?variant=` pattern. Before choosing B, check that no existing page could host it: an empty route hides design problems a populated one would show.

In both sub-shapes the floating bottom bar is identical.

## Process

### 0. Pick the location

The sandbox is `.agents/prototype/<name>/`; only its `NOTES.md` is tracked. Under `--light` it is the scratch directory (see [local-build.md](local-build.md)). Variant components and the switcher that must mount on a real route live in the app's source tree. Everything else (the `NOTES.md`, the plan blurb, screenshots, scratch fixtures) lives in the sandbox. Name in-source variant files with `prototype` in the path and list them in `NOTES.md` so cleanup is trivial.

### 1. State the question and pick N

N is the round's count: 5 unless `-n` or `-o` sets it. The default is **5 variants**, keyed `A` to `E`, in the first round and in every `more` round. `-n` raises or lowers that with no upper limit. Never build fewer than N on your own. Keep each variant radically different.

- `-n <count>` or `--count <count>` sets the number (1 or more, keys `A`, `B`, ...; past `Z` use `AA`, `AB`, ...).
- `-o "<a>,<b>"` or `--options "<a>,<b>"` names the directions. Build exactly one variant per name, in the order given, and no others. Use each name as the variant's label. `-o` overrides `-n`.
- Pad nothing. With `-o`, N is the number of names.

Write the plan in one line in `NOTES.md`: "Five variants of the settings page, switchable via `?variant=`, on the existing `/settings` route."

### 2. Generate radically different variants

Mark the feature root of every variant with `data-verify-root="<prototype name>"`, on the one element that wraps the feature. Exactly one visible marked element must exist per variant. The acceptance record below reads the layout from it, and the built feature carries the same attribute.

Hold each variant to the page's purpose and data, the project's component library and styling system, and a clear exported component name such as `VariantA`. Variants must be **structurally different**: a different layout, information hierarchy, and primary affordance, not only different colors. Three tweaked card grids is wallpaper. If two drafts come out too similar, redo one with explicit "do not use a card grid" guidance.

### 3. Wire them together

Create one switcher on the route:

```tsx
const variant = searchParams.get("variant") ?? "A";
return (
  <>
    {variant === "A" && <VariantA {...data} />}
    {variant === "B" && <VariantB {...data} />}
    {variant === "C" && <VariantC {...data} />}
    {variant === "D" && <VariantD {...data} />}
    {variant === "E" && <VariantE {...data} />}
    <PrototypeSwitcher variants={["A", "B", "C", "D", "E"]} current={variant} prototypeName="settings" />
  </>
);
```

For sub-shape A, keep the existing data fetching above the switcher and swap only the rendered subtree. For sub-shape B, the throwaway route mounts the same switcher.

### 4. Build the floating switcher

A fixed bar at the bottom center with a left arrow (previous variant, wraps), a label (`B: Sidebar layout`), and a right arrow (next, wraps). Clicking an arrow updates the `?variant=` search parameter through the framework's router so the variant is shareable and reload-stable. `Left` and `Right` keys also cycle, except while an input, textarea, or `[contenteditable]` has focus. The bar must look distinct from the page, and it is hidden in production builds (`process.env.NODE_ENV !== "production"` or the equivalent).

**Use the shared template. Do not write one from scratch.** `dg prototype components` prints the installed template directory. Copy `PrototypeSwitcher.tsx` for React, Next, or Vite, `PrototypeSwitcher.astro` for Astro, or `prototype-decision-bar.html` for a hand-written self-contained page. Pass `labels` (variant key to description) so the bar renders `slug · KEY: description`.

**Every picker ships a light/dark toggle.** All templates carry it: `?mode=light|dark` in the URL plus a `dark` class on `<html>`, light by default. Style the variants against `html.dark` so one toggle themes the prototype too. A reviewer who cannot see both modes approves a variant that breaks in the other one. Never strip the toggle or hardcode one theme.

The bar carries four decision controls to the right of the arrows:

- **Notes** toggles a free-text panel. A marker shows when it is non-empty. Notes ride along with the next button the user clicks.
- **Approve** (green) POSTs `{ name, variant, variants, notes, action: "confirm" }` to `/prototype-confirm`. It closes the tab only when the notes are empty. A noted approval shows the "Selected variant X" overlay and keeps the tab open.
- **Reject** (amber) opens a popup that needs a non-empty note, so a rework always has direction. Quick-pick reason chips are shown (`rejectReasons` tailors them). It POSTs `action: "reject"`, never closes the tab, and shows an inline "Reworking options" banner. The agent revises the variants, bumps the reload token, and the open tab refreshes.

- **Width** menu on the `prototype ui` bar (`prototype serve` only injects the decision client and shows no width menu): Responsive (the default) passes the page straight through, so it fills the window with no padding and the bar floats over it. Mobile 390, Tablet 768, Desktop 1440, and Framed 960 only narrow the width.
- **More versions** (violet, plus icon, the same as on the `/dg:verify` board) is on every bar: the `prototype ui` bar, both copied switcher templates, and `prototype-decision-bar.html`. The endpoint templates write it to the `.more` sentinel. It takes the same optional note as Approve. A non-empty note carries a `[was viewing X]` prefix, as Reject does. Plain `wait` prints `more versions` on the first line for this request, a text no variant key can take. `status --json` adds a `decision` field (`approved`, `rejected`, `more`, `tweak`, or `pending`; `tweak` comes from an extension verdict and keeps the round open) so a variant key named `more` stays distinct from a request for more versions. It POSTs `action: "more"` and never closes the tab. The `prototype ui` and `prototype serve` pages show a "Generating more versions" overlay. The copied switchers show a "Generating more versions" toast and a violet, rotating border. Both stay until the reload token changes.

`prototype wait` reports both the action and the notes. The tab favicon shows the state: waiting, processing, or done.

### 4.5 Expose the selection endpoint

For a mounted app, copy the matching endpoint template from the templates directory: `prototype-endpoint.ts` for Node, Vite, Bun, or Express, `prototype-endpoint.next.ts` for Next, or `prototype-endpoint.astro.ts` for Astro. Each is dev-only (keep the `NODE_ENV` guard), checks the variant key against the caller-supplied list, resolves the sentinel path with `dg prototype path <name>`, and writes `variant` plus a newline to it.

A page served by `prototype serve` or `prototype ui` skips this step. The server injects the decision endpoint (`window.prototypeDecide`, `POST /prototype-decision`).

### 5. Hand it over

**Never hand over a prototype whose only affordance is switching variants.** A UI prototype the user must decide on carries the notes box and the **Approve**, **Reject**, and **More versions** buttons wired to the sentinel, and the agent then blocks on `prototype wait` before treating it as delivered, or says plainly why it cannot. For a prototype with no host app, use `dg prototype ui <plan|manifest>` (see [local-formats.md](local-formats.md)). It builds the page with the full bar, serves and opens it, blocks for the decision, and prints one JSON line. Do not hand-roll a page with only arrow buttons. For a mounted app route, copy the switcher and endpoint templates. Either way a bar without Approve, Reject, More versions, and notes is incomplete. This is the minimum bar for a hand-written in-app bar. For a host with no shipped endpoint template, follow the porting recipe in [local-build.md](local-build.md).

**Someone must end up waiting.** A click writes a durable sentinel (see "Claim an outstanding pick" below), but nothing reports it until something calls `wait` or `status` on it. The CLI reports a missing waiter, so you can fix it before the user clicks:

- A running `prototype wait` (and `prototype ui`, which waits) writes its pid to `<sandbox>/.waiter` and removes it on exit. A dead pid counts as no waiter.
- `dg prototype status <chain>` prints `waiter: none; run: dg prototype wait <chain> --json` on stderr when no waiter is alive. `--json` adds `"waiter": {"pid": N}` or `"waiter": null`. `--require-waiter` exits 1 when no waiter is alive.
- The `prototype serve` banner prints the same `waiter:` line. The decision endpoint accepts `localhost`, `127.0.0.1`, and `[::1]` as Host and as Origin on the server's port, whichever one the tab uses, and refuses any other Host or Origin.
- A pick that lands with no live waiter makes the page say "No agent is listening; tell your agent to check." The tab stays open. Every endpoint reply, the `status` action included, carries `waiter`; a pick answers `{"ok": true, "waiter": false}`.

The RETURN contract for a builder subagent that mounts or serves a prototype: it blocks on `dg prototype wait <chain> --json` itself, or it returns the required field `wait: dg prototype wait <chain> --json`. The main loop must arm a background `dg prototype wait <chain> --json` before it reports the prototype live, then run `dg prototype status <chain> --require-waiter` and treat a non-zero exit as a bug. Never tell a builder "do not wait for the pick" without asking for the `wait:` field. If neither side can block right now, say so and give the exact `dg prototype wait <chain> --json` command in the handoff, the same way an AFK handoff does below.

**Before reporting the page live, verify it is actually clean.** If you ran a self-test of the decision bar's own wiring (see "Self-testing a decision bar before handing it over" in [local-build.md](local-build.md)), that self-test must use `confirm --selftest`, never a plain `confirm <name>` — then confirm with `dg prototype status <name> --require-pending` both before telling anyone the page is ready, and again immediately before any `prototype wait <name>` call, including one picked up from a hand-off note. A non-zero exit there means something (a leftover pick, a self-test that targeted the wrong name) already landed in the real sentinel; treat that as a bug to fix, not noise to work around.

**Hand-wire it instead when one document must own every variant**: shared CSS, JS, or state that per-variant fragments cannot express, the usual shape of a motion prototype. Paste `prototype-decision-bar.html` into the page, then run both commands from the same directory every time:

```sh
dg prototype serve <html-file> <name> --port=4321
variant=$(dg prototype wait <name> --timeout=3600 --json)
```

Read the port that `serve` printed. It moves to the next free port, so the one you asked for may not be the one it listens on.

**Open the prototype in the browser once, as soon as it builds**, then still print the URL and the `?variant=` keys for reopening. `prototype serve` does not open a page, so run `dg prototype open` once. `prototype ui` opens its own page: do not open it again.

**Render checks never open a window.** To check a render on a copy (another chain such as `<chain>-check`, another port), run `dg prototype ui ... --no-open` (or `PROTOTYPE_UI_NO_OPEN=1`), drive it with `dg pw --local open --headless` or `curl`, then `dg prototype stop <check-chain>` before you hand over. Each fresh `prototype ui` server start opens one tab, so a restart after the idle limit opens a second one: close the old tab. A pick made in a tab whose server was stopped is lost, and the page now shows "This prototype server stopped. Your pick was not saved. Ask your agent to reopen it." The code does not block a `-check` chain from opening: a name rule is a guess, so this stays a docs rule.

#### Claim an outstanding pick

**The sentinel is durable: a verdict is never lost, only unclaimed.** The browser Approve (or `prototype confirm`) writes `.selection` and `.notes`. Reject writes `.reject`. They outlive the `wait` process, a backgrounded shell, a compacted context, and the session. Both `wait` and `status` check the file before they block, so a click made while nothing listened is still there.

**Re-check on every re-entry to an outstanding prototype**: a backgrounded `wait` that may have died, a session resumed from a handoff note, a compacted context, or a new agent that inherited the work. Do it before relaunching a waiter or reopening the browser, or you ask for a decision the user already made.

For a page that `prototype ui` serves, check and claim with the chain key. `prototype status` from another directory could print `pending` while the decision is stored, but a session chain key avoids that:

```sh
dg prototype status <chain>
dg prototype wait <chain> --timeout=1
```

The second command consumes the decision. After a claim, `status <chain> --json` keeps reporting it for that round: `status` is the variant (or `rejected`, `more`), `decision` is its kind, and `claimed` holds `status`, `variant`, `notes`, `round`, and `claimedAt`. It reads `pending` again once the next round starts. Use `prototype status <name>` with no session only for a hand-wired page.

**A claimed pick is the user's decision; act on it with no confirmation question.** The sentinel is the user's real input by construction — nothing a human did not click or type reaches it (`confirm --selftest` writes to `<name>-selftest`, never `<name>`; see local-build.md). Do not re-ask "did you mean to pick B?" once `wait` or `status` reports it. The only reliability work is getting a real pick noticed at all, which "Someone must end up waiting" above and `--require-pending` exist for.

**Do not rely on a live foreground `wait` surviving the session.** If you background it, or hand the prototype off while a pick is outstanding, leave a breadcrumb. Record the prototype name and the literal `dg prototype wait <name>` command both in the handoff note and in `NOTES.md`. A note that only says "awaiting the user's pick" strands the selection.

**The CLI writes the acceptance record when it claims an approve.** `prototype wait` and `prototype ui` write `<sandbox>/accepted.json` (gitignored) with the variant, round, notes, and a layout fingerprint. They also write six reference screenshots to `<sandbox>/accepted/`. The decision clients send the page URL, so the claim can open the page in a local browser and read the controls under the feature root. Stdout does not change. One stderr line names the record and either `6 readings` or `skipped: <reason>` with the repair command. While `wait` is still reading the layout, `accepted.json` holds `recording in progress (pid N)`, and `prototype status <name> --json` reports the same. The record is final only when `wait` exits. If that pid exits first, or the recording is more than five minutes old, the record reads `recording interrupted: recorder pid N exited before the fingerprint finished` with the repair command.

**Read the exit code of `wait`.** Exit 0 is a decision. Exit 124 is a timeout: stdout says `timeout, still pending` (or `{"status":"timeout","pending":true}` with `--json`) and the pick is still pending. `wait` prints the pick on stdout right after the claim, before the fingerprint step, so a slow or broken browser never costs you the pick. The fingerprint step is bounded at 60 seconds and closes the browser it started. On that bound, `accepted.json` says `timed out after 60s`, stderr gives the repair line, and `wait` exits 0, because the claim succeeded. Exit 75 means the approve is recorded but the fingerprint was skipped for a reason you can fix, such as a sign-in redirect. Stderr then has `prototype: fingerprint skipped: <reason>` and one line, `run: dg prototype fingerprint <name> --url=<url> --state=<name>`. Run that line. The pick stays recorded. A terminal `prototype confirm` has no page, so it exits 0. Exit 1 is an error. `prototype await-decision` uses the same codes for a timeout.

**A sub-shape A route behind a login needs a sign-in page.** The capture browser has no session, so the app sends it to its sign-in page, and the record says `found 0 visible [data-verify-root=...]`. When the page redirected, the reason names the redirect path. Give the app a dev-only route that signs in a fake user and sets the session cookie, then pass it to the claim: `dg prototype wait <name> --sign-in=<loopback-url>`, or add `--sign-in` to `prototype fingerprint`. For a login that needs a person, never open a window yourself: tell the user to run `dg pw --local open <url>`, sign in, and run `dg pw --local state save <name>` and `dg pw --local close`. On WSL with no Windows Chrome or Edge, that `open` needs `--wsl-headed` to show a window. The capture then runs headless with that state. For a login that needs a saved browser state, pass `--state=<pw state name>` to `prototype ui`, `wait`, or `fingerprint`. **Store the sign-in when you mount the route**: `dg prototype sign-in <name> --sign-in=<loopback-url>` (or `--state=<name>`) writes `<sandbox>/.signin`, mode 0600. The file holds only the URL and the state name, never a cookie or a secret, so the sign-in URL itself must carry no credentials or tokens. Every later claim and `fingerprint` reads it, so a plain `wait <name>` with no flag still reads the layout signed in. `prototype ui`, `wait`, and `fingerprint` store their own `--sign-in` and `--state` the same way. A flag on `wait` replaces the stored value. The capture opens that URL first in the same browser context for each of the six shots. It waits until the sign-in page sends the browser to a different path, by a redirect or an auto-submitted form, and then opens the prototype URL. The URL must be on loopback with the same origin as the page URL, its redirects must stay on loopback, and it must leave its own path within ten seconds. The CLI never reads, prints, or stores the session cookie, and the sign-in URL is not written to `accepted.json`. For example, an app can map a development-only `/prototype-signin` route that posts a fake user's sign-in form, and the agent passes `--sign-in=http://localhost:5000/prototype-signin`. Do not pass real credentials in the URL.

The capture waits up to two seconds for finite animations on the feature root, its ancestors, and its subtree before it reads the layout, so an opacity entrance animation does not hide the root. An infinite animation is not waited on.

When a pick came with no page URL or no browser, the record says why. Repair it from a running page with `dg prototype fingerprint <name> --url=<loopback-url>`. To record an old prototype that predates the record, run `prototype confirm <name> <key> --source=agent-migrated`, then `prototype wait <name> --timeout=1`, then `prototype fingerprint`. `prototype stop <chain>` marks the latest record final, and `prototype status <name> --json` reports it as `accepted`.

The selected variant is then available as `$variant` for later steps such as `--publish`. The interesting feedback is usually "the header from B with the sidebar from C".

### 5.5 Refine chain

At the pick step, read the result of `prototype wait <name> --json`:

- `approve <key>` with no notes: the chain ends. Go to step 6. In a series, this approval moves to the next prototype in the same tab instead.
- `approve <key>` with notes: the winner is the base of the next round. Build N new variants from it. Change only what the notes ask. Keep everything else in the base exactly as it is, and do not apply "radically different" to the unchanged parts. Run the next round in the same tab.
- The user types `tweak <key>: <note>`: apply the note to that variant in place in the current round. Build no new variants, start no new round, and do not end the chain. Append the note to the round's `tweaks:` list in `NOTES.md`, bump the reload token, and show the variant again. The viewer has no matching action, so `tweak` is a typed verb only.
- The user says "done" or "stop": the chain ends with the last picked variant. Run `dg prototype stop <chain>`, then go to step 6.
- Reject: rework the same round.
- `more`, with or without a note: build N new variants, with keys that continue from the last round. A note steers them and never lowers the count. With `-o`, build one per name unless the note says otherwise. Show them in a new round on the same tab, and offer the previous round as context.

**Same tab across rounds.** With `prototype ui`, one chain is one server, one port, and one tab. Give every round the same chain key (the plan `slug`, or the manifest's chain value). To run round N+1, write its plan and run `prototype ui` again. It reuses the running server, bumps the reload token, and the open tab reloads in place. It opens no new tab and blocks for the next decision. After an approve with notes, the tab shows "Building the next round from `<key>`" and keeps polling. To end the chain, approve with no notes (the tab closes and the server stops) or run `prototype stop <chain>`. Do not start a second server for a later round. The newest `ui` run owns the chain. An older `ui` or session `wait` process still blocked on it exits with `{"status":"superseded"}` and exit 125, and claims nothing, so the new waiter gets the pick and the record's round count stays right. The record directory stays the one the first round chose while the prototype name stays the same, so a round started from another directory still appends to the same `accepted.json`. A round that renders a different prototype name switches to that prototype's record directory. `path`, `confirm`, and the other sentinel commands given a chain key use the session's directories, never a per-process scratch bucket.

**Storage and `lineage.md`.** Keep each round in its own folder in the prototype's sandbox:

```
<name>/lineage.md
<name>/round-1/
<name>/round-2/
```

Each round folder holds its variants. Copy the previous winner into `round-N/base/` before you build, so every round can be rebuilt. For sub-shape A, the variant files stay in the app source with `prototype` and the round number in the path. Copy them into the round folder too.

`lineage.md` records one `## round-N` block per round, no wrapping heading. This is the same file and format the `--ext` mode writes (see [contracts.md](contracts.md) and [extension.md](extension.md) step 7):

```
## round-2
- base: round-1 C
- variants: A B C D E
- picked: B
- note: organize the buttons
- tweaks:
  - round the corners
- status: open
```

Write the block when the round starts. Fill `picked` and `note` when the user picks. Add the `tweaks:` list on the first tweak, one line per note, in order. Set `status: done` on the round that ends the chain. A round with a note stays `open` until the next round starts. Add the note to `lineage.md`, never to a second index. Keep `NOTES.md` for the question and the final answer, not for round history.

**Migrating an older prototype.** A prototype folder from before `lineage.md` existed keeps its round history in `NOTES.md` under a `## Rounds` heading, with `### round-N` headings. Read that section once, the same way `-c` below does, and write it into a new `lineage.md` on the next round; drop the legacy section from `NOTES.md` in the same pass.

**Flags in a chain**

- `-n` applies to every round, and so does the default of 5. `-o` names only round 1.
- `--self-contained` carries through all rounds.
- `--publish` publishes only the final approved variant, after the chain ends.
- `--light`: say at the start, "This chain is in scratch and is lost on reboot."
- Bump the reload token after each round starts so the open tab shows the new variants. `prototype ui` does it for you when the chain key matches.

**Series.** For a planned set of prototypes, run each with `--series` and one shared `--chain=<series>`. An approve with no notes then keeps the tab and server. The page shows "Loading the next prototype" and keeps polling. The next `prototype ui <next> --series --chain=<series>` re-renders into the same server and the same tab reloads. Rounds inside one prototype work as usual. Run `prototype stop <series>` after the last pick.

**Resume with `-c` or `--continue [<name>]`**

1. Without a name, read `lineage.md` in each prototype folder under `.agents/prototype/` and keep the chains whose last round has `status: open`. When a folder has no `lineage.md` but its `NOTES.md` still carries a legacy `## Rounds` heading, read the rounds from there instead (and migrate them into a new `lineage.md` on the next round, per "Migrating an older prototype" above). Show the name, round number, last note, and age. One chain: use it. Two or more: ask the user to choose.
1. With a name, use that chain.
1. If the folder is missing, say so. For a `--light` chain, say it was lost on reboot or by the scratch cleanup. Do not rebuild it from memory.
1. Run `prototype status <name>` first (see "Claim an outstanding pick"). If a pick is waiting, claim it and start the next round.
1. If no pick is waiting and the last round has variants, show that round again. If its variants are not built, build them from the base in `NOTES.md`.

Do not add branching or a way back to an earlier round. Each round starts from the previous winner only.

### 6. Capture the answer and clean up

Once a variant has won, write down which one and why (commit message, ADR, issue, or `NOTES.md` when running unattended). Then:

- **Sub-shape A**: delete the losing variants and the switcher, and fold the winner into the existing page.
- **Sub-shape B**: promote the winning variant to a real route, and delete the throwaway route and the switcher.

Wait to clean up until `accepted.json` holds a fingerprint or an explicit skip reason that you reported to the user.

Do not leave variant components or the switcher in the repo. They rot fast and confuse the next reader.

## Motion and animation variants

When the question is how something should move, the variants are timing curves, not layouts. The process above applies, with three additions.

- **Judge it against real chrome.** Inline a real screenshot of the host page as the stage background (`background-image: url(data:image/jpeg;base64,...)`, no live app needed). A 300 ms transition reads differently over real density than over a blank div.

- **Add a replay control, not only navigation.** The first-paint entry fires once per load. Reset to the origin position with the transition disabled, force a reflow, re-enable it, then re-trigger inside a double `requestAnimationFrame`. One frame still races the style write in some browsers.

  ```js
  el.style.transition = "none";
  place(originCorner, false);
  void el.offsetWidth;
  el.style.transition = prevTransition;
  requestAnimationFrame(() => requestAnimationFrame(() => place(targetCorner, true)));
  ```

- **Honor `prefers-reduced-motion: reduce` in every variant** with one global override:

  ```css
  @media (prefers-reduced-motion: reduce) {
    #el { transition: none !important; animation: none !important; }
  }
  ```

The decision bar is unchanged. Capture the backdrop in both modes, one capture each, swapped by the `html.dark` class the toggle drives. With one capture the toggle lies: the chrome stays light while the bar goes dark.

## Anti-patterns

- **Variants that differ only in color or copy.** That is a tweak, not a prototype. Real variants disagree about structure.
- **Sharing too much code between variants.** A shared `<Header>` is fine. A shared `<Layout>` defeats the point.
- **Wiring variants to real mutations.** Read-only prototypes are fine. If a variant must mutate, point it at a stub.
- **Promoting the prototype to production.** The variant code was written under prototype constraints. Rewrite it properly when you fold it in.

## Refine chain: summary and example

`approve C` with no note ends the prototype. `tweak C: <note>` edits C in place in the current
round, builds no new variants, and shows C again for a pick. `approve C: <note>` makes C the base
of a new round: `-n` new variants that change only what the note asks. Every round shows in the
same browser tab: reuse one chain key. The chain ends on an approval with no note, or on "done"
or "stop" (`dg prototype stop <chain>`). Resume a later session with `/dg:proto -c`.
`dg prototype status <name>` is the one command for checking a pick, in every
shape: local, a chain, a series, in-app, and an unclaimed `--ext` verdict.

**Series exception.** When prototypes run one after another (a planned set, such as one screen per
prototype), keep the same tab for the whole set: run each with `--series` and one shared
`--chain`. An approval with no note then reloads the same tab with the next prototype instead of
closing it. Run `prototype stop <chain>` after the last one.

Example, a form and then its buttons:

1. `/dg:proto signup form` builds round 1, variants A to E.
2. `approve C: organize the buttons` builds round 2: five variants of C with only the buttons changed.
3. `approve B: tighten the spacing` builds round 3 from round 2 B.
4. `approve D` ends the chain. `--publish` publishes round 3 D only.

## Choosing a branch

The three branches produce very different artifacts. A single state machine or data model is
logic. One page or component whose look is in question is UI. A multi-workflow feature or plan
whose question is whether the workflows cohere end to end is plan. A prompt that points at a
plan or spec file, or says "prototype this plan", is the plan branch. When it is ambiguous and
the user is not reachable, choose the branch that matches the input (a backend module is logic,
a page is UI, a plan or spec is plan) and state the assumption at the top of the prototype.
