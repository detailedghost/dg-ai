---
feature: "Clockout PTO support"
feature_snake_case: "clockout_pto"
date: "2026-12-15"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: ".agents/spec/034_clockout_pto"
plan_path: ".agents/spec/034_clockout_pto/plan.md"
slices:
  - id: 1
    name: "pto-read-verbs"
    depends_on: []
    files:
      - "pkg/common/src/zoned-date.ts"
      - "pkg/common/__tests__/zoned-date.spec.ts"
      - "pkg/skills-cli/src/clockout/**"
      - "pkg/skills-cli/src/commands/clockout.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/clockout-*.spec.ts"
      - "pkg/skills-cli/__tests__/clockout-fixtures.ts"
      - "pkg/skills-cli/__tests__/completion.spec.ts"
      - "plugins/dg/skills/clockout/SKILL.md"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 2
    name: "pto-request"
    depends_on:
      - 1
    files:
      - "pkg/skills-cli/src/clockout/**"
      - "pkg/skills-cli/src/commands/clockout.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/clockout-*.spec.ts"
      - "pkg/skills-cli/__tests__/clockout-fixtures.ts"
      - "pkg/skills-cli/__tests__/completion.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 3
    name: "pto-aware-week"
    depends_on:
      - 2
    files:
      - "pkg/skills-cli/src/clockout/**"
      - "pkg/skills-cli/__tests__/clockout-*.spec.ts"
      - "pkg/skills-cli/__tests__/clockout-fixtures.ts"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
  - id: 4
    name: "unrestricted-run"
    depends_on:
      - 3
    files:
      - "pkg/skills-cli/src/clockout/**"
      - "pkg/skills-cli/src/commands/clockout.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/clockout-*.spec.ts"
      - "pkg/skills-cli/__tests__/clockout-fixtures.ts"
      - "pkg/skills-cli/__tests__/completion.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "medium"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 5
    name: "pto-skill-docs"
    depends_on:
      - 4
    files:
      - "plugins/dg/skills/clockout/**"
      - "plugins/dg/skills/README.md"
      - "README.md"
      - "docs/runbooks/clockout.md"
      - "docs/runbooks/INDEX.md"
      - "docs/config.md"
      - "docs/DEVELOPER.md"
      - "pkg/common/__tests__/installed-skill-files.ts"
      - "pkg/skills-test/__tests__/clockout-skill.spec.ts"
      - "scripts/skill-token-budgets.json"
    agents:
      primary: "dg:lore"
      complexity: "medium"
      qa:
        - "dg:qa-writer"
---

## === school pointers ===

- .agents/school/security.md
- .agents/school/performance.md
- .agents/school/engineering.md
- .agents/school/quality.md
- .agents/school/tooling.md

## Slice Summaries
