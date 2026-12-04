---
name: format
description: 'Copy Markdown to the clipboard as tidy Markdown (default), Teams rich text, or Slack text: /dg:format [--teams|--slack] [file|-] [--print].'
---

# Skill: format

Turn Markdown into a message that you can paste. The CLI does the conversion: `dg format`. Do not convert by hand.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg format --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" format --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor format stash.

## Usage

**Usage:** `/dg:format [--markdown | --teams | --slack] [--print] [file | -]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--markdown` | none | Copy normalized Markdown as plain text: `-` bullets, 2-space nesting, no trailing spaces, one blank line between blocks. | on, when no target flag is given |
| `--teams` | none | Copy rich HTML for Teams. Plain-text Markdown goes with it as the fallback. | off |
| `--slack` | none | Copy Slack text (mrkdwn). | off |
| `--print` | none | Print the result to stdout. Do not touch the clipboard. | off |
| `file`, `-` | none | Read this file, or stdin. In the skill, no operand means the last assistant message. | last message |

Use only one of `--markdown`, `--teams` and `--slack`.

## Steps

1. Find the input. Use the file the user named. With no file, use the text of your last message.
2. For message text, save it to a file, so quotes and `EOF` lines cannot break the command:
   ```bash
   dg stash -u format .md
   ```
   Write the text to the path that it prints. Skip this step when the user gave a file.
3. Run the conversion with the user's flag, or none for Markdown:
   ```bash
   dg format --teams "<file>"
   ```
   Add `--print` only when the user asked for it.
4. Show the preview that the command prints. Tell the user the message is on the clipboard and which target it is for. Do not paste it for them.

## What each target does

| Target | Converts | Clipboard |
|---|---|---|
| Teams | `#` to `<h1>`, `##` to `<h2>`, `- ` to a list, `  - ` to a nested list inside its parent item, `**x**` to bold, links to `<a>`. HTML is escaped. | HTML and plain text together on WSL and macOS. Wayland and X11 hold one type, so HTML only. |
| Slack | Headings to a `*bold*` line, `**x**` to `*x*`, `_x_` italic, `~x~` strike, `•` bullets, `◦` nested with 4 spaces, `[t](u)` to `<u\|t>`. | Plain text. |
| Markdown | Normalizes only. | Plain text. |

Slack may paste the `<u|t>` link form as literal text in the message box. Tell the user if links look wrong.

## On Failure

- "no clipboard tool found": relay the install hint. Offer `--print`, then the user can copy from the screen.
- "no Markdown to format": the input was empty. Check the file or the message text.
- "pass only one of": remove the extra target flag.
