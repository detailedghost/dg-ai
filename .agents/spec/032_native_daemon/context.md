---
feature: "C# stage 2, part 2: the daemon in C#"
feature_snake_case: "native_daemon"
date: "2026-12-10"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: "/home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/spec/032_native_daemon"
plan_path: "/home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/spec/032_native_daemon/plan.md"
slices:
  - id: 1
    name: "spike-measure"
    depends_on: []
    files:
      - "native/Dg.slnx"
      - "native/Directory.Packages.props"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/src/Dg.Daemon/Host/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Core/Process/**"
      - "native/src/Dg.Cli/**"
      - "native/tests/Dg.Daemon.Tests/Dg.Daemon.Tests.csproj"
      - "native/tests/Dg.Daemon.Tests/Host/**"
      - "native/tests/Dg.Core.Tests/Process/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "scripts/ram-budget.ts"
      - "scripts/ram-budget/**"
      - "native/budgets/**"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-perf"
        - "dg:qa-devops"
  - id: 2
    name: "substrate"
    depends_on:
      - 1
    files:
      - "native/src/Dg.Core/Daemon/**"
      - "native/src/Dg.Core/Files/**"
      - "native/src/Dg.Core/Json/**"
      - "native/src/Dg.Core/Redact/**"
      - "native/src/Dg.Core/Process/**"
      - "native/src/Dg.Core/Credentials/**"
      - "native/src/Dg.Daemon/Errors/**"
      - "native/src/Dg.Daemon/Log/**"
      - "native/tests/Dg.Core.Tests/Daemon/**"
      - "native/tests/Dg.Core.Tests/Files/**"
      - "native/tests/Dg.Core.Tests/Json/**"
      - "native/tests/Dg.Core.Tests/Redact/**"
      - "native/tests/Dg.Core.Tests/Process/**"
      - "native/tests/Dg.Core.Tests/Credentials/**"
      - "native/tests/Dg.Daemon.Tests/Errors/**"
      - "native/tests/Dg.Daemon.Tests/Log/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-core-fixtures.ts"
      - "pkg/common/fixtures/daemon/handle/**"
      - "pkg/common/fixtures/daemon/json/**"
      - "pkg/common/fixtures/daemon/redact/**"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
  - id: 3
    name: "runtime-serve"
    depends_on:
      - 2
    files:
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/Host/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "native/tests/Dg.Daemon.Tests/State/**"
      - "native/tests/Dg.Daemon.Tests/Runtime/**"
      - "native/tests/Dg.Daemon.Tests/Serve/**"
      - "native/tests/Dg.Daemon.Tests/Http/**"
      - "pkg/dg-daemon/__tests__/utils/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "pkg/dg-daemon/__tests__/native-parity-list.spec.ts"
      - "scripts/native-daemon-parity.ts"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:qa-perf"
  - id: 4
    name: "store-crypto"
    depends_on:
      - 3
    files:
      - "native/src/Dg.Daemon/Crypto/**"
      - "native/src/Dg.Daemon/Store/**"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Crypto/**"
      - "native/tests/Dg.Daemon.Tests/Store/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "pkg/common/data/daemon-schema-v16.sql"
      - "scripts/daemon-schema-snapshot.ts"
      - "pkg/common/__tests__/daemon-schema-snapshot.spec.ts"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-store-fixtures.ts"
      - "pkg/common/fixtures/daemon/crypto/**"
      - "pkg/common/fixtures/daemon/db/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:security"
        - "dg:dba"
  - id: 5
    name: "prestart-one-shot"
    depends_on:
      - 4
    files:
      - "native/src/Dg.Daemon/Gate/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/src/Dg.Core/Abstractions/**"
      - "native/src/Dg.Core/Daemon/**"
      - "native/src/Dg.Routing/**"
      - "native/src/Dg.Cli/**"
      - "native/tests/Dg.Daemon.Tests/Gate/**"
      - "native/tests/Dg.Daemon.Tests/Serve/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "native/tests/Dg.Core.Tests/Daemon/**"
      - "native/tests/Dg.Routing.Tests/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "pkg/dg-daemon/src/main.ts"
      - "pkg/dg-daemon/src/prestart.ts"
      - "pkg/dg-daemon/src/server/bootstrap.ts"
      - "pkg/dg-daemon/__tests__/prestart.spec.ts"
      - "pkg/dg-daemon/__tests__/utils/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "scripts/native-daemon-parity.ts"
      - "native/src/Dg.Core/Files/**"
      - "native/tests/Dg.Core.Tests/Files/**"
      - "native/tests/Dg.Core.Tests/Abstractions/**"
      - "native/src/Dg.Daemon/Config/**"
      - "native/tests/Dg.Daemon.Tests/Config/**"
      - "pkg/dg-daemon/__tests__/fixtures/**"
      - "pkg/dg-daemon/src/legacy-daemon-identity.ts"
      - "pkg/dg-daemon/__tests__/legacy-daemon-identity.spec.ts"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-layout-fixtures.ts"
      - "pkg/common/fixtures/daemon/layout/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
  - id: 6
    name: "wire-chat"
    depends_on:
      - 5
    files:
      - "native/src/Dg.Daemon/Wire/**"
      - "native/tests/Dg.Daemon.Tests/Wire/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-wire-fixtures.ts"
      - "pkg/common/fixtures/daemon/wire/chat/**"
      - "pkg/common/__tests__/daemon-wire-fixtures.spec.ts"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 7
    name: "sessions-http"
    depends_on:
      - 6
    files:
      - "native/src/Dg.Daemon/Sessions/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Pages/**"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Sessions/**"
      - "native/tests/Dg.Daemon.Tests/Http/**"
      - "native/tests/Dg.Daemon.Tests/Pages/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-http-fixtures.ts"
      - "pkg/common/fixtures/daemon/http/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - ".github/workflows/native.yml"
      - ".github/workflows/release.yml"
      - "native/src/Dg.Daemon/Config/**"
      - "native/tests/Dg.Daemon.Tests/Config/**"
      - "scripts/native-daemon-parity.ts"
      - "scripts/native-ram-budget.ts"
      - ".github/workflows/budgets.yml"
      - "pkg/skills-test/__tests__/release-workflow.spec.ts"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:security"
        - "dg:qa-code"
  - id: 8
    name: "ws-chat"
    depends_on:
      - 7
    files:
      - "native/src/Dg.Daemon/Sockets/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Store/DaemonDb.Messages.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.Status.cs"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Sockets/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-ws-fixtures.ts"
      - "pkg/common/fixtures/daemon/ws/**"
      - "pkg/common/fixtures/relay/connect/**"
      - "pkg/dg-daemon/src/server/frame-handlers.ts"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "pkg/dg-daemon/__tests__/server/connect-handshake.spec.ts"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:qa-perf"
  - id: 9
    name: "cli-socket"
    depends_on:
      - 8
    files:
      - "native/src/Dg.Daemon/Sockets/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Sessions/**"
      - "native/src/Dg.Daemon/Store/DaemonDb.AgentMessages.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.Manifests.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.Messages.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.Status.cs"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Sockets/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-cli-fixtures.ts"
      - "pkg/common/fixtures/daemon/cli/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/src/Dg.Core/Process/**"
      - "native/tests/Dg.Core.Tests/Process/**"
      - "native/src/Dg.Daemon/Store/**"
      - "native/tests/Dg.Daemon.Tests/Store/**"
      - "scripts/daemon-store-fixtures.ts"
      - "pkg/common/fixtures/daemon/db/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
  - id: 10
    name: "credentials"
    depends_on:
      - 9
    files:
      - "native/src/Dg.Daemon/Credentials/**"
      - "native/src/Dg.Daemon/Wire/**"
      - "native/src/Dg.Daemon/Store/CredentialsDb*.cs"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Sockets/**"
      - "native/src/Dg.Daemon/Log/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Credentials/**"
      - "native/tests/Dg.Daemon.Tests/Wire/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-credentials-fixtures.ts"
      - "pkg/common/fixtures/daemon/credentials/**"
      - "pkg/common/fixtures/daemon/wire/credentials/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/src/Dg.Daemon/Crypto/**"
      - "native/tests/Dg.Daemon.Tests/Crypto/**"
      - "native/src/Dg.Core/Redact/**"
      - "native/tests/Dg.Core.Tests/Redact/**"
      - "native/tests/Dg.Daemon.Tests/Runtime/**"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:security"
  - id: 11
    name: "wire-pw-ext"
    depends_on:
      - 10
    files:
      - "native/src/Dg.Daemon/Wire/**"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/tests/Dg.Daemon.Tests/Wire/**"
      - "pkg/common/data/pw-ext-verbs.json"
      - "pkg/common/src/pw-ext-verbs/**"
      - "pkg/common/package.json"
      - "pkg/common/tsconfig.json"
      - "pkg/common/__tests__/pw-ext-verbs-data.spec.ts"
      - "pkg/common/__tests__/daemon-wire-fixtures.spec.ts"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-wire-fixtures.ts"
      - "pkg/common/fixtures/daemon/wire/pw-ext/**"
      - "pkg/common/fixtures/daemon/wire/relay/**"
      - "native/src/Dg.Core/Url/**"
      - "native/tests/Dg.Core.Tests/Url/**"
      - "pkg/common/fixtures/daemon/wire/url/**"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 12
    name: "wire-proto-inbox"
    depends_on:
      - 11
    files:
      - "native/src/Dg.Daemon/Wire/**"
      - "native/tests/Dg.Daemon.Tests/Wire/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-wire-fixtures.ts"
      - "pkg/common/fixtures/daemon/wire/proto/**"
      - "pkg/common/fixtures/daemon/wire/inbox/**"
      - "pkg/common/__tests__/daemon-wire-fixtures.spec.ts"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-code"
  - id: 13
    name: "relay"
    depends_on:
      - 12
    files:
      - "native/src/Dg.Daemon/Relay/**"
      - "native/src/Dg.Daemon/Sockets/**"
      - "native/src/Dg.Daemon/Store/DaemonDb.Inbox.cs"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Relay/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-relay-fixtures.ts"
      - "pkg/common/fixtures/daemon/relay/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/tests/Dg.Parity.Tests/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:qa-perf"
  - id: 14
    name: "assets"
    depends_on:
      - 13
    files:
      - "native/src/Dg.Daemon/Assets/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Store/DaemonDb.Assets.cs"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Assets/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-assets-fixtures.ts"
      - "pkg/common/fixtures/daemon/assets/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/src/Dg.Daemon/Sockets/**"
      - "native/src/Dg.Daemon/Store/**"
      - "native/tests/Dg.Daemon.Tests/Store/**"
      - "native/tests/Dg.Daemon.Tests/Http/**"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:security"
  - id: 15
    name: "jobs-config"
    depends_on:
      - 14
    files:
      - "native/src/Dg.Daemon/Jobs/**"
      - "native/tests/Dg.Daemon.Tests/Jobs/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-jobs-fixtures.ts"
      - "pkg/common/fixtures/daemon/jobs/**"
      - "pkg/common/fixtures/daemon/cron/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/src/Dg.Core/Daemon/**"
      - "native/tests/Dg.Core.Tests/Daemon/**"
      - "native/src/Dg.Daemon/Config/**"
      - "native/tests/Dg.Daemon.Tests/Config/**"
      - "pkg/common/fixtures/daemon/duration/**"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-code"
  - id: 16
    name: "jobs-runtime"
    depends_on:
      - 15
    files:
      - "native/src/Dg.Daemon/Jobs/**"
      - "native/src/Dg.Daemon/Services/**"
      - "native/src/Dg.Daemon/Credentials/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Store/DaemonDb.Jobs.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.Feed.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.AgentMessages.cs"
      - "native/src/Dg.Core/Process/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Jobs/**"
      - "native/tests/Dg.Daemon.Tests/Services/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "native/tests/Dg.Core.Tests/Process/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-jobs-fixtures.ts"
      - "pkg/common/fixtures/daemon/jobs/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/src/Dg.Daemon/Dispatch/**"
      - "native/tests/Dg.Daemon.Tests/Dispatch/**"
      - "native/src/Dg.Daemon/Wire/**"
      - "native/tests/Dg.Daemon.Tests/Wire/**"
      - "native/src/Dg.Daemon/Log/**"
      - "native/src/Dg.Daemon/Store/**"
      - "native/tests/Dg.Daemon.Tests/Store/**"
      - "native/tests/Dg.Daemon.Tests/Credentials/**"
      - "native/tests/Dg.Daemon.Tests/Http/**"
      - "native/tests/Dg.Parity.Tests/**"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:security"
  - id: 17
    name: "dispatch-overwatch"
    depends_on:
      - 16
    files:
      - "native/src/Dg.Daemon/Dispatch/**"
      - "native/src/Dg.Daemon/Overwatch/**"
      - "native/src/Dg.Daemon/Sockets/**"
      - "native/src/Dg.Daemon/Http/**"
      - "native/src/Dg.Daemon/Store/DaemonDb.Commands.cs"
      - "native/src/Dg.Daemon/Store/DaemonDb.Overwatch.cs"
      - "native/budgets/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/State/**"
      - "native/src/Dg.Daemon/Runtime/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "pkg/dg-daemon/__tests__/native/**"
      - "native/tests/Dg.Daemon.Tests/Dispatch/**"
      - "native/tests/Dg.Daemon.Tests/Overwatch/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-dispatch-fixtures.ts"
      - "pkg/common/fixtures/daemon/dispatch/**"
      - "pkg/common/fixtures/daemon/overwatch/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/src/Dg.Daemon/Crypto/**"
      - "native/tests/Dg.Daemon.Tests/Crypto/**"
      - "native/src/Dg.Daemon/Store/**"
      - "native/tests/Dg.Daemon.Tests/Store/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-code"
        - "dg:qa-perf"
  - id: 18
    name: "commands-help"
    depends_on:
      - 17
    files:
      - "native/src/Dg.Daemon/Commands/**"
      - "native/src/Dg.Daemon/Gate/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/src/Dg.Cli/**"
      - "native/tests/Dg.Daemon.Tests/Commands/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "native/tests/Dg.Routing.Tests/**"
      - "pkg/common/data/daemon-command-tree.json"
      - "scripts/daemon-help-fixtures.ts"
      - "pkg/common/fixtures/daemon/help/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - ".github/workflows/native.yml"
      - "scripts/daemon-fixtures.ts"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-code"
  - id: 19
    name: "commands-lifecycle"
    depends_on:
      - 18
    files:
      - "native/src/Dg.Daemon/Commands/**"
      - "native/src/Dg.Daemon/Autostart/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "pkg/common/data/dg-completion.*"
      - "native/src/Dg.Core/Daemon/**"
      - "native/src/Dg.Core/Process/**"
      - "native/src/Dg.Core/Files/**"
      - "native/tests/Dg.Daemon.Tests/Commands/**"
      - "native/tests/Dg.Daemon.Tests/Autostart/**"
      - "native/tests/Dg.Core.Tests/Files/**"
      - "native/tests/Dg.Core.Tests/Process/**"
      - "native/tests/Dg.Core.Tests/Daemon/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-commands-fixtures.ts"
      - "pkg/common/fixtures/daemon/commands/**"
      - "pkg/common/fixtures/daemon/autostart/**"
      - "pkg/dg-daemon/__tests__/utils/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - ".github/workflows/native.yml"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-devops"
  - id: 20
    name: "commands-jobs"
    depends_on:
      - 19
    files:
      - "native/src/Dg.Daemon/Commands/**"
      - "native/src/Dg.Daemon/Jobs/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/tests/Dg.Daemon.Tests/Commands/**"
      - "native/tests/Dg.Daemon.Tests/Jobs/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-commands-fixtures.ts"
      - "pkg/common/fixtures/daemon/commands/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/src/Dg.Core/Files/**"
      - "native/tests/Dg.Core.Tests/Files/**"
      - "native/src/Dg.Core/Daemon/**"
      - "native/tests/Dg.Core.Tests/Daemon/**"
      - "native/src/Dg.Daemon/Store/**"
      - "native/tests/Dg.Daemon.Tests/Store/**"
      - "native/tests/Dg.Parity.Tests/**"
    agents:
      primary: "dg:csharp"
      complexity: "medium"
      qa:
        - "dg:qa-code"
  - id: 21
    name: "commands-job-sources"
    depends_on:
      - 20
    files:
      - "native/src/Dg.Daemon/Commands/**"
      - "native/src/Dg.Daemon/Jobs/**"
      - "native/src/Dg.Daemon/Credentials/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/tests/Dg.Daemon.Tests/Commands/**"
      - "native/tests/Dg.Daemon.Tests/Jobs/**"
      - "scripts/daemon-fixtures.ts"
      - "scripts/daemon-commands-fixtures.ts"
      - "pkg/common/fixtures/daemon/commands/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "native/tests/Dg.Parity.Tests/**"
      - "native/tests/Dg.Daemon.Tests/Credentials/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:security"
  - id: 22
    name: "gate-flip"
    depends_on:
      - 21
    files:
      - "native/src/Dg.Daemon/Gate/**"
      - "native/src/Dg.Daemon/Serve/**"
      - "native/src/Dg.Daemon/Commands/**"
      - "native/src/Dg.Daemon/DaemonCommands.cs"
      - "native/src/Dg.Core/Config/**"
      - "native/src/Dg.Core/Daemon/**"
      - "native/tests/Dg.Daemon.Tests/Gate/**"
      - "native/tests/Dg.Daemon.Tests/Serve/**"
      - "native/tests/Dg.Core.Tests/Config/**"
      - "native/src/Dg.Core/Abstractions/**"
      - "native/src/Dg.Routing/**"
      - "native/src/Dg.Cli/**"
      - "native/tests/Dg.Routing.Tests/**"
      - "native/tests/Dg.Config.Tests/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "pkg/common/src/node/dg-toml.ts"
      - "pkg/common/src/node/daemon-start.ts"
      - "pkg/common/src/node/program.ts"
      - "pkg/common/__tests__/**"
      - "pkg/dg-daemon/__tests__/utils/**"
      - "pkg/dg-daemon/__tests__/native/**"
      - "pkg/dg-daemon/__tests__/native-parity.json"
      - "pkg/dg-daemon/__tests__/native-parity-list.spec.ts"
      - "scripts/native-daemon-parity.ts"
      - "docs/config.md"
      - ".github/workflows/native.yml"
      - "native/tests/Dg.Daemon.Tests/Commands/**"
      - "native/tests/Dg.Daemon.Tests/Rig/**"
      - "native/tests/Dg.Completion.Tests/**"
      - "pkg/skills-test/__tests__/config-docs.spec.ts"
      - "pkg/skills-cli/src/install/daemon-autostart.ts"
      - "pkg/dg-daemon/src/commands/start.ts"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:qa-devops"
        - "dg:qa-code"
  - id: 23
    name: "budgets-release-docs"
    depends_on:
      - 22
    files:
      - "native/budgets/**"
      - "scripts/ram-budget.ts"
      - "scripts/ram-budget/**"
      - "scripts/native-daemon-smoke.ts"
      - "pkg/skills-test/__tests__/native-daemon-smoke.spec.ts"
      - "pkg/skills-test/__tests__/release-workflow.spec.ts"
      - ".github/workflows/native.yml"
      - ".github/workflows/release.yml"
      - "docs/adr/**"
      - ".agents/decisions/**"
      - "docs/jobs-and-services.md"
      - "docs/chat.md"
      - "docs/config.md"
      - "docs/install.md"
      - "docs/DEVELOPER.md"
      - "docs/lean-baseline.md"
      - "docs/runbooks/native-daemon.md"
      - "docs/runbooks/INDEX.md"
      - ".agents/school/engineering.md"
      - "pkg/skills-test/__tests__/**"
    agents:
      primary: "dg:devops"
      complexity: "medium"
      qa:
        - "dg:qa-devops"
---

## === school pointers ===

- /home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/school/security.md
- /home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/school/performance.md
- /home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/school/engineering.md
- /home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/school/quality.md
- /home/detailedghost/code/worktrees/dg-ai-native-daemon/.agents/school/tooling.md

## Slice Summaries
