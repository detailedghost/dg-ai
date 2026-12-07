---
feature: "Clockout weekly timesheet skill"
feature_snake_case: "clockout_timesheet"
date: "2026-12-07"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: "/home/detailedghost/code/dg/.agents/spec/029_clockout_timesheet"
plan_path: "/home/detailedghost/code/dg/.agents/spec/029_clockout_timesheet/plan.md"
slices:
  - id: 1
    name: "zoned-week-helpers"
    depends_on: []
    files:
      - "pkg/common/src/zoned-date.ts"
      - "pkg/common/src/index.ts"
      - "pkg/common/__tests__/zoned-date.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "low"
      qa:
        - "dg:qa-code"
  - id: 2
    name: "dg-clockout-cli"
    depends_on:
      - 1
    files:
      - "pkg/skills-cli/src/clockout/**"
      - "pkg/skills-cli/src/commands/clockout.ts"
      - "pkg/skills-cli/src/register-all.ts"
      - "pkg/skills-cli/src/doctor/registry.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/clockout-*.spec.ts"
      - "pkg/skills-cli/__tests__/lazy-commands.spec.ts"
      - "pkg/skills-cli/__tests__/completion.spec.ts"
      - "pkg/skills-test/__tests__/cli-smoke.spec.ts"
      - "docs/config.md"
      - "docs/DEVELOPER.md"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 3
    name: "clockout-skill"
    depends_on:
      - 2
    files:
      - "plugins/dg/skills/clockout/**"
      - "plugins/dg/skills/README.md"
      - "README.md"
      - "docs/install.md"
      - "docs/runbooks/clockout.md"
      - "docs/runbooks/INDEX.md"
      - "pkg/common/__tests__/installed-skill-files.ts"
      - "pkg/skills-test/__tests__/skill-index-docs.spec.ts"
      - "pkg/skills-test/__tests__/clockout-skill.spec.ts"
      - "scripts/skill-token-budgets.json"
    agents:
      primary: "dg:lore"
      complexity: "medium"
      qa:
        - "dg:qa-writer"
---

## === school pointers ===

- /home/detailedghost/code/dg/.agents/school/security.md
- /home/detailedghost/code/dg/.agents/school/infrastructure.md
- /home/detailedghost/code/dg/.agents/school/engineering.md
- /home/detailedghost/code/dg/.agents/school/quality.md
- /home/detailedghost/code/dg/.agents/school/tooling.md

## Slice Summaries
