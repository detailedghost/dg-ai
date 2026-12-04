---
name: standup
description: 'Draft a daily standup from GitHub commits, open PRs, the Outlook calendar and Jira, then copy it: /dg:standup [--date YYYY-MM-DD] [--teams|--slack].'
allowed-tools: Bash(dg:*), Bash(gh api user:*), Bash(gh search:*), searchJiraIssuesUsingJql, getAccessibleAtlassianResources
---

# Skill: standup

Build a standup note with Yesterday, Today and Blocks. Gather from each source that works, draft, let the user edit, then copy with `/dg:format`. Nothing in this skill names a real site, person or company. Site values come from config or from the machine at run time.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg standup --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" standup --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor standup format stash.

## Usage

**Usage:** `/dg:standup [--date YYYY-MM-DD] [--markdown | --teams | --slack]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--date` | none | Standup date. "Yesterday" is the workday before it. | today |
| `--markdown` | none | Copy normalized Markdown as plain text. | on, when no target flag is given |
| `--teams` | none | Copy Teams rich text through `/dg:format`. | off |
| `--slack` | none | Copy Slack text through `/dg:format`. | off |

Use only one of `--markdown`, `--teams` and `--slack`.

## Steps

1. Get the dates: `dg standup --date <date>` (leave out `--date` for today). It prints JSON with `date`, `title` and `previous`. "Yesterday" is `previous`: Friday when the date is Monday. Do not work out dates by hand.
2. Gather the sources in `references/sources.md`. Run the independent ones in parallel. Skip a source that fails. Say which one you skipped.
   - GitHub commits since `previous`.
   - Open pull requests.
   - Outlook calendar, in `references/calendar.md`.
   - Jira sprint items, when the Atlassian MCP is connected.
3. Ask the user for Blocks. Offer "None" as the default.
4. Write the draft in the shape of `references/sample.md`. Use plain words. One line per feature, never a commit subject. Nest items under their project or repo.
5. Show the draft. Take edits and apply them. Ask once for approval. Nothing touches the clipboard before the user approves.
6. Save the approved draft with `dg stash -u standup .md`. Run `/dg:format` on that file with the user's target flag, or with no flag for Markdown. Show the preview that it prints.

## Privacy

- Never output attendee names, organizer names or the account name. Keep only the meeting title.
- Keep company, site and repo names out of this skill and out of the sample. Take them from config or from the user's own data.
- Read an Outlook host from config: `dg config get plugins.standup.settings.outlook_host`. When it is empty, ask the user once for the host, then offer to save it with `dg config set plugins.standup.settings.outlook_host <host>`.

## On Failure

- No source answered: show an empty template and ask the user to fill it.
- `gh` not signed in: tell the user to run `gh auth login`, then skip GitHub.
- Calendar not reachable: ask the user for the meetings in one line.
