---
feature: "C# stage 2, part 1: the phone listener in C#"
feature_snake_case: "native_phone_listener"
date: "2026-12-08"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: "/home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/spec/031_native_phone_listener"
plan_path: "/home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/spec/031_native_phone_listener/plan.md"
slices:
  - id: 1
    name: "crypto"
    depends_on: []
    files:
      - "native/Dg.slnx"
      - "native/Directory.Packages.props"
      - "native/src/Dg.Phone/Dg.Phone.csproj"
      - "native/src/Dg.Phone/Crypto/**"
      - "native/tests/Dg.Phone.Tests/Dg.Phone.Tests.csproj"
      - "native/tests/Dg.Phone.Tests/Crypto/**"
      - "scripts/phone-fixtures.ts"
      - "pkg/common/fixtures/phone/nip44/**"
    agents:
      primary: "dg:csharp"
      qa:
        - "dg:security"
  - id: 2
    name: "wrap"
    depends_on:
      - 1
    files:
      - "native/src/Dg.Phone/Nostr/**"
      - "native/tests/Dg.Phone.Tests/Nostr/**"
      - "pkg/common/fixtures/phone/wraps/**"
      - "pkg/dg-agent/__tests__/phone/native-fixtures.spec.ts"
      - "scripts/phone-fixtures.ts"
    agents:
      primary: "dg:csharp"
      qa:
        - "dg:security"
  - id: 3
    name: "store-keys-pid"
    depends_on:
      - 2
    files:
      - "native/src/Dg.Phone/Store/**"
      - "native/src/Dg.Phone/Keys/**"
      - "native/src/Dg.Phone/Listener/Pid*.cs"
      - "native/src/Dg.Phone/Listener/Lock*.cs"
      - "native/tests/Dg.Phone.Tests/Store/**"
      - "native/tests/Dg.Phone.Tests/Keys/**"
      - "native/tests/Dg.Phone.Tests/Listener/Pid*.cs"
      - "native/tests/Dg.Phone.Tests/Listener/Lock*.cs"
      - "pkg/common/fixtures/phone/db/**"
      - "native/Directory.Packages.props"
      - "native/src/Dg.Phone/Dg.Phone.csproj"
      - "scripts/phone-fixtures.ts"
    agents:
      primary: "dg:csharp"
      qa:
        - "dg:dba"
  - id: 4
    name: "relay"
    depends_on:
      - 3
    files:
      - "native/src/Dg.Phone/Relay/**"
      - "native/tests/Dg.Phone.Tests/Relay/**"
    agents:
      primary: "dg:csharp"
      qa:
        - "dg:qa-perf"
  - id: 5
    name: "receive"
    depends_on:
      - 4
    files:
      - "native/src/Dg.Phone/Receive/**"
      - "native/tests/Dg.Phone.Tests/Receive/**"
    agents:
      primary: "dg:csharp"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 6
    name: "hook-files-route"
    depends_on:
      - 5
    files:
      - "native/src/Dg.Phone/Hook/**"
      - "native/src/Dg.Phone/Files/**"
      - "native/src/Dg.Phone/Vault/**"
      - "native/src/Dg.Phone/Listener/**"
      - "native/src/Dg.Phone/PhoneServiceCollectionExtensions.cs"
      - "native/src/Dg.Cli/**"
      - "native/tests/Dg.Phone.Tests/Hook/**"
      - "native/tests/Dg.Phone.Tests/Files/**"
      - "native/tests/Dg.Phone.Tests/Listener/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "native/tests/Dg.Routing.Tests/**"
      - "native/budgets/**"
      - "scripts/native-routes.ts"
      - "scripts/native-ram-budget.ts"
      - ".github/workflows/native.yml"
      - ".github/workflows/release.yml"
      - "docs/phone*.md"
      - "docs/adr/**"
      - ".agents/decisions/**"
    agents:
      primary: "dg:csharp"
      qa:
        - "dg:qa-code"
        - "dg:qa-devops"
---

## === school pointers ===

- /home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/school/security.md
- /home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/school/performance.md
- /home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/school/infrastructure.md
- /home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/school/engineering.md
- /home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/school/quality.md
- /home/detailedghost/code/worktrees/dg-ai-native-phone/.agents/school/tooling.md

## Slice Summaries
