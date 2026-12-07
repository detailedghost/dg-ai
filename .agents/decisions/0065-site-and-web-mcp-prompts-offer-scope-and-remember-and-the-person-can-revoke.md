---
covers: ["pkg/extension/lib/background/grant-store.ts","pkg/extension/lib/background/site-allow-prompt.ts","pkg/extension/lib/background/webmcp-approval.ts","pkg/extension/lib/features/prompt-page.ts","pkg/extension/lib/features/webmcp-grants.ts","docs/pw.md","docs/webmcp.md"]
---

[ADR 0065](../../docs/adr/0065-site-and-web-mcp-prompts-offer-scope-and-remember-and-the-person-can-revoke.md)

- Keep every remembered grant, site or tool, in `grant-store.ts`. Sign it and bind it to a live nonce.
- Check order for site and tool: session allowlist, shared grants, group grant, all-sessions grant.
- A remembered or shared PHI grant sets the session PHI flag. Page reads stay refused.
- Refuse this session + 30 days when there is no group key. Never store it.
- Clip the deny reason at 300 characters, strip control characters, quote it. No reason keeps the old text.
- List site grants in the grants panel with Revoke. Revoke removes the entry and its nonce.
