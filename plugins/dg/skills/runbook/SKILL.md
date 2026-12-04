---
name: runbook
description: 'Write or update a feature runbook and its INDEX.md, then sync it to a urlSink: /dg:runbook [target] [--update] [--index] [--sync].'
---

# Skill: runbook

A runbook tells an on-call dev how to configure, ship, check, run and fix one feature or service. Write for the dev who reads it at 2 AM during an incident. This skill needs no CLI.

## Usage

**Usage:** `/dg:runbook [<feature or path>] [--update] [--index] [--sink [<target>]] [--sync]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--update` | none | Edit the existing runbook. Keep its front matter and refresh `last_verified`. | off |
| `--index` | none | Rebuild `INDEX.md` from the front matter of every runbook, then sync each runbook that has a `urlSink`. Write no runbook text. | off |
| `--sink [<target>]` | none | Create a sink: a Confluence page URL or `confluence://SPACE/Page Title`. With no value, ask for the space and title. Create the page when it is missing, write `urlSink` into the front matter, then sync. Ask before replacing a different `urlSink`. | off |
| `--sync` | none | Sync the runbook to its existing `urlSink` now. Do not rewrite the runbook. Fail with a message that names `--sink` when there is no `urlSink`. A run that writes or updates a runbook with a `urlSink` syncs without any flag. | off |

## Steps

1. Find the folder. In a git repo, run `git rev-parse --show-toplevel` and use `docs/runbooks/` at that root. Create it when it is missing. Never fall back to another folder. Outside a git repo, ask the user for a folder. Name the file `<folder>/<slug>.md`. The slug is the feature name in kebab-case.
2. Read the code, config, Terraform, CI and release files for the feature. Take each fact from a file. Ask the user only for what no file holds, such as the on-call channel.
3. Write the runbook from `references/template.md`. Name where each secret lives. Never write a secret value.
4. Add or update the feature's row in `<folder>/INDEX.md`, per `references/index.md`. `--index` rebuilds every row, then `--index` also syncs every runbook in the folder that has a `urlSink`. Report each runbook as synced or skipped with the reason.
5. For `--sink`, follow the sink steps in `references/confluence.md`. Otherwise, when the front matter has a `urlSink` link, sync per `references/confluence.md` every time this skill writes or updates the runbook. This needs no flag. `--sync` is only for a sync with no write. Without a `urlSink`, do not sync.
6. Show the file paths. Show the sync result. If the sync did not happen, say so plainly.

## Writing rules

- Write in ASD-STE100 Simplified Technical English with American spelling.
- Use the active voice. Give one instruction per sentence.
- Start each step with a verb. Number the steps of an ordered procedure.
- Tag every code block with its language.
- Keep company, client and person names out of examples unless the repo already uses them.

## References

| File | Load when |
|---|---|
| [references/template.md](references/template.md) | Writing or updating a runbook. |
| [references/index.md](references/index.md) | Writing or rebuilding `INDEX.md`. |
| [references/confluence.md](references/confluence.md) | The front matter has `urlSink`, or `--sync` is set. |
