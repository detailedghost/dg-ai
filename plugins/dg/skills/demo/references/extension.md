# Demo through the extension (`--ext`)

Pass `--ext` to play a tour through the dg-ai-extension in the user's own browser.
The plan format is the same as the local flow. See [authoring.md](authoring.md).
Local mode has no tour, start screen, or review. It records an MP4. Only local mode
uses `intro` and `outro`.

```bash
dg demo --ext /tmp/ai/demo/tour.md
dg rerun --ext <path-to>.demo.md
```

## Review panel

`--edit` (with `--ext`) opens the review panel before the tour plays. Local mode has
no review panel.

## Recording

For a video, excluded setup runs first. After the handoff, the user presses
`Alt+Shift+D` (or opens the DeeGee popup and chooses Record demo) to start recording. The tour then
auto-plays and saves `dg-demo/<tour>/<tour>.webm` and
`dg-demo/<tour>/<tour>.demo.md` to the user's Downloads folder.

Recording uses `tabCapture` and an offscreen document, so it works in Chrome and
Edge only. The first narrated run downloads the Kokoro model (about 86 MB). If
synthesis fails, the video still records without voice.

A PHI site refuses the recorder until the person allows it in the extension popup.
A recording that is running is dropped, with no frame kept, when its tab moves to a PHI
site, a PHI frame appears in it, or an allowance ends. The recorder also refuses every
page until the daemon has sent the PHI list to the extension. Local mode has no allowance: `dg demo` refuses a plan that
touches a site in `pw.phi_sites`. Use `--ext` and let the person allow it.

## Verify with the extension

`demo --ext --verify <plan>` walks the plan through the extension harness. It needs
a built extension (`bun run --filter='@dg/extension' build`) and a browser that can
load it. Plain `--verify` drives the local recorder and needs neither.

## Dev checkout

The browser runs the extension, not the CLI. After you change extension code,
rebuild and re-stage it:

```bash
bun run --filter='@dg/extension' build
dg install --local
```

Then reload the extension in `chrome://extensions`. On WSL, the loaded copy is the
Windows staging directory, not `.output/`.
