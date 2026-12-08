# Write and install Web MCP scripts

A Web MCP script gives agents tools on a site. The dg-ai-extension runs it in
the page, and `dg mcp` or `dg pw --ext tools` lists its tools. This page
covers your own scripts and scripts from other people. The approvals and
grants that gate every tool call are in [Web MCP](webmcp.md).

Third-party scripts need Chrome 120 or newer. In Chrome 138 and newer, turn on
**Allow User Scripts** for dg-ai-extension on `chrome://extensions` (Developer
mode in older Chrome). Brave uses `brave://extensions`. Firefox cannot run
them. The Options MCP tab says so when the switch is off.

## What a script looks like

A script is one plain JavaScript file. It runs in the page's own world, after
the extension has made sure `document.modelContext` exists, and it registers
each tool with `registerTool`.

```js
// ==WebMcpScript==
// @name Notion title
// @match https://www.notion.so/*
// ==/WebMcpScript==
document.modelContext.registerTool({
  name: "dg_notion_title",
  description: "Read the title of the open Notion page.",
  inputSchema: { type: "object", properties: {} },
  execute() {
    return document.title;
  },
});
```

- `name` is `dg_<site>_<verb>`. The site is lowercase letters and digits. The
  verb is lowercase letters, digits and underscores. `dg mcp` lists only `dg_`
  tools.
- `execute` must return a string, or a promise of one. Return JSON text for
  structured data.
- The script has the full power of the page and your signed-in session on the
  matched sites. It can read and change anything you can.
- Every tool of a third-party script is in the `each` approval class: the
  browser asks you every time, and no grant is stored.

## Metadata

The header block at the top of the file names the script and its sites.

| Line | Meaning |
|---|---|
| `// @name <text>` | The name in the list, at most 100 characters |
| `// @match <pattern>` | One site the script runs on. Repeat the line for more sites |

The block starts with `// ==WebMcpScript==` and ends with
`// ==/WebMcpScript==`, and nothing but blank lines may come before it. Other
`@` lines are ignored.

A match pattern is `https://<host>/<path>`, where the host may start with
`*.` to include subdomains, such as `https://*.example.com/*`. For local
work, `http://localhost/*` and `http://127.0.0.1/*` also work, on any port.

When you add from a link, paste or file, the extension reads the header and
fills in the name and the sites for you. A name or site list that you typed
first stays as you typed it. Without a header you type them yourself. In all
three ways you can change the sites before you approve.

## Limits

| Limit | Value |
|---|---|
| Script size | 262,144 bytes (256 KiB) |
| Added scripts | 20 |
| Match patterns per script | 10 |
| Name | 100 characters |
| Link | 2,048 characters, `https` only |

## Install your own script

1. Open the extension's Options page, then the **MCP** tab.
2. Select **+ Add script**.
3. Choose **Paste** and enter a name, the sites (one pattern per line) and the
   code. A header in the code fills in the name and sites. Or choose **File** and pick a `.js`, `.mjs` or `.txt` file, then
   enter the sites. The header, if any, fills in the sites and the name; else the
   file name becomes the script name.
4. Select **Add script**. The script is stored but off. Its row opens with the
   stored code.
5. Read the code, then select **Approve**. The extension signs the approval
   against the code and the sites, and the script starts to run.

A changed code or site list voids the approval. The script stops until you
approve it again.

## Install a third-party script from a link

1. Select **+ Add script**, then the **Link** tab.
2. Enter an `https` link to the script file. These work:
   - a GitHub page link such as
     `https://github.com/<owner>/<repo>/blob/<commit>/<path>.js`, which the
     extension turns into the raw file link
   - a raw GitHub link on `raw.githubusercontent.com`
   - a CDN link, such as jsDelivr, unpkg or cdnjs
3. Select **Fetch**. The extension downloads the file once, with no cookies,
   and shows:
   - the name and the sites from the header, which you can edit
   - the size and the `sha256` of the file
   - the address that served it, and a warning if a redirect moved it to
     another host
   - the `dg_` tool names it found, with their approval class
   - the full code it fetched, so you can read it before you approve
4. Select **Approve and store**. The script is stored as a copy with its link
   as its origin, and it starts to run.

The extension refuses a link that is not `https`, a link with a user name or
password, an answer that is not a script or text (for example an HTML page),
and a file over the size limit. The extension asks for no new permission for
this: it already holds access to all sites.

The script never updates by itself. The extension does not fetch the link
again.

## Check a script before you trust it

- **Read the code.** It runs with your session on every matched site. The
  review shows the sites it will run on: remove any you did not expect.
- **Pin a version.** A link to `main`, `latest` or an unversioned CDN path can
  change under you. Use a commit hash in a GitHub link
  (`blob/<commit>/clip.js`) or a version in a CDN link
  (`https://cdn.jsdelivr.net/gh/<owner>/<repo>@<commit>/clip.js`,
  `https://unpkg.com/<package>@1.2.3/clip.js`).
- **Check the sha256.** Compute the hash of the file you reviewed and compare
  it with the one in the review. `sha256sum clip.js` prints it.
- **Check the host.** If the review warns about a redirect to another host,
  stop unless you know why.
- **Know the class.** A third-party tool asks every time. A tool named like a
  built-in tool, such as `dg_outlook_list`, keeps that built-in's class only on
  that built-in's own sites. The badges in a script's row show the class of
  each tool.
- **Keep the list small.** Remove a script you no longer use.

## Update or remove a script

- A pasted or file script: open its row, choose a file under
  **Replace code**, and approve it again.
- A link script: add the link again. That stores a new copy and needs a new
  approval. Remove the old row when the new one works.
- To remove a script, open its row and select **Remove**. It stops at once,
  and its code and approval are deleted.

## Turn built-in scripts off

The built-in scripts, such as Outlook mail and calendar, are the first rows in
the section. They are on by default. Use the switch in a row to turn one off
and on again. A built-in cannot be removed.

Turning a script off stops it, and its tools no longer reach agents. Grants that you made
stay until they end or you revoke them. Each script row lists its grants, with
a Revoke button for each one.
