---
feature: "Snipe: timed drop purchase skill"
feature_snake_case: "drop_buy"
date: "2026-12-20"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: ".agents/spec/036_drop_buy"
plan_path: ".agents/spec/036_drop_buy/plan.md"
slices:
  - id: 1
    name: "snipe-adr"
    depends_on: []
    files:
      - "docs/adr/**"
      - ".agents/decisions/**"
    agents:
      primary: "dg:lore"
      complexity: "medium"
      qa:
        - "dg:security"
  - id: 2
    name: "recipe-store"
    depends_on:
      - 1
    files:
      - "pkg/skills-cli/src/snipe/**"
      - "pkg/skills-cli/src/commands/snipe.ts"
      - "pkg/skills-cli/src/register-all.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/src/doctor/registry.ts"
      - "pkg/skills-cli/__tests__/snipe-*.spec.ts"
      - "pkg/skills-cli/__tests__/snipe-fixtures.ts"
      - "pkg/skills-cli/__tests__/lazy-commands.spec.ts"
      - "pkg/skills-test/__tests__/cli-smoke.spec.ts"
      - ".gitleaks.toml"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 3
    name: "dry-run"
    depends_on:
      - 2
    files:
      - "pkg/skills-cli/src/snipe/**"
      - "pkg/skills-cli/src/commands/snipe.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/snipe-*.spec.ts"
      - "pkg/skills-cli/__tests__/snipe-fixtures.ts"
      - "pkg/skills-cli/__tests__/snipe-shop.ts"
      - "pkg/skills-cli/__tests__/pw/lazy-graph.spec.ts"
      - "pkg/skills-cli/src/pw/ext.ts"
      - "scripts/snipe-fake-shop.ts"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 4
    name: "run-to-review"
    depends_on:
      - 3
    files:
      - "pkg/skills-cli/src/snipe/**"
      - "pkg/skills-cli/src/commands/snipe.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/snipe-*.spec.ts"
      - "pkg/skills-cli/__tests__/snipe-fixtures.ts"
      - "pkg/skills-cli/__tests__/snipe-shop.ts"
      - "scripts/snipe-fake-shop.ts"
      - "pkg/common/src/node/notice.ts"
      - "pkg/common/src/node/index.ts"
      - "pkg/common/__tests__/notice.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 5
    name: "timed-drop"
    depends_on:
      - 4
    files:
      - "pkg/skills-cli/src/snipe/**"
      - "pkg/skills-cli/src/commands/snipe.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/snipe-*.spec.ts"
      - "pkg/skills-cli/__tests__/snipe-fixtures.ts"
      - "pkg/skills-cli/__tests__/snipe-shop.ts"
      - "scripts/snipe-fake-shop.ts"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:qa-perf"
  - id: 6
    name: "buy-under-limit"
    depends_on:
      - 5
    files:
      - "pkg/skills-cli/src/snipe/**"
      - "pkg/skills-cli/src/commands/snipe.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/snipe-*.spec.ts"
      - "pkg/skills-cli/__tests__/snipe-fixtures.ts"
      - "pkg/skills-cli/__tests__/snipe-shop.ts"
      - "scripts/snipe-fake-shop.ts"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 7
    name: "snipe-skill-docs"
    depends_on:
      - 6
    files:
      - "plugins/dg/skills/snipe/**"
      - "plugins/dg/skills/README.md"
      - "README.md"
      - "docs/install.md"
      - "docs/DEVELOPER.md"
      - "docs/config.md"
      - "docs/runbooks/snipe.md"
      - "docs/runbooks/INDEX.md"
      - "docs/adr/**"
      - ".agents/decisions/**"
      - "pkg/common/__tests__/installed-skill-files.ts"
      - "pkg/skills-test/__tests__/snipe-skill.spec.ts"
      - "pkg/skills-test/__tests__/skill-index-docs.spec.ts"
      - "pkg/skills-cli/src/snipe/doctor.ts"
      - "scripts/skill-token-budgets.json"
    agents:
      primary: "dg:lore"
      complexity: "medium"
      qa:
        - "dg:qa-writer"
        - "dg:security"
---

## === school pointers ===

- .agents/school/security.md
- .agents/school/performance.md
- .agents/school/engineering.md
- .agents/school/quality.md
- .agents/school/tooling.md

## Slice Summaries
