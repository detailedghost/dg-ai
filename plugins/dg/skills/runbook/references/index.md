# INDEX.md format

`INDEX.md` sits in the runbooks folder. It holds one dense list with one row per runbook. The skill adds or updates the row each time it writes a runbook.

## Row

Each row is one list item with three lines:

```markdown
- [Report export](report-export.md) - Export reports to CSV for support staff.
  `service:billing-service` `team:payments` `env:prod`
  Owner: team-payments, #payments-oncall - verified 2026-01-15
```

- Link the title to the runbook file, relative to `INDEX.md`.
- Copy `purpose` from the front matter.
- Write each tag as inline code `key:value` on the second line.
- Write the owner and `last_verified` on the third line.
- Add `(stale)` after the date when `last_verified` is more than 90 days before today.

## Order

Group the rows under a `##` heading for each `team` tag value. Sort rows by title inside a group. Put runbooks with no `team` tag under `## Other`.

## Rebuild

`--index` reads the front matter of every `*.md` file in the folder except `INDEX.md`. It rebuilds the whole list and drops rows with no file.

After the rebuild, `--index` syncs every runbook in the folder that has a `urlSink`, per `confluence.md`. Leave runbook text unchanged. Print one line per runbook: `synced <path>` or `skipped <path>: <reason>`. When the Atlassian MCP is not registered, print the skip notice one time, not once per runbook. Then list the runbooks that did not sync.
