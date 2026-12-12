---
feature: "One dg.db with field encryption and an age post-quantum key"
feature_snake_case: "single_dg_db"
date: "2026-12-12"
version: "1.0"
status: "draft"
current_slice: 3
pr_strategy: "single"
bundle: "/workspace/dg-storage-age-adr/.agents/spec/033_single_dg_db"
plan_path: "/workspace/dg-storage-age-adr/.agents/spec/033_single_dg_db/plan.md"
slices:
  - id: 1
    name: "dg-db-core"
    depends_on: []
    files:
      - "pkg/dg-daemon/src/dgdb/db.ts"
      - "pkg/common/data/dg-db-schema-v1.sql"
      - "pkg/dg-daemon/__tests__/dgdb/db.spec.ts"
    agents:
      primary: null
  - id: 2
    name: "age-keys-and-dek"
    depends_on:
      - 1
    files:
      - "pkg/dg-daemon/src/dgdb/age.ts"
      - "pkg/dg-daemon/src/dgdb/identity.ts"
      - "pkg/dg-daemon/src/dgdb/dek.ts"
      - "pkg/dg-daemon/__tests__/dgdb/**"
    agents:
      primary: null
  - id: 3
    name: "dg-backup"
    depends_on:
      - 2
    files:
      - "pkg/dg-daemon/src/dgdb/backup.ts"
      - "pkg/skills-cli/src/commands/backup.ts"
      - "pkg/skills-cli/src/backup/**"
      - "pkg/skills-cli/src/register-all.ts"
      - "pkg/skills-cli/__tests__/backup*.spec.ts"
    agents:
      primary: null
  - id: 4
    name: "fields-and-tables"
    depends_on:
      - 1
      - 2
      - 3
    files:
      - "pkg/dg-daemon/src/dgdb/**"
    agents:
      primary: null
  - id: 5
    name: "migrate-and-install"
    depends_on:
      - 4
    files:
      - "pkg/skills-cli/src/install/**"
      - "pkg/common/src/node/layout*.ts"
    agents:
      primary: null
  - id: 6
    name: "legacy-cleanup"
    depends_on:
      - 5
    files:
      - "pkg/skills-cli/src/install/clean*.ts"
    agents:
      primary: null
---

## === school pointers ===

- /workspace/dg-storage-age-adr/.agents/school/security.md
- /workspace/dg-storage-age-adr/.agents/school/engineering.md
- /workspace/dg-storage-age-adr/.agents/school/quality.md
- /workspace/dg-storage-age-adr/.agents/school/tooling.md

## Slice Summaries
