---
name: demo
description: Produce a guided demo that plays in a local browser (the default, no extension). Pass --ext to use the extension. Use to demo, show off, walk through, or record.
---

# Guided-tour demo

Turn a feature or PR into a demo. **Local mode always records.** It has no start
screen, no review, and no walkthrough. Write a plan, verify it, run it, and report
the MP4 path. `--ext` keeps the interactive extension tour.

## Step 1 — Write the plan

Read the relevant code first. Write the tour as a Markdown plan: YAML frontmatter, an
optional `## Setup` list, and a required `## Steps` list. Never hand-write JSON.

```markdown
---
title: How to use Google
startUrl: https://www.google.com
intro: "Demo | How to use Google | A two-minute tour"
outro: "Done | That is the basics | Thanks for watching"
---

## Steps

1. **Welcome to Google** — This quick tour shows the basics. `4s`
2. **The search box** `textarea[name="q"]` @type="cute puppies" — Type a query. `4.5s`
3. **Open results** `a#more` @click → https://www.google.com/search — Navigates, then highlights. `3s`
```

A step is `N. **title** [`selector`] [→ navigate-url] [action] — body [`timing`]`.
The timing is `4s`, `500ms`, or a bare ms count. Keep bodies short.
The recorder clicks and types for real: use `@click` and `@type="..."`. Full grammar: [references/authoring.md](references/authoring.md).

`intro` and `outro` are `"Eyebrow | Title | Detail"`. The intro defaults to the eyebrow
`Demo` and the plan `title`. No outro plays unless you set one.

### Credentials

Type a secret with `@type="$DG_DEMO_VELORA_PW"`. Only `$DG_DEMO_*` variables resolve, and
only into password fields. Any other `$NAME` that looks like a variable fails validation,
and a `$DG_DEMO_*` fill aimed at a non-password field fails the run. The plan never holds
the value. Logs and results never print it. In a recorded step, an unset variable refuses
with exit 2: `demo: set $DG_DEMO_VELORA_PW or move the login to ## Setup`.

### Setup steps, when the tour needs prerequisite state

Use `## Setup` only for state the tutorial can't reach on its own, such as a login,
seeded records, or a feature flag. Keep `includeSetup: false` (the default) unless the
human asks to show the preparation. Setup runs first in an unrecorded context and hands
its login to the recording. **video narration and capture start only after that handoff**, so a recording
never contains the preparation. With `includeSetup: true`, setup steps become the
leading tutorial steps. The human types credentials, MFA codes, and CAPTCHA answers.
Never put those values in a fill action. Use `@type="$DG_DEMO_VELORA_PW"` for a password instead.

Every browser step runs headless: `dg demo --verify`, the setup, and the recording. Pass `--headless` to any `dg pw open` check. A visible window opens at most once, only for a sign-in the human must type (the case below), and it closes before the recording starts. Show the finished video in the human's own browser with the OS opener, never in a Playwright window.

If a setup fill names an unset variable, a headed window opens and shows
"Type it here, then continue." The human types the value there. Then the run goes on
after a navigation, after the human presses Enter in the field, after the field loses
focus with a value in it, or when the next setup step's selector appears. If the page
navigated during the wait, the run skips each later setup step whose selector does not
show within 2 s and prints `skipped setup step N after the sign-in`. A headless-only plan, such as WSL without `--windows` or
`--wsl-headed`, refuses this case with exit 2.

## Step 2 — Verify, then record

Write the plan to `/tmp/ai/demo/tour.md`. Install the CLI when it is missing:

```bash
dg demo --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" demo --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

On Windows PowerShell, pipe the raw `bootstrap.ps1` to `Invoke-Expression`.
If a step fails, run dg doctor demo install rerun pw.
The `demo doctor` subcommand checks the browser, `ffmpeg`, and `ffprobe`.

Walk the plan first, so you hit a bad selector before the human does. Run `dg demo --verify /tmp/ai/demo/tour.md`. It drives the recorder in a dry run
and prints `{"ok": boolean, "findings": [...]}`. A finding is `selector-unresolved`,
`env-unset` (it names the variable), `plan-unreadable`, or `harness-error`.
A click that submits a form and navigates is fine. Fix and rerun, at most 3 passes; surface a finding you cannot fix.

Then record:

```bash
dg demo /tmp/ai/demo/tour.md
```

Add `-n` only when the human asks for voice. The command starts the recorder and returns.
Run `dg demo status <slug>` until it prints the result. The result holds the MP4 path. Report that path to the human.

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--ext` | none | Play through the dg-ai-extension in the human's own browser. Needs the extension. | off (local is the default) |
| `--video` | none | Accepted and ignored. Local mode always records. | off |
| `--narration` | `-n` | Switch, no value. Adds a Kokoro voice (`af_heart`) to the captions. | off (captions only, silent video) |
| `--out <path>` | none | Where the MP4 goes. Must end in `.mp4` and sit outside a git work tree. | `<cacheDir>/demos/<slug>/<slug>-<stamp>.mp4` |
| `--browser <name>` | none | `chrome`, `msedge`, or `chromium`. Skips the browser finder. | first found |
| `--windows` | none | WSL: drive the Windows browser over CDP. | on when a Windows browser exists |
| `--wsl-headed` | none | WSL: headed browser inside WSL (experimental). Agents never pass `--wsl-headed` unless the human asks. | off |
| `--timeout <min>` | none | Minutes before the recorder stops. | 30 |
| `--verify <plan>` | none | Dry-run the plan and print findings JSON. Local unless `--ext`. | off |
| `--print` | none | `--ext` only: print the marker URL. | off |
| `--edit` | none | `--ext` only: open the review panel first. | off |
| `--attach-pr <pr>` | none | Skill flag, not a CLI flag: after the run, attach the video to a GitHub PR. See [references/attach-pr.md](references/attach-pr.md). | off |

Local-only flags with `--ext` exit 1.

## Browser mode

Local mode records with its own Playwright recorder and stays local in every
`pw.mode`, so video never drives the human's real profile. `auto` never switches
`demo`. `--ext` plays in the agent's tab group, and the first visit to each new site opens
the allow popup.

One finder picks the browser: `DG_BROWSER` as a binary path (`DG_VERIFY_BROWSER` is an alias; `DG_BROWSER` is never a mode word), then Chrome, Edge, Brave, Chromium, Vivaldi, Chrome for Testing, the usual app folders,
then the downloaded Chromium. Last, it suggests `dg pw install-browser`.

On WSL, `demo` drives the Windows browser by default, else headless Chromium inside WSL.
The Windows browser opens a remote-debugging port on 127.0.0.1 during the run; pass
`--browser chromium` for no port. See
[ADR 0029](https://github.com/detailedghost/dg-ai/blob/master/docs/adr/0029-local-demo-player-wsl-debug-port.md).

## Output and narration

The output is an MP4: H.264, 1440x810, 30 fps, checked with `ffprobe`. It needs
`ffmpeg`. Without it, the raw webm stays, with a sidecar `.wav` when narrated, and the CLI warns.

The voice model downloads on the first voiced run (about 86 MB, pinned revision), and the
CLI checksum-verifies the asset zip. The recorder makes the voice before the recording, on
a page it controls, so a site Content Security Policy cannot block it. The overlays are plain
DOM, so a strict policy does not block them either. Offline, the run falls back to captions.

## Replay and extension

Every run saves `<cacheDir>/demos/<slug>/<slug>.demo.md`. Replay it with
`dg rerun <path-to>.demo.md`. Add `--ext` to `demo` or `rerun` to play through
the extension: [references/extension.md](references/extension.md).
