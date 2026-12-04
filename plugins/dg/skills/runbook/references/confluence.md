# urlSink

`urlSink` in the front matter names where a runbook syncs. The scheme prefix picks the sink. Every write or update of a runbook with a `urlSink` syncs it. Only `confluence://` and a Confluence page URL work today. A new sink adds a new prefix and a new reference file. Skip an unknown prefix and say so.

## Forms

- `confluence://SPACE/Page Title` names a space key and a page title.
- A Confluence page URL names an existing page.

## Create a sink (`--sink`)

1. Take the target from the flag. With no value, ask for the space and the title, and build `confluence://SPACE/Page Title`.
2. When the runbook has a different `urlSink`, ask before you replace it.
3. Write the `urlSink` into the front matter, then run the steps below. The page is created when it does not exist.

## Sync now (`--sync`)

When the runbook has no `urlSink`, stop with the message "This runbook has no `urlSink`. Run /dg:runbook <path> --sink <target> to create one." Otherwise run the steps below and leave the runbook text unchanged.

## Steps

1. Check that the Atlassian MCP is registered in this session. If it is not, do not fail the run. Print "Skipped: the Atlassian MCP is not registered". Then say that the sync did not happen and that the local file and the Confluence page now differ. Tell the user to register the MCP (`claude mcp add --transport http atlassian <url>`, then sign in with `/mcp`). Use the Atlassian endpoint that offers `searchConfluence` and `createConfluenceContent`. The older endpoint names its tools differently and to run `/dg:runbook <path> --sync`. Print this notice one time per run, even when many runbooks sync, and list each runbook that did not sync. Then stop.
2. Call `getAccessibleAtlassianResources` for the `cloudId`.
3. Resolve the page ID. For `confluence://`, call `searchConfluence` with the space and the exact title. For a URL, take the ID from the URL. Read the page with `getConfluenceContent` and `detail="full"`. Keep the `snapshotToken` it returns. When the search finds no page, go to step 4 to create it.
4. When the page exists, call `updateConfluenceContent` with the new body and that `snapshotToken`. When it does not, call `createConfluenceContent` in the space.
5. Send the runbook body as the page body. Leave the front matter out. Tags become labels: send each tag as one label, written as `key-value` when the label rules refuse a colon.
6. On success, write `synced_at` (ISO time) and `synced_url` (the page link) into the front matter.
7. On a failure, print the error, leave the front matter alone and continue.
