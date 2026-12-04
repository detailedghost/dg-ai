# Standup sources

Run each command as written. Replace the angle brackets with real values.

## GitHub commits

```bash
LOGIN="$(gh api user --jq .login)"
gh search commits --author="$LOGIN" --author-date="<previous>..<date>" \
  --json repository,commit,sha --limit 100
```

- The range holds only the days to report, so a past `--date` never pulls in later commits and the 100-result cap is spent on the right days.
- Group by `repository.fullName`. Use the short repo name as the heading in the draft.
- Drop merge commits and dependency bumps. Fold them into one line: "Batch dependency upgrade".
- Drop tiny docs and style commits unless they are all the user did in a repo.
- Write one plain line per feature or fix. Do not copy commit subjects. Say what a person gets, not what files changed.
- A commit dated on or after the standup date goes under Today, not Yesterday.

## Open pull requests

```bash
gh search prs --author=@me --state=open \
  --json repository,title,isDraft,updatedAt
```

- Updated since `previous`, not a draft: "Today: get <title> reviewed".
- Draft: a Today work item, "Finish <title>".
- Older and not a draft: leave out, unless the user asks.

## Jira

Use the Atlassian MCP only when it is connected. Otherwise skip.

1. Call `getAccessibleAtlassianResources` once and take its `cloudId`.
2. Call `searchJiraIssuesUsingJql` with this JQL, and ask for `key` and `summary`:
   ```
   assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done
   ```
3. Offer the items as Today work, as `KEY summary`.
4. For a theme, add `AND text ~ "<theme>"` and show the matches. Ask the user to confirm which ones to keep.

## Blocks

Ask: "Any blocks?" The default is `None`.
