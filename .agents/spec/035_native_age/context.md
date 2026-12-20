---
feature: "Native age: linked libraries in place of the age program"
feature_snake_case: "native_age"
date: "2026-12-20"
version: "1.0"
status: "in-progress"
current_slice: 5
pr_strategy: "single"
bundle: "/home/detailedghost/code/worktrees/dg-ai-native-age/.agents/spec/035_native_age"
plan_path: "/home/detailedghost/code/worktrees/dg-ai-native-age/.agents/spec/035_native_age/plan.md"
slices:
  - id: 1
    name: "adr-linked-age"
    depends_on: []
    files:
      - "docs/adr/0073-*.md"
      - "docs/adr/0071-*.md"
      - "docs/adr/toc.md"
      - ".agents/decisions/0073-*.md"
      - ".agents/decisions/0071-*.md"
      - ".agents/decisions/README.md"
      - ".agents/spec/033_single_dg_db/plan.md"
    agents:
      primary: "dg:lore"
      complexity: "low"
      qa:
        - "dg:security"
  - id: 2
    name: "age-ops-contract"
    depends_on: []
    files:
      - "pkg/dg-daemon/package.json"
      - "bun.lock"
      - "pkg/dg-daemon/src/dgdb/age.ts"
      - "pkg/dg-daemon/src/dgdb/age-lib.ts"
      - "pkg/dg-daemon/__tests__/dgdb/age-lib*.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/age-vectors.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/age-interop.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/age-stream.spec.ts"
      - "pkg/dg-daemon/__tests__/dgdb/real-age-bin.ts"
      - "pkg/dg-daemon/__tests__/dgdb/pq-line.ts"
      - "scripts/dgdb-fixtures.ts"
      - "pkg/common/fixtures/dgdb/age.json"
      - "pkg/common/__tests__/dgdb-fixtures.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "medium"
      qa:
        - "dg:security"
        - "dg:qa-perf"
  - id: 3
    name: "native-age-reader"
    depends_on:
      - 2
    files:
      - "native/Directory.Packages.props"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/src/Dg.Core/Credentials/Bech32.cs"
      - "native/src/Dg.Phone/Crypto/Nip19.cs"
      - "native/src/Dg.Daemon/DgDb/**"
      - "native/src/Dg.Daemon/Store/StoreSeams.cs"
      - "native/src/Dg.Daemon/Store/CredentialsDbLive.cs"
      - "native/tests/Dg.Core.Tests/Credentials/**"
      - "native/tests/Dg.Daemon.Tests/DgDb/**"
      - "native/tests/Dg.Daemon.Tests/Credentials/CredentialsDgDbTests.cs"
      - "native/tests/Dg.Daemon.Tests/Rig/CredentialsRig.cs"
      - "native/tests/Dg.Daemon.Tests/Serve/DgDbServeTests.cs"
      - "native/tests/Dg.Parity.Tests/Daemon/DgDbRealAgeTests.cs"
      - "native/tests/Dg.Parity.Tests/Daemon/NativeLiveCredentialsTests.cs"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:security"
        - "dg:qa-perf"
  - id: 4
    name: "bun-age-ops-rewire"
    depends_on:
      - 2
      - 3
    files:
      - "pkg/dg-daemon/src/dgdb/age.ts"
      - "pkg/dg-daemon/src/dgdb/dek.ts"
      - "pkg/dg-daemon/src/dgdb/backup.ts"
      - "pkg/dg-daemon/src/dgdb/index.ts"
      - "pkg/dg-daemon/src/dgdb/migrate/cred.ts"
      - "pkg/dg-daemon/src/store/credentials-store.ts"
      - "pkg/skills-cli/src/backup/**"
      - "pkg/launcher/src/dispatch.ts"
      - "pkg/launcher/__tests__/**"
      - "pkg/dg-daemon/__tests__/dgdb/**"
      - "pkg/dg-daemon/__tests__/prestart-migrate.spec.ts"
      - "pkg/dg-daemon/__tests__/store/credentials-store-backends.spec.ts"
      - "pkg/skills-cli/__tests__/backup*.spec.ts"
      - "pkg/skills-test/__tests__/age-pin.spec.ts"
      - "scripts/dgdb-fixtures.ts"
      - "scripts/dgdb-parity-home.ts"
      - "pkg/common/fixtures/dgdb/identity.json"
      - "native/tests/Dg.Parity.Tests/Daemon/NativeCredentialMigrationTests.cs"
    agents:
      primary: "dg:js"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 5
    name: "six-platform-proof-and-ram"
    depends_on:
      - 3
      - 4
    files:
      - "native/tests/Dg.Daemon.Tests/DgDb/TypageHomeTests.cs"
      - "native/tests/Dg.Daemon.Tests/DgDb/RealAge.cs"
      - "native/tests/Dg.Daemon.Tests/Credentials/CredentialsInteropTests.cs"
      - "native/tests/Dg.Parity.Tests/Daemon/NativeLiveCredentialsTests.cs"
      - "native/tests/Dg.Parity.Tests/Daemon/NativeCredentialMigrationTests.cs"
      - "native/tests/Dg.Parity.Tests/Daemon/RealAge.cs"
      - "pkg/dg-daemon/__tests__/native/credentials-store-interop.spec.ts"
      - "scripts/dgdb-parity-home.ts"
      - "scripts/ram-budget.ts"
      - "scripts/ram-budget/__tests__/**"
      - "scripts/ram-budgets.json"
      - "native/budgets/native-daemon-ram-linux-x64.json"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-devops"
        - "dg:qa-perf"
  - id: 6
    name: "release-live-smoke"
    depends_on:
      - 3
      - 4
    files:
      - "scripts/native-daemon-smoke.ts"
      - "pkg/skills-test/__tests__/native-daemon-smoke*.spec.ts"
      - "pkg/skills-test/__tests__/release-workflow.spec.ts"
      - ".github/workflows/release.yml"
    agents:
      primary: "dg:devops"
      complexity: "medium"
      qa:
        - "dg:qa-devops"
        - "dg:security"
  - id: 7
    name: "runbook-and-notices"
    depends_on:
      - 3
      - 4
    files:
      - "docs/runbooks/dg-db.md"
      - "docs/config.md"
      - "pkg/skills-test/__tests__/config-docs.spec.ts"
      - "THIRD_PARTY_NOTICES.md"
      - "pkg/skills-cli/src/commands/notices.ts"
      - "pkg/skills-cli/src/notices/**"
      - "pkg/skills-cli/src/register-all.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/__tests__/notices.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "low"
      qa:
        - "dg:qa-code"
  - id: 8
    name: "gate-default-on"
    depends_on:
      - 1
      - 5
      - 6
      - 7
    files:
      - "pkg/dg-daemon/src/dgdb/identity.ts"
      - "pkg/dg-daemon/__tests__/dgdb/identity.spec.ts"
      - "native/src/Dg.Daemon/DgDb/AgeIdentityReader.cs"
      - "native/tests/Dg.Daemon.Tests/DgDb/AgeIdentityReaderTests.cs"
      - "native/tests/Dg.Parity.Tests/Daemon/DgDbIdentityParityTests.cs"
      - "pkg/common/src/node/dg-toml.ts"
      - "pkg/common/__tests__/dg-toml.spec.ts"
      - "pkg/common/__tests__/layout.spec.ts"
      - "native/src/Dg.Core/Config/DgTomlValidator.cs"
      - "native/src/Dg.Core/Config/ConfigRules.cs"
      - "native/src/Dg.Daemon/Gate/DbMigrateGate.cs"
      - "native/tests/Dg.Core.Tests/Config/**"
      - "native/tests/Dg.Config.Tests/**"
      - "native/tests/Dg.Daemon.Tests/Gate/**"
      - "pkg/dg-daemon/__tests__/prestart-migrate.spec.ts"
      - "pkg/dg-daemon/__tests__/utils/daemon-harness.ts"
      - "native/tests/Dg.Parity.Tests/Daemon/NativeHome.cs"
      - "scripts/ram-budget.ts"
      - "scripts/native-daemon-smoke.ts"
      - "scripts/native-daemon-parity.ts"
      - "pkg/skills-cli/__tests__/backup-doctor.spec.ts"
      - "pkg/skills-test/__tests__/config-docs.spec.ts"
      - "docs/config.md"
      - "docs/runbooks/dg-db.md"
      - "docs/runbooks/native-daemon.md"
      - "docs/adr/0073-*.md"
      - ".agents/decisions/0073-*.md"
      - ".agents/decisions/0071-*.md"
    agents:
      primary: "dg:js"
      complexity: "medium"
      qa:
        - "dg:csharp"
        - "dg:security"
        - "dg:dba"
---

## === school pointers ===

- /home/detailedghost/code/worktrees/dg-ai-native-age/.agents/school/security.md
- /home/detailedghost/code/worktrees/dg-ai-native-age/.agents/school/performance.md
- /home/detailedghost/code/worktrees/dg-ai-native-age/.agents/school/infrastructure.md
- /home/detailedghost/code/worktrees/dg-ai-native-age/.agents/school/engineering.md
- /home/detailedghost/code/worktrees/dg-ai-native-age/.agents/school/quality.md
- /home/detailedghost/code/worktrees/dg-ai-native-age/.agents/school/tooling.md
