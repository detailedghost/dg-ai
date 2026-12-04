# Runbook template

One runbook per feature or service. Fill every section. Write "None." for an empty one.

## Front matter

```yaml
---
title: Report export
purpose: Export reports to CSV for support staff.
owner: "team-payments, #payments-oncall"
last_verified: 2026-01-15
tags:
  - service:billing-service
  - team:payments
  - component:export
  - env:prod
urlSink: confluence://ENG/Report Export Runbook
---
```

| Field | Rule |
|---|---|
| `title` | The feature name. |
| `purpose` | One sentence. |
| `owner` | The team, then the on-call channel. Quote the value, because `#` starts a YAML comment. |
| `last_verified` | The date (YYYY-MM-DD) someone last checked the runbook against the system. |
| `tags` | `key:value` items. Keys: `service`, `team`, `component`, `data_source`, `env`, `type`. Repeat a key for more values. |
| `urlSink` | Optional. Where the runbook syncs. See `confluence.md`. |

## Body

Start with a short contents list that links each section. Then write these sections in this order.

## What it does and who uses it

Two or three sentences. Name the users and the systems it touches.

## Config and secrets

A table: name, kind, where it lives, what it controls. Cover environment variables, Terraform variables, Terraform Cloud workspaces and identity-provider groups. Name where each value lives, never the secret value.

```markdown
| Name | Kind | Lives in | Controls |
|---|---|---|---|
| `cutoff_date` | Terraform variable | `billing-service` workspace, prod | First date the job reads |
| `int-{env}-app-report_viewers` | Identity-provider group | Identity provider | Who can open the report |
```

## Deploy

State the release order. Then list each manual pre-release step as a numbered checklist (`1. [ ]`).

## Verify

List the production checks: monitoring queries, monitors, log searches and UI checks. Give the expected result for each.

## Operate

List routine tasks, schedules and manual runs. Give each as a short procedure.

## What to do on errors

One entry per error. Use this shape:

```markdown
### `403 report_forbidden`

- Severity: Low | Medium | High
- Meaning: what the error says about the system.
- Check: the exact place to look.
- Fix: the steps to clear it.
```

## Roll back

Give the numbered steps that undo a release. Say which data steps cannot be undone.

## FAQ

Group the questions by topic with a `###` heading for each topic.

## Owners

Name the team, the on-call channel and the escalation path.
