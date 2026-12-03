---
feature: "pw --ext tab group reuse across sessions, in the active window"
feature_snake_case: "pw_ext_tab_group_reuse"
date: "2026-12-02"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: "/home/detailedghost/code/worktrees/dg-ai-tabgroup/.agents/spec/028_pw_ext_tab_group_reuse"
plan_path: "/home/detailedghost/code/worktrees/dg-ai-tabgroup/.agents/spec/028_pw_ext_tab_group_reuse/plan.md"
slices:
  - id: 1
    name: "group-key"
    depends_on: []
    files:
      - "pkg/dg-daemon/src/server/connection.ts"
      - "pkg/common/src/chat-format.ts"
      - "pkg/common/src/group-key.ts"
      - "pkg/dg-daemon/__tests__/server/session-adopt-group-key.spec.ts"
      - "pkg/common/__tests__/group-key.spec.ts"
    agents:
      primary: "dg:js"
  - id: 2
    name: "group-records-survive-close"
    depends_on:
      - 1
    files:
      - "pkg/extension/lib/background/agent-tabs.ts"
      - "pkg/extension/lib/background/daemon-link.ts"
      - "pkg/extension/lib/background/dialog-shim.ts"
      - "pkg/extension/lib/background/site-allow*.ts"
      - "pkg/extension/__tests__/agent-tabs*.spec.ts"
      - "pkg/extension/__tests__/daemon-link*.spec.ts"
      - "pkg/extension/__tests__/site-allow*.spec.ts"
    agents:
      primary: "dg:js"
  - id: 3
    name: "active-window-background-tab"
    depends_on:
      - 2
    files:
      - "pkg/extension/lib/background/pw-ext.ts"
      - "pkg/extension/lib/background/agent-window.ts"
      - "pkg/extension/lib/background/site-allow-prompt.ts"
      - "pkg/extension/__tests__/agent-window*.spec.ts"
      - "pkg/extension/__tests__/pw-ext-background.spec.ts"
      - "docs/pw.md"
      - "docs/adr/**"
      - ".agents/decisions/**"
    agents:
      primary: "dg:js"
---

## === school pointers ===

- /home/detailedghost/code/worktrees/dg-ai-tabgroup/.agents/school/engineering.md
- /home/detailedghost/code/worktrees/dg-ai-tabgroup/.agents/school/quality.md
- /home/detailedghost/code/worktrees/dg-ai-tabgroup/.agents/school/tooling.md

## Slice Summaries
