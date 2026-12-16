---
feature: "One dg.db with field encryption and an age post-quantum key"
feature_snake_case: "single_dg_db"
date: "2026-12-12"
version: "1.0"
status: "in-progress"
current_slice: 3
pr_strategy: "single"
bundle: "/home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/spec/033_single_dg_db"
plan_path: "/home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/spec/033_single_dg_db/plan.md"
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
    name: "dgdb-paths-native-open"
    depends_on:
      - 1
      - 2
      - 3
    files:
      - "pkg/common/src/node/dg-paths.ts"
      - "pkg/common/__tests__/dg-paths*.spec.ts"
      - "pkg/common/__tests__/dgdb-fixtures.spec.ts"
      - "pkg/dg-daemon/src/dgdb/db.ts"
      - "pkg/dg-daemon/src/dgdb/identity.ts"
      - "pkg/dg-daemon/__tests__/dgdb/db*.spec.ts"
      - "native/src/Dg.Core/Paths/DgPaths.cs"
      - "native/tests/Dg.Core.Tests/Paths/**"
      - "native/tests/Dg.Core.Tests/Config/fixtures/**"
      - "native/src/Dg.Daemon/DgDb/**"
      - "native/tests/Dg.Daemon.Tests/DgDb/**"
      - "scripts/dgdb-fixtures.ts"
      - "pkg/common/fixtures/dgdb/**"
      - "docs/adr/0071-*.md"
      - ".agents/decisions/0071-*.md"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-code"
        - "dg:dba"
  - id: 5
    name: "age-ci-pin"
    depends_on:
      - 4
    files:
      - "scripts/pin-age.ts"
      - ".github/workflows/age-pin.yml"
      - ".github/workflows/native.yml"
      - ".github/workflows/dg-daemon-blt.yml"
      - "pkg/dg-daemon/__tests__/dgdb/real-age.spec.ts"
      - "pkg/skills-test/__tests__/age-pin.spec.ts"
    agents:
      primary: "dg:devops"
      complexity: "low"
      qa:
        - "dg:qa-devops"
        - "dg:security"
  - id: 6
    name: "native-age-unwrap"
    depends_on:
      - 5
    files:
      - "native/src/Dg.Daemon/DgDb/**"
      - "native/tests/Dg.Daemon.Tests/DgDb/**"
      - "native/tests/Dg.Parity.Tests/Daemon/DgDb*.cs"
      - "scripts/dgdb-fixtures.ts"
      - "scripts/dgdb-parity-home.ts"
      - "pkg/common/fixtures/dgdb/**"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:security"
  - id: 7
    name: "backup-source-paths"
    depends_on:
      - 3
    files:
      - "pkg/dg-daemon/src/dgdb/backup.ts"
      - "pkg/dg-daemon/__tests__/dgdb/backup*.spec.ts"
      - "pkg/skills-cli/__tests__/backup*.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "low"
      qa:
        - "dg:qa-code"
  - id: 8
    name: "cred-tables-bun"
    depends_on:
      - 6
    files:
      - "pkg/common/data/dg-db-cred-v1.sql"
      - "pkg/dg-daemon/src/dgdb/domains/cred.ts"
      - "pkg/dg-daemon/src/dgdb/dek.ts"
      - "pkg/dg-daemon/src/dgdb/index.ts"
      - "pkg/dg-daemon/src/store/credentials-store.ts"
      - "pkg/dg-daemon/__tests__/store/credentials-store*.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/cred*.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/dek*.spec.ts"
      - "scripts/dgdb-fixtures.ts"
      - "pkg/common/fixtures/dgdb/**"
    agents:
      primary: "dg:js"
      complexity: "medium"
      qa:
        - "dg:security"
        - "dg:dba"
  - id: 9
    name: "cred-tables-native"
    depends_on:
      - 8
    files:
      - "native/src/Dg.Daemon/Store/CredentialsDb*.cs"
      - "native/src/Dg.Daemon/DgDb/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/Gate/Breaker*.cs"
      - "native/tests/Dg.Daemon.Tests/Store/**"
      - "native/tests/Dg.Daemon.Tests/Credentials/**"
      - "native/tests/Dg.Daemon.Tests/Serve/**"
      - "native/tests/Dg.Daemon.Tests/Gate/**"
      - "native/tests/Dg.Parity.Tests/Daemon/**"
      - "pkg/dg-daemon/__tests__/native/credentials-*.ts"
      - "scripts/dgdb-parity-home.ts"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:security"
        - "dg:qa-perf"
  - id: 10
    name: "cred-migrate"
    depends_on:
      - 7
      - 9
    files:
      - "pkg/dg-daemon/src/dgdb/migrate/**"
      - "pkg/dg-daemon/src/prestart.ts"
      - "pkg/dg-daemon/__tests__/prestart*.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/migrate*.spec.ts"
      - "pkg/dg-daemon/__tests__/fixtures/legacy-homes/**"
      - "pkg/common/src/node/dg-toml.ts"
      - "pkg/common/__tests__/dg-toml*.spec.ts"
      - "native/src/Dg.Core/Config/**"
      - "native/src/Dg.Config/**"
      - "native/tests/Dg.Core.Tests/Config/**"
      - "native/tests/Dg.Config.Tests/**"
      - "native/src/Dg.Daemon/Gate/**"
      - "native/tests/Dg.Daemon.Tests/Gate/**"
      - "native/tests/Dg.Parity.Tests/Daemon/**"
      - "pkg/skills-cli/src/backup/doctor.ts"
      - "pkg/skills-cli/__tests__/backup-doctor*.spec.ts"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "scripts/native-daemon-parity.ts"
      - "docs/config.md"
      - "docs/runbooks/dg-db.md"
      - "docs/runbooks/INDEX.md"
      - "docs/adr/0071-*.md"
      - "docs/adr/0006-credential-store.md"
      - "docs/adr/toc.md"
      - ".agents/decisions/0071-*.md"
      - ".agents/decisions/README.md"
      - "pkg/skills-test/__tests__/config-docs.spec.ts"
    agents:
      primary: "dg:js"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:security"
        - "dg:dba"
---

## === school pointers ===

- /home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/school/security.md
- /home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/school/performance.md
- /home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/school/engineering.md
- /home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/school/quality.md
- /home/detailedghost/code/worktrees/dg-ai-single-dg-db/.agents/school/tooling.md

## Slice Summaries
