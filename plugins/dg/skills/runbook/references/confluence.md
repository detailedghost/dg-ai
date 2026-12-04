# urlSink

`urlSink` in the front matter names where a runbook syncs. The scheme prefix picks the sink. Only `confluence://` and a Confluence page URL work today. A new sink adds a new prefix and a new reference file. Skip an unknown prefix and say so.

## Forms

- `confluence://SPACE/Page Title` names a space key and a page title.
- A Confluence page URL names an existing page.

## Steps

1. Check that the Atlassian MCP is registered in this session. If it is not, print "Skipped: the Atlassian MCP is not registered" and stop. Do not fail the run.
2. Call `getAccessibleAtlassianResources` for the `cloudId`.
3. Find the page with `getConfluenceContent`. Search the space by title, or read the URL's page.
4. When the page exists, call `updateConfluenceContent` with the new body. When it does not, call `createConfluenceContent` in the space.
5. Send the runbook body as the page body. Leave the front matter out. Tags become labels: send each tag as one label, written as `key-value` when the label rules refuse a colon.
6. On success, write `synced_at` (ISO time) and `synced_url` (the page link) into the front matter.
7. On a failure, print the error, leave the front matter alone and continue.
