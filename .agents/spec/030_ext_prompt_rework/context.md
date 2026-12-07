---
feature: "Extension site and approval prompts (prototype N)"
feature_snake_case: "ext_prompt_rework"
date: "2026-12-07"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: "/home/detailedghost/code/worktrees/dg-ai-ext-prompt-rework/.agents/spec/030_ext_prompt_rework"
plan_path: "/home/detailedghost/code/worktrees/dg-ai-ext-prompt-rework/.agents/spec/030_ext_prompt_rework/plan.md"
slices:
  - id: 1
    name: "grant-model"
    depends_on: []
    files:
      - "pkg/extension/lib/background/grant-store.ts"
      - "pkg/extension/lib/background/site-allow-prompt.ts"
      - "pkg/extension/lib/background/approval.ts"
      - "pkg/extension/lib/background/webmcp-approval.ts"
      - "pkg/extension/lib/background/session-control.ts"
      - "pkg/extension/lib/background/pw-ext.ts"
      - "pkg/extension/lib/background/daemon-link.ts"
      - "pkg/extension/__tests__/grant-store.spec.ts"
      - "pkg/extension/__tests__/site-allow-prompt.spec.ts"
      - "pkg/extension/__tests__/webmcp-approval.spec.ts"
      - "pkg/extension/__tests__/unmask-approval.spec.ts"
      - "pkg/extension/__tests__/pw-ext-site-answer.spec.ts"
    agents:
      primary: null
  - id: 2
    name: "prompt-pages"
    depends_on:
      - 1
    files:
      - "pkg/extension/entrypoints/site-allow/**"
      - "pkg/extension/entrypoints/approve/**"
      - "pkg/extension/entrypoints/prompt.css"
      - "pkg/extension/lib/features/prompt-page.ts"
      - "pkg/extension/__tests__/approve-page.spec.ts"
      - "pkg/extension/__tests__/site-allow-page.spec.ts"
    agents:
      primary: null
  - id: 3
    name: "revoke-docs-adr"
    depends_on:
      - 1
    files:
      - "pkg/extension/lib/features/webmcp-grants.ts"
      - "pkg/extension/lib/features/popup.ts"
      - "pkg/extension/entrypoints/options/**"
      - "pkg/extension/__tests__/webmcp-grants-panel.spec.ts"
      - "pkg/extension/__tests__/popup.spec.ts"
      - "docs/pw.md"
      - "docs/webmcp.md"
      - "docs/adr/**"
      - ".agents/decisions/**"
    agents:
      primary: null
---

## === school pointers ===

- /home/detailedghost/code/worktrees/dg-ai-ext-prompt-rework/.agents/school/security.md
- /home/detailedghost/code/worktrees/dg-ai-ext-prompt-rework/.agents/school/engineering.md
- /home/detailedghost/code/worktrees/dg-ai-ext-prompt-rework/.agents/school/quality.md
- /home/detailedghost/code/worktrees/dg-ai-ext-prompt-rework/.agents/school/tooling.md

## Slice Summaries
