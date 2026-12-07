# Extension site and approval prompts (prototype N) — Initial Notes

## Purpose
Build the approved prototype N for the extension's site-allow and approval prompt windows. Replace the PHI checkbox with option cards, add independent Scope and Remember choices with a remembered grant model for sites and Web MCP tools, send an optional deny reason back to the agent, and let the person revoke remembered site grants.

## Scope
### Included
- Grant model and storage for the four Scope x Remember combinations, for sites (with PHI carry-over) and Web MCP tools
- Deny reason appended to the agent's refusal text
- Site-allow and approve pages rebuilt in the N design; window sizes 480x600 and 460x560
- The other approvals (values, unmask, password fill, trusted input) use the N layout without duration controls
- Revoke for remembered site grants in the existing grants panel
- docs/pw.md, docs/webmcp.md, and an ADR amending 0045, 0046 and 0060
### Excluded
- Duration choices on the other approvals
- Changes to [pw] phi_sites config enforcement
- Local (non-ext) pw mode
