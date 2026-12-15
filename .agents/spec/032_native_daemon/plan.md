---
feature: "C# stage 2, part 2: the daemon in C#"
feature_snake_case: native_daemon
date: "2026-12-10"
version: "1.0"
status: draft
current_slice: 23
pr_strategy: single
slices:
  - id: 1
    name: "spike-measure"
    depends_on: []
    files: ["native/Dg.slnx", "native/Directory.Packages.props", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/src/Dg.Daemon/DaemonCommands.cs", "native/src/Dg.Daemon/Host/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Core/Process/**", "native/src/Dg.Cli/**", "native/tests/Dg.Daemon.Tests/Dg.Daemon.Tests.csproj", "native/tests/Dg.Daemon.Tests/Host/**", "native/tests/Dg.Core.Tests/Process/**", "native/tests/Dg.Parity.Tests/**", "scripts/ram-budget.ts", "scripts/ram-budget/**", "native/budgets/**", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-perf, dg:qa-devops]
  - id: 2
    name: "substrate"
    depends_on: [1]
    files: ["native/src/Dg.Core/Daemon/**", "native/src/Dg.Core/Files/**", "native/src/Dg.Core/Json/**", "native/src/Dg.Core/Redact/**", "native/src/Dg.Core/Process/**", "native/src/Dg.Core/Credentials/**", "native/src/Dg.Daemon/Errors/**", "native/src/Dg.Daemon/Log/**", "native/tests/Dg.Core.Tests/Daemon/**", "native/tests/Dg.Core.Tests/Files/**", "native/tests/Dg.Core.Tests/Json/**", "native/tests/Dg.Core.Tests/Redact/**", "native/tests/Dg.Core.Tests/Process/**", "native/tests/Dg.Core.Tests/Credentials/**", "native/tests/Dg.Daemon.Tests/Errors/**", "native/tests/Dg.Daemon.Tests/Log/**", "pkg/dg-daemon/__tests__/native/**", "scripts/daemon-fixtures.ts", "scripts/daemon-core-fixtures.ts", "pkg/common/fixtures/daemon/handle/**", "pkg/common/fixtures/daemon/json/**", "pkg/common/fixtures/daemon/redact/**", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code]
  - id: 3
    name: "runtime-serve"
    depends_on: [2]
    files: ["native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/Host/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/tests/Dg.Daemon.Tests/Rig/**", "native/tests/Dg.Daemon.Tests/State/**", "native/tests/Dg.Daemon.Tests/Runtime/**", "native/tests/Dg.Daemon.Tests/Serve/**", "native/tests/Dg.Daemon.Tests/Http/**", "pkg/dg-daemon/__tests__/utils/**", "pkg/dg-daemon/__tests__/native/**", "pkg/dg-daemon/__tests__/native-parity.json", "pkg/dg-daemon/__tests__/native-parity-list.spec.ts", "scripts/native-daemon-parity.ts", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa: [dg:qa-code, dg:qa-perf]
  - id: 4
    name: "store-crypto"
    depends_on: [3]
    files: ["native/src/Dg.Daemon/Crypto/**", "native/src/Dg.Daemon/Store/**", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Crypto/**", "native/tests/Dg.Daemon.Tests/Store/**", "native/tests/Dg.Daemon.Tests/Rig/**", "pkg/common/data/daemon-schema-v16.sql", "scripts/daemon-schema-snapshot.ts", "pkg/common/__tests__/daemon-schema-snapshot.spec.ts", "scripts/daemon-fixtures.ts", "scripts/daemon-store-fixtures.ts", "pkg/common/fixtures/daemon/crypto/**", "pkg/common/fixtures/daemon/db/**", "pkg/dg-daemon/__tests__/native-parity.json", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:security, dg:dba]
  - id: 5
    name: "prestart-one-shot"
    depends_on: [4]
    files: ["native/src/Dg.Daemon/Gate/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/src/Dg.Core/Abstractions/**", "native/src/Dg.Core/Daemon/**", "native/src/Dg.Routing/**", "native/src/Dg.Cli/**", "native/tests/Dg.Daemon.Tests/Gate/**", "native/tests/Dg.Daemon.Tests/Serve/**", "native/tests/Dg.Daemon.Tests/Rig/**", "native/tests/Dg.Core.Tests/Daemon/**", "native/tests/Dg.Routing.Tests/**", "native/tests/Dg.Parity.Tests/**", "pkg/dg-daemon/src/main.ts", "pkg/dg-daemon/src/prestart.ts", "pkg/dg-daemon/src/server/bootstrap.ts", "pkg/dg-daemon/__tests__/prestart.spec.ts", "pkg/dg-daemon/__tests__/utils/**", "pkg/dg-daemon/__tests__/native/**", "pkg/dg-daemon/__tests__/native-parity.json", "scripts/native-daemon-parity.ts", "native/src/Dg.Core/Files/**", "native/tests/Dg.Core.Tests/Files/**", "native/tests/Dg.Core.Tests/Abstractions/**", "native/src/Dg.Daemon/Config/**", "native/tests/Dg.Daemon.Tests/Config/**", "pkg/dg-daemon/__tests__/fixtures/**", "pkg/dg-daemon/src/legacy-daemon-identity.ts", "pkg/dg-daemon/__tests__/legacy-daemon-identity.spec.ts", "scripts/daemon-fixtures.ts", "scripts/daemon-layout-fixtures.ts", "pkg/common/fixtures/daemon/layout/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code]
  - id: 6
    name: "wire-chat"
    depends_on: [5]
    files: ["native/src/Dg.Daemon/Wire/**", "native/tests/Dg.Daemon.Tests/Wire/**", "scripts/daemon-fixtures.ts", "scripts/daemon-wire-fixtures.ts", "pkg/common/fixtures/daemon/wire/chat/**", "pkg/common/__tests__/daemon-wire-fixtures.spec.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 7
    name: "sessions-http"
    depends_on: [6]
    files: ["native/src/Dg.Daemon/Sessions/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Pages/**", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Sessions/**", "native/tests/Dg.Daemon.Tests/Http/**", "native/tests/Dg.Daemon.Tests/Pages/**", "native/tests/Dg.Daemon.Tests/Rig/**", "scripts/daemon-fixtures.ts", "scripts/daemon-http-fixtures.ts", "pkg/common/fixtures/daemon/http/**", "pkg/dg-daemon/__tests__/native-parity.json", ".github/workflows/native.yml", ".github/workflows/release.yml", "native/src/Dg.Daemon/Config/**", "native/tests/Dg.Daemon.Tests/Config/**", "scripts/native-daemon-parity.ts", "scripts/native-ram-budget.ts", ".github/workflows/budgets.yml", "pkg/skills-test/__tests__/release-workflow.spec.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:security, dg:qa-code]
  - id: 8
    name: "ws-chat"
    depends_on: [7]
    files: ["native/src/Dg.Daemon/Sockets/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Store/DaemonDb.Messages.cs", "native/src/Dg.Daemon/Store/DaemonDb.Status.cs", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Sockets/**", "native/tests/Dg.Daemon.Tests/Rig/**", "scripts/daemon-fixtures.ts", "scripts/daemon-ws-fixtures.ts", "pkg/common/fixtures/daemon/ws/**", "pkg/common/fixtures/relay/connect/**", "pkg/dg-daemon/src/server/frame-handlers.ts", "pkg/dg-daemon/__tests__/native-parity.json", "pkg/dg-daemon/__tests__/server/connect-handshake.spec.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:qa-perf]
  - id: 9
    name: "cli-socket"
    depends_on: [8]
    files: ["native/src/Dg.Daemon/Sockets/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Sessions/**", "native/src/Dg.Daemon/Store/DaemonDb.AgentMessages.cs", "native/src/Dg.Daemon/Store/DaemonDb.Manifests.cs", "native/src/Dg.Daemon/Store/DaemonDb.Messages.cs", "native/src/Dg.Daemon/Store/DaemonDb.Status.cs", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Sockets/**", "native/tests/Dg.Daemon.Tests/Rig/**", "scripts/daemon-fixtures.ts", "scripts/daemon-cli-fixtures.ts", "pkg/common/fixtures/daemon/cli/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/src/Dg.Core/Process/**", "native/tests/Dg.Core.Tests/Process/**", "native/src/Dg.Daemon/Store/**", "native/tests/Dg.Daemon.Tests/Store/**", "scripts/daemon-store-fixtures.ts", "pkg/common/fixtures/daemon/db/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code]
  - id: 10
    name: "credentials"
    depends_on: [9]
    files: ["native/src/Dg.Daemon/Credentials/**", "native/src/Dg.Daemon/Wire/**", "native/src/Dg.Daemon/Store/CredentialsDb*.cs", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Sockets/**", "native/src/Dg.Daemon/Log/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Credentials/**", "native/tests/Dg.Daemon.Tests/Wire/**", "native/tests/Dg.Daemon.Tests/Rig/**", "native/tests/Dg.Parity.Tests/**", "scripts/daemon-fixtures.ts", "scripts/daemon-credentials-fixtures.ts", "pkg/common/fixtures/daemon/credentials/**", "pkg/common/fixtures/daemon/wire/credentials/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/src/Dg.Daemon/Crypto/**", "native/tests/Dg.Daemon.Tests/Crypto/**", "native/src/Dg.Core/Redact/**", "native/tests/Dg.Core.Tests/Redact/**", "native/tests/Dg.Daemon.Tests/Runtime/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa: [dg:security]
  - id: 11
    name: "wire-pw-ext"
    depends_on: [10]
    files: ["native/src/Dg.Daemon/Wire/**", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/tests/Dg.Daemon.Tests/Wire/**", "pkg/common/data/pw-ext-verbs.json", "pkg/common/src/pw-ext-verbs/**", "pkg/common/package.json", "pkg/common/tsconfig.json", "pkg/common/__tests__/pw-ext-verbs-data.spec.ts", "pkg/common/__tests__/daemon-wire-fixtures.spec.ts", "scripts/daemon-fixtures.ts", "scripts/daemon-wire-fixtures.ts", "pkg/common/fixtures/daemon/wire/pw-ext/**", "pkg/common/fixtures/daemon/wire/relay/**", "native/src/Dg.Core/Url/**", "native/tests/Dg.Core.Tests/Url/**", "pkg/common/fixtures/daemon/wire/url/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-code, dg:security]
  - id: 12
    name: "wire-proto-inbox"
    depends_on: [11]
    files: ["native/src/Dg.Daemon/Wire/**", "native/tests/Dg.Daemon.Tests/Wire/**", "scripts/daemon-fixtures.ts", "scripts/daemon-wire-fixtures.ts", "pkg/common/fixtures/daemon/wire/proto/**", "pkg/common/fixtures/daemon/wire/inbox/**", "pkg/common/__tests__/daemon-wire-fixtures.spec.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-code]
  - id: 13
    name: "relay"
    depends_on: [12]
    files: ["native/src/Dg.Daemon/Relay/**", "native/src/Dg.Daemon/Sockets/**", "native/src/Dg.Daemon/Store/DaemonDb.Inbox.cs", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Relay/**", "native/tests/Dg.Daemon.Tests/Rig/**", "scripts/daemon-fixtures.ts", "scripts/daemon-relay-fixtures.ts", "pkg/common/fixtures/daemon/relay/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/tests/Dg.Parity.Tests/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:qa-perf]
  - id: 14
    name: "assets"
    depends_on: [13]
    files: ["native/src/Dg.Daemon/Assets/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Store/DaemonDb.Assets.cs", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Assets/**", "native/tests/Dg.Daemon.Tests/Rig/**", "scripts/daemon-fixtures.ts", "scripts/daemon-assets-fixtures.ts", "pkg/common/fixtures/daemon/assets/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/src/Dg.Daemon/Sockets/**", "native/src/Dg.Daemon/Store/**", "native/tests/Dg.Daemon.Tests/Store/**", "native/tests/Dg.Daemon.Tests/Http/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:security]
  - id: 15
    name: "jobs-config"
    depends_on: [14]
    files: ["native/src/Dg.Daemon/Jobs/**", "native/tests/Dg.Daemon.Tests/Jobs/**", "scripts/daemon-fixtures.ts", "scripts/daemon-jobs-fixtures.ts", "pkg/common/fixtures/daemon/jobs/**", "pkg/common/fixtures/daemon/cron/**", "pkg/dg-daemon/__tests__/native/**", "native/src/Dg.Core/Daemon/**", "native/tests/Dg.Core.Tests/Daemon/**", "native/src/Dg.Daemon/Config/**", "native/tests/Dg.Daemon.Tests/Config/**", "pkg/common/fixtures/daemon/duration/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-code]
  - id: 16
    name: "jobs-runtime"
    depends_on: [15]
    files: ["native/src/Dg.Daemon/Jobs/**", "native/src/Dg.Daemon/Services/**", "native/src/Dg.Daemon/Credentials/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Store/DaemonDb.Jobs.cs", "native/src/Dg.Daemon/Store/DaemonDb.Feed.cs", "native/src/Dg.Daemon/Store/DaemonDb.AgentMessages.cs", "native/src/Dg.Core/Process/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Jobs/**", "native/tests/Dg.Daemon.Tests/Services/**", "native/tests/Dg.Daemon.Tests/Rig/**", "native/tests/Dg.Core.Tests/Process/**", "scripts/daemon-fixtures.ts", "scripts/daemon-jobs-fixtures.ts", "pkg/common/fixtures/daemon/jobs/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/src/Dg.Daemon/Dispatch/**", "native/tests/Dg.Daemon.Tests/Dispatch/**", "native/src/Dg.Daemon/Wire/**", "native/tests/Dg.Daemon.Tests/Wire/**", "native/src/Dg.Daemon/Log/**", "native/src/Dg.Daemon/Store/**", "native/tests/Dg.Daemon.Tests/Store/**", "native/tests/Dg.Daemon.Tests/Credentials/**", "native/tests/Dg.Daemon.Tests/Http/**", "native/tests/Dg.Parity.Tests/**", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 17
    name: "dispatch-overwatch"
    depends_on: [16]
    files: ["native/src/Dg.Daemon/Dispatch/**", "native/src/Dg.Daemon/Overwatch/**", "native/src/Dg.Daemon/Sockets/**", "native/src/Dg.Daemon/Http/**", "native/src/Dg.Daemon/Store/DaemonDb.Commands.cs", "native/src/Dg.Daemon/Store/DaemonDb.Overwatch.cs", "native/budgets/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/State/**", "native/src/Dg.Daemon/Runtime/**", "native/src/Dg.Daemon/DaemonCommands.cs", "pkg/dg-daemon/__tests__/native/**", "native/tests/Dg.Daemon.Tests/Dispatch/**", "native/tests/Dg.Daemon.Tests/Overwatch/**", "native/tests/Dg.Daemon.Tests/Rig/**", "scripts/daemon-fixtures.ts", "scripts/daemon-dispatch-fixtures.ts", "pkg/common/fixtures/daemon/dispatch/**", "pkg/common/fixtures/daemon/overwatch/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/src/Dg.Daemon/Crypto/**", "native/tests/Dg.Daemon.Tests/Crypto/**", "native/src/Dg.Daemon/Store/**", "native/tests/Dg.Daemon.Tests/Store/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:qa-perf]
  - id: 18
    name: "commands-help"
    depends_on: [17]
    files: ["native/src/Dg.Daemon/Commands/**", "native/src/Dg.Daemon/Gate/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/src/Dg.Cli/**", "native/tests/Dg.Daemon.Tests/Commands/**", "native/tests/Dg.Parity.Tests/**", "native/tests/Dg.Routing.Tests/**", "pkg/common/data/daemon-command-tree.json", "scripts/daemon-help-fixtures.ts", "pkg/common/fixtures/daemon/help/**", "pkg/dg-daemon/__tests__/native/**", ".github/workflows/native.yml", "scripts/daemon-fixtures.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-code]
  - id: 19
    name: "commands-lifecycle"
    depends_on: [18]
    files: ["native/src/Dg.Daemon/Commands/**", "native/src/Dg.Daemon/Autostart/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/src/Dg.Daemon/Dg.Daemon.csproj", "pkg/common/data/dg-completion.*", "native/src/Dg.Core/Daemon/**", "native/src/Dg.Core/Process/**", "native/src/Dg.Core/Files/**", "native/tests/Dg.Daemon.Tests/Commands/**", "native/tests/Dg.Daemon.Tests/Autostart/**", "native/tests/Dg.Core.Tests/Files/**", "native/tests/Dg.Core.Tests/Process/**", "native/tests/Dg.Core.Tests/Daemon/**", "native/tests/Dg.Parity.Tests/**", "scripts/daemon-fixtures.ts", "scripts/daemon-commands-fixtures.ts", "pkg/common/fixtures/daemon/commands/**", "pkg/common/fixtures/daemon/autostart/**", "pkg/dg-daemon/__tests__/utils/**", "pkg/dg-daemon/__tests__/native/**", "pkg/dg-daemon/__tests__/native-parity.json", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-devops]
  - id: 20
    name: "commands-jobs"
    depends_on: [19]
    files: ["native/src/Dg.Daemon/Commands/**", "native/src/Dg.Daemon/Jobs/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/tests/Dg.Daemon.Tests/Commands/**", "native/tests/Dg.Daemon.Tests/Jobs/**", "scripts/daemon-fixtures.ts", "scripts/daemon-commands-fixtures.ts", "pkg/common/fixtures/daemon/commands/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/src/Dg.Core/Files/**", "native/tests/Dg.Core.Tests/Files/**", "native/src/Dg.Core/Daemon/**", "native/tests/Dg.Core.Tests/Daemon/**", "native/src/Dg.Daemon/Store/**", "native/tests/Dg.Daemon.Tests/Store/**", "native/tests/Dg.Parity.Tests/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-code]
  - id: 21
    name: "commands-job-sources"
    depends_on: [20]
    files: ["native/src/Dg.Daemon/Commands/**", "native/src/Dg.Daemon/Jobs/**", "native/src/Dg.Daemon/Credentials/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/tests/Dg.Daemon.Tests/Commands/**", "native/tests/Dg.Daemon.Tests/Jobs/**", "scripts/daemon-fixtures.ts", "scripts/daemon-commands-fixtures.ts", "pkg/common/fixtures/daemon/commands/**", "pkg/dg-daemon/__tests__/native-parity.json", "native/tests/Dg.Parity.Tests/**", "native/tests/Dg.Daemon.Tests/Credentials/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:security]
  - id: 22
    name: "gate-flip"
    depends_on: [21]
    files: ["native/src/Dg.Daemon/Gate/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/Commands/**", "native/src/Dg.Daemon/DaemonCommands.cs", "native/src/Dg.Core/Config/**", "native/src/Dg.Core/Daemon/**", "native/tests/Dg.Daemon.Tests/Gate/**", "native/tests/Dg.Daemon.Tests/Serve/**", "native/tests/Dg.Core.Tests/Config/**", "native/src/Dg.Core/Abstractions/**", "native/src/Dg.Routing/**", "native/src/Dg.Cli/**", "native/tests/Dg.Routing.Tests/**", "native/tests/Dg.Config.Tests/**", "native/tests/Dg.Parity.Tests/**", "pkg/common/src/node/dg-toml.ts", "pkg/common/src/node/daemon-start.ts", "pkg/common/src/node/program.ts", "pkg/common/__tests__/**", "pkg/dg-daemon/__tests__/utils/**", "pkg/dg-daemon/__tests__/native/**", "pkg/dg-daemon/__tests__/native-parity.json", "pkg/dg-daemon/__tests__/native-parity-list.spec.ts", "scripts/native-daemon-parity.ts", "docs/config.md", ".github/workflows/native.yml", "native/tests/Dg.Daemon.Tests/Commands/**", "native/tests/Dg.Daemon.Tests/Rig/**", "native/tests/Dg.Completion.Tests/**", "pkg/skills-test/__tests__/config-docs.spec.ts", "pkg/skills-cli/src/install/daemon-autostart.ts", "pkg/dg-daemon/src/commands/start.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa: [dg:qa-devops, dg:qa-code]
  - id: 23
    name: "budgets-release-docs"
    depends_on: [22]
    files: ["native/budgets/**", "scripts/ram-budget.ts", "scripts/ram-budget/**", "scripts/native-daemon-smoke.ts", "pkg/skills-test/__tests__/native-daemon-smoke.spec.ts", "pkg/skills-test/__tests__/release-workflow.spec.ts", ".github/workflows/native.yml", ".github/workflows/release.yml", "docs/adr/**", ".agents/decisions/**", "docs/jobs-and-services.md", "docs/chat.md", "docs/config.md", "docs/install.md", "docs/DEVELOPER.md", "docs/lean-baseline.md", "docs/runbooks/native-daemon.md", "docs/runbooks/INDEX.md", ".agents/school/engineering.md", "pkg/skills-test/__tests__/**"]
    agents:
      primary: dg:devops
      confidence: high
      complexity: medium
      qa: [dg:qa-devops]
execution:
  profile: balance
permissions:
  run_commands: true
  git_push: true
  gh_pr_create: true
  slice_commits: true
  housekeeping_commit: true
  auto_cleanup_worktree: false
---

# C# stage 2, part 2: the daemon in C#

## Purpose
Port all of pkg/dg-daemon, the serve path and every daemon CLI verb, from Bun to C# NativeAOT under native/src/Dg.Daemon inside the one dg binary. The native daemon is on by default at merge, with a Bun fallback, a hidden Bun one-shot for legacy start-time work and a breaker that returns to Bun after 3 failed native starts in 10 minutes. The daemon RAM budget is 30 MB, a hard gate (owner decision); work toward the 13-17 MB of ADR 0058 is a later follow-up. This is the last part of stage 2 of the staged C# port (spec 027, ADR 0058), after the phone listener (spec 031, ADR 0067).

## Scope
### Included
- `dg daemon serve` in C#: HTTP routes, /ws, /cli, sessions, relay, credentials, assets, jobs, services, dispatch, overwatch, local pages
- Every daemon CLI verb in C#: status, start, stop, restart, completion, autostart install, remove and status, origin show and clear, sessions clear, and job add, list, status, enable, setup, disable, start, stop, restart, update, remove and logs
- Gate DG_DAEMON_NATIVE and `[daemon] native`, default on; DG_FRONT=0 also opts out
- Hidden Bun one-shot before the bind for legacy start-time work, skipped by a version stamp; breaker to Bun after 3 failed native starts in 10 minutes; the Bun spawner starts the daemon through the front door
- daemon.db at schema 16 only in C#; a new database comes from a generated v16 snapshot; credentials.db version 1
- Hand-ported validators with shared golden fixtures in pkg/common/fixtures/daemon; pw-ext verb tables as data in pkg/common/data that both runtimes read
- Parity gate: the Bun specs that spawn the daemon run against the native binary on linux-x64 in CI
- Daemon state as immutable records; each change is a message record applied by a pure reducer; effects are records that a runtime runs in emission order
- Commander help and usage error text of every daemon verb in C#, byte for byte with Bun
- Daemon RSS hard gate of 30 MB on linux-x64
- RAM and size budgets, CI on 6 RIDs, release smoke, docs, ADR 0070
- One PR, slices built in sequence on one branch
- Runbook: new docs/runbooks/native-daemon.md — new gate, breaker and one-shot failure modes
### Excluded
- Legacy start-time work in C#: layout moves, keychain move, schema steps 1-15, jobs config migration, legacy session import, autostart unit rewrite, stop of the daemon of another home
- Any daemon.db or credentials.db schema change
- Any change to an HTTP route, a WebSocket frame or the relay contract
- Roster discovery (branch feature/native_phone_roster)
- dg-agent and dg-skills commands (stage 3)
- Removal of the Bun daemon code or of dg-core
- The browser extension, which stays TypeScript
- Edits to Dg.Phone and Dg.Hooks sources; a follow-up PR removes their copies after #305 and perf/native-listener-rss merge
- RAM work below the 30 MB budget, and a separate dg-daemon binary

### Slice 1 — spike-measure

#### Engineering
- [x] Create native/src/Dg.Daemon and native/tests/Dg.Daemon.Tests, add both to native/Dg.slnx, and reference Dg.Daemon from Dg.Cli.csproj
- [x] Define the host seam in Dg.Daemon/Host: IHttpHost (bind 127.0.0.1:<port>, stop), DaemonRequest and DaemonResponse records, IDaemonSocket (send text, close with code and reason, receive)
- [ ] Implement HttpListenerHost behind IHttpHost
- [x] Add DaemonCommands.Create to CompositionRoot.Commands; register `daemon serve`, which returns ExitCodes.NotNative unless DG_DAEMON_NATIVE is `1`
- [x] Spike serve: bind the DG_PORT port, answer GET /healthz with the Host and Origin rule of handleHealthCheck (http.ts 222-238), echo text frames on /ws, open one SQLite file in WAL mode and run one AES-256-GCM encrypt
- [ ] Dg.Core/Process ProcessLauncher.StartGroup: on Linux and macOS through a hidden front door word that calls setsid and then execv; on Windows with a new process group
- [x] ProcessLauncher.KillTree(pid, grace, probe): SIGTERM to the process group, a liveness probe each `probe` interval (default 50 ms), SIGKILL after `grace`; on Windows `taskkill /T /F /PID <pid>` as pkg/common/src/node/process.ts does; grace and probe are parameters because dispatch (500 ms), credentials exec (2,000 ms), job stop and Capture use different values
- [x] ProcessLauncher.StartDetached: the child gets a new session and null stdio, and does not hold the caller's stdout or stderr pipe
- [x] scripts/ram-budget.ts: add `--layout <dir>` (copies dg, dg-core and libe_sqlite3 into the temp home layout), a native ready check (poll GET /healthz with a loopback Host until 200; the poll time is the start-to-ready time) and an exe assertion (the run fails when /proc/<pid>/exe of the measured process is not the native dg); cover the three with specs in scripts/ram-budget/__tests__; then measure the spike daemon with `--dg <native dg> --layout <dir> --only "daemon idle" --idle 120 --env DG_DAEMON_NATIVE=1`
- [x] First step, before any csproj edit: publish the unmodified dg on linux-x64 and record the before numbers (raw and zstd bytes; version, completion and hooks peak RSS and p50 through scripts/native-ram-budget.ts); record the after numbers at the end of the slice with the same machine and the same publish command; write every number into the slice summary and say if it is a local or a CI number
- [x] native.yml: add pkg/dg-daemon/**, pkg/common/src/**, pkg/common/__tests__/**, pkg/common/data/**, pkg/common/fixtures/daemon/**, scripts/daemon-*.ts and scripts/native-daemon-*.ts to the paths filter; run the Host and Process tests on all 6 RIDs
- [x] Create native/budgets/native-daemon-ram-linux-x64.json with the `daemon idle` case at peakMB 30 (owner decision R1) and growthMB 4.31 (owner decision R8, the Bun limit) and run the case with `--gate --budgets` on that file
- [x] Leave native/budgets/native-linux-x64.json and native/budgets/native-ram-linux-x64.json as they are; the dg size and the version, completion and hooks numbers are report-only until the last slice raises those budgets
- [x] If HttpListenerHost fails a D5 check (NativeAOT publish warnings, Host 204 and 400 parity, Windows bind without elevation): add SocketHost (Socket accept loop, HTTP/1.1 request parser, WebSocket.CreateFromStream) behind the same IHttpHost and delete HttpListenerHost
- [x] The spike serve is `SpikeServe`, one throwaway static class with no DaemonState, message or effect type; slice 3 deletes it; it uses stand-in instanceId and daemonId values that slices 2 and 3 replace; the Host seam types (DaemonRequest, DaemonResponse, IDaemonSocket) are final and are sealed records or interfaces
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [ ] Before HttpListenerHost: run a probe on Linux and on Windows that sends `Host: evil.example` to an HttpListener bound to the prefix `http://127.0.0.1:<port>/`; when the listener answers 400 by itself and app code does not see the request, do not build HttpListenerHost and build SocketHost; when both hosts exist, record the daemon peak RSS and the dg size of each
- [x] One measured layout for the whole bundle: a folder with dg, dg-core and libe_sqlite3 from one named `dotnet publish` command of Dg.Cli; write the command into the slice summary; every before and after run uses it
- [x] ProcessLauncher takes one `ProcessStart` sealed record (program, arguments, cwd, a full replacement environment or inherit, stdin mode null, empty, text or inherit, stdout and stderr mode pipe, inherit or file); the program resolves through ExecutableLookup.Which and starts by full path
- [x] The signatures of StartGroup, KillTree and StartDetached and their error type are final after this slice; later slices add files and do not change them
- [x] The hidden setsid word stays (Code Structure, Process launcher: a posix_spawn child is outside System.Diagnostics.Process): it is checked on argv[0] before routing, is absent from the Dg.Routing route table and the completion tree, resolves the program with ExecutableLookup.Which and starts the full path; record the front door RSS before and after the word
- [x] DaemonRequest keeps headers and body bytes out of the generated ToString (PrintMembers override)
- [ ] The KillTree and StartDetached tests use the test binary started again with an argument as the child and the grandchild on all 6 RIDs; no shell
- [x] native/budgets/native-daemon-ram-linux-x64.json holds only the `daemon idle` case in this slice
- [x] No new package enters native/Directory.Packages.props; when the `daemon serve` registration changes the output of scripts/native-routes.ts or a Dg.Parity.Tests golden, regenerate it in this slice

#### Testing Criteria
##### Contracts
- [x] GET /healthz with Host `127.0.0.1:<port>` and no Origin returns 200 with the JSON keys daemon, protocolVersion, instanceId and daemonId
- [x] GET /healthz with Host `evil.example` returns 204 with an empty body
- [x] GET /healthz with Origin `https://example.com` returns 204 with an empty body
- [x] A GET of another path with Host `evil.example` returns 400 with the body `refused: Host header is not the loopback authority`
- [x] A WebSocket client that connects to /ws gets its text frame back
- [x] A TCP connect to the first non-loopback IPv4 address of the machine on the daemon port is refused; when the machine has no such address the test reports a skip with that reason
- [ ] On the win-x64 and win-arm64 CI legs the bind succeeds without elevation
- [ ] StartGroup: the child's stdout is read to the end and its exit code is reported; KillTree leaves no process of the group alive, a grandchild included (Linux, macOS, Windows)
- [ ] StartDetached: the caller's stdout pipe reaches end of file while the child still runs (Linux, macOS, Windows)
- [x] `dg daemon serve` without DG_DAEMON_NATIVE=1 returns NotNative and the front door launches dg-core
- [ ] dotnet publish of Dg.Cli with PublishAot gives zero IL and trim warnings on all 6 RIDs; this one publish run is also the D5 warning check
- [ ] On Windows the StartGroup test proves the grandchild is gone through KillTree, not through group membership
- [x] ToString of a DaemonRequest with an `Authorization` header does not contain the header value
- [x] scripts/ram-budget.ts fails the run when the measured pid is not the native dg, and does not take the before sample until /healthz answers 200 (specs in scripts/ram-budget/__tests__)
- [ ] The Host probe result for Linux and for Windows is in the slice summary

#### Acceptance Criteria
- [x] The slice summary holds: dg size before and after (raw and zstd), the version, completion and hooks RSS and p50 before and after, the spike daemon peak RSS and growth from the `daemon idle` case, the start-to-ready time, and the D5 result (HttpListenerHost or SocketHost, with the failed check named for SocketHost)
- [x] The `daemon idle` gate passes at peakMB 30 and growthMB 4.31; a growth failure or an exe-check failure fails the slice; execution stops for the owner only when the spike daemon peak RSS is above 30 MB

### Slice 2 — substrate

#### Engineering
- [x] Dg.Core/Daemon: DaemonHandle sealed record (pid, port, instanceId, versions.package, versions.protocol as double) with the Bun validateDaemonHandle verdicts (finite number for pid and port, non-empty instanceId); the pid file bytes are JSON.stringify(handle) with key order pid, port, instanceId, versions{package, protocol}, no indent and no final newline; atomic write
- [x] Dg.Core/Daemon: owner token ensure and read (owner-token.ts: 32 random bytes as base64url with no padding; write to a temp file, chmod 0600, rename; a read trims and treats empty as absent; each ensure, read and mint adds the token to SecretRegistry) and daemon id ensure (daemon-id.ts: temp file plus hard link so concurrent starters adopt one winner; on Windows File.Move without overwrite, where an IOException means the race was lost)
- [x] Dg.Core/Files: PrivateFile (file mode 0600, directory mode 0700, atomic write by rename)
- [x] Dg.Core/Json: JsJson writer whose bytes equal JSON.stringify for strings, numbers, booleans, null, arrays and objects in insertion order, with the indent argument that the Bun code uses (none and 2 spaces)
- [x] Dg.Core/Redact: port redactText, redactSecrets, redactLiterals, RedactOptions, RedactPattern, maskJsonStrings and redactUnknown of pkg/common/src/redact.ts; installRedactingConsole and emitRedacted are not ported
- [x] Dg.Core/Credentials: Secret holder (sealed class; Reveal() is the only read; no implicit conversion; ToString gives `[redacted]`; GetHashCode is a constant; reference equality); the Rig structural comparer compares two Secret values by content with a fixed-time compare
- [x] Dg.Core/Process: ProcessLauncher.Capture in a new file ProcessLauncher.Capture.cs: takes the slice 1 ProcessStart record and a timeout; returns a sealed record (Status, TimedOut, Stdout and Stderr as ReadOnlyMemory<byte>); returns on child exit plus a 500 ms pipe-close grace; a timeout kills the group with KillTree and returns status 128 + signal with the output read so far, as runCaptureBytes does; a start failure throws and a nonzero exit returns
- [x] Dg.Daemon/Errors: DaemonCliException(message, exitCode) and exit codes 1, 2, 3, 4 and 78 named as in pkg/common/src/errors.ts; a daemon verb prints `dg daemon: <redacted message>` on stderr and returns the code
- [x] Dg.Daemon/Log: log writer with the file name, line format, size cap and last-error memory of server/log.ts
- [x] scripts/daemon-fixtures.ts with --check (createEmitter of native/tests/fixture-support.ts) calls scripts/daemon-core-fixtures.ts, which writes pkg/common/fixtures/daemon/handle, pkg/common/fixtures/daemon/json and pkg/common/fixtures/daemon/redact; native.yml runs the check
- [x] No source file of Dg.Phone or Dg.Hooks changes (owner decision R3)
- [x] This slice holds helpers only (reducer rule K1 of Code Structure): data types are sealed records (DaemonHandle, the Capture result, the log line); Secret, SecretRegistry, the logger and ProcessLauncher are sealed resource classes; no state, message, reducer or effect type belongs to this slice
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Dg.Core/Daemon: remove-when-owned follows removePidFileOwnedBy step by step: read; compare pid and instanceId; rename to `<path>.<pid>.<guid>.reap`; read the claimed file again; link it back when it no longer matches, or rename it back on an error other than EEXIST; delete the claimed file in a finally block; on Windows the link step is File.Move without overwrite
- [x] Dg.Core/Daemon: IsDaemonLive uses a raw loopback socket GET /healthz behind a small interface (no HttpClient in the front door): timeout 1,500 ms, header `Host: 127.0.0.1:<port>`, true only for a 2xx answer with an equal instanceId, false for every error
- [x] Dg.Core/Redact: SecretRegistry, a sealed resource class with a static default instance (noteSecret, clearNotedSecrets); redactText reads it and reads the environment at call time through a seam; only effect interpreters, loggers and verbs call it, never a reducer
- [x] Dg.Core/Redact is the one place of this bundle that may use System.Text.RegularExpressions: [GeneratedRegex] only, CultureInvariant, with explicit classes where JS and .NET differ (`[0-9]`, the JS white space set with U+FEFF, `\z` for a JS `$`); string searches use StringComparison.Ordinal; encodeURIComponent, URLSearchParams form encoding and the JSON string escape form are hand ports; record the dg size delta of the Regex code in the slice summary
- [x] Dg.Core/Json: JsJson.Parse(ReadOnlySpan<byte>) gives JsValue, an immutable ordered tree with the JSON.parse results: numbers as double (`1e400` is Infinity), a lone surrogate escape kept as its UTF-16 unit, a duplicate key at its first position with its last value, key enumeration in JS order (integer-like keys first, ascending), nesting to depth 4,096; comments and trailing commas are errors; invalid UTF-8 input decodes to U+FFFD as Buffer.toString does; JsValue.ToString prints the node kind only
- [x] Dg.Core/Json: the JsJson writer is a Begin and End writer struct that also writes a JsValue; numbers follow ECMAScript Number::toString (`-0` gives `0`, NaN and Infinity give `null`); a lone surrogate prints as lowercase `\udXXX`; control characters print as lowercase `\u00xx` except `\b \t \n \f \r`; U+2028, U+2029, `/` and DEL stay raw; with indent 2 an empty array or object stays on one line; a counting sink returns the UTF-8 byte length with no buffer
- [x] Dg.Daemon/Errors: static DaemonCli.Run(Func<int> body, TextWriter stderr) prints and maps errors; DaemonCliException does not derive from DgException; another exception type prints what Bun main.ts prints for it; exit codes 5 and 6 of errors.ts are dg-agent codes and are not ported
- [x] Dg.Daemon/Log details from server/log.ts: UTC day stamp in the file name; line `<ISO-8601 with ms and Z> [level] <redacted text>` plus a line feed; file mode 0600 and directory mode 0700; prune keeps today and the six days before it and deletes only names that match `daemon-YYYY-MM-DD.log`; at 5,000,000 bytes the file is cut to 0 before the write; all writes go through one lock in call order; Flush has a 2,000 ms budget; a write never throws into the caller; time comes from TimeProvider; getLastError holds the same text as Bun
- [x] scripts/daemon-fixtures.ts is an area registry: one entry for each area script; each area emitter owns only its own subfolders of pkg/common/fixtures/daemon, so a run of one area never deletes files of another
- [x] Every new Dg.Core type that Dg.Daemon calls is public; Dg.Core.csproj and its InternalsVisibleTo list do not change; ExecutableLookup and DgPaths (DaemonDir, PidPath, LogDir) are used and not changed
- [x] pkg/dg-daemon/__tests__/native/daemon-core-fixtures.spec.ts is the Bun side of the fixtures: Bun readPidFile, the owner token read and the daemon id read accept the C#-format rows; the files that C# reads as written by Bun are fixture files that this script writes under --check

#### Testing Criteria
##### Contracts
- [x] The pid file C# writes is byte-equal to JSON.stringify of the same handle for each row of pkg/common/fixtures/daemon/handle, and Bun readPidFile accepts it
- [x] C# gives the Bun verdict for each row of the handle fixture: a `token` key present, no instanceId, no versions.package and a non-number versions.protocol are rejected; port 0, port 65536 and port 1.5 are accepted as Bun accepts them
- [x] JsJson bytes equal the JSON.stringify bytes for each row of pkg/common/fixtures/daemon/json: control characters, quote, backslash, U+2028, a lone surrogate, a non-BMP character, -0, 1e21, 1e-7, an integer above 2^53, nested key order, and each of them with a 2-space indent
- [x] Redact output equals the redact.ts output for each row of pkg/common/fixtures/daemon/redact
- [x] Bun reads an owner token and a daemon id that C# wrote, and C# reads the ones Bun wrote; both files have mode 0600
- [x] ToString of a record that holds a Secret does not contain the secret value
- [x] Capture kills the group of a child that passes its timeout and returns status 128 + signal, TimedOut true and the output read so far; a program name with a planted file of that name in the cwd runs the PATH program
- [x] DaemonCli.Run returns 78 and prints `dg daemon: <message>` on stderr, with redaction, for a DaemonCliException with exit code 78; a DgException-style `dg:` prefix never prints
- [x] Each log case of pkg/dg-daemon/__tests__/server/log-redact.spec.ts and log-retention.spec.ts that needs no running daemon has a C# test with the same file content
- [x] bun scripts/daemon-fixtures.ts --check exits 0 on the committed fixtures and 1 when one is stale
- [x] Redact fixture rows include: the Kelvin sign and the long s under a JS `/i` pattern, an email at the string start, a `\uXXXX` escape that spans a masked range, a secret shorter than 8 characters, a clipped-start secret, a URL-encoded secret and a `+`-form secret; one row runs a line near the 5,000,000-byte log cap
- [x] A token that the owner token ensure made is masked by a later redactText call (SecretRegistry)
- [x] A C#-minted owner token has 43 characters of the base64url alphabet; 8 parallel daemon id ensure calls return one value
- [x] Remove-when-owned leaves the file of another instance, removes its own file, and keeps a successor file that appears between the rename and the second read (test seam after the rename)
- [x] PrivateFile.WriteAtomic leaves no temp file after a failed write; mode 0600 and 0700 and hard-link assertions run on Unix only, and the Windows assertion is the file content
- [x] JsJson.Parse equals JSON.parse for each row of pkg/common/fixtures/daemon/json/parse: a duplicate key, `1e400`, a lone surrogate escape, a leading BOM, invalid UTF-8, integer-like keys, depth 64, 65 and 1,000; the counting sink equals the byte length of the written text
- [x] The log writer keeps call order for 1,000 writes from 8 threads; a write to a read-only directory does not throw

#### Acceptance Criteria
- [x] Dg.Core.Tests, Dg.Daemon.Tests and the Bun fixture spec pass, and the NativeAOT publish has zero IL and trim warnings
- [x] The slice summary holds the dg size (raw, zstd) and the version, completion and hooks RSS before and after this slice (report-only), and the count of log-redact and log-retention cases that have a C# test
- [ ] The NativeAOT publish has zero IL and trim warnings on all 6 RIDs

### Slice 3 — runtime-serve

#### Engineering
- [x] Dg.Daemon/State: the DaemonState root record, the IDaemonMessage and IDaemonEffect types (each concrete type a sealed record), and RootReducer.Reduce(state, message), a pure static function that returns the new state and an ordered effect list and dispatches to the area reducers by a switch on the message type
- [x] Area layout rule: each area folder holds its state record, its message records, its effect records, one pure static reducer and one effect interpreter
- [x] No reducer reads a clock, a random source, the environment, a file, a socket or the database. Facts rule (K2): before each Reduce call, also for raised and result messages, the runtime fills a MessageFacts value from one static table keyed by message type: Now always; a block of random bytes, the owner token (Secret), the pinned origin and the jobs config only for the types flagged for them. Random rule (K3): a value that a reducer branches on or that the state or a frame holds comes in the message; a value that is only stored or returned through a result message (AES nonce, grant token, approval key) is made by the interpreter through an injectable IRandomSource; every time stamp comes from MessageFacts.Now
- [x] Dg.Daemon/Runtime: DaemonRuntime takes one message at a time from one channel, calls RootReducer, replaces the state and then runs the effects in emission order
- [x] A synchronous effect (a store call, a synchronous file write) puts its result message into a turn queue, and the runtime reduces the turn queue to empty before it takes the next channel message; one turn equals one Bun run-to-completion step
- [x] An asynchronous effect (socket send, HTTP response, timer, child process) posts its result to the channel as a new message
- [x] SendFrame effects for one socket leave through one first-in first-out queue; each collection that Bun iterates in insertion order (connections, sessions) keeps insertion order in the state
- [x] Timers: StartTimer(key, due) and CancelTimer(key) effects and TimerFired(key) messages over TimeProvider; each Bun setTimeout delay becomes a timer with the same delay
- [x] Failure rule: an effect that fails returns a failure message; a reducer exception is logged with the message type and leaves the state as it was
- [x] State rule: the state holds only what the Bun daemon keeps in process memory (session registry, connections, pending waits, relay requests, page and intake codes, limiters, running children, timer keys); each thing that Bun reads from daemon.db, credentials.db or config.json at the time of use stays behind a store or file effect, or comes into the message as a fact (rule K2), and is never cached in the state
- [x] Start rule: serve builds the first DaemonState before the first message, in the Bun order. Slice 3 runs: log open, owner token ensure, daemon id ensure, bind, pid file write. Named empty slots: gate and breaker (slice 22), prestart check and one-shot (slice 5), key and stores open with recoverStaleClaims (slice 4), session registry load (slice 7). A Started message then lets each area emit its first effects
- [x] Tests/Rig: ReducerHarness (messages in, state and effects out; no host and no sockets; it runs the turn queue and answers each synchronous effect from a table of interpreters, a recording fake by default), a structural comparer for states and effect lists, and an in-memory IHttpHost
- [x] Serve: WSL guard with exit 3 (wsl-guard.ts), candidate ports (DG_PORT, or 47823 plus 9 fallbacks), bind, deferral to a live rival on a bind conflict (awaitBindRival), new instance id, pid file write
- [x] Serve: SIGTERM and SIGINT become a ShutdownRequested message; shutdown is the state ShuttingDown(stage) over one ordered stage list in Serve (stop idle controller, stop jobs, stop services, clear timers, close sessions and wait for their close sends, remove active-daemon.json, remove the own pid file, close stores, exit 0); a stage with no owner yet is empty; each later slice fills its stage and adds no stage; the exit effect is emitted only at the last stage; a second signal does not start the list again
- [x] Routes as reducer cases over one ordered route table in Http (Http holds the table, HttpState, the route reducer and the Respond interpreter; Serve holds the start and shutdown sequence): /healthz and /health full payload before the Host check, GET /status with the payload of server/status.ts; later slices add a row and do not reorder
- [x] Dg.Daemon.csproj writes a DaemonBuild.PackageVersion constant from the `version` of pkg/dg-daemon/package.json in a target before CoreCompile (the BuildVersion pattern of Dg.Routing.csproj), so every build, dev builds included, reports the same versions.package as DG_DAEMON_PACKAGE_VERSION; pkg/skills-test/__tests__/release-versions.spec.ts already holds status.ts equal to package.json
- [x] daemon-harness.ts: when DG_DAEMON_TEST_BIN is set, spawnServe and the CLI and status runners start `<bin> daemon <args>` with DG_DAEMON_NATIVE=1; on Linux a boot fails when /proc/<pid of daemon.pid>/exe is not that binary
- [x] pkg/dg-daemon/__tests__/native-parity.json with two lists: `native` (spec paths) and `bunOnly` (path, kind and reason; kind is `pending-slice`, `legacy-start` or `bun-runtime`)
- [x] native-parity-list.spec.ts fails when a spec under pkg/dg-daemon/__tests__ that calls spawnServe, bootServe, bootWithServices or the harness CLI runner is in neither list
- [x] scripts/native-daemon-parity.ts lays out the published `dg`, libe_sqlite3 and a `dg-core` shim that runs the Bun dg from source and logs each call, then runs `bun test` over the `native` list with DG_DAEMON_TEST_BIN set; native.yml gets a second linux-x64 job `native-daemon` that downloads the native-dg-linux-x64 artifact and runs this script and the `daemon idle` case (report-only, explicit `--runs`), so the build job stays inside its timeout
- [x] Seed native-parity.json with every spec under pkg/dg-daemon/__tests__ that starts a daemon or a daemon CLI process. Rule: a spec that spawns and passes with the slice 3 serve is `native`; a spec that spawns and needs a later surface is `bunOnly` `pending-slice` with the id of the first slice after which every surface it uses is ported; a spec that needs legacy start-time work is `legacy-start`; a spec that imports daemon functions and drives them in process, or injects Bun seams, is `bun-runtime` and its owner slice maps each case to a C# test; each later slice moves only its own entries
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Fan-out rule: a message that more than one area handles (SessionClosed, SessionsChanged, AgentGone, MessageStored, SocketClosed, SweepTick, Started, ShutdownRequested) goes to each area reducer in the order of one list in RootReducer (Sessions, Sockets, Relay, Assets, then the other areas in slice order) and the effect lists are joined in that order; a message type with no case throws a named `unhandled message` error
- [x] `Raise(message)` effect: a reducer uses it to give a derived message to the other areas; the runtime reduces the raised message inside the same turn
- [x] The turn is depth-first: the effects of a result message or of a raised message run before the rest of the parent effect list, as a synchronous Bun call or event emit does; a turn deeper than 64 levels is cut with one log line `turn depth exceeded`
- [x] Growth seam: DaemonState has one init member for each area; a new area is new files plus one member in DaemonState, one line in the fan-out list and one line in the interpreter registry file; no later slice changes the shape of an earlier area record
- [x] The channel is an unbounded Channel<IDaemonMessage> with one reader; the per-socket send queue is unbounded as in Bun
- [x] HTTP body rule (K5): HttpRequestReceived carries the request head only; the route reducer runs the head guards first and then emits ReadBody(requestId, cap); the answer is an HttpBodyRead message (bytes or too-large); the pending request is a record in HttpState and a client abort removes it; the cap table gives CHAT_MAX_ASSET_BYTES for the routes that Bun reads with req.json() (Bun.serve maxRequestBodySize, http.ts 281) and each route's own cap elsewhere
- [x] A reducer exception or an interpreter failure for an HTTP request still answers the request, with the status and body that Bun.serve gives for a thrown handler (from a Bun fixture)
- [x] Timers of this slice: the bind-rival poll and the shutdown drain; the timer service is in Runtime; the idle TTL controller is slice 7, and until then a native daemon does not idle out
- [x] Until slice 4, /status reports keySource `unavailable (no key store open)`, versions.userVersion 0 and sessionCount 0
- [x] daemon-harness.ts with DG_DAEMON_TEST_BIN unset behaves as before this slice; native-parity-list.spec.ts also detects a spec that starts the daemon entry with a direct Bun.spawn, checks that every listed path exists and that no path is in both lists, accepts only the three kinds, and requires a slice id from 4 to 22 on each `pending-slice` entry
- [x] Run the `daemon idle` case against the slice 3 serve (report-only) and write peak and growth into the slice summary; execution stops for the owner only when the peak is above 30 MB (owner decision R1)

#### Testing Criteria
##### Contracts
- [x] RootReducer.Reduce gives a structurally equal state and effect list for the same state and message on two calls (ReducerHarness with the structural comparer, no clock)
- [x] The runtime runs the effects of one message in emission order, and reduces the result of a synchronous effect before the next channel message
- [x] Two SendFrame effects to one socket arrive in emission order while another socket does not read
- [x] With a fake TimeProvider a TimerFired message does not arrive before its due time, and CancelTimer stops it
- [x] A reducer exception for one message writes one log line with the message type, leaves the state equal and the daemon handles the next message
- [x] versions.package in the pid file equals DG_DAEMON_PACKAGE_VERSION of pkg/dg-daemon/src/server/status.ts
- [x] DG_PORT `0`, `70000` and `abc` each exit 1 with `DG_PORT must be an integer from 1 to 65535, got "<value>"`
- [x] DG_PORT set to a taken port with no live daemon exits 2 with the Bun text
- [x] A serve whose bind fails while the pid file names a live daemon exits 0, binds nothing and leaves that pid file
- [x] SIGTERM: exit code 0, own pid file removed; a pid file that names another instance stays
- [x] native-parity-list.spec.ts fails for a spawning spec that is in neither list
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] A fan-out message gives the joined effect list in the area order of the list, and a Raise effect is reduced before the next effect of its parent list (ReducerHarness)
- [x] Two Reduce calls with the same state, message and MessageFacts are structurally equal; a reducer test fails when a reducer type reads TimeProvider, Random or Environment (source scan in Dg.Daemon.Tests)
- [x] A request that fails a head guard gets its refusal and its body is never read; a body one byte over the cap of its route gives the Bun status for that route
- [x] A reducer exception for an HttpRequestReceived message still sends one response; a Respond effect for a closed client does not stop the runtime
- [x] A second SIGTERM during shutdown does not run a stage two times
- [x] Without DG_PORT the daemon binds the second candidate port when the first is taken; with every candidate taken it exits with the Bun exit code and text
- [x] On WSL with NAT networking serve exits 3 with the Bun text (server/wsl-startup-refusal.spec.ts)
- [x] Two starts give two instance ids; Bun readPidFile reads the pid file of the native daemon (pid, port, instanceId, versions)
- [x] The slice 1 /healthz Host and Origin contracts pass against the reducer host, and /health gives the same answers
- [x] GET /status gives the Bun keys with the interim values keySource `unavailable (no key store open)`, userVersion 0 and sessionCount 0
- [x] With DG_DAEMON_TEST_BIN unset the whole Bun daemon suite passes with no change
- [x] native-parity-list.spec.ts fails for: a path in both lists, a path with no file, an unknown kind, a `pending-slice` entry with no slice id, and a direct Bun.spawn of the daemon entry that is in neither list

#### Acceptance Criteria
- [x] The Bun CLI `dg daemon status` (from source) prints the status JSON of a native daemon
- [ ] The listed Bun specs pass against the native binary in the parity step of native.yml on linux-x64
- [x] The slice summary names each member of the `native` list after a dry run against the native binary, and the `daemon idle` peak and growth of the slice 3 serve

### Slice 4 — store-crypto

#### Engineering
- [ ] Key resolution as crypto/key-resolution.ts: DG_KEY_SOURCE file and keychain modes, the `key` file at mode 0600, `key.dpapi` on Windows through LibraryImport of crypt32 CryptProtectData and CryptUnprotectData with no entropy and the current-user scope (the same blob as the Bun powershell ProtectedData call), with the atomic key.dpapi write of Bun
- [x] Keychain read through `secret-tool` on Linux and `security` on macOS with ProcessLauncher.Capture, account names as keychain-backends.ts
- [x] Envelope: AES-256-GCM encrypt and decrypt with the nonce, tag and blob layout of crypto/envelope.ts; buildAad is the JsJson bytes of {d, s, r, v}
- [x] crypto_meta read and first write with the fields of the Bun store
- [x] scripts/daemon-schema-snapshot.ts with --check writes pkg/common/data/daemon-schema-v16.sql from a database made by SCHEMA_STEPS; Dg.Daemon embeds the file
- [x] DaemonDb.Open: busy_timeout 5000, journal_mode WAL with a retry on SQLITE_BUSY, synchronous NORMAL, foreign_keys ON
- [x] DaemonDb.Open outcomes: user_version 16 opens; no file creates the database from the snapshot inside BEGIN IMMEDIATE and sets user_version 16; below 16 returns NeedsBunMigration and writes nothing; above 16 fails with the ForwardOnlyVersionError text
- [x] Store files, one per table family: DaemonDb.Sessions.cs (all session SQL: saveSession, loadSessions, archiveSession, pruneArchive, maintainArchive, walPageCount, checkpointPassive, ensureSessionRow for any id; slice 7 calls these and adds none), DaemonDb.Messages.cs (insert, claimNext with the claim lease, ack, peekAll, peekTail, peekTailForHistory, pruneMessages, recoverStaleClaims for messages and agent_messages), DaemonDb.Status.cs (insertStatusEvent, peekStatusEvents)
- [x] Every persisted JSON column and every AAD is written with JsJson; every row type is a sealed record
- [x] Each daemon.db read and write of the serve path is a store effect record with a result message; the store interpreter runs them on the runtime thread in emission order and returns each result in the same turn; no reducer holds a connection, a key or a nonce
- [x] Serve fills the start slot `key and stores open with recoverStaleClaims` and the shutdown stage `close stores`; /status then reports the real keySource and versions.userVersion; a NeedsBunMigration outcome (a sealed record result, not an exception) makes serve return NotNative until slice 5 replaces that with the one-shot
- [x] Tests/Rig: ReducerHarness can answer store effects with the real store interpreter on a temp database
- [x] scripts/daemon-store-fixtures.ts: envelope vectors and database scenarios from the real ChatStore with a fixed key and injected nonces
- [x] daemon-schema-snapshot.spec.ts fails when CURRENT_SCHEMA_VERSION is not 16 while the snapshot file is v16, so a schema bump must change both runtimes in one PR
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] DaemonDb.Open reads user_version before it sets journal_mode (file header offset 60 or a read-only connection), so a file below 16 gets no -wal and no -shm file
- [x] Port the pragma and checkpoint work outside Open: secure_delete ON with wal_checkpoint(TRUNCATE) in the prune path, wal_checkpoint(PASSIVE) with the page_size use of maintainArchive, and BEGIN IMMEDIATE for each write transaction that Bun runs so
- [x] The ForwardOnlyVersionError text and the SQLITE_BUSY retry deadline and delay are constants copied from pkg/common/src/node/sqlite.ts (lines 11-20), each with a parity test
- [x] crypto_meta first write: INSERT with id = 1; on a conflict the loser reads the row again and uses the stored wrapped data key
- [x] Nonce seam: the store interpreter draws each nonce from IRandomSource (tests inject it); claim, ack and prune time stamps come from the message (rule K3); a claim and its ack run inside one turn
- [x] The data key and the key bytes live only in the store interpreter (a sealed resource class), are cleared with CryptographicOperations.ZeroMemory at shutdown and are never a record member; row records hold decrypted payload values; the envelope uses spans and stackalloc on the claim and peek paths; one AesGcm instance is used by one thread
- [x] libe_sqlite3 stays a sibling library (engineering.md 2026-12-08); record its SQLite version in the slice summary and confirm STRICT tables (3.37 or later), WAL and secure_delete; record the dg size delta of Microsoft.Data.Sqlite
- [x] scripts/daemon-schema-snapshot.ts dumps sqlite_master.sql of a database that SCHEMA_STEPS made (not the CREATE text of the step source); the .sql file is generated and never edited by hand; the --check also runs in the pkg/common test run and in native.yml
- [x] importLegacySessionFiles and keychainMove stay in the Bun one-shot (slice 5) and are not ported
- [x] scripts/daemon-store-fixtures.ts joins the slice 2 registry as one entry and writes only crypto/** and db/**
- [x] Move the own entries of native-parity.json; map each case of the in-process store and crypto specs to a C# test: store session-records, session-row-commit, status-events, row-retention, history-tail, byte-scan, listener-cap, query-plans, chat-store-blocked, key-resolution-startup; crypto key-resolution, keychain-backends, key-file, keychain-identity; crypto keychain-step and main-keychain-step are `legacy-start`

#### Testing Criteria
##### Contracts
- [x] For each envelope vector of pkg/common/fixtures/daemon/crypto, C# decrypt returns the plaintext and C# encrypt with the vector nonce gives the vector bytes
- [x] A wrong AAD, a changed tag bit and a blob shorter than nonce plus tag each fail with the Bun error text
- [x] A database that C# creates has the same sqlite_master rows (type, name, tbl_name, sql; sorted by type and name; rows with a NULL sql and sqlite_sequence left out on both sides) and user_version 16 as a database that SCHEMA_STEPS creates
- [x] bun scripts/daemon-schema-snapshot.ts --check exits 1 when daemon-schema.ts changes and the snapshot does not
- [x] DaemonDb.Open of a file at user_version 15 returns NeedsBunMigration, the file hash does not change and no -wal or -shm file appears
- [x] DaemonDb.Open of a file at user_version 17 fails with the ForwardOnlyVersionError text, and serve exits 1 with that text
- [x] For each scenario of pkg/common/fixtures/daemon/db, the rows C# writes equal the rows Bun wrote, ciphertext included where the nonce is injected
- [x] Bun ChatStore opens a database that C# created and wrote, and reads every row (store-fixtures.spec.ts)
- [x] `PRAGMA journal_mode` returns `wal` after open
- [x] sessions.id, cwd, agent_identity and state are plain text: a second read-only connection gets the active sessions from `SELECT id, cwd, agent_identity FROM sessions WHERE state = 'active' AND cwd IS NOT NULL AND agent_identity IS NOT NULL` while the daemon holds the file open
- [x] Each case of pkg/dg-daemon/__tests__/crypto/key-resolution.spec.ts and keychain-backends.spec.ts has a C# test with the same outcome
- [x] Each case of the store and crypto specs named in Engineering has a C# test with the same rows or outcome; a claim older than DG_CLAIM_LEASE_MS is claimed again
- [x] Two runs with the same messages and the same injected nonces give byte-equal rows
- [ ] On the Windows CI legs C# reads a key.dpapi that Bun wrote, and Bun reads one that C# wrote
- [x] Two processes that make the first crypto_meta write at the same time end with one wrapped data key, and both decrypt a row of the other
- [x] After pruneMessages `PRAGMA secure_delete` is 1 and the WAL file has length 0, as after the Bun prune
- [x] A second process that holds a write lock makes Open and a write wait for the Bun retry deadline and then fail with the Bun text
- [x] NativeAOT publish of Dg.Cli has zero IL and trim warnings with Microsoft.Data.Sqlite linked

#### Acceptance Criteria
- [ ] A Bun daemon serves a home whose daemon.db the native daemon created, and the native daemon serves a home whose v16 daemon.db Bun created, with all rows readable in both

### Slice 5 — prestart-one-shot

#### Engineering
- [x] Dg.Core/Abstractions ICoreRunner.Run(argv) returns the exit code: a new spawn-and-wait method of CoreLauncher in Dg.Routing (not Launch, which replaces the process on Linux and macOS); the child inherits stderr and its stdout goes to stderr; Check(path) gives the 126 and 127 text; a child exit code outside 0 to 255 maps to 1 so it never equals ExitCodes.NotNative; CompositionRoot gives the runner to DaemonCommands.Create
- [x] Hidden Bun word `daemon __prestart` (pkg/dg-daemon/src/prestart.ts, loaded by dynamic import after the argv check in main.ts as `__complete` is; absent from the help and completion trees; returns NotNative in the native front door): ensureLayout with the daemon hooks, assertNotBlocked, keychainMove, open and migrate daemon.db to version 16 (legacy session import included), open and close CredentialStore so credentials.db is migrated, migrateJobsConfig with migrateScheduledRows, rewriteDaemonAutostart, stopOtherDaemon
- [x] Export migrateJobsConfig from server/bootstrap.ts for prestart.ts; the Bun serve path does not change
- [x] The one-shot then writes `<daemonDir>/native-prestart.json` = {"version": DG_DAEMON_PACKAGE_VERSION, "schema": CURRENT_SCHEMA_VERSION} by atomic rename at mode 0600 and exits 0; a DgCliError exits with its code and text; the native schema constant and CURRENT_SCHEMA_VERSION are held equal by one test
- [x] Gate: PrestartCheck is a pure function (PrestartFacts) -> PrestartDecision over sealed records with no key or token member; PrestartFacts holds the stamp, the daemon.db user_version, the jobsVersion, the active-daemon record with its liveness, and the LegacyLayoutProbe answer; a separate gatherer reads the facts; PrestartStamp is read with source-generated System.Text.Json; native code never writes the stamp
- [x] The one-shot must run when one of the four checks holds or the stamp is not current: the stamp is absent, unreadable or names another version or schema; (1) daemon.db exists with user_version below 16; (2) the daemon config.json has no `jobsVersion` of 2 or more; (3) active-daemon.json names a live daemon of another state directory; (4) a legacy source path of a layout entry exists at a path other than its target (owner answer O1)
- [x] Native serve start order: PrestartCheck, one-shot, key resolution, owner token ensure, daemon id ensure, crypto_meta and DaemonDb.Open, bind, pid write, active-daemon.json write; no key or store work runs before the one-shot, so a key in the legacy keychain slot is moved before native code resolves a key
- [x] A one-shot exit other than 0 ends serve with that exit code; the child printed its own error, so serve prints nothing more; serve binds nothing and writes no pid file; a native-side failure uses DaemonCliException
- [x] Native serve writes active-daemon.json after the pid file through a WriteActiveDaemon effect (fields pid, port, instanceId, home as the resolved DG_HOME or null, stateDir, version; atomic write at mode 0600 in the user-state root; under InstallLock) and removes it in its shutdown stage through RemoveActiveDaemon only when pid and instanceId match the record; with DG_PATH_FENCE set it does not read or write the record
- [x] Move the own entries of native-parity.json by the slice 3 rule; candidates: main-blocked, main-keychain-step, layout-hooks, legacy-daemon-identity, layout-write-guard, crypto/keychain-step, server/single-instance and the new prestart.spec.ts; a candidate that injects Bun seams (platform, backends, warn) is `bun-runtime`; the server/single-instance cases that assert the Bun order (stop the other daemon after the bind) or the port fallback are `bun-runtime`, because native stops the other daemon in the one-shot, before the bind
- [x] The check and the one-shot are pre-runtime start steps (rule K1): plain code over fact records, tested without the ReducerHarness; only WriteActiveDaemon and RemoveActiveDaemon are effect records
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Fact reads have no side effect: daemon.db user_version from the file header or a read-only connection (a missing file is not below 16); config.json through ConfigStore.ReadTolerant in Dg.Daemon/Config, a port of Bun readConfig where a read or parse failure counts as no jobsVersion; active-daemon.json at the path resolved with DG_HOME removed (Bun userEnv), state directories compared by realpath with the Windows case fold, and live decided as Bun `answers` does (pid alive plus a health call)
- [x] Dg.Core/Files InstallLock: port of withInstallLock of install-lock.ts (the lock file `<root>/.install.lock`, 40 tries, 50 ms wait, the owner-alive rule, the same protocol as Bun), for short sections only that end before a child starts: the active-daemon.json write with the root that single-instance.ts uses, and later the config write (slices 15 and 20) and the breaker file (slice 22). The check and the one-shot are serialized between native starts by a second lock file `<daemonDir>/native-prestart.lock` (the same mechanism, a file that no Bun code takes), held across the one-shot so that the one-shot can take the Bun locks of layout-hooks.ts, job-support.ts and single-instance.ts; a second start waits for it up to STARTUP_TIMEOUT_MS (15,000 ms), then reads the stamp again and skips the one-shot when a peer wrote it
- [x] The one-shot runs at most one time for each serve start, under the native lock file `<stateDir>/native-prestart.lock` (owner answer to row 1: not in daemonDir, where any file makes the Bun layout set aside a legacy daemon folder). After it: a daemon.db still below 16 ends serve with exit 1 and a `dg daemon:` line that names the version, with no NotNative fallback (owner answer to row 2); a stamp that is absent, unreadable, or names another version or schema ends serve with exit 1 and a `dg daemon:` line that names the two versions; a config.json that still has no jobsVersion and a daemon of another state directory that is still live each give one warning line and serve goes on
- [x] pkg/dg-daemon/src/legacy-daemon-identity.ts: isDaemonServeArgs also accepts an argv where a `dg` or `dg.exe` program token is followed by `daemon` and `serve`, so Bun `stop --force` and stopOtherDaemon know a native daemon; dg and dg-core ship in one release bundle, so the two always agree inside one install
- [x] Create the legacy home fixtures under pkg/dg-daemon/__tests__/fixtures/legacy-homes; scripts/native-daemon-parity.ts gets a shim-log option and nothing else in this slice; server/bootstrap.ts gets the one `export` and nothing else
- [x] Gate/LegacyLayoutProbe: for each entry of moveEntries in pkg/common/src/node/layout.ts it knows the legacy source paths (sourcesOf(entry, legacyHome)) and the target (placeOf(entry, destOf(entry, paths))); it answers true when a source path exists and is not the same path as its target; it reads no file content and changes nothing; the entry table is a hand port that the fixture holds equal to layout.ts; slice 18 uses the same probe for the verbs
- [x] scripts/daemon-layout-fixtures.ts (one entry of the scripts/daemon-fixtures.ts registry) writes pkg/common/fixtures/daemon/layout from layout.ts: for each move entry its name, source paths and target, for sample paths with DG_HOME set and with DG_HOME unset
- [x] A legacy source path that still exists after a one-shot with exit 0 is accepted: serve goes on with no extra line, and each later start of that home runs the one-shot again (one dg-core start for each daemon start)

#### Testing Criteria
##### Contracts
- [x] A fresh home: the first start runs the one-shot one time, writes the stamp and serves natively; the second start makes no dg-core call (shim log)
- [x] A home with daemon.db at user_version 12: after the start the database is at 16, the rows are intact and the daemon process is the native binary
- [ ] A stamped home whose config.json has no `jobsVersion`: after the start `jobsVersion` is 2 and the Bun `dg job list` works against the native daemon
- [x] A blocked layout gives exit 78 with the Bun text printed one time, no pid file and a free port, on a home with no stamp and on a stamped home where a legacy folder came back beside its target
- [ ] A live daemon of another home that no login unit manages is stopped before the bind; one that a login unit manages stays, with the Bun warning line
- [x] A stale stamp with no dg-core beside dg: exit 127 with the dg-core line and no pid file
- [x] Two starts at the same time in one fresh home: one daemon serves, dg-core runs one time (shim log), and the stamp file is complete JSON at every read
- [x] The stamp version equals versions.package of the pid file
- [x] prestart.spec.ts: the one-shot leaves the same daemon.db schema, config.json and keychain state as a Bun serve start leaves for each legacy home fixture
- [x] The existing Bun specs for serve pass without change
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] A legacy home whose key is in the legacy keychain slot: after the first native start the key is the same and an existing encrypted row decrypts
- [x] A dg-core that exits with -1 makes serve return 1, and the front door does not start dg-core `daemon serve`
- [x] A dg-core that writes a stamp with another version: serve exits 1 with a line that names both versions and does not start the one-shot again
- [x] A stamp that names a newer version than the binary: the one-shot runs and writes the stamp again
- [x] A config.json that is not valid JSON: the one-shot runs one time for the start, serve prints one warning and serves
- [x] daemon.db at user_version 17 ends serve with the ForwardOnlyVersionError text, with a current stamp (from native Open) and with no stamp (from the one-shot)
- [x] With DG_PATH_FENCE set, native serve neither reads nor writes active-daemon.json
- [x] active-daemon.json appears after the pid file and is removed at shutdown only when it names the own pid and instanceId
- [x] prestart.spec.ts also proves: session files of a legacy sessions directory are rows in daemon.db, scheduled rows move to `jobs`, the autostart unit is rewritten with its backup, and a legacy credentials.db is migrated and its credentials read
- [ ] A login unit that starts the native daemon on a stale stamp is rewritten by the one-shot before the bind
- [x] The Bun identity check gives `ours` for a live native daemon (legacy-daemon-identity.spec.ts), and Bun `dg daemon stop --force` ends a native daemon that does not answer
- [x] A Bun process that holds `.install.lock` of the active-daemon root makes the native active-daemon.json write wait, and a native holder makes a Bun verb wait; a one-shot that takes the config lock and the layout lock completes while the native start holds native-prestart.lock
- [x] ICoreRunner.Run: a Dg.Core.Tests case with a fake runner and a Dg.Routing.Tests case with a real child that exits 78
- [x] A stamped home with no legacy source path makes no dg-core call at start (shim log); a stamped home where a legacy source path exists runs the one-shot at each start and then serves natively when the one-shot exits 0
- [x] LegacyLayoutProbe gives the fixture answer for each row of pkg/common/fixtures/daemon/layout, with DG_HOME set and unset; bun scripts/daemon-fixtures.ts --check exits 1 when moveEntries of layout.ts changes and the fixture does not

#### Acceptance Criteria
- [ ] With DG_DAEMON_NATIVE=1 a home from a release before this one starts natively and keeps its sessions, jobs and credentials

### Slice 6 — wire-chat

#### Engineering
- [x] WireResult<T>, a readonly record struct (a value or an error text; its ToString never prints the value), and the helpers of assert.ts (requireString, requireRecord, requireFiniteNumber, requireOneOf, fail) with the same error text and JS behavior: a JsToString for the `String(value)` in the discriminant error, a JS trim that also removes U+FEFF and line terminators, isWellFormed as a UTF-16 scan, and any finite double accepted as a number; an invalid frame never throws
- [x] chat-format.ts: path constants, CHAT_PROTOCOL_VERSION 1, limits, and a validator for each type of HAND_FRAME_TYPES and HAND_INBOUND_TYPES: validateChatFrame, the per-type body validators, validateOverwatchLane, LaneUpdate, Merge and Action, validateIsoTimestamp (with its Date.parse rule written out), validateCommandManifest, validateSessionBootstrap, validateSessionAdopt, validateLinkFrame and isLinkFrame; not in this slice: authorizeFrame (slice 8), parseEvery (slice 15), applyOverwatchLaneUpdate (slice 17), the format helpers of the job verbs (slice 20), validateDaemonHandle (slice 2)
- [x] cli-wire.ts: the six header-name constants (the file has no validator); chat-frame.ts: validateChatFrame, CHAT_FRAME_TYPES and INBOUND_FRAME_TYPES over the hand types plus the RelayWire seam; session-connect.ts: the five path constants, validateAttachRequest as a WireResult and decideLocalAttach as a pure decision
- [x] pw-ext-credential-format.ts validators and helpers (pwExtCredentialName, parsePwExtCredentialRef) with the three parts of credentials-format.ts that they call (CREDENTIAL_NAME_PATTERN, validateCredentialMeta, validateCredentialValue; slice 10 ports the rest of that file and not these); validateProtoIdentifier of proto-format.ts; PW_EXT_WIRE is slice 11, and PROTO_WIRE and INBOX_WIRE are slice 12
- [x] Frame model (rule K7): an inbound frame is parsed one time with JsJson.Parse and validated on the JsValue tree; a hand typed read builds a sealed record only for the fields the daemon reads; a member that Bun forwards or stores whole (config-set.value, config-result.value, history-response.messages, command-invocation.params, pw-ext-credential-store.meta, the manifest commands) stays a JsValue and is written with JsJson, so unknown keys survive; no frame record is serialized in place of a forwarded frame; outbound frames are sealed records in the source-generated WireJsonContext (a partial class, one file for each slice that adds types) with properties in the Bun key order; the frame type is chosen by a hand switch on `type`, never [JsonPolymorphic]; no record equality on a type that holds a JsValue
- [x] scripts/daemon-wire-fixtures.ts holds a module registry: each ported module has an export manifest that marks each export `validator` (valid and invalid fixtures with the Bun error text), `constant` (compared by value), `owned-by-slice-N` or `not-ported` with a reason; the script fails when an export of a registered module has no mark or a `validator` has no fixture; a module joins the registry in its own slice; the script also emits the frame type sets; in this slice it writes only wire/chat/**
- [x] daemon-wire-fixtures.spec.ts runs the same fixtures through the TS validators
- [x] This slice holds validators only (rule K1): one static class for each TS module under Wire (WireAssert, ChatFormat, ChatFrame, SessionConnect, PwExtCredentialFormat, CliWire) that returns WireResult<T> and never throws; no state, message, reducer or effect type
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Wire/RelayWire.cs: the RelayWire types of relay-format.ts and one switch from a frame type to its inbound flag and validator (the C# form of relayFrameTypes and relayValidators); it answers `not a relay frame` for every type until slices 11 and 12 add their arms; until then a relay frame type gets the Bun `ratified discriminants` error (known interim state); defineRelayFeature of relay-format.ts is slice 11
- [x] Secret members: `token` of inbound frames, the tokens of session-create and session-pending, pw-ext-credential-store.value and pw-ext-credential-value.value are Secret; Wire holds one hand-written JsonConverter<Secret> for outbound records; a failed parse never puts a value into an error text
- [x] validateChatFrame checks the re-serialized length (jsonByteLength) with the JsJson counting sink; the raw byte check before the parse belongs to slice 8
- [x] No System.Text.RegularExpressions in Dg.Daemon (rule K8): WHOLE_PLACEHOLDER, PW_EXT_CREDENTIAL_NAME, PW_EXT_CREDENTIAL_SITE and ISO_TIMESTAMP_RE are hand scanners that match the JS `^...$` meaning (no match before a final line feed, ASCII digits only)

#### Testing Criteria
##### Contracts
- [x] Each valid fixture passes validation; an outbound frame that C# writes is JSON-equal to its fixture (key order ignored); a valid inbound fixture with one extra unknown key passes, and a forwarded or stored member of it is written back with that key
- [x] Each invalid fixture is rejected with the error text of the fixture, character for character
- [x] Each export marked `validator` in the manifests of chat-format.ts, chat-frame.ts, session-connect.ts and pw-ext-credential-format.ts has one valid and one invalid fixture or more; each type of HAND_FRAME_TYPES and HAND_INBOUND_TYPES has both; the C# frame type sets equal the sets that the script emits
- [x] Edge fixtures give the Bun result: a duplicate key (last one wins), the number 1e400 (`must be a finite number` text), a lone surrogate escape, a leading byte order mark, and a frame whose re-serialized length is 1,048,576 bytes (passes) and 1,048,577 bytes (fails), with multi-byte characters
- [x] pkg/common/__tests__/daemon-wire-fixtures.spec.ts passes with the same fixture files
- [x] JS behavior rows: the discriminant error for a `type` that is absent, an object, an array and 1e21; a non-empty string check on a string of only U+FEFF; each `^...$` pattern with a final line feed and with a non-ASCII digit; protocolVersion 1.5 and 2^53 + 1 pass as in Bun; the ISO time stamp edge rows
- [x] A `token` on an outbound frame fails with the Bun text, and an inbound frame with no `token` fails with the Bun text
- [x] No validator error text contains a credential value or a token of its fixture
- [x] ToString of each frame record with a Secret member, and of a WireResult that holds one, does not contain the secret
- [x] A relay frame type gets the `ratified discriminants` error through the RelayWire seam

#### Acceptance Criteria
- [x] bun scripts/daemon-fixtures.ts --check exits 0 and the C# and Bun fixture tests both pass
- [ ] Dg.Daemon.Tests passes and the NativeAOT publish has zero IL and trim warnings with WireJsonContext linked

### Slice 7 — sessions-http

#### Engineering
- [x] Router: add rows to the slice 3 route table in the order of createHttpServer (http.ts 330-470), with reserved rows that answer 404 for the routes of later slices (/secret-intake, /ws, /cli, /assets, /overwatch, /service-api, job credentials, /jobs); an unknown path returns 404 `not found` with no hardening headers; /pair, /pair/offer and /pair/claim return 404
- [x] Guards as pure functions that return a DaemonResponse refusal or pass and never throw: requireLoopbackHost, refuseForeignOrigin, requireExtensionOrigin, requirePinnedExtensionOrigin, requireLocalOrPinnedOrigin and the owner token check in constant time; they read the owner token and the pinned origin from MessageFacts (rule K2), and the facts table flags them only for the routes that need them; the capped body reader is the slice 3 ReadBody effect, and its two capped routes are slices 10 and 14
- [x] Origin pin (server/origin.ts) and the strict read and the write of server/config-store.ts (readConfigStrict, writeConfig) added to ConfigStore of Dg.Daemon/Config (slice 5 made the tolerant read; slice 15 adds writeJobEntry)
- [x] SessionRegistry as records in SessionsState (Sessions folder): create, list, close with the reasons cli, canvas, daemon-shutdown and expired, the capacity limit, friendly names, local sessions; the map keeps insertion order; SessionRecord holds its token as Secret and summaries are records without a token; a closed record stays 10 minutes; close raises SessionClosed(sessionId, reason) and SessionsChanged with Raise effects, and the CLI detach raises AgentGone(sessionId) then SessionsChanged, as Bun does; the claim fields cliAttached, cliQuietSince and cliDetachedAt and their messages exist now, and the reap exemption is false until slice 9
- [x] One SweepTick message every min(DG_SESSION_TTL_MS, 60,000) ms: reapExpired (claim release, session reap with DG_AGENT_GONE_MS and DG_CLI_REATTACH_GRACE_MS, eviction of closed records), maintainArchive with DG_ARCHIVE_MAX_ROWS, DG_ARCHIVE_TTL_MS and the WAL checkpoint, the `pruned N archived session(s)` log line, and pruneMessages only when 3,600,000 ms passed since its last run; SweepTick is a fan-out message, so slices 9 and 16 add their prune as a reaction and do not change this timer
- [x] Session tokens: mint from 32 random bytes of the message as base64url; hold as Secret; compare with the pad-and-compare of tokensEqual in constant time; the encrypted column is the slice 4 saveSession effect; removeSessionToken is a file effect on every close except daemon-shutdown; the interpreter adds each minted or loaded token to SecretRegistry
- [x] Routes: POST /start, POST /attach, POST /chat/code, POST /chat/exchange, POST /sessions/clear, GET /sessions/local
- [x] HttpState (Http folder) holds the page codes (one use, 60 s, at most 16, the oldest by insertion order pruned), the attach limiter and the exchange limiter, with time from the message; Pages is data plus a handler and has no reducer or interpreter; DG_MAX_SESSIONS is read one time at start into a config record (Bun reads it for each request; note the difference in the slice summary)
- [x] Local pages /chat, /board, /secret and /chat.js, /board.js, /secret.js from the embedded pkg/pages/dist files, with the headers and Content-Security-Policy of server/pages.ts
- [x] Dg.Daemon.csproj embeds the six page files of pkg/pages/dist by name as EmbeddedResource with a LogicalName (the Dg.Completion pattern) and serves the bytes as UTF-8 spans with no string decode; a build target before compile fails with `pkg/pages/dist is missing. Run bun pkg/pages/build.ts from the repo root.` when one is absent, and a property evaluation without a build does not fail
- [x] Every place that builds Dg.Daemon runs `bun pkg/pages/build.ts` first: native.yml (all jobs), release.yml, any budgets.yml job that runs dotnet (none today), scripts/native-daemon-parity.ts and scripts/native-ram-budget.ts; pkg/skills-test/__tests__/release-workflow.spec.ts asserts the step order in release.yml; record the dg size growth of the pages
- [x] Idle TTL controller (idle-ttl.ts, DG_IDLE_TTL_MS): armed again on every session change and every /start; when its timer fires it checks isDaemonIdle again; IdleInputs is a view over the area states in State with the session count now and 0 for sockets, jobs and services until slices 8, 16 and 17 fill their own count
- [x] scripts/daemon-http-fixtures.ts records, from the Bun server, request to status, headers and body for each route and each guard
- [x] Move the own entries of native-parity.json by the slice 3 rule; a spec that also uses /ws or /cli stays `pending-slice` 8 or 9
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] POST /start as steps: the parser texts (400 for an Origin header, 415 `Content-Type must be application/json`, `invalid JSON body`, `body must be an object`, `cwd is required`); a ResolveCwd file effect with a result message; the id bytes, the token bytes and a fixed block of random numbers for the friendly name (20 draws of 2 words, then a numeric suffix) from the message; saveSession, then Respond; any failure, a store failure included, answers 400 `cwd does not resolve: <cwd>` as Bun does
- [x] POST /attach: a non-local-page origin 400, the limiter 429 `too many attach requests`, each decideLocalAttach reject status, 404 `That session is not active.`
- [x] POST /chat/code has two paths (an owner header goes to the owner code mint, else the bearer path); POST /chat/exchange has its own limiter; POST /sessions/clear takes the owner credential or the pinned extension origin and runs clearDisconnected and then maintainArchive; a /start over DG_MAX_SESSIONS answers 429 `refused: daemon already holds the maximum of N active sessions`
- [x] Request and reply body records of these routes live in Http with their own source-generated context; the idle controller, the session load and closeAll fill their slice 3 start slot and shutdown stages: closeAll(`daemon-shutdown`) saves each session as active with cliAttached false
- [x] touch() saves the session on every activity as Bun does (not coalesced); slice 23 measures it
- [x] A parity spec for the acceptance check: start the native daemon with DG_DAEMON_TEST_BIN, run the Bun `dg agent start` against the same DG_HOME and port, and compare its output with the Bun-daemon output after masking the session id, token and port

#### Testing Criteria
##### Contracts
- [x] For each fixture of pkg/common/fixtures/daemon/http the native response has the same status, the same listed headers and a JSON-equal body (or an equal text body)
- [x] A foreign Origin, a missing owner token, a wrong owner token and a non-loopback Host each give the status and text of the fixture; the 404 fixture compares status and body only
- [x] The POST /start reply has the keys of the Bun reply, extensionLinked included (slice 8 checks its value)
- [x] A page code works once; a second exchange fails; a code older than 60 s fails
- [x] GET /chat returns Content-Type `text/html; charset=utf-8`, X-Content-Type-Options `nosniff`, X-Frame-Options `DENY`, Cache-Control `no-store` and a Content-Security-Policy with `connect-src 'self' ws://127.0.0.1:<port>`
- [x] POST /pair, POST /pair/offer and POST /pair/claim return 404
- [x] With DG_IDLE_TTL_MS=200 and no session the daemon exits 0 and removes its pid file; a /start inside the window arms the timer again
- [x] The slice summary holds a table from each spec of pkg/dg-daemon/__tests__/session and from the server unit specs page-codes, attach-limiter, config-store and origin to a C# test class, and each case has a C# test with the same outcome
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] list() gives the sessions in creation order, and in the same order after a restart
- [x] After SIGTERM each session is saved as active and loads again on the next start (session/restart.spec.ts)
- [x] With a fake TimeProvider pruneMessages runs on the first SweepTick at or after 3,600,000 ms and not before
- [x] A saveSession failure in POST /start answers 400 `cwd does not resolve: <cwd>`
- [x] Fixtures cover: each /attach branch, both /chat/code paths, the exchange limiter, a 17th page code that removes the oldest, /sessions/clear with each credential, GET /sessions/local and the 429 capacity text
- [x] ToString of SessionRecord and of each message and effect of this slice has no token, and a minted token is masked in a later log line
- [x] A build with no pkg/pages/dist fails before compile with the named message

#### Acceptance Criteria
- [x] The parity spec of Engineering passes: `dg agent start` from the Bun dg-agent registers a session on a native daemon, no Bun daemon starts, and the masked output equals the output against a Bun daemon

### Slice 8 — ws-chat

#### Engineering
- [x] /ws upgrade with the Bun rules of handleWsUpgrade: the Host guard runs before the upgrade and a GET with no upgrade gets the Bun answer; a local page origin needs a live session token (query or bearer; 403 for a dead token, 400 for a foreign origin); any other origin must pass isTrustedExtensionOrigin (a `<scheme>-extension:` origin; a chrome-extension origin must equal DG_CHROME_EXTENSION_ORIGIN); pinOriginIfUnset runs at the upgrade for each such origin and again after a good connect handshake when the kind is ws and an Origin header exists; getPinnedOrigin rewrites a stale chrome-extension pin to the constant; a mismatch with the pin gets 400 with the Bun text and the nosniff header
- [x] ConnectionManager as SocketsState in the Sockets folder (state, messages, effects, one reducer, one interpreter): connection records in an ordered immutable collection (socket id, kind ws or cli, origin, capability tokens as Secret, extension version, pwExtVerbs; never the host handle), openCount (it fills the socket count of IdleInputs), and forEachCapableOf, forEachExtension and broadcastToPages as pure functions that return effect lists; isExtensionPeer reads the pinned origin of MessageFacts and the pin is never kept in state
- [x] Backpressure: the per-socket queue is the slice 3 queue and Sockets adds no second one; when the slice 1 host can report a send high-water mark, SocketDrained is a host message, otherwise the completion message of SendFrame ends the wait; write the chosen rule into the slice summary; a broadcast payload is built one time as ReadOnlyMemory<byte> and shared by all sockets, and SendFrame carries the bytes; no LINQ in the fan-out
- [x] Connect handshake through the slice 6 Wire validators (isConnectHandshake is a guard: a frame that fails it goes on to the next validator): protocol version check, the `invalid-session` error code for a bad token, then capabilities set, extensionVersion and pwExtVerbs stored, a session-list reply and noteActivity; the invalid-frame count is a record field; the 11th invalid frame gives CloseSocket(1008, `invalid frame budget exceeded`); a handler exception gives CloseSocket(1011, `internal error`)
- [x] Frames, each with the Bun texts: authorizeFrame with a fixed-time token compare over the capability map of the socket; link-ready (session-adopt for each active session, to an extension peer only; Bun has no link-ready gate and native adds none), link-ping (no reply), session-create (error texts, session-pending, session-adopt to all extension peers), session-close (reasons cli or canvas, `already closed or unknown`), session-disconnect (ws only; deletes the capability; replies session-disconnected), user-message (body limit, subagent mention resolution, ack), history-request (peekTailForHistory; HISTORY_TAIL_ROW_LIMIT from the Bun formula; the empty-response overhead for each sessionId), config-get and config-set (`unknown config key`, extension-only config-set, the empty-value error); the `assetDirectory` key is slice 14 and gets the `unknown config key` answer until then
- [x] Events as reactions to the slice 7 raised messages: SessionClosed sends session-closed to each socket that holds the capability (not to extension peers when the reason is daemon-shutdown), deletes the capability on each of them, then tells the extension peers not yet told (never for daemon-shutdown); the shutdown stage waits for these sends; SessionsChanged sends session-list; AgentGone runs insertStatusEvent and StartTimer(`agent-gone:<sessionId>`, 100 ms), and two events for one session give two progress frames
- [x] Export isConnectHandshake from frame-handlers.ts (the only change of that file in this slice) and add valid and invalid handshake fixtures to pkg/common/fixtures/relay/connect (deferred by spec 027 slice 23); pkg/dg-daemon/__tests__/server/connect-handshake.spec.ts and a C# test replay them
- [x] scripts/daemon-ws-fixtures.ts records transcripts from the Bun daemon in one format that the Bun spec, the native-binary run and ReducerHarness all read with no edit: socket kind and origin, ordered client frames, expected server frames, store seed, clock steps and the random seed; a normalizer puts stable placeholders for session ids, tokens, the daemon id, groupKey, groupLabel, message ids, time stamps and the port; the cwd is a fixed folder under a temp root that the replay makes again
- [x] Move the own entries of native-parity.json by the slice 3 rule; chat-delivery, input-guards, origin, upgrade-origin-and-host, session-adopt and socket-abort specs that also use /cli, relay or credentials frames stay `pending-slice` with that slice id
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Size and parse steps of handleSocketMessage: a payload over CHAT_MAX_PAYLOAD_BYTES gets the Bun error text with the byte count and counts as invalid; the host accepts frames up to CHAT_MAX_PAYLOAD_BYTES + WS_PAYLOAD_HEADROOM_BYTES and closes above that with the Bun code; a JSON parse failure counts as invalid and sends no error frame
- [x] Unported frame rule: until its slice lands, a frame type of a later slice (cli-* on /ws and the /cli socket itself are slice 9; credentials and pw-ext-credential frames slice 10; relay frames slice 13; command-invocation and overwatch-open-result slice 17) gets the Bun error frame of a type that is not actionable inbound; the fixtures mark these rows with the slice id and that slice records them again
- [x] Socket handlers: open (arms the idle TTL again), close (resolve drain waiters, abort pending work, remove the connection, and call the slice 7 noteCliQuiet seam), the 120 s idle timeout and pings as Bun.serve sets them

#### Testing Criteria
##### Contracts
- [x] For each transcript of pkg/common/fixtures/daemon/ws the native daemon sends JSON-equal frames in the same order
- [x] Each transcript of pkg/common/fixtures/daemon/ws also replays through ReducerHarness (the real store interpreter on a temp database, a fake clock, no host) and gives the same frames in the same order
- [x] Upgrade rows: an unpinned moz-extension origin pins; an unpinned chrome-extension origin equal to the constant pins; a chrome-extension origin that is not the constant gets 400; a mismatch with the pin gets 400 with the Bun text and the nosniff header; a foreign Host gets the refusal before the upgrade
- [x] link-ready sends session-adopt to an extension peer only; a page socket and a socket whose origin is not the pin get none; a frame that arrives before link-ready is handled as Bun handles it
- [x] Each connect handshake fixture gives the Bun result: a valid one is accepted; an invalid one falls through to the validator and text that the fixture names; edge rows: a non-integer protocolVersion (accepted), an empty extensionVersion (not stored), pwExtVerbs of 64 and 65 entries, a verb of 32 and 33 characters, pwExtVerbs null (rejected)
- [x] The 11th invalid frame closes the socket with code 1008 and reason `invalid frame budget exceeded`; a handler exception closes with 1011 `internal error`
- [x] At SIGTERM a page socket with the capability gets session-closed and an extension socket does not; a page socket without the capability gets none; for another close reason an extension peer without the capability still gets it
- [x] With an in-memory IDaemonSocket that withholds its drain, a broadcast reaches the other sockets and the frames of the slow socket leave in order
- [x] A history-request returns at most HISTORY_TAIL_ROW_LIMIT rows in the Bun order; the limit value is pinned in a fixture; a seeded store with multi-byte bodies that straddle the byte budget gives the Bun cut
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] Rows for the raw size check: a payload of CHAT_MAX_PAYLOAD_BYTES + 1 bytes gets the error text and one invalid count; malformed JSON gets one invalid count and no frame
- [x] Each frame type of a later slice gets the not-actionable error frame of its fixture row
- [x] The POST /start reply has extensionLinked true when an extension peer is linked and false when none is
- [x] A ws open arms the idle TTL again and a daemon with an open socket does not idle out
- [x] ToString of a connection record, of the handshake message and of SocketsState has no capability token

#### Acceptance Criteria
- [x] Each ws transcript passes against the native binary and through ReducerHarness; a user-message from a page socket is stored and acked as in Bun (the two-way check with the Bun dg-agent is in slice 9, which adds /cli)

### Slice 9 — cli-socket

#### Engineering
- [x] /cli upgrade with the rules of handleCliUpgrade and requireSessionCredentials (http.ts 988-1025): a browser Origin gets 400 `refused: /cli rejects a browser Origin`; a bad session id or token gets 401 `refused: invalid or unknown session capability` with the nosniff headers; the compare is CryptographicOperations.FixedTimeEquals with a length guard; the host moves the token header into a Secret before the message exists; a good upgrade calls noteCliAttached (a save plus SessionsChanged); an upgrade with grant headers gets the 401 until slice 10
- [x] cli-recv: four outcomes `delivered`, `empty` (block false and nothing to claim), `timeout` and `closed`; timeoutMs defaults to 30,000 and accepts any finite value from 0 to CLI_RECV_MAX_TIMEOUT_MS (300,000); `closed` comes at once when the session is not active, and later from a socket close or a SessionClosed message; the wait is a pending-recv sealed record in an insertion-ordered immutable collection with two timer keys for each recv id (timeout, and the CLI_RECV_BACKSTOP_POLL_MS 5,000 backstop, whose TimerFired arms it again while the recv is pending); the store interpreter raises MessageStored after each insertMessage and insertAgentMessage, and the reducer answers it with one claim effect for each pending recv in insertion order
- [x] cli-ack runs ack(sessionId, claimId) and then ackAgentMessage(identity, claimId) only when the first finds nothing; claimId, now and the lease cutoff come from the message; cli-send: a body over CHAT_MAX_MESSAGE_BODY_BYTES (UTF-8 count) is refused; `to` is trimmed; a `to` with no live session gets `cli-send to an agent identity requires a live session`; with no `to` it inserts a role `agent` row and sends agent-message to pages; claimForSession takes a human message before an agent message; agent_messages (insert, claim, ack, prune) use the AAD JsJson of [from, to] plus the row id and call ensureSessionRow inside an IMMEDIATE transaction
- [x] cli-progress: status_events row and the progress frame to pages
- [x] cli-manifest-publish: the commands stay a JsValue (unknown properties kept); the stored bytes are the JsJson of the commands and their UTF-8 length is checked against CHAT_MAX_MANIFEST_BYTES; resolveManifestForPublish refuses a command whose argv[0] does not resolve or resolves to a forbidden shell or script host, with `command manifest[<i>] (<label>) <reason>`; the row AAD uses the session id two times; the broadcast timer of 25 ms has a publish counter in its key, picks its targets when it fires, sends `subagents` only when the frame had it, and is dropped at shutdown
- [x] Replace the slice 7 reap exemption with hasLiveCliSocket; each /cli frame calls touch first (a save); the close handler calls noteCliQuiet only when no other cli socket holds that capability (it raises SessionsChanged); pruneAgentMessages reacts to the hourly gate of the slice 7 SweepTick with the log line `pruned N agent message(s) past the 7-day retention window`; a parked recv counts as an open socket for IdleInputs
- [x] scripts/daemon-cli-fixtures.ts records /cli transcripts in the slice 8 format with placeholders for claimId, message id, seq and createdAt, rows seeded by a slice 8 user-message frame, a pinned PATH and a timeoutMs under 500 ms for the real-binary replay (the 300,000 ms and 5,000 ms paths run only in ReducerHarness with the fake clock); it includes invalid /cli frames (bad `block`, empty `claimId`, blank `to`, bad `state`) and a cli-* frame on /ws; scripts/daemon-store-fixtures.ts gets scenarios for agent_messages and command_manifests
- [x] Move every `pending-slice` 9 entry of native-parity.json, in any directory (server, session, store); server/heap-leak.spec.ts stays `pending-slice` 16 because it drives a job
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [ ] Dg.Core/Process ExecutableCheck: port of lookupExecutable, isForbiddenExecutable and checkExecutable of pkg/common/src/node/manifest-load.ts as a pure verdict over a lookup result; the PATH and realpath lookup is an effect through ExecutableLookup; slice 17 reuses it for dispatch
- [x] Dispatch order: put the cli-frame step before validateChatFrame in the slice 8 dispatch, so a cli-* frame on /ws gets `cli-* frames are accepted only on /cli` and one invalid count; the relay cliRequest and cliCancel, cli-credentials-request and cli-overwatch-* frames stay refused until slices 13, 10 and 17
- [x] Shutdown: a parked recv gets `cli-recv-result closed` through the session close, then the socket closes; every settle path emits CancelTimer for both keys; a send to a closed socket never throws
- [x] Slice 9 calls DaemonDb.Messages.cs and DaemonDb.Status.cs of slice 4 and does not change them; it adds DaemonDb.AgentMessages.cs and DaemonDb.Manifests.cs and the MessageStored raise in the store interpreter

#### Testing Criteria
##### Contracts
- [x] For each transcript of pkg/common/fixtures/daemon/cli the native daemon answers with JSON-equal frames in the same order
- [x] Each transcript of pkg/common/fixtures/daemon/cli also replays through ReducerHarness (the real store interpreter on a temp database, a fake clock, no host) and gives the same frames in the same order
- [x] A wrong session token gets 401 with the Bun text and the nosniff headers and a browser Origin gets 400 with the Bun text; ToString of the upgrade message and of a socket state with a capability has no token
- [x] cli-recv rows: `timeout` after its timeout; `empty` at once for block false; `delivered` one time for a message that arrives during the wait, in under half the backstop time (server/cli-recv-wake.spec.ts); `closed` for each of its three sources; the default of 30,000 ms, timeoutMs 0 and a non-integer timeoutMs behave as in Bun
- [x] A claimed message with no cli-ack is delivered again after a daemon restart, and, with a fake clock, after DG_CLAIM_LEASE_MS (default 30,000) without a restart
- [x] A message from session A to agent identity B is claimed one time by the cli-recv of B; with two live sessions of one identity one recv wins; with no live session the row waits for a later attach; a human message is claimed before an agent message
- [x] A cli-recv wait ends without a store write when its socket closes
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] One SessionClosed gives the `session-closed` frames to pages and the `cli-recv-result closed` frame in the fan-out order of slice 3, pinned by a ReducerHarness test and equal to the Bun transcript
- [x] A session with an open cli socket is not reaped past DG_SESSION_TTL_MS; after its last cli socket closes it is reaped after DG_AGENT_GONE_MS; a gap shorter than DG_CLI_REATTACH_GRACE_MS gives no agent-gone frame (session/session-ttl.spec.ts, idle-ttl.spec.ts)
- [x] Each `dg agent` call gives its attach and quiet session-list frames in the Bun order against the progress frames
- [x] cli-send failure rows and manifest rows give the Bun text and store nothing: a body over the cap, a `to` with no live session, a manifest over the byte cap, a name that does not resolve, the forbidden hosts `sh` and `python3.12`, and a symlink to a forbidden target; two publishes inside 25 ms give two broadcasts; a publish 10 ms before SIGTERM gives none
- [x] Bun ChatStore reads the agent_messages and command_manifests rows that C# wrote, and C# reads the rows that Bun wrote; a manifest row that fails to decrypt gives the Bun result
- [ ] SIGTERM with a parked recv sends `cli-recv-result closed`; a daemon with a parked recv does not idle out
- [x] The agent-gone progress frame (100 ms) leaves after the manifest-publish broadcast (25 ms)

#### Acceptance Criteria
- [x] Bun `dg agent send`, `recv`, `progress` and `manifest publish` work against a native daemon with the output they have against a Bun daemon; a recv that the client drops and repeats after the lease gets the message again; a message that the Bun dg-agent sends reaches a page socket of the native daemon, and a page message reaches `dg agent recv`

### Slice 10 — credentials

#### Engineering
- [x] credentials.db version 1 as store/credentials-store.ts: created at mode 0600 before the open; STRICT tables with the Bun CHECK constraints (name 1-128, iv 12, tag 16, prefix 1-64, token_hash 64); user_version 1 through the runMigrations rules (above 1 gives the forward-only text); its own data key through resolveSiblingDataKey (wrapped by the KEK that the daemon.db crypto_meta names, file and keychain modes) with its own crypto_meta row; value AAD = JsJson of domain `credentials.value`, scope `credentials`, the canonical name as row id and the format version of crypto_meta; meta_json written with JsJson
- [x] credentials-format.ts: the parts that slice 6 did not port (validateCredentialsCliRequest, the grant prefix pattern, the reserved and sealed prefixes, credentialNameInPrefix) with valid and invalid fixtures; validators return WireResult and never throw; this slice adds one file to WireJsonContext and does not port pw-ext-credential-format.ts again
- [x] /cli credential requests as handleCredentialsRequest with the operations set, get, list, delete, grant, revoke, intake, approval-sign, approval-verify and exec, cli-credentials-result frames, and the Bun access rules: a localPage socket is refused; an extension peer gets the `extension` prefix with get and list only; only an active session gets the session scope; exec needs a cli socket and the session scope; a `pw/` name is never returned by get (SEALED_GET text); the approval key is refused for set, get, intake and exec (APPROVAL_KEY_REFUSED); a prefix list is filtered by credentialNameInPrefix and the session list is not; NOT_ALLOWED for the rest; a store failure answers only `Credential storage failed; check daemon health and encryption key access.`
- [x] Approval signer (approval-signer.ts): the HMAC input is the domain and then the fields joined with NUL (domains `dg-plugin-approval-v1` and `dg-plugin-statcache-v1`), the key is 32 bytes as hex made at first use, with the APPROVAL_KEY and APPROVAL_MAC patterns
- [x] Secret intake (secret-intake.ts): GET and POST /secret-intake on a second instance of the slice 7 page-code record (SecretIntent, SECRET_INTENT_TTL_MS) and the limiter key `secret-intake`; POST order: Origin, limiter, ReadBody with the cap 2 x CREDENTIAL_MAX_VALUE_BYTES, JSON, noteSecret (also for a refused POST), code check, value check, peek (404), set (500), then redeem; a failed set and a GET do not spend the code; the intake reply has `url` = `http://127.0.0.1:<port>/secret#<SECRET_CODE_KEY>=<code>` and `expiresAt` from the message clock
- [x] Service API: POST /service-api/v1/credentials with `get` and `list` below the grant prefix and the X-Dg-Grant-Prefix and X-Dg-Grant-Token headers, with the Bun checks in order: method, Origin (400 `refused: the service API rejects a browser Origin`, text/plain), grant (401 NOT_ALLOWED), Content-Type (415), body (400, or 413 when too large), operation and name (403); `refresh` is slice 16, gets the unknown-operation answer until then, and service-api-refresh.spec.ts is `pending-slice` 16
- [x] /ws frames pw-ext-credential-store and pw-ext-credential-read under the `extension` prefix
- [x] credential-scrub.ts port in Dg.Core/Redact: the stream scrubber with its hold-back buffer is a sealed class that an interpreter owns; the redactor sits in the log sink of Log, not in each caller
- [x] Run the `daemon idle` case of scripts/ram-budget.ts against the native dg with `--env DG_DAEMON_NATIVE=1 --gate --budgets native/budgets/native-daemon-ram-linux-x64.json`, in the dg plus dg-core shim layout of scripts/native-daemon-parity.ts; the run fails when /proc/<pid>/exe of the measured process is not the native dg; also measure dg raw and zstd bytes and the version, completion and hooks cases (report-only); write each number into the slice summary; stop for the owner only when the daemon peak RSS is above 30 MB
- [x] Move the own entries of native-parity.json by the slice 3 rule (credentials-frame, secret-intake, service-api, pw-ext-credential, pw-ext-credential-read are the candidates); a spec that also uses a later surface stays `pending-slice` as a whole
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Store effect set of CredentialsDb: get, set, list, delete, grant create and rotate, grant verify, grant inspect (no last_used_at write), grant list, grant delete; slice 16 uses this set and does not change these files
- [x] Random rule here (K3): CreateGrant and SignApproval mint the token and the key in the interpreter and return them as Secret in the result message; created_at and updated_at come from the message
- [x] Grant token file (credential-grants.ts): `<grantsDir>/<prefix>.token` at mode 0600 in a 0700 directory, atomic replace, trimmed on read, prefix validated; grant rotates the row first and writes the file second, and a failed write leaves the row rotated and answers the storage-failed text; revoke removes the file and then the row; verifyCredentialGrant writes last_used_at only on success, hashes and compares against an all-zero hash for an unknown prefix, uses CryptographicOperations.FixedTimeEquals, and returns false for an invalid prefix
- [x] Grant branch of the /cli upgrade (http.ts 1015-1025): both grant headers, no session-id header, and the socket gets no session capability
- [x] `exec` operation (runExec, server/credentials.ts 240-337): binding lookup with the APPROVAL_KEY_REFUSED and under-4-character refusals, the sealed environment and fixed PATH, a private copy of the hashed bytes at modes 0700 and 0500, StartGroup, KillTree with a 2,000 ms grace, cli-credentials-exec-output frames through the stream scrubber, and a kill when the socket closes; state is a PendingExec record (request id, socket id, child key, kill timer key)
- [x] Child effect family in Runtime, made here and reused by slices 16 and 17: StartChild and KillChild effects, ChildOutput and ChildExited messages; the interpreter owns the process handle and the scrubber buffer
- [x] Exec allowlist (server/exec-allowlist.ts, common/node/exec-allowlist.ts) with a hand splitter and a hand glob matcher (rule K8): quoted paths with escapes, CRLF lines, the `sha256=` case fold, the any-args flag, the shebang rules and the general-tool name list; the executable resolves with ExecutableLookup.Which against the daemon PATH and real paths are compared; the allowlist file and the target are opened non-blocking after RegularFiles.Is, so a FIFO does not block the daemon

#### Testing Criteria
##### Contracts
- [ ] Bun CredentialStore reads a credentials.db that C# wrote, and C# reads one that Bun wrote, in file mode and in keychain mode; a wrong KEK fails with the Bun text; a missing file is created at mode 0600
- [x] Dg.Phone GrantCredentialStore reads a credential from a native daemon with a phone-friend.token grant (Dg.Parity.Tests)
- [x] A grant for prefix A cannot read a name outside prefix A; the reply text equals NOT_ALLOWED
- [x] Service API: each row of the Bun status and body table (wrong method, browser Origin, missing header, wrong token, wrong Content-Type, bad body, too-large body, unknown operation, name outside the prefix, `refresh`) gives the same status, Content-Type and body
- [x] No text of a request body or header shows in a response or a log line
- [x] Secret intake: the cases of secret-intake.spec.ts give the same status and body; a POST refused at the code, value or unknown-code check still notes its value, and a POST refused by the limiter reads no body (Bun parity); a failed set leaves the code usable; a GET leaves the code usable
- [x] Each credentials frame fixture gives the Bun result or the Bun error text
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] Grant rows: a verify success writes last_used_at and a failure writes nothing; an unknown prefix and an invalid prefix give false with no throw; with an unwritable grantsDir `grant` answers the storage-failed text and the row is rotated; an upgrade with both grant headers and no session id is accepted
- [x] Each access rule of Engineering has a fixture row with the Bun text
- [x] approval-sign gives the same MAC as Bun for one stored key, and approval-verify accepts it
- [ ] Exec rows: each allowlist fixture gives the Bun verdict; a FIFO as the allowlist file and as the executable is refused without a block; the child environment holds no daemon variable; a value split across two output chunks is scrubbed; the child group is gone 2,000 ms after the kill and after a socket close
- [x] A value noted by intake or stored by `set` does not show in a later log line (log-redact.spec.ts cases)
- [x] ToString of each request, result, message, effect and pending record of this slice has no secret marker
- [x] The slice summary holds the idle RSS growth since slice 1

#### Acceptance Criteria
- [x] The native phone listener reads its number key through a native daemon grant
- [x] Dg.Daemon.Tests and Dg.Parity.Tests pass and the NativeAOT publish has zero IL and trim warnings

### Slice 11 — wire-pw-ext

#### Engineering
- [x] Move the data of pkg/common/src/pw-ext-verbs/{input,navigation,page,pointer,storage}.ts to pkg/common/data/pw-ext-verbs.json with this schema and nothing else: for each module the verb names, the allowed keys of each verb and the named constants (EVAL_MAX_BYTES, RESIZE_MIN, RESIZE_MAX, POINTER_MAX_COORD, POINTER_BUTTONS); the per-verb field checks and their error paths stay hand-written in TS and in C#; the TS modules keep their export names and build them from the JSON; confirm that the pkg/extension import resolves through the wxt.config.ts alias
- [x] Dg.Daemon embeds pw-ext-verbs.json with the slice 4 embed pattern (a build error names the file when it is absent) and reads it with WireJsonContext at the first relay use
- [x] relay-format.ts (defineRelayFeature and the shared feature types; its relayFrameTypes and relayValidators are the slice 6 RelayWire switch) and relay-features.ts: the pw-ext entry of the feature table as data and constants (frame names, default timeouts, PW_EXT_MIN_EXTENSION_VERSION, PW_EXT_STEP_EXTENSION_VERSION, versionAtLeast); add the PW_EXT_WIRE arm to the RelayWire switch; the inbox and proto entries are slice 12; the feature closures (caps, timeoutMs, toBrowserRequest, toCliResult, the check functions, the strings) are slice 13
- [x] One static class for each TS module under Wire (RelayFeatures, PwExtFormat, PwExtStep, PwExtNetwork, PwExtLimits, KeyboardKeys, WebMcpFormat, PwExtVerbs) that returns WireResult with the Bun text: the exports that the daemon imports through PW_EXT_RELAY and pwExtStep and what they call, each listed in an export manifest of the slice 6 registry
- [x] C# tests replay the rows of pkg/common/fixtures/relay/valid and invalid whose validator is a pw-ext frame of chat-frame, `cli-request:pw-ext` or `cli-cancel:pw-ext`; slice 12 replays the proto and inbox rows; one test fails when a row is in neither list; no script writes into pkg/common/fixtures/relay
- [x] scripts/daemon-wire-fixtures.ts adds for each verb of pw-ext-verbs.json a valid fixture, an invalid fixture and one pwExtStep output fixture, plus fixtures for parseKeyChord and for each limit and version constant, and fails when a verb has none; wire/pw-ext, wire/relay and wire/url each have their own emitter; the generator header says that wire/relay holds validator cases and daemon/relay (slice 13) holds transcripts
- [x] This slice holds validators and data only (rule K1): static classes, sealed records for parsed values, no state, message, reducer or effect type
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Port isSiteKey, parseKey and PHI_SITES_MAX of phi-sites.ts (isPhiSite has no daemon caller and is not ported) and the constant PROTO_PREVIEW_MAX_CHARS, because pw-ext-format.ts imports them
- [x] Dg.Core/Url WhatwgUrl: a hand subset of the WHATWG URL parser for http and https (lowercase host, IDNA to ASCII, IPv6 brackets, default port removed, path dot segments and percent-encode sets, origin, serialization with the hash cleared) with a fixture table from Bun `new URL()`; slice 12 reuses it
- [ ] Payload rule (K7): no PwExtRequest record; the `request` member of a pw-ext CLI frame is validated with Utf8JsonReader over its byte range and stays bytes; the validators take ReadOnlySpan<byte> and return WireResult with the checked range; a rejected request logs the validator error text only
- [x] JS behavior to keep: the `unknown field` error names the first key in Object.keys order (integer-like keys first); a duplicate key has its first position and last value; null is not absent; Number.isSafeInteger; byte limits count UTF-8 with a lone surrogate as 3 bytes; `.length` limits count UTF-16 units; HEADER_TOKEN, JSON_PATH, the version patterns and the `\s+` of isPwExtSecretTooShort are hand scanners (rule K8)

#### Testing Criteria
##### Contracts
- [x] Each pw-ext row of pkg/common/fixtures/relay/valid is accepted and each pw-ext row of pkg/common/fixtures/relay/invalid is rejected with its listed error; the row-list test fails for a row that neither slice 11 nor slice 12 lists
- [x] Each fixture of pkg/common/fixtures/daemon/wire/pw-ext and pkg/common/fixtures/daemon/wire/relay gives the Bun result or the Bun error text, character for character
- [x] The exports of the five pw-ext-verbs modules are deep-equal before and after the move (pw-ext-verbs-data.spec.ts)
- [x] The pkg/extension build and its tests pass with the JSON-backed tables
- [x] Each verb of pw-ext-verbs.json has a valid fixture, an invalid fixture and a pwExtStep output fixture; a verb in the JSON with no check in TS or in C# fails one test in each runtime; a changed allowed-key list or constant in the JSON changes both validators; the verb sets that C# reads equal the exports of the TS modules
- [x] Edge rows give the Bun result: integer-like keys before an unknown key, a duplicate key, `tabId: null`, `1e400`, 2^53 and `1.0` for a safe integer, each byte limit at the limit and one over with a lone surrogate, a pattern input with a final line feed, Arabic-Indic digits, U+FEFF and U+0085
- [ ] WhatwgUrl equals Bun `new URL()` for each row of pkg/common/fixtures/daemon/wire/url: an uppercase host, a non-ASCII host, a default port, port 0, an IPv6 host, percent-encoded and dot-segment paths, a fragment, and a non-http scheme
- [ ] The embedded JSON bytes equal the file; a missing or malformed resource fails with an error that names it
- [x] No fixture value of `value`, `body`, `headers`, `args` or `text` shows in the log line of a rejected request
- [ ] NativeAOT publish has zero IL and trim warnings; the `daemon idle` peak is in the slice summary and the JSON is not read before the first relay use

#### Acceptance Criteria
- [x] bun scripts/daemon-fixtures.ts --check exits 0; the C# and Bun fixture tests, the five verb-module specs, pw-ext-verbs-data.spec.ts and the pkg/extension build and tests pass

### Slice 12 — wire-proto-inbox

#### Engineering
- [x] proto-format.ts, daemon closure only: validateProtoCliRequest, markedUrlForTimeout, validateProtoMarkedUrl, validateProtoBrowserData, validateStyleGuide with its control, validateProtoNotReadyError, validateVerdict, the PROTO_* limits, PROTO_PREVIEW_DATA_URL, PROTO_DEFAULT_TIMEOUT_MS and PROTO_WIRE whole (frames, name, inbound, validators); not ported: validateProtoPlan, validateProtoRenderLimits, canonicalizeStyleGuide, escapeHtml, sanitizeVariationHtml and assembleAnswerPage (Bun CLI only)
- [x] inbox-format.ts: validateInboxCliRequest, validateInboxBrowserRequest, validateInboxBrowserResponse, the folder, filter and message helpers, the store validators validateInboxProfile, validateInboxProfileName, validateInboxProvider and validateInboxAuthCache (slice 13 DaemonDb.Inbox.cs calls them), INBOX_DEFAULT_TIMEOUT_MS and INBOX_WIRE whole
- [x] Add the PROTO_WIRE and INBOX_WIRE arms to the RelayWire switch and the inbox and proto entries (data and constants) to the slice 11 feature table; reuse isSiteKey and WhatwgUrl of slice 11; replay the proto and inbox rows of pkg/common/fixtures/relay/valid and invalid
- [x] scripts/daemon-wire-fixtures.ts adds the proto-format.ts and inbox-format.ts export manifests to the registry, with a valid and an invalid set for each `validator` export, one fixture for each distinct error branch and one two-errors input for each validator (the first failing check wins in the Bun order); it writes only wire/proto/** and wire/inbox/**
- [x] This slice holds validators only (rule K1): static classes ProtoFormat and InboxFormat under Wire that return WireResult and never throw; sealed records for parsed values; the auth cache value (up to 524,288 bytes) is held as Secret; no state, message, reducer or effect type
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Input types (rule K7): the browser-result and browser-request validators (validateInboxBrowserResponse, validateProtoBrowserData and the `validators` members of both wire constants) take ReadOnlySpan<byte>, read with Utf8JsonReader, and return WireResult with requestId, ok and the checked byte range; the CLI request validators take the JsValue tree
- [x] validateInboxBrowserResponse measures the re-serialized length (limit 786,432) with the JsJson counting sink, not the received length
- [x] PROTO_IDENTIFIER, SITE_KEY and PROTO_PREVIEW_DATA_URL are hand scanners (rule K8); length limits count UTF-16 units; the inbox integer check rejects 1.5 and accepts 1.0 as JS does

#### Testing Criteria
##### Contracts
- [x] Each fixture of pkg/common/fixtures/daemon/wire/proto and pkg/common/fixtures/daemon/wire/inbox gives the Bun result or the Bun error text, character for character
- [ ] markedUrlForTimeout and validateProtoMarkedUrl give the Bun string or error for the URL edge set: a `#` fragment, an uppercase host, a default port, an IPv6 host, percent-encoded path characters and a non-http scheme
- [x] Each ported validator has one valid and one invalid fixture or more
- [x] pkg/common/__tests__/daemon-wire-fixtures.spec.ts passes with the same fixture files; proto-format.spec.ts, inbox-format.spec.ts and phi-sites.spec.ts are not changed
- [x] An inbox browser response whose re-serialized length is 786,432 bytes passes and one of 786,433 fails, with white space, a duplicate key and a lone surrogate in the input
- [x] Rows: an identifier of 128 and of 129 characters, an input with a final line feed, a non-ASCII digit, a 600,000-character preview, and timeoutMs of 0, -1, 900001, 1e400 and a string, each with the Bun text
- [x] A browser result at the size limit is validated with no second buffer of payload size (AllocationProbe)
- [x] The proto and inbox rows of pkg/common/fixtures/relay pass and the row-list test of slice 11 passes with no skipped row
- [x] ToString of a record that holds an auth cache value does not contain the value

#### Acceptance Criteria
- [x] bun scripts/daemon-fixtures.ts --check exits 0 and the C# and Bun fixture tests both pass
- [x] A proto CLI request whose markedUrl has a `#` fragment and an uppercase host gives the Bun markedUrlForTimeout string, and the NativeAOT publish has zero IL and trim warnings

### Slice 13 — relay

#### Engineering
- [x] BrowserRelay as server/browser-relay.ts in the Relay folder: RelayState (an immutable map from RelayFeatureId to a per-feature record), PendingRelay records in insertion order with a count for each requester, the used-requestId sets and the pw-ext revoked set; records hold socket ids, never sockets; one sealed static class for each feature (InboxRelay, ProtoRelay, PwExtRelay) picked by a switch on RelayFeatureId; `checks` is an array of check records walked in order, with `burn` before `version` and `supports`; the hooks are one switch on the feature id; RelayOutcome is a readonly record struct with an enum kind and an optional peer; a refusal is a result frame with the Bun text and no handler throws
- [x] RelayRoutes: a static table from frame type to feature and role, built from the feature table of slices 11 and 12, with three call sites in the dispatch of slices 8 and 9: browserResult and browserProgress in the frame dispatch, cliRequest and cliCancel in the cli frame handler, and the pre-parse validateCliRequest step (refuse with describeError cut to 2,048 characters, `invalid-request` for a requestId that is absent or longer than 128, one invalid count); touch runs before the relay route and keepalive returns before it; settleOversizedRelays and failUnreadableRelays (frame-handlers.ts 366, 1268, 1286) scan an oversized frame with Utf8JsonReader for type, sessionId, requestId and token only, and a frame that is not JSON still reaches failUnreadableRelays
- [x] pw-ext relay (pw-ext.ts, the pw-ext-stop frame, the extension version gates) and proto relay (proto.ts); the version, peers and supports checks read extensionVersion and pwExtVerbs of the slice 8 connection record and do not extend it; `prepare` adds `step` and toBrowserRequest removes it for an extension below PW_EXT_STEP_EXTENSION_VERSION; the pw-ext `settled` hook emits DeleteStagedAsset(sessionId, assetId) for an `upload` verb on every outcome, and its interpreter is a registered no-op until slice 14
- [x] Inbox CLI (inbox.ts): `activeRequired` before any store call; DaemonDb.Inbox.cs with setInboxProfile, getInboxProfile, listInboxProfiles (ORDER BY name, ordinal), setInboxAuthCache and getInboxAuthCache, with the AADs (`inbox-profile`, `__inbox__`, name) and (`inbox-auth-cache`, provider, name) through JsJson; every failure answers only `Inbox configuration storage failed; check daemon health and encryption key access.`; profile and cache values are Secret in the result message, the frame record and the state; browser operations go to the relay
- [x] Payload rule (K7): the large member (`data` of an answer, `request` of a CLI frame) is one byte range of the received frame, checked by the validators of slices 11 and 12; the envelope, the `step` insert or removal and the toCliResult wrapper `{type, sessionId, requestId, ok, data}` are written around the range with Utf8JsonWriter into the send buffer; the proto salvage path (a frame over CHAT_MAX_PAYLOAD_BYTES) copies the bytes without the `previewDataUrl` property and may allocate; the envelope records and the writer live in Relay and no Wire file changes
- [x] scripts/daemon-relay-fixtures.ts records transcripts through the real /ws and /cli sockets of the Bun daemon with a scripted extension peer and fixed session and request ids, one for each Contract: no extension, old extension, two extension peers, timeout with lastStatus, cancel, requester closes, extension closes, oversize, revoked, stop, a duplicate requestId by the same and by another requester (proto), a used requestId again, the cap of each of the three counters, and the inbox profile and cache operations; it writes only pkg/common/fixtures/daemon/relay (transcripts), not daemon/wire/relay (validator cases) and not pkg/common/fixtures/relay (hand-written frames)
- [x] Move the own entries of native-parity.json: inbox-relay, proto-relay, pw-ext-relay and pw-ext-stop spawn the daemon and are the `native` candidates; browser-relay.spec.ts and pw-ext-revoked.spec.ts run in process and are `bun-runtime`, with each `it` mapped to a C# reducer test or a transcript in the slice summary; the upload cases wait for slice 14
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Timers: one key for each pending request, built from the feature and the JsJson of [sessionId, requestId]; StartTimer is emitted in the turn that adds the pending record and before the browser-request send; every settle path emits CancelTimer; a TimerFired for a key that is not in state is dropped; on a timeout the extension cancel is sent before the CLI result
- [x] Send failures: only the browser-request send has a SendFailed message, which settles the request with strings.sendFailed; the CLI result send and the extension cancel send have none
- [x] SocketClosed, in pending insertion order: an entry whose requester closed ends silently (browserCancel to the extension only when the feature has it); an entry whose extension closed gets extensionDisconnected. SessionClosed (after the session fan-out, before assets) fails each pending request of the session with strings.sessionClosed and drops its used ids and its revoked id
- [x] A toCliResult validation failure leaves the entry pending until its timeout, as in Bun (pinned by a Bun transcript); logHookFailure logs the error class only; keep the PREPARE_FALLBACK and TIMEOUT_FALLBACK texts and test the two paths through a test-only seam
- [x] A Dg.Parity.Tests case runs the scripted extension peer against the native binary for each of the three features and compares the CLI result with the Bun result

#### Testing Criteria
##### Contracts
- [x] For each transcript of pkg/common/fixtures/daemon/relay the CLI gets a JSON-equal result frame
- [x] Each transcript of pkg/common/fixtures/daemon/relay also replays through ReducerHarness (the real store interpreter on a temp database, a fake clock, no host) and gives the same frames in the same order
- [x] With no extension connected the CLI gets the Bun error result
- [x] With an extension below the minimum version the CLI gets the Bun error text
- [x] With no answer inside the feature timeout the CLI gets the timeout result, and a late answer is dropped
- [x] Close rows: the extension closes (the requester gets the Bun text); the requester closes (the extension gets browserCancel only when the feature has it and nothing goes to the closed socket); both close in one turn; the extension closes between the checks and the send (one result, and the later close finds nothing)
- [x] Oversize rows: frames of 1,048,577 and 1,052,672 bytes are settled with the Bun error in the order settle, transport error, invalid count; 1,052,673 bytes closes the socket with the Bun code; an oversized frame that is not JSON fails every request of that extension for a feature with failAllOnUnreadable; a wrong token settles nothing
- [x] A relay answer at the size limit, and a proto answer with a preview at the limit, pass through with one send buffer and no second buffer of payload size (AllocationProbe of native/tests/Shared)
- [x] A revoked or stopped pw-ext session gives the results of pw-ext-revoked.spec.ts and pw-ext-stop.spec.ts
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] A CLI request that fails validateCliRequest gets the refuse text, and a requestId that is absent or longer than 128 gets `invalid-request`; each counts one invalid frame
- [x] A session close with two pending requests of two features gives the result frames and the session-closed frames in the order of the Bun transcript
- [x] A refused version still burns the requestId; a missing extensionVersion fails `version` with the Bun text; a verb absent from pwExtVerbs gives the refusal of the check
- [x] Inbox store rows: Bun reads a profile and a cache that C# wrote and C# reads the Bun ones; two providers of one name stay apart; a wrong AAD fails; ToString of the message, the effect and the state prints no value
- [x] Every case of browser-relay.spec.ts and pw-ext-revoked.spec.ts has a C# test with the same outcome
- [x] An upload request emits DeleteStagedAsset for each outcome (ok, error, timeout, canceled, closed, disconnected, refused)
- [x] NativeAOT publish has zero IL and trim warnings

#### Acceptance Criteria
- [ ] The Dg.Parity.Tests scripted-peer case passes for inbox, proto and pw-ext; manual check with the real extension: `dg pw --ext` (one read verb and one write verb), `dg inbox` and `dg proto --ext` from the Bun CLI work through a native daemon

### Slice 14 — assets

#### Engineering
- [x] POST /assets as handleAssetPost: a browser Origin gets 400 `refused: /assets rejects a browser Origin`; requireSessionCredentials; the X-Dg-Asset-Filename header (absent, bad percent-encoding or not a plain base name each get 400; isPlainAssetFilename); ReadBody with the cap CHAT_MAX_ASSET_BYTES (413 with ASSET_TOO_LARGE_MESSAGE); the content type table; the asset id is a UUID from the message; noteActivity; the answer is `{assetId}`; a store failure answers 500 `failed to register asset`
- [x] GET /assets/<id>: credentials from the headers with the tokensEqual compare; check order credentials, flat segment, DB row, state not `active` (pruned), session closed, file open; the 9 rows of ASSET_ERROR_RESPONSES; assetContentDisposition with the RFC 5987 form that also escapes `'()*`; `inline` for png, jpg, jpeg, gif and webp and `attachment` for the rest, svg and html included; the NOSNIFF headers on every response. DELETE /assets/<id>: 204, or 400 `refused: invalid asset id`. The route match is startsWith(`/assets/`) with a percent-decoded id; the safe-path rules of assets/safe-path.ts
- [x] Asset config (assets/config.ts: `assetDirectory` of config.json, default paths.assetsDir, leaf `dg-assets`) is read by the interpreter at each upload and each GET and is never state; the `assetDirectory` key of config-get and config-set (validateAssetDirectory, setConfiguredAssetDirectory, getAssetDirectorySetting) joins the slice 8 frame switch here; the Assets reducer answers SessionClosed with PruneSessionAssets(sessionId) (the settable hook of utils/asset-cleanup.ts is not ported); the start sweep of assets/cleanup.ts is an effect of Started that runs after the pid write, skips when the pid file names another port, matches session folders with the case-insensitive UUID pattern, logs the Bun texts and never stops the start; the DeleteStagedAsset interpreter replaces the slice 13 no-op
- [x] scripts/daemon-assets-fixtures.ts writes stored-asset fixtures from the Bun daemon with a fixed key and an injected nonce and UUID: the DB row and the staged file; a Bun test reads a home that C# wrote
- [x] Move the own entries of native-parity.json: config-directory.spec.ts, asset-cleanup.spec.ts and the pw-ext upload specs are the `native` candidates; the assets unit specs that import Bun modules (asset-store, content-type, safe-path, cleanup-hook and others by the slice 3 rule) are `bun-runtime` with a C# test for each case
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Assets folder: AssetState, AssetMessages, AssetEffects, AssetReducer and the interpreter that holds the file I/O and the encryption; add the AssetState member to DaemonState, one line to the fan-out list and three rows to the route table
- [x] DaemonDb.Assets.cs: insertAsset (with the AssetTooLargeError check), getAsset, deleteAsset, pruneSessionAssets (states `active` and `deleted`, deleted_at) and the delete of `assets` rows in the archive prune of DaemonDb.Sessions.cs; the asset-bytes AAD with AAD_ASSET_BYTES_FORMAT_VERSION 2 and the file-name AAD are built here with JsJson; the file on disk is `iv|tag|ciphertext`; the row holds filename_ciphertext, filename_iv and filename_tag
- [x] Memory: the body is read one time into one buffer with room for the 28-byte header, encrypted in place and written one time; a GET reads the file into one buffer and decrypts in place; no ToArray and no concat; messages carry ReadOnlyMemory<byte>; an upload runs on the runtime thread, one at a time as in Bun
- [x] File rules: open with O_NOFOLLOW and O_NONBLOCK and fstat after the open; write with O_CREAT, O_EXCL, O_WRONLY and O_NOFOLLOW at mode 0600; directories through ensurePrivateDir at mode 0700; on Windows there is no O_NOFOLLOW (as in Bun) and no mode bits; the FIFO and symlink cases run on the Unix RIDs only

#### Testing Criteria
##### Contracts
- [x] An upload then a GET returns the same bytes and the Bun Content-Type
- [x] An upload over the size cap gets the Bun status and text
- [x] The names `../x`, an absolute path, a name with a NUL byte and each rejected name of the safe-path spec are refused with the Bun status
- [x] Each of the 9 GET results gives the Bun status and text (one table test), with `session-closed` and `pruned` in the Bun precedence; a closed session record is still in the registry for the check
- [x] Bun reads an asset that C# stored, and C# reads one that Bun stored
- [x] The assets of a closed session are removed, and an upload relay request that settles by each outcome removes its staged asset
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] POST rows: a browser Origin, an absent filename header, a bad percent-encoding and a non-plain name each give the Bun status and text; a store failure gives 500 `failed to register asset`
- [x] Header rows: png is `inline`; svg and html are `attachment`; a file name with `'()*` and non-ASCII characters gives the Bun Content-Disposition bytes
- [x] An id with `%2F` gives 400 on DELETE and the Bun result on GET
- [x] The two AADs and the stored bytes equal the Bun vectors of the fixture script
- [x] A config-set of `assetDirectory` is used by the next upload with no restart (config-directory.spec.ts)
- [x] Start sweep rows: a folder of a session that is not active is removed; the sweep is skipped when the pid file names another port; a sweep failure logs `startup asset sweep failed` and the daemon serves
- [ ] A symlink leaf and a FIFO leaf are refused on the Unix RIDs and a FIFO does not block the daemon
- [x] A 25 MiB upload round-trips; its peak RSS is in the slice summary (report-only; the daemon gate cases stay `daemon idle` and `daemon with 15 jobs`)
- [x] bun scripts/daemon-fixtures.ts --check still passes for the fixtures of the earlier slices

#### Acceptance Criteria
- [x] The upload client of the Bun dg-agent stores an image on a native daemon and a GET returns it with the Bun headers (parity spec); manual check: the image shows in the chat page

### Slice 15 — jobs-config

#### Engineering
- [x] jobs/config.ts: parseJobEntry, parseJobs, parseContinuousJobs, parseScheduledJobs, countEnabledScheduled and envNameProblem with the same error text, over a JsValue input and with `now` as a parameter (no clock read); add writeJobEntry of server/config-store.ts to ConfigStore (slice 7 owns readConfigStrict and writeConfig): the private directory, InstallLock, writeFilePreserving at mode 0600 and 2-space JsJson; an existing `jobsVersion` key is kept; the ENV_KEY pattern of services/env-file.ts is a constant in Jobs that slice 16 reuses
- [x] One static class for each TS module in Dg.Daemon/Jobs (JobConfig, JobDeclarations, PluginManifests, JobSources, PinCheck, Sanitize, SetupAnswers, FeedParse, DaemonIdle): jobs/declaration.ts; jobs/plugin-manifest.ts through the unchanged Dg.Core/Plugins/Manifest parser, with the MAX_MANIFEST_BYTES read through a FIFO-safe open; jobs/sources.ts split into pure checks (checkPin, checkPathRecord, the git record check) and file effects (readSourceRecords, readNamedSources, writeSource, findRecordByJob, findMarkRecord, updateMarks; marks change only through updateMarks; sources.json is written with JsJson); jobs/pin-check.ts split into a git read through ProcessLauncher.Capture (a missing git gives the `cannot read the git clone` text) and the pure parseHead and judge; jobs/sanitize.ts; jobs/setup-answers.ts; jobs/parse.ts with its feed item record defined in Jobs; jobs/idle.ts as the pure isDaemonIdle
- [x] parseEvery of chat-format.ts and duration(value, flag, prefix) of commands/job-entry.ts in Dg.Core/Daemon (Jobs and the slice 20 verbs call them), with both error texts and the `prefix: ` wrap; the other shared helpers isJobName, insideRoot (with PathFlavor), jobSourceDir, isInjectionEnvName, describeError and isRecord also go to Dg.Core/Daemon with fixtures
- [ ] Cron in Dg.Daemon/Jobs/Cron: a hand port of what `new Cron(expr)` of croner 11.0.1 (the bun.lock pin) does with default options (legacyMode true, so day-of-month and day-of-week join with OR; `L`, `#`, `W`, `?`; 5 and 6 fields; nicknames); no NuGet cron package; nextCronRun(expr, from, TimeZoneInfo zone) takes the zone as a parameter and returns the first run strictly after `from` with the milliseconds cut; the two error texts of jobs/cron.ts, where `<reason>` is the croner message word for word and the no-run text has the toISOString form
- [x] Sealed records: JobEntry, JobDeclaration, SourceRecord, the ParsedJob union (AParsedJob base with a continuous and a scheduled record), DeclaredCredential, SetupAnswer, SourcePin and SourceMarks; list members are ImmutableArray<string>; no member holds a secret value
- [x] scripts/daemon-jobs-fixtures.ts joins the registry as one entry and writes one folder for each module under pkg/common/fixtures/daemon/jobs (config, declaration, manifest, sources, setup-answers, sanitize, parse, duration, idle) and the cron fixtures from the pinned croner with a seeded set of expressions and a fixed set of `from` instants (never the current time), one row for each distinct croner error message, and a platform flag on the path rows
- [x] This slice holds parsers and pure functions (rule K1); its only effects are the git read of pin-check and the sources.json and config.json file effects; validators return WireResult; the DgCliError throwers of Bun (plugin-manifest.ts, pin-check.ts, duration) map to DaemonCliException(message, exitCode)
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] declarationHash sorts keys with StringComparer.Ordinal (Object.keys().sort() order) and hashes the JsJson text; sanitize is a UTF-16 loop that keeps a lone surrogate and escapes U+E0000 to U+E007F as Bun does

#### Testing Criteria
##### Contracts
- [x] For each fixture of pkg/common/fixtures/daemon/jobs C# gives the same parsed value or the same error text
- [x] For each fixture of pkg/common/fixtures/daemon/cron (expression, from instant, TZ) nextCronRun gives the croner result
- [x] The cron fixtures cover, with the croner result as the expected value: a daylight saving gap and overlap in America/New_York, a `from` exactly on a run time, a month end, 29 February, day-of-month with day-of-week, `L`, `#`, `W` and `?`, step, range and list forms, a 6-field expression, each nickname croner accepts, each expression croner rejects, and an expression with no run left in the Date range
- [x] An invalid expression gives `invalid cron expression "<expr>": <reason>`
- [x] A config.json that C# writes with writeJobEntry and a sources.json that C# writes with writeSource and updateMarks are byte-equal to the Bun files for the same input; a `jobsVersion` key that Bun wrote is kept
- [x] pkg/dg-daemon/__tests__/native/daemon-jobs-fixtures.spec.ts passes with the same fixture files, and the existing Bun parseJobEntry and declaration specs pass with no change
- [x] JS rule rows: `5.0` and `5e3` are integers; a number above 2^53; `-0`; a duplicate key (last wins); a `__proto__` key; an array and null where a record is needed; the unknown-key error lists keys in insertion order
- [x] Duration rows: `0s`, ` 5m ` (trimmed), `05m`, a 20-digit count and `1.5h`, each with the Bun value or text
- [x] declarationHash equals the Bun hash for keys and values with a non-BMP character, a lone surrogate, U+2028, `1e21` and `-0`
- [x] A config.json that is not an object, that is not JSON, or whose `jobs` is not an object gives the Bun text with the file path
- [ ] Feed rows (the line cap, an invalid line, a non-UTF-8 byte) and manifest rows (kind not job, a built-in entry, a credentials list, a pin commit and a pin mismatch, the 64 KiB cap) give the Bun result
- [x] Two runs of the fixture script on two days write the same cron bytes

#### Acceptance Criteria
- [x] bun scripts/daemon-fixtures.ts --check exits 0 and the C# and Bun fixture tests both pass
- [x] The NativeAOT publish has zero IL and trim warnings, and the dg size and front door RSS after the cron port are in the slice summary (report-only)

### Slice 16 — jobs-runtime

#### Engineering
- [x] Job launcher as jobs/launcher.ts: the reducer emits StartChild (the slice 10 child effect) with the job label and a RunId, and the interpreter builds the argv and the environment, so no environment map is in a message or an effect; the environment is built from nothing (never from the daemon environment) in the order allowlist (PATH, HOME, LANG, TZ), passEnv, envFile, credential-bound variables, injected keys; injected keys win; every program (job argv, service argv, secret-source command) resolves with ExecutableLookup.Which and starts by full path
- [x] Injected keys: DG_SERVICE_API, DG_SERVICE_LABEL, DG_DAEMON_URL, DG_CREDENTIAL_GRANT_PREFIX, DG_CREDENTIAL_GRANT_FILE, DG_SERVICE_STATE_DIR and, when set, DG_HOME; the grant token (a Secret) goes in the grantsDir file of credential-grants.ts, created by the grant, ensure-grant and rotate-grant routes at mode 0600 through PrivateFile, never in the environment; the launcher only reads its path, and the file stays between runs (not removed at child exit or stop; only revoke removes it), as in Bun (plan correction, slice 16)
- [x] services/env-file.ts parser with its private-file check: open read-only and non-blocking, fstat after the open, RegularFiles.Is for a FIFO
- [x] One log file for each job with the MAX_LOG_BYTES cap
- [x] Job runner as jobs/runner.ts: a tick every DG_JOB_TICK_MS whose message carries `now` and the jobs config from MessageFacts (the config is never state); due jobs by next_run_at with the catch-up rule after downtime, the skip while a run is in progress and the next_run_at rule after a denied admission that runner.spec.ts and tick.spec.ts assert; the daemon-wide admission; run timeout with KillTree; the interpreter collects stdout to the cap and posts one JobRunFinished(stdout, exitCode, timedOut, outputTruncated); every timer and exit message carries its RunId so a late message of a killed child changes nothing; feed parse and insert with the fingerprint dedupe, notify through agent_messages from SCHEDULER_SESSION_ID, recordJobRun, and pruneFeedItems as a reaction to the hourly gate of SweepTick
- [ ] Supervisor as services/supervisor.ts: continuous jobs, exponentialBackoffMs with its reset after a stable run, service pid files (a stale pid and a dead pid at start), autostart entries after the bind (one failing entry does not stop the others), the log rotation of supervisor.ts 178, STDOUT_DRAIN_GRACE_MS, stopAll, runningCount
- [x] Job ticks, run timeouts, backoff waits and stop grace times are timer messages; a child start and a child kill are effect records; a child exit is a message
- [x] Job control (jobs/control.ts) and the routes of handleJobRoute: GET /jobs, POST /jobs/<label>/start, POST /jobs/<label>/stop, with the owner token rule
- [x] POST /jobs/<label>/credentials as server/job-credentials.ts
- [x] Service API `refresh` (it replaces the slice 10 interim answer) with the refresh limiter as state plus `now` from the message, and secret sources (jobs/credential-refresh.ts, jobs/secret-sources.ts) through ProcessLauncher.Capture with the absolute-path rule and the timeout
- [x] Fill the IdleInputs counts of slice 7: enabled scheduled jobs and running services (idle-window.spec.ts)
- [x] Fill the slice 3 shutdown stages `stop jobs` and `stop services` (bootstrap.ts order: idle stop, ticker stop, jobRunner.stopAll, supervisor.stopAll, then sessions, pid file, host, stores, log flush): each stage advances on ChildExited and TimerFired messages with the grace caps of supervisor.ts, and a child that ignores SIGTERM is killed after the grace
- [x] Move the own entries of native-parity.json: jobs-http, services-http, job-credentials-route, service-api-refresh, service-shutdown, service-autostart and heap-leak are the `native` candidates; jobs-migrate-boot, scheduled-migration-boot and the migrate specs are `legacy-start`; outside-service and single-instance stay with their owner slice; in-process specs of jobs and services are `bun-runtime` with a C# test for each case
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Dispatch core, moved here from slice 17 because jobs/runner.ts needs it: Dispatch/Limits.cs (DISPATCH_MAX_TIMEOUT_MS, DISPATCH_MAX_OUTPUT_BYTES, DISPATCH_KILL_GRACE_MS, SCHEDULER_SESSION_ID), DispatchState with the daemon-wide count and cap of 8 (tryAdmitDaemonWide and releaseDaemonWide as pure functions), and Dispatch/EnvAllowlist (buildAllowedEnv of dispatch/env-allowlist.ts); the kill is KillTree(pid, 500 ms, 50 ms); slice 17 extends these and does not make them again
- [x] JobsState and ServicesState hold only what Bun keeps in memory: running children with their RunIds, backoff counters, timer keys and the refresh limiter window; process handles, log streams and the credentials.db connection live in the interpreter; add the two state members, the fan-out lines and the route rows, and change no record of slices 3 to 10
- [x] Time zone check (rule K14): serve resolves the local zone one time before the breaker step; when TZ names a zone that TimeZoneInfo cannot find, serve returns NotNative so the Bun daemon runs, as for a missing libe_sqlite3
- [x] scripts/daemon-jobs-fixtures.ts gets a new emitter section and leaves the slice 15 output as it is: environment fixtures from the real Bun launcher (allowlist, passEnv, envFile, credential-bound, injected keys, an injected key that wins a collision, DG_HOME set and unset), env-file fixtures under jobs/env-file (valid, invalid, a file that is not private), feed parse, dedupe and unread-count fixtures from ChatStore, backoff values for failures 0 to 10, and refresh results
- [x] Wire validators for the job-credentials request and the refresh body return WireResult; the per-job log goes through the slice 10 stream scrubber
- [ ] Windows and macOS: the win-x64 grandchild kill is a Dg.Core.Tests/Process test on the win-x64 leg of native.yml; macOS uses the same SIGTERM and SIGKILL grace as Linux
- [x] Run the `daemon with 15 jobs` case of scripts/ram-budget.ts against the native dg (report-only in this slice) and write peak and growth into the slice summary

#### Testing Criteria
##### Contracts
- [x] For each environment fixture the job child gets the same keys and values as the Bun launcher gives
- [x] No grant token value is in the child environment, argv, log or an exception text; DG_CREDENTIAL_GRANT_FILE names a file of mode 0600 that the grant routes wrote and that stays after the child exits or stops (plan correction, slice 16); the child environment holds no daemon variable such as DG_DAEMON_NATIVE
- [x] With a fake TimeProvider a scheduled job that is due runs one time at the first tick at or after its next_run_at and next_run_at moves to nextCronRun; the downtime catch-up case, the still-running skip, the denied-admission case and one daylight saving case give the results of runner.spec.ts and tick.spec.ts
- [x] A run that passes its timeout is killed with its process group; no process of the group is alive after the stop grace time
- [x] Feed items with the same fingerprint are stored one time; the unread counts for each job equal the Bun counts for the feed fixture
- [x] A continuous job that exits starts again after exponentialBackoffMs(failures); a stopped job stays stopped
- [x] At SIGTERM each job and service child stops before the daemon exits; a child that ignores SIGTERM is killed after the grace; the exit effect comes only after the last stage
- [ ] On win-x64 a stop kills a grandchild process (Dg.Core.Tests/Process on the win-x64 CI leg)
- [x] A job log never passes MAX_LOG_BYTES
- [x] GET /jobs without the owner token gets the Bun refusal; POST /jobs/nope/start gets 404 with `no job named "nope"`; a path with a bad percent escape gets 400 with `malformed service path`
- [x] Service API refresh gives the results of service-api-refresh.spec.ts, the rate limit included
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] Stale-message tests: a stop during a backoff wait, an exit message after a kill, a tick during a running scheduled job and a restart while stopping each leave the state that Bun has
- [x] A 9th concurrent run is refused by the daemon-wide cap of 8 with the Bun result
- [x] A program name with a planted file of that name in the job cwd runs the PATH program; a FIFO as envFile is refused and does not block
- [x] Feed prune and recordJobRun rows equal the Bun rows; a notify inserts one agent_messages row from SCHEDULER_SESSION_ID
- [x] Service rows: a stale pid file at start, one failing autostart entry with the others running, the log rotation, and the backoff reset after a stable run give the Bun results
- [x] With a fake clock the refresh limiter refuses inside its window and admits after it
- [x] With TZ set to an unknown zone `dg daemon serve` returns NotNative and the Bun daemon serves
- [x] ToString of every message and effect of this slice has no credential text

#### Acceptance Criteria
- [x] A job that `dg job add` (Bun CLI) adds runs on its schedule under a native daemon and its feed items show in `dg job status`
- [x] A continuous job and a service start again after a daemon restart; `dg job status` (Bun CLI) shows the unread counts; a granted service refreshes a credential through the Service API
- [x] The slice summary holds the `daemon with 15 jobs` peak and growth

### Slice 17 — dispatch-overwatch

#### Engineering
- [x] command-invocation frame to dispatchCommand: manifest lookup, substituteArgv (the dash-prefix and non-string param refusals, with `--` inserted one time), resolveSubagentMention, checkExecutable(argv[0]) through the slice 9 ExecutableCheck (the exec allowlist of slice 10 is not used here), the slice 16 EnvAllowlist, resolveLimits; error texts: a stale executable and a forbidden interpreter as `command "<label>" <reason>`, `executable not found (ENOENT): <exe>`, `session working directory no longer exists: <cwd>`, `session is no longer active`, `no published command named "<label>" for this session`
- [x] Admission state (Bun has no queue): extend the slice 16 DispatchState with per-session in-flight counts, per-[sessionId, label] time stamp lists with the 60 s sweep and a pending-invocation record (id, seq, sessionId); tryAdmit and release are reducer functions with the time from the message; a refusal is a command-result error with the Bun text; admission is released when insertCommandInvocation fails. executeCommand uses the slice 10 child effects: the interpreter counts combined stdout plus stderr against the 262,144-byte cap and reports one ChildExited(result); the kill is KillTree(pid, 500 ms, 50 ms); ExecResult is a sealed record and a start failure is a failure message; command_invocations rows hold encrypted argv, stdout and stderr
- [x] /cli frames cli-overwatch-set, cli-overwatch-remove, cli-overwatch-merged, cli-overwatch-launch, cli-overwatch-open and cli-overwatch-snapshot, and the /ws frame overwatch-open-result; outbound: overwatch-state and overwatch-open to every extension socket, cli-overwatch-mutation-result (operation plus a fresh board read), cli-overwatch-open-result, cli-overwatch-snapshot-result and command-result; texts: `overwatch publisher session is not active`, `overwatch board already has 100 lanes`, `extension not connected`, `extension did not complete the open request`, `overwatch-open-result is accepted only on the extension socket`; cli-overwatch-set checks the publisher, then the 100-lane cap, then the prospective board
- [x] overwatch_lanes, overwatch_merges and overwatch_settings (upsertLane, removeLane, addMerge, setLaunch, getBoard) with ensureSessionRow(OVERWATCH_SESSION_ID); chat_key and overwatch_merges.id are HMAC-SHA256 hex over `domain\0value` with the key HMAC(dataKey, `dg-overwatch-blind-index`); each AAD is buildAad(domain, OVERWATCH_SESSION_ID, rowId) and settings use the rowId `launch`; addMerge takes its prune cutoff from local midnight (the local zone of TimeProvider) and writes UTC ISO strings
- [x] GET /overwatch and POST /overwatch/action as handleOverwatchRoute: requireLoopbackHost and requireLocalOrPinnedOrigin (the route has no credential check), validateOverwatchAction (400 with the validator text), 404 `no such overwatch lane` for a lane that is absent or has no publisher, then one agent message to the lane publisher from the sender `overwatch-board` and the answer `{ok:true}`; `Cache-Control: no-store` on every response; another method or path gets 404 `not found`
- [x] Add the `daemon with 15 jobs` case at peakMB 30 and growthMB 1 (owner decision R8, the Bun limit) to native/budgets/native-daemon-ram-linux-x64.json; run both daemon cases against the native dg with `--env DG_DAEMON_NATIVE=1 --gate`, in the dg plus dg-core shim layout, with the same /proc/<pid>/exe check; also measure dg raw and zstd bytes and the version, completion and hooks cases (report-only); write each number into the slice summary; stop for the owner only when a daemon case is above 30 MB
- [x] scripts/daemon-dispatch-fixtures.ts records dispatch cases (manifest, invocation, child argv and environment) and overwatch transcripts from a Bun daemon started on Linux with a pinned environment and with a fixed clock and fixed ids (or a normalizer for them); the dispatch child is `env`, a real binary that the denylist accepts; one case has an unset key (absent, not empty); Windows dispatch is covered by Dg.Daemon.Tests with the test helper child
- [x] After this slice each `pending-slice` entry of pkg/dg-daemon/__tests__/native-parity.json names a commands slice
- [x] Daemon state, snapshots, frames and config in this slice are immutable sealed record or readonly record struct types; each state change is a message record applied by a pure reducer `(State, Message) -> (State, Effects)`; sends, timers, SQLite calls, file writes and child processes are effect records that the runtime runs in emission order; a long wait is state plus a timer message
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] Overwatch folder: applyOverwatchLaneUpdate (clearNext, publisher stamp, time stamp), prospectiveBoard and validateProspectiveBoard with their own fixtures; the open request is state with connection ids and one timer key of 4,000 ms: the first ok result resolves it, an error result resolves it only when no target remains, and a socket that closes stays a target until the timer
- [x] Effect order of an overwatch mutation: store write, SendFrame to the extension sockets, the notify insert, then SendFrame of the result with a fresh board read; `now` and every id come from the message
- [x] The records of an invocation (argv, stdout, stderr, params) and OverwatchLane have a redacting ToString
- [x] Merge points: the DispatchState and OverwatchState members of DaemonState, their fan-out lines, the route rows and the frame switch arms of slices 8 and 9; record the command-invocation and overwatch-open-result rows of the slice 8 and 9 transcripts again
- [x] Move the own entries of native-parity.json: server/overwatch-frames, server/overwatch-http and dispatch/command-invocation are the `native` candidates; the in-process specs of dispatch (admission-release, command-bounds, exec, kill-process-group, mention-routing, no-shell-source) and store/overwatch-board are `bun-runtime` with a C# test for each case

#### Testing Criteria
##### Contracts
- [x] For each dispatch fixture of pkg/common/fixtures/daemon/dispatch the child argv and environment equal the Bun dispatch
- [x] A stale executable, a forbidden interpreter, ENOENT at spawn, a missing cwd, a session that is not active and an unknown label each give the Bun text
- [x] Combined stdout plus stderr over 262,144 bytes is cut and ends with the Bun truncation line; a timeout gives `command timed out after Nms and was killed` after SIGTERM, a 50 ms probe and SIGKILL at 500 ms; a nonzero exit gives `command exited with status N`; the exit status shows only in that text, as in Bun, which stores no exit code (plan correction, slice 17)
- [x] At the per-session limit of resolveLimits, at the daemon-wide cap of 8 (shared with job runs) and over the per-minute rate of one label, the next invocation gets the Bun refusal text; after a release it is admitted; a failed insertCommandInvocation releases its admission
- [x] For each overwatch transcript of pkg/common/fixtures/daemon/overwatch the frames and the board JSON are JSON-equal
- [x] Each transcript of pkg/common/fixtures/daemon/overwatch also replays through ReducerHarness (the real store interpreter on a temp database, a fake clock, no host) and gives the same frames in the same order
- [x] Overwatch route rows give the Bun status, body and `Cache-Control: no-store`: a foreign Host, a foreign Origin, a bad body, an unknown lane, a lane with no publisher, a success with its agent_messages row, GET of the board, and another method or path
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] With injected nonces the overwatch and command_invocations rows that C# writes equal the Bun rows; Bun ChatStore reads the board and the invocations of a home that the native daemon wrote, and the reverse
- [x] Open request rows: the first ok resolves; with no extension the answer is `extension not connected`; with no answer in 4,000 ms it is `extension did not complete the open request`; a result from a socket that is not an extension peer gets the Bun text
- [x] addMerge gives the Bun cutoff in a test that runs with a TZ other than UTC
- [x] The `daemon with 15 jobs` case passes at peakMB 30 and growthMB 1 with /proc/<pid>/exe equal to the native dg; the budget file holds both cases; the gate fails when a case is above its limit; no Bun daemon starts during the case
- [x] ToString of the invocation records and of OverwatchLane has no payload text

#### Acceptance Criteria
- [x] Parity spec: a manifest from cli-manifest-publish on a live session and then a command-invocation frame from a page socket give command-result with the stdout of the command
- [ ] `dg agent overwatch open` (Bun CLI) against a native daemon with a scripted extension socket that answers overwatch-open-result ok succeeds, and with no extension socket it prints `extension not connected`

### Slice 18 — commands-help

#### Engineering
- [x] scripts/daemon-help-fixtures.ts with --check writes pkg/common/data/daemon-command-tree.json from buildProgram(): for each command its name, aliases, description, hidden mark, arguments (name, required or optional, variadic, choices) and options (short and long flag, value name, value required or optional, repeatable, negatable `--no-` form, description, default), plus the implicit `help [command]` node; the script fails when a command or option name differs from pkg/dg-daemon/src/completion-tree.json (which `__complete` keeps using); Dg.Daemon embeds the file and reads it with a source-generated context only on the help, usage-error and parse paths
- [x] Dg.Daemon/Commands/Cli CliParser.Parse(tree, argv), a pure function that follows commander 15 for this tree (long and short options, `--name value`, `--name=value`, `-n3`, grouped short flags, repeated options, `--`, required, optional and variadic arguments, excess arguments, `-h` and `--help` at each level, the `help [command]` command) and returns a sealed record union: Matched (command path, arguments, each option value with its source `cli` or `default`, the raw args and the index of `--`), HelpRequested or UsageError; ToString of the result prints no argv value
- [x] Dg.Daemon/Commands/Cli HelpFormatter.Format(node, width), a pure function that follows the commander 15 Help class: usage line, description, arguments, options and commands tables, padding and wrap; string width is the UTF-16 length; the width is a value in a record: the stdout columns for `--help` and the stderr columns for a usage error, each read from the terminal only when that stream is a terminal, else 80
- [x] Usage errors with the commander text: unknown option, unknown command, missing required argument, too many arguments, option argument missing and an argument value outside its choices; Suggestions is a port of commander suggestSimilar (similarity above 0.4, distance up to 3, for commands and options, the `--` prefix, the `Did you mean one of` plural form); a usage error is a result that is printed as commander prints it, never a DaemonCliException and never with a `dg daemon:` prefix
- [x] A usage error writes the error and then the help to stderr with exit code 1 (showHelpAfterError, exitOverride); `--help` writes the help to stdout with exit code 0; a command group with no verb writes its help to stderr with exit code 1
- [x] One front door command `daemon`, plus the flat words `job` and `autostart` (argv `job x` parses as the path `daemon job x`), parses argv with this parser and calls the verb handler inside DaemonCli.Run, so a DaemonCliException of a handler prints `dg daemon: <message>` and never reaches the `dg:` printer of FrontDoor; it replaces the `daemon serve` registration of slice 1
- [x] A verb with no handler yet returns NotNative until its slice; help and usage errors never return NotNative (owner decision R5)
- [x] The `daemon` command keeps the DG_DAEMON_NATIVE=1 opt-in check of slice 1 until the gate-flip slice
- [x] The argv that main.ts handles before commander keep their Bun result: `daemon --version` alone prints the build version with exit code 0; bare `daemon serve` starts the daemon; the hidden words `daemon __complete` and `daemon __prestart` return NotNative
- [x] Each verb action returns NotNative when PrestartStamp finds no stamp or one that names another version or schema, except the skip set keyed on the full command path (`serve`, `status`, `completion`, `autostart status`, as shouldSkip of layout-preaction.ts; `job status` is not in it); every verb action except `completion` and `serve` also returns NotNative when the slice 5 LegacyLayoutProbe finds a legacy source path (`status` and `autostart status` too, because Bun runs assertNotBlocked in them), so Bun prints the layout text and exit code; help and usage errors print natively in each of these homes
- [x] scripts/daemon-help-fixtures.ts also writes pkg/common/fixtures/daemon/help from the real entry pkg/dg-daemon/src/index.ts: `--help` and `-h` for each tree node at the widths 40, 80 and 120 (40 and 120 through a `bun --preload` file that sets isTTY and columns on stdout and on stderr apart); for each verb the usage errors (unknown option, near-miss option, missing argument, excess argument such as `status extra`, option with no value, `--lines=` forms); unknown and near-miss command for each group; `help`, `help job logs`, `help bogus`, `daemon job help logs`, `daemon --json`, `daemon serve x`, `daemon serve --help`, `--version`, `--version x`, `-V`, `--version` inside a subcommand, `completion` with no shell and `completion nope`; and parse goldens (the commander result with option sources) for the `job add` forms `-- cmd args`, one positional source plus flags, `--name=x`, repeated `--env`, `-n3`, `-fn 5` and `--lines=5`; write the fixture count into the slice summary
- [x] The help generator is one entry of the scripts/daemon-fixtures.ts registry, so native.yml runs its --check with the others; slices 19 to 21 run it again when they change a Bun verb option
- [x] The parser, the formatter and the suggestions are pure functions with no daemon state (rule K1): sealed records for the tree and the results, one place that writes stdout or stderr and returns the exit code; no message, reducer or effect type
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] For each fixture of pkg/common/fixtures/daemon/help the native stdout, stderr and exit code equal the Bun output byte for byte
- [x] `dg daemon job logs --help` starts with `Usage: dg daemon job logs [options] <name>`, on stdout, with exit code 0
- [x] `dg daemon job logs --bogus` writes `error: unknown option '--bogus'`, an empty line and the help to stderr, with exit code 1
- [x] `dg daemon job lgs` writes `error: unknown command 'lgs'` and `(Did you mean logs?)`, with exit code 1
- [x] `dg daemon job logs --line 3 x` writes `error: unknown option '--line'` and `(Did you mean --lines?)`
- [x] `dg daemon job logs` writes `error: missing required argument 'name'`, with exit code 1
- [x] `dg daemon` with no verb writes the group help to stderr, with exit code 1
- [x] `dg job --help` starts with `Usage: dg daemon job [options] [command]` and `dg autostart --help` starts with `Usage: dg daemon autostart [options] [command]`
- [x] `dg daemon --version` prints the build version and a line feed on stdout with exit code 0; `dg daemon --version x` and `dg daemon -V` give the fixture output
- [x] `dg daemon __complete` and `dg daemon __prestart` run in dg-core (shim log)
- [x] With DG_DAEMON_NATIVE=1 no help case and no usage error case starts dg-core (empty shim log), in a stamped home and in a home with no stamp
- [x] A valid verb with no handler yet (for example `dg daemon stop` in this slice) returns NotNative and runs in dg-core
- [x] `dg daemon serve` with DG_DAEMON_NATIVE=1 still starts the native daemon through the new `daemon` command
- [x] bun scripts/daemon-help-fixtures.ts --check exits 1 when a Bun verb, option or description changes and the tree or a fixture does not
- [x] The route parity test of Dg.Routing.Tests passes
- [x] Each parse golden equals the commander result: command path, arguments, option values, option sources and the index of `--`
- [x] The Suggestions table test equals commander for near-miss commands and options, the plural form included
- [x] Gate unit test with a stub handler registry: a handler with no stamp or a stale stamp gives NotNative; a handler with a current stamp runs; `status`, `completion`, `autostart status` and `serve` skip the stamp check; `job status` does not; with a legacy source path present a handler with a current stamp gives NotNative for each verb, `status` and `autostart status` included, and `completion` still runs
- [x] Without DG_DAEMON_NATIVE=1 `dg daemon --help`, a usage error and the flat words `job` and `autostart` return NotNative (the slice 1 opt-in, kept until slice 22)
- [x] `dg daemon serve x` gives the commander too-many-arguments fixture and `dg daemon serve --help` gives the help fixture; `--version`, `__complete` and `__prestart` are checked on the first or the only argument as main.ts does
- [x] A DaemonCliException from a handler prints `dg daemon: <message>` one time and no `dg:` line
- [ ] Help and `daemon --version` bytes on the Windows legs have line feeds only and no byte order mark
- [x] `dg job --help` through the Bun dg front (pkg/dg/src/flat.ts) equals the `dg daemon job --help` fixture
- [x] The slice summary holds the peak RSS of `dg daemon --help` and of one usage error from scripts/native-ram-budget.ts (report-only); `daemon --version`, bare `daemon serve` and `__complete` do not read the embedded tree

#### Acceptance Criteria
- [x] `dg daemon --help` and the help of each daemon verb come from the native binary with the Bun text
- [x] Usage errors of each verb match Bun; no help or usage case starts dg-core; a verb with no handler runs in dg-core; `daemon serve` works through the new command; the NativeAOT publish has zero IL and trim warnings

### Slice 19 — commands-lifecycle

#### Engineering
- [x] `daemon status` as cmdStatus: the /status body printed again with 2-space indent by a pass-through writer that keeps key order, number text and string escapes as JSON.stringify(x, null, 2) gives them, or `dg daemon (pid <pid>) does not answer — run dg daemon stop --force`; every loopback call of the verbs (/healthz, /status, /jobs, sessions clear) uses the raw socket client of slice 2 with the Bun timeouts, not HttpClient
- [x] `daemon start [--json]` as commands/start.ts: checkWslNetworking first (exit 3 with the EXIT_WSL_NAT_NETWORKING text); the live case; the login-unit case, which runs every managedRestartCommands argv even after a failure and adds `(<argv> failed: <first line>)` to the timeout error; the detached case through ProcessLauncher.StartDetached of `<path of the running dg> daemon serve` with DG_HOME and the XDG variables inherited; waitForFreshDaemon polls every 100 ms up to 15,000 ms and accepts only a pid file with a new instanceId
- [ ] `daemon stop [--force]` and `daemon restart [--force]` as commands/stop.ts: the regular stop waits up to 255,000 ms and the force stop up to 5,000 ms with 100 ms polls; the identity check accepts the argv forms `dg-daemon ... serve` and `dg daemon serve` and a start time no later than the pid file write plus 2,000 ms; the process start time comes from /proc/<pid>/stat on Linux, sysctl or ps on macOS and the process API on Windows
- [x] `autostart install`, `autostart remove` and `autostart status [--json]` as commands/autostart.ts and common/node/autostart.ts; the unit runs `<root>/bin/current/dg daemon serve`; in scope: the WSL scheduled task (wslTaskArgv, `wslpath -w`, `schtasks.exe /Create`, the DISTRO_PATTERN check, `dg-daemon-wsl-<distro>.task.xml` at mode 0600), enableLinger, the unmanaged case with its HAND_OVER and STOP_FIRST hints, restartPreventExitStatus 3 and 78, the unsupported-platform and `program is missing` errors, ensurePrivateDir and autostartCurrent; the unit text builders and the argv builders (managedRestartCommands, managedStopCommands) are pure static functions over AutostartSpec records in Dg.Daemon/Autostart with one run seam interface; native install does not call rewriteDaemonAutostart (Bun one-shot)
- [x] `daemon origin show` (`no origin pinned yet` with no pin), `daemon origin clear` and `daemon sessions clear` (`cleared N disconnected session(s)` with the Bun singular and plural; `dg daemon: no daemon is running` with exit 1 when none runs)
- [x] scripts/daemon-commands-fixtures.ts with --check writes pkg/common/data/dg-completion.bash, dg-completion.zsh and dg-completion.fish from completionScript(shell, "dg") of pkg/common/src/completion.ts; Dg.Daemon embeds the three files
- [x] `daemon completion <shell>` prints the embedded script for bash, zsh or fish on stdout with exit code 0, in a home with or without a stamp (owner decision R7)
- [x] Dg.Core/Daemon ports that these verbs need: process-identity.ts and isAlive, legacy-daemon-identity.ts (daemonIdentity), isSignalablePid, resolveLiveDaemon, waitForFreshDaemon and ensureDaemonRunning of daemon-start.ts, loopbackHostHeader and STARTUP_TIMEOUT_MS; InstallLock is slice 5 and is not made again
- [x] scripts/daemon-commands-fixtures.ts (one entry of the registry) records, from the Bun CLI, argv and home state to stdout, stderr and exit code, and autostart unit files for each platform (the Windows task XML as UTF-16 bytes with its BOM); file names start with the verb group (`lifecycle-`, `autostart-`, `completion-`) so a later slice never deletes them; its home-state seeding helper is reused by slices 20 and 21; the three completion files are EmbeddedResource items with a build error that names this script
- [x] Move the own entries of native-parity.json: start.spec, stop.spec, managed-start-stop.spec, autostart.spec and stop-jobs-listing.spec drive cmdStart, cmdStop and the autostart functions in process with seams and are `bun-runtime`; their native proof is the fixture replay plus a C# test for each case; origin, serve-exit-code and server/status-command are `native` when they spawn the verb through the harness
- [x] A verb is a one-shot CLI client (rule K1): stateless static handlers in plain async code over seams (kill, run, identify, TimeProvider, the loopback client) that return an exit code or throw DaemonCliException; results are sealed records (StartOutcome, StopOutcome, AutostartOutcome); no message, reducer or effect type; ExitCodes.NotNative is used only for the no-stamp fallback
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] For each fixture of pkg/common/fixtures/daemon/commands stdout, stderr and exit code equal the Bun command
- [x] `daemon start` with a live daemon prints `dg daemon already running on 127.0.0.1:<port> (pid <pid>, version <version>)` and exits 0; with --json it prints one line with started false, pid, port and version
- [ ] `daemon start` with no daemon returns inside 15 s with a live daemon, and the caller's stdout pipe reaches end of file while the daemon runs (Dg.Core.Tests/Process on the Linux, macOS and Windows legs of native.yml; the Linux parity run proves Linux only)
- [x] A start that does not become healthy fails with `dg daemon did not become healthy within the startup timeout` and the exit code of the Bun error; a failed login-unit command adds `(<argv> failed: <first line>)`
- [x] `daemon stop` ends the daemon and the pid file is gone; with no daemon it prints the Bun text with the Bun exit code
- [x] `daemon stop --force` leaves no service process tree alive
- [x] Native stop ends a Bun daemon and Bun stop ends a native daemon, for a daemon that answers and, with --force, for one that does not answer
- [x] Each autostart unit file is byte-equal to the Bun file for the inputs of pkg/common/fixtures/daemon/autostart
- [x] In a home with no stamp the action of `dg daemon start` returns NotNative and `dg daemon status` runs natively
- [x] `dg daemon completion bash`, `zsh` and `fish` each print bytes equal to the Bun output and start no dg-core (shim log)
- [x] `dg daemon completion nope` gives the commander choices error of the help fixture, with exit code 1
- [ ] bun scripts/daemon-fixtures.ts --check exits 1 when completionScript changes and a dg-completion data file does not
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] Stop rows give the Bun text and exit code: a pid file with a pid that cannot be signaled, a pid file of a dead pid, a daemon that does not answer without --force (`cannot confirm` text), `stop --force` on Windows through the kill seam, and the started line of `restart`
- [x] `daemon start` with a live Bun daemon prints the already-running line; `daemon restart` stops a Bun daemon and starts a native one in the same home; a live daemon with another versions.package gives the Bun version line
- [x] The status fixture with a nested empty array and a non-ASCII string is byte-equal to the Bun stdout
- [x] On WSL with NAT networking `daemon start` exits 3 with the Bun text
- [x] Autostart rows: the WSL task XML bytes with the BOM, the unmanaged case with its two hints, the `program is missing` error and an unchanged unit (autostartCurrent) equal the Bun fixtures
- [x] `origin show` with no pin, `origin clear`, and `sessions clear` with 0, 1 and 2 sessions give the Bun text
- [ ] The slice summary holds the `dg daemon status` peak RSS before and after from scripts/native-ram-budget.ts and the dg size cost of the three completion scripts (report-only)
- [x] On a stamped home with a blocked layout (a legacy folder beside its target), the six verbs go through dg-core (shim log) and print the Bun text: `daemon start`, `daemon restart` and `autostart install` exit 78, `daemon status` and `autostart status` exit 0, and `autostart remove` prints the block text with exit 0; `daemon completion bash` still prints natively (plan correction, slice 19: Bun assertNotBlocked reads only the ensureLayout cache)

#### Acceptance Criteria
- [x] `dg daemon start`, `status`, `restart` and `stop` run natively in a stamped home and manage a native daemon
- [x] bun scripts/daemon-fixtures.ts --check exits 0 and Dg.Daemon.Tests, Dg.Core.Tests and Dg.Parity.Tests pass

### Slice 20 — commands-jobs

#### Engineering
- [x] `job add -- <command>` (the plain command form) with the flags of commands/jobs.ts 833-878 and the rules assertOneMode, checkEntryFlags, entryFromFlags, assertPrefixFree and credentialListFor; the `job add` dispatcher (positionalSource from the `--` index of the parse result, classifySource) lives here and returns NotNative for a positional file, folder or git source until slice 21
- [x] `job list [--json]` and `job status [name] [--json]` with formatStatus and collectRows over the read-only source registry (readNamedSources and findRecordByJob of slice 15; sourceStateOf ported here); the preAction hook homeLine writes its `dg home: ...; daemon: http://127.0.0.1:<port>` line to stderr before every job verb
- [x] `job disable`, `job start`, `job stop`, `job restart`, `job remove` (with recordOf and removeJobFromSource, ported here) and the plain branch of `job enable` (locate, the `--setup` refusal text, assertDaemonAnswers, the config write under withConfigLock, offerLoginUnit, startAndReport); the credential branch of `job enable` returns NotNative until slice 21
- [x] `job logs [-n <n>] [-f]` with the default 40 lines: readTail and follow of common/node/log-tail.ts go to Dg.Core/Files; `-n` takes digits only and a count of 1 or more; `-f` polls every 500 ms from the size and inode at start, prints `waiting for <path>` on stderr for a missing log, and ends with exit code 0 on SIGINT through PosixSignalRegistration
- [x] `job update` for a plain table entry (the tail of updateVerb in jobs.ts: modes, feed, notify, timeout, `--credential`, parseJobEntry, the `nothing to change` text); the source branches updateSource and updateLocal are slice 21 and return NotNative until then
- [x] commands/job-support.ts: withConfigLock over the slice 5 InstallLock, guardConfig, findLiveDaemon, callDaemon and callJobRoute through the slice 19 loopback client (a DaemonCallError is a sealed record with message and HTTP status that the verb edge maps to DaemonCliException), liveJobRows, liveJobStates, assertNoLiveInstance, resolveExecutable through ExecutableLookup.Which; the shared helpers jobStateDir, credentialGrantTokenPath, autostartManages and checkExecutableResolves go to Dg.Core/Daemon
- [x] requireMigrated and ensureMigrated as commands/job-support.ts: start the daemon, wait for the `jobsVersion` mark, and fail with the NOT_MIGRATED and markMissing texts; ensureMigrated runs before the config lock is taken, because the daemon needs that lock to write the mark
- [x] commands/job-schedule.ts: listScheduled, findScheduled, addScheduled, setScheduledEnabled, removeScheduled, runScheduledNow; they open daemon.db from the CLI through DaemonDb.Jobs.cs (add getJobByLabel, listUnmovedJobs and deleteJob there when slice 16 did not); SQLite and the loopback client are touched only inside a verb, and a missing libe_sqlite3 gives NotNative before any output
- [x] Add the handlers of these verbs to the `daemon` command; the flat word `job` reaches the same handlers
- [x] Move the own entries of native-parity.json for the files of pkg/dg-daemon/__tests__/commands (job-add, job-add-config, job-add-git, job-add-local, job-add-migration-mark, job-aliases, job-credential-env, job-enable-disable, job-home-line, job-list-renamed, job-list-status, job-local-change, job-local-headless, job-login-unit, job-logs, job-remove, job-schedule, job-start-stop-restart, job-update, job-update-git, job-verbs, jobs.spec, stop-jobs-listing): a spec that spawns the CLI and uses only the verbs of this slice is `native`; one that needs a source, the wizard or a credential write is `pending-slice` 21; one that drives functions in process is `bun-runtime` with a C# test for each case
- [x] The verbs are static handlers over immutable sealed records (rows, entries, ServiceStatus) (rule K1); config I/O, SQLite, the loopback client and the follow loop sit behind small interfaces so the handlers run against fakes; no message, reducer or effect type; the fixtures reuse the slice 19 seeding helper and normalize the temp home, pid and port, with a pinned TZ and a fixed clock for the next-run time
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] For each job verb fixture of pkg/common/fixtures/daemon/commands stdout, stderr, exit code and the config.json bytes after the verb equal the Bun command
- [x] `job add` and `job remove` work with no daemon
- [x] Two `job add` runs at the same time both land in config.json; a Bun verb that holds the config lock makes a native verb wait, and the reverse
- [x] `--schedule` together with `--every` gives the Bun text and exit code
- [x] `job logs -f` prints lines that are added later, prints `waiting for <path>` for a missing log, follows a log that is cut or rotated, and ends on SIGINT with exit code 0 (Dg.Parity.Tests with the real binary)
- [x] `job logs -n 0`, `-n abc`, `-n 1.5`, `-n 007` and a missing log give the Bun result
- [x] With no migration mark and no daemon, a job verb starts the daemon, the mark appears and the verb runs; with a live daemon and no mark it fails with the markMissing text
- [x] `dg job list` and `dg daemon job list` print the same output
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] Error text rows equal Bun: NO_DAEMON_TEXT, NOT_MIGRATED, both markMissing texts, the `older than the CLI` text, the `does not answer` state text, the `still runs as pid` text, the `stop it first` text, each `job add:` prefix error, and the three executable errors (not found, not executable, does not resolve on PATH)
- [x] The `dg home:` stderr line of each job verb equals the Bun line after the fixture normalizer (job-home-line.spec.ts)
- [x] `job add <folder>` and `job update` of a sourced job run in dg-core (shim log) in this slice; `job remove` of a sourced job leaves the sources.json bytes that Bun leaves
- [x] A job name prefix that is taken gives the assertPrefixFree text; the plain `job enable` and `job disable` rows equal Bun
- [x] With no libe_sqlite3 beside dg, `job schedule` verbs return NotNative with no output; in a home with no stamp each job verb returns NotNative
- [ ] The slice summary holds the `dg --version` and `dg job list` peak RSS before and after from scripts/native-ram-budget.ts (report-only)

#### Acceptance Criteria
- [x] A job made with `job add -- <command>` is added, started, read with logs, stopped and removed with native verbs against a native daemon in a stamped home; dg-core is not started (shim log), /proc/<pid>/exe of the daemon is the native dg, and bun scripts/daemon-fixtures.ts --check exits 0

### Slice 21 — commands-job-sources

#### Engineering
- [x] `job add <source>` for file and folder sources (addLocal and updateLocal of commands/job-local.ts) and for git sources (commands/job-source.ts): classifySource, splitGitArgument, git through ProcessLauncher with a ProcessStart record (cwd, a full replacement environment from gitEnv with the GIT_LOCAL_ENV scrub, GIT_LFS_SKIP_SMUDGE, GIT_TERMINAL_PROMPT=0 and `ssh -o BatchMode=yes` when not on a terminal, stdin inherit or ignore), the SAFE_GIT flags, findRef and resolveRef, the tree id pin, readBlock and readDeclared; runBuild with inherited stdio; `git` and each build argv[0] resolve through ExecutableLookup.Which; homes: Commands/Job (AddSource, AddLocal, Update, Setup, Enable), Jobs/Sources (git, ref, tree pin, block reads) and Credentials/Client (the two loopback clients)
- [x] Approval prompt unless --yes; commitToDisk; alreadyAdded; rollback is a list of undo records (RestoreFile with the old bytes or absent, RemoveTree) that one function runs, with no closure; onInterrupt through PosixSignalRegistration: SIGINT exits 130, SIGTERM 143 and SIGHUP 129 (no SIGHUP on Windows); it kills every live child, waits up to 2,000 ms, runs the undo list and exits; a second signal is ignored; a failed rollback prints the RollbackFailure text
- [x] `job enable [--setup <file>|-]` wizard (it replaces the slice 20 NotNative of the credential branch) and `job setup [--refresh] [--rotate-token]` as commands/job-setup.ts; one IPrompter seam in Commands/Job for common/node/prompt.ts: readLine, promptHidden (raw mode with the escape, CSI and SS3 machine and the control-character filter), strictConfirm (`y` and `yes` only) and isTerminal (stdin and stdout are both terminals); piped stdin behaves as Bun (engineering.md 2026-11-20); a `--setup` file is opened read-only and non-blocking with fstat after the open and the slice 16 private-file check; resetSetupOnSourceChange: an update clears setupDone and a refresh answers 409 until `job setup` runs
- [x] Credential writes through the daemon as credentials-client.ts and job-credentials-client.ts do, over the slice 19 loopback client (no second transport); values and grant tokens are Secret and the request body is written by a writer, never from a printable record (plan correction, slice 21: the native source verbs need only job-credentials-client.ts, ported as Dg.Daemon/Credentials/JobCredentialClient.cs; createCredentialClient of credentials-client.ts has one caller, the plugin http transport, which is outside the daemon port)
- [x] `job update` for a source (commands/job-update.ts): writeBlockEntries, refuseLiveJobs, updateSource with --yes, assertManifestPin and pinGitRecord; these replace the slice 20 NotNative of the source branches
- [x] The rest of the source kit of job-source.ts: stop, rollBack, snapshotOf, stateFoldersOf, readState, resolveBuild, resolveJobs, readFolderDeclared, insideClone and formatRequest with quote, show and credentialLines; removeJobFromSource, assertPrefixFree, credentialListFor and sourceStateOf are slice 20 code and are reused; classifySource, splitGitArgument, displayUrl, refuseCredentialsInUrl and sourceNameOf are hand scanners (rule K8) and package.json is read with JsJson.Parse
- [x] Move the own entries of native-parity.json (job-add-git, job-add-local, job-local-change, job-local-headless, job-update, job-update-git, job-credential-env, job-add-migration-mark and the job-source, job-setup and job-enable-wizard specs are the candidates); after this slice no `pending-slice` entry names slice 21 or an earlier slice; a spec that needs a terminal is `bun-runtime` and its cases have unit tests of the prompt machine
- [x] The source verbs are sequential async handlers in the CLI process (rule K1) over sealed records (SourceRecord, DeclaredJob, Resolved, RequestInput, SetupAnswer, git results) with fake ProcessLauncher and IPrompter seams; no message, reducer, timer or frame type; DaemonCliException(message, exitCode) replaces DgCliError and stop(), with the exit codes 129, 130 and 143 allowed here; non-Linux branches are ported and covered by unit tests with an injected platform value
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] For each source verb fixture of pkg/common/fixtures/daemon/commands, with a local bare git repository, stdout, stderr, exit code, config.json and the sources file equal the Bun command
- [x] `job add <git url>` stores the tree id; a later update with a changed tree and no --yes gives the Bun prompt or refusal
- [x] An add that SIGINT stops during the clone, during the build and during commitToDisk leaves no clone temp folder, state folder, config entry or sources.json record and exits 130; SIGTERM exits 143 and SIGHUP 129; a second signal changes nothing; a failed rollback prints the RollbackFailure text
- [x] A setup answers file with a missing answer gives the Bun error text
- [x] After `job setup --rotate-token` the old grant token is refused and the new one works
- [x] No credential value shows in stdout, stderr or the daemon log
- [x] With stdin not a terminal and no --yes, an add that needs approval gives the Bun text and exit code
- [x] A source URL with a password is printed without the password (displayUrl)
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] Security rows give the Bun refusal: an `ext::` transport, a URL or ref that starts with `-`, a password in the URL (`%3a` form included), a manifest path outside the state folder, a symlink or a non-regular package.json; git runs with `protocol.ext.allow=never` and `protocol.fd.allow=never`; hooks, core.hooksPath and .gitmodules of the cloned tree run nothing; the build command shows in the approval text before it runs; no credential value is in argv or in a child environment; a planted `git` in the cwd is not run
- [x] Fixtures are stable: fixed GIT_AUTHOR and GIT_COMMITTER name, email and date, GIT_CONFIG_GLOBAL=/dev/null, GIT_CONFIG_NOSYSTEM=1, a normalized temp root and a minimum git version in the CI step; the slice 20 fixtures still pass --check (slice 21: the CI step `bun scripts/daemon-fixtures.ts --check` in native.yml enforces git 2.38 or newer through assertGitVersion of scripts/daemon-commands-fixtures.ts)
- [x] URL and ref table rows equal Bun: an IPv6 host, `@` in the path, an uppercase scheme, a drive path and a percent-encoded user; git stderr that holds a URL with a password prints through displayUrl and sanitize; the stderr line with the `job add:` prefix is byte-equal
- [x] sources.json with git and command records is byte-equal to the Bun file after updateMarks; two `job add <source>` runs at the same time both land; a folder source gives the states ok, changed, missing and invalid; the 256 KiB and 64 KiB caps and a non-regular file give the Bun refusal
- [x] A FIFO as the `--setup` file and a `--setup` file that is not private are refused; piped stdin with several answers and with no final line feed gives the Bun result
- [x] The prompt machine has unit tests for the hidden prompt (escape, CSI and SS3 input, control characters), the approval prompt and the wizard on a terminal; these paths have unit coverage only, because a spawned spec has no terminal
- [x] `job update` clears setupDone and a refresh answers 409 until `job setup` runs
- [x] ToString of each record that holds a credential, a grant token or a URL with a user part prints none of them
- [x] The slice summary holds the front door peak RSS before and after from scripts/native-ram-budget.ts (report-only)

#### Acceptance Criteria
- [x] A job from a git source is added, enabled through the wizard, updated and removed with native verbs
- [x] bun scripts/daemon-fixtures.ts --check exits 0 and the NativeAOT publish has zero IL and trim warnings

### Slice 22 — gate-flip

#### Engineering
- [x] `daemon.native` (boolean, default true): add the `daemon` table to DG_TOML_SECTIONS and DG_TOML_DEFAULTS of dg-toml.ts and to the section lists of ConfigRules, DgTomlValidator, DgToml and DgSettings, with the same validation and error text; run native/tests/Dg.Core.Tests/Config/fixtures/generate.ts and commit the `daemon.native` fixtures (a valid one, and `native = "yes"` with its .error.txt); update the goldens of `dg config list` (Dg.Config.Tests) and of key completion (Dg.Completion.Tests); one `daemon.` row in docs/config.md that names daemon.native, DG_DAEMON_NATIVE=0 and 1, DG_FRONT=0, the breaker and the one-shot (config-docs.spec.ts) (plan correction, slice 22: Dg.Completion has no config-key completion golden, so no completion golden changes)
- [x] DaemonGate, a thin wrapper over NativeGate.IsEnabled(env, `DG_DAEMON_NATIVE`, static t => t.DaemonNative) of Dg.Core/Config, for every daemon verb and the flat words `job` and `autostart`: DG_DAEMON_NATIVE=0, daemon.native = false or DG_FRONT=0 (FrontGate, tests only) run dg-core; the env var wins over the config key; a value other than 0 or 1 falls through to the config key; a config.toml that does not parse makes the gate false; the default is native; `__complete` and `__prestart` still return NotNative; remove the slice 1 opt-in check and update every test of slices 1 to 21 that relied on it
- [x] Breaker file `<daemonDir>/native-starts.json` = {version, starts, open}, where `version` is DaemonBuild.PackageVersion: a sealed record changed with `with`, a pure Breaker.Evaluate(file, nowMs, version, force) that returns the decision, and a thin file step (source-generated System.Text.Json, PrivateFile temp file plus rename, under InstallLock); start order: breaker check, add the start time, one-shot, bind, pid write, clear; an unreadable or malformed file is an empty list and never opens the breaker; start times in the future are dropped; time comes from TimeProvider (plan correction, slice 22: with a native-starts.json present the check and the start time come before the one-shot and roll back when it fails or defers; with no file they come after the one-shot, because a file in daemonDir before it breaks the Bun legacy move)
- [x] Breaker open (a latch, owner decision R6): when the list holds 3 start times inside 600 s, `open` is set; an open breaker makes serve return NotNative and print one time `dg daemon: the native daemon failed to start 3 times in 10 minutes; running the Bun daemon. Set DG_DAEMON_NATIVE=1 to try again.`; the 600 s window governs only the opening, and an open breaker does not close with time
- [x] Breaker close: a dg version change (the file `version` differs from the running version), DG_DAEMON_NATIVE=1 (it clears the list and `open` and then adds this start time, so a forced start that fails counts again) or a start that reaches the pid write clears the list and `open`
- [x] A NotNative return (the breaker one included), a deferral to a live rival and a one-shot exit other than 0 add no start time; a start that fails at the bind adds one; a crash after the pid write adds none
- [x] ensureDaemonRunning (daemon-start.ts) starts `<root>/bin/current/dg daemon serve` through launcherCommand when that file exists (`<root>` is the compiled layout root, found from process.execPath when isCompiled()), keeps programCommand for a source checkout and for a missing or dangling file, and keeps the seams.daemonArgv seam; the child inherits the environment, so the gate applies to it; check every other programCommand(`dg-daemon`, ...) and daemon spawn (pkg/skills-cli/src/install/daemon-autostart.ts, the Bun `daemon start` and `restart` verbs) and route each through the front door, or write `no other spawner` into the slice summary
- [x] daemon-harness.ts and scripts/native-daemon-parity.ts stop setting DG_DAEMON_NATIVE=1, so the specs run on the default gate; a spec that spawns from source (no DG_DAEMON_TEST_BIN) still runs Bun; each spec uses a fresh home, so it never reads the breaker file of another spec; the native.yml parity step is the slice 3 `native-daemon` job and slice 23 adds only the RAM gate
- [x] pkg/dg-daemon/__tests__/native-parity.json: no `pending-slice` entry is left; each `bunOnly` entry has kind `legacy-start` or `bun-runtime` (for example server/heap-leak.spec.ts, which reads the Bun heap)
- [x] native-parity-list.spec.ts fails on a `pending-slice` entry
- [x] The gate, the breaker and the spawn logic are pre-runtime start steps and CLI code (rule K1): records and pure functions with a thin file step; no message, reducer or effect type; errors go through DaemonCliException with the `dg daemon:` prefix; the `dg daemon --help` text does not name the gate; the PR is not ready for release without slice 23
- [x] Code follows the C# 14 idioms of Code Structure: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members; readonly structs and spans on the frame and row hot paths
- [x] No record member that the generated ToString prints holds a key, token or credential value; such values use the Secret holder of Dg.Core/Credentials (redacting ToString)
- [x] Spec 027 rules hold: no reflection, System.Text.Json source generation only, sealed types, no LINQ on hot paths, NativeAOT publish with zero IL and trim warnings
- [x] The breaker file update holds InstallLock only for its read and write and releases it before the one-shot starts

#### Testing Criteria
##### Contracts
- [x] DG_DAEMON_NATIVE=0 runs dg-core; daemon.native = false runs dg-core; DG_DAEMON_NATIVE=1 with daemon.native = false runs native; DG_FRONT=0 runs dg-core
- [x] `native = "yes"` under `[daemon]` gives the same error text from Bun and from C#
- [x] With no gate variable and no config key, `dg daemon serve` runs native
- [x] A one-shot that exits 78 three times inside 10 minutes does not open the breaker
- [x] 3 native starts that die before the pid write inside 10 minutes: the 4th start runs dg-core and prints the breaker line
- [x] Latch rows: after the breaker opens, a start 11 minutes later still runs dg-core and prints the line; 3 failed starts at 0, 5 and 11 minutes do not open the breaker
- [x] A start that reaches the pid write clears the count; a kill of the daemon 5 s after ready adds no count
- [x] With the breaker open, DG_DAEMON_NATIVE=1 runs native
- [x] Two starts at the same time in one home leave a native-starts.json that is complete JSON at every read and holds both start times
- [ ] In the compiled layout a Bun `dg agent start` with no daemon starts a daemon whose process is dg, not dg-core
- [x] The two-cell matrix in Dg.Parity.Tests/Daemon passes the `lifecycle-` fixtures of slice 19: Bun verbs against a native daemon, and native verbs against a Bun daemon
- [x] bun scripts/native-daemon-parity.ts passes on linux-x64 for the whole `native` list, with the daemon process being the native binary
- [x] The breaker line prints one time for each refused start and never with DG_DAEMON_NATIVE=0 or daemon.native = false; a start that the breaker refuses adds no time
- [x] A start that fails at the bind (the port is taken and no rival is live) counts; a forced start on an open breaker that fails again leaves one start time
- [x] A native-starts.json that is not JSON reads as an empty list; a start time in the future is dropped
- [x] DG_DAEMON_NATIVE=2 and an empty DG_DAEMON_NATIVE use the config key; with a config.toml that does not parse the Bun daemon runs and reports the config error
- [x] `dg job list` and `dg autostart status` follow the gate; `dg daemon __complete` and `dg daemon __prestart` run in dg-core on the default gate
- [x] With no `bin/current/dg` file, or a dangling link, ensureDaemonRunning uses programCommand
- [x] On the default gate a spec that spawns from source runs the Bun daemon, and the /proc/<pid>/exe check of the harness fails when a native run falls back to Bun
- [x] native-parity-list.spec.ts passes on the merged native-parity.json with no `pending-slice` entry, and config-docs.spec.ts passes

#### Acceptance Criteria
- [x] On a default install `dg daemon start` runs the native daemon
- [x] `DG_DAEMON_NATIVE=0 dg daemon restart` runs the Bun daemon on the same home; a restart without the variable returns to native; the sessions and jobs are the same in each step

### Slice 23 — budgets-release-docs

#### Engineering
- [x] native.yml: turn on `--gate` for the `daemon idle` and `daemon with 15 jobs` cases in the `native-daemon` job of slice 3 (`--layout` with dg, dg-core and libe_sqlite3, `--idle 120`, an explicit `--runs`, `--budgets native/budgets/native-daemon-ram-linux-x64.json`); the one-shot child is outside the measured pid, so the 30 MB covers the daemon process only
- [x] native/budgets/native-daemon-ram-linux-x64.json holds peakMB 30 for `daemon idle` and `daemon with 15 jobs` (owner decision R1, a hard gate), growthMB 4.31 for `daemon idle` and growthMB 1 for `daemon with 15 jobs` (owner decision R8)
- [x] The daemon budget file gets no exemption from the weekly budget-lower job: its peakMB values can go down to the measured values (owner decision)
- [x] native.yml writes the measured daemon cases as native-daemon-ram-linux-x64.json, in the budget file shape, into the native-budget-measurements-linux-x64 artifact (the transform compiled-dg.yml does for ram-budgets.json) (plan correction, slice 23: the artifact is native-budget-measurements-daemon-linux-x64, because the native job already uploads native-budget-measurements-linux-x64 and upload-artifact refuses a duplicate name; budgets.yml and budget-lower.yml match both by pattern)
- [ ] As the last commit of the bundle, with the base values read from master right before: native/budgets/native-linux-x64.json and every case of native/budgets/native-ram-linux-x64.json that moved (version, completion, hooks and listener; peakRssBytes and p50Ms) rise to the CI-measured value plus a small fixed margin (as commit ee45501a did); the PR body carries one `Budget-Increase:` line for each changed key (`native-linux-x64:rawBytes`, `:zstdBytes`, `native-ram-linux-x64:<case>/<key>`), from the rows that `bun scripts/budget-ratchet.ts --measured <dir>` prints
- [ ] native.yml: Dg.Daemon.Tests passes on all 6 RIDs through the existing `dotnet test --solution Dg.slnx` step; the check steps are `bun scripts/daemon-fixtures.ts --check` (every area script and the help generator through the registry) and `bun scripts/daemon-schema-snapshot.ts --check`; one spec fails when a scripts/daemon-*-fixtures.ts file is not in the registry, and one spec holds the daemon paths of the slice 1 paths filter
- [ ] scripts/native-daemon-smoke.ts, run by the `smoke-bundle` job of release.yml on all 6 RIDs in the pair layout (dg, dg-core and dg-sqlite-<rid> beside dg; native-phone-smoke.ts stays in build-front): a fresh DG_HOME and a free port, native start, GET /healthz 200, versions.package equal to the release version, the daemon process is dg (pid from `dg daemon status`; image name through /proc, `ps -o comm=` or tasklist), one `job add` and `job start`, then SIGTERM with exit 0 on Unix and `dg daemon stop` with exit 0 and no pid file on Windows; each check is a pure exported function
- [ ] The same smoke-bundle step with DG_DAEMON_NATIVE=0: the daemon process is dg-core
- [ ] ADR 0070 `The daemon runs native` in docs/adr and .agents/decisions, linked to 0058 and 0067: gate, one-shot, stamp and its four checks, breaker latch, v16-only schema rule, the Code Structure decisions (one project, message records and a pure reducer with its scope rule K1, effects in emission order, the C# idiom rule and its resolutions), the D5 host result, the 30 MB budget and the later optimization work; the measured RSS and size are written last, from the CI run of the final tree; run `dg adr lint --all` after the final rebase
- [x] ADR 0070 states the change to decision 0018 (C# creates daemon.db from the v16 snapshot and sets user_version 16; each later schema step lands in both runtimes in one PR); 0018 gets a `superseded in part by 0070` link and its text is not rewritten
- [x] ADR 0058 status line and stage 2 text updated (host type per D5), and its decision card line about `AddX(this IServiceCollection)` changed to the `DaemonCommands.Create(...)` pattern of #301; docs/adr/toc.md and .agents/decisions/README.md list 0070
- [x] The `covers:` lists of decisions 0002, 0004, 0018, 0039 and 0043 gain the matching native/src/Dg.Daemon paths; check first that `dg adr relevant` lists a Deprecated card (0018) and a Proposed card (0039)
- [x] Docs: docs/jobs-and-services.md, docs/chat.md, docs/install.md and docs/config.md (prose only; slice 22 added the `daemon.native` row) say how the native daemon runs and how to opt out; docs/DEVELOPER.md gives the build order by command (`bun pkg/pages/build.ts`, `bun scripts/daemon-fixtures.ts`, then the dotnet build); docs/lean-baseline.md gets a native daemon row
- [x] Runbook docs/runbooks/native-daemon.md with one line in docs/runbooks/INDEX.md: opt-out (DG_DAEMON_NATIVE=0, daemon.native, DG_FRONT=0); how to tell which runtime runs the daemon (pid plus image name); native-starts.json, when the breaker opens and how it closes; native-prestart.json and how to reset it; the start lock `<stateDir>/native-prestart.lock`; a failed one-shot, exit 78 and exit 127; a missing libe_sqlite3 beside dg; an unknown TZ; a second install of an older version whose Bun `stop --force` refuses a native daemon; the weekly budget-lower job, which makes the daemon gate lower than 30 MB after its first run
- [x] One dated learning line in .agents/school/engineering.md: a dg binary copied alone loses libe_sqlite3 and dg-core, so a RAM gate then measures a Bun fallback; copy the layout and check /proc/<pid>/exe
- [ ] Manual step: start release.yml with workflow_dispatch from the branch (first confirm that the run does not publish from a ref other than master) and put the run link into the PR body
- [x] Runbook entry for the fourth check: a legacy folder that exists beside its new place makes each daemon start run the Bun one-shot and each daemon verb run in dg-core; say how to find the folder (`dg doctor`) and that its removal returns the home to the native path

#### Testing Criteria
##### Contracts
- [x] The `daemon idle` and `daemon with 15 jobs` cases run against the native daemon (the daemon process is dg) and gate peakMB and growthMB from native/budgets/native-daemon-ram-linux-x64.json
- [x] bun scripts/budget-ratchet.ts --measured <dir> judges native-daemon-ram-linux-x64.json against the artifact file of the same name
- [x] bun scripts/budget-ratchet.ts --lower --measured <dir> lowers a peakMB of native-daemon-ram-linux-x64.json to the measured value times 1.05, floored to 3 significant digits, when the measured value leaves more than 5 percent slack, and does not change a growthMB (pkg/skills-test/__tests__/budget-ratchet.spec.ts and budget-lower-workflow.spec.ts)
- [x] A daemon run that grows more than 4.31 MB (idle) or 1 MB (15 jobs) fails the gate
- [x] The pure checks of native-daemon-smoke.ts fail when versions.package is not the release version, when the daemon process is dg-core in the native step or dg in the DG_DAEMON_NATIVE=0 step, and when the stop does not give exit 0 (pkg/skills-test/__tests__/native-daemon-smoke.spec.ts)
- [x] release-workflow.spec.ts finds both daemon smoke steps in the smoke-bundle job of release.yml for all 6 RIDs, after the step that copies dg-sqlite-<rid> beside dg
- [x] The budget ratchet passes with the Budget-Increase lines and fails with one removed
- [x] `dg adr relevant native/src/Dg.Daemon/DaemonCommands.cs --json` lists 0070 and 0002, and `dg adr lint --all` passes
- [x] The registry spec fails for a scripts/daemon-*-fixtures.ts file with no registry entry, and the paths-filter spec fails when a daemon path is removed from native.yml

#### Acceptance Criteria
- [ ] native.yml is green on all 6 RIDs, with the parity run and the RAM gate on linux-x64
- [ ] A workflow_dispatch run of release.yml from the branch passes both daemon smoke steps on all 6 RIDs, and its link is in the PR body
- [ ] The PR body carries each Budget-Increase line and the measured daemon RSS against the 30 MB budget and the 13-17 MB goal of ADR 0058

## Slice Summaries

- **Slice 1 (spike-measure), df0cb75e, needs-attention.** D5: a Linux HttpListener on `http://127.0.0.1:<port>/` answered 404 itself for `Host: evil.example` and app code never saw the request, so SocketHost was built and HttpListenerHost was not; the Windows probe is CI-pending. Measured layout command: `dotnet publish native/src/Dg.Cli -r linux-x64 -c Release -o <dir> -p:TreatWarningsAsErrors=true -p:EnableTrimAnalyzer=true -p:EnableAotAnalyzer=true -p:EnableSingleFileAnalyzer=true` (dg and libe_sqlite3.so; the spike needs no dg-core). Local linux-x64 numbers, before (7c80622f) -> after: dg raw 9553360 -> 9657744 B, zstd -19 3798647 -> 3836999 B; version peak RSS 9199616 -> 9355264 B, p50 2.79 -> 3.5 ms; completion 10162176 -> 10350592 B, 3.15 -> 3.79 ms; hooks 10612736 -> 10678272 B, 3.05 -> 3.32 ms; listener 22716416 -> 22675456 B. The setsid word alone adds about 4 KB RSS and 4256 B. Spike daemon `daemon idle` (120 s): peak 16.8 MB, growth 0.2 MB, start-to-ready 102 ms, exe check passed, gate (30 / 4.31) passed. Open: Windows/macOS process tests, Windows bind, 6-RID publish (CI-pending); Windows StartGroup has no new process group (KillTree uses taskkill /T /F).
- **Slice 2 (substrate), d656a3f3, needs-attention.** Substrate helpers: DaemonHandle and PidFile (byte-equal JSON.stringify, remove-when-owned), OwnerToken, DaemonId, DaemonLiveness (raw loopback GET /healthz), PrivateFile, HardLink, JsJson parse and writer, Redaction port with SecretRegistry, Secret (FixedTimeEquals), ProcessLauncher.Capture, DaemonCli and DaemonExitCodes, DaemonLogger. Fixture registry scripts/daemon-fixtures.ts with the core area (33 handle, 22 token/id, 47 stringify, 65 parse, 98 redact rows plus a near-cap row); native.yml runs --check. dg size unchanged (9657760 B raw, 3837034 B zstd) because no Dg.Cli caller yet; Regex/Redact adds about 310 KB when linked. JsJson.Parse is iterative (explicit stack), so depth 4096 parses on any stack and 4097 fails closed. Open: Windows legs and 5 RIDs CI-pending.
- **Slice 3 (runtime-serve), 9f2e8e44, needs-attention.** Real serve on the slice 1 host: sealed-record DaemonState, pure RootReducer with fan-out list [Serve, Http], DaemonRuntime with a depth-first turn engine (Raise, 64-level cut), TimerInterpreter over TimeProvider, Http route table (/healthz, /health before the Host guard, /status with interim values), K5 ReadBody/HttpBodyRead with the cap table, Serve start (WSL guard exit 3, DG_PORT read as JS Number(), 47823+9 candidates, bind rival deferral, pid file) and the 9-stage shutdown list; SpikeServe deleted. Slice 1 residuals closed (send after close, host faults logged, AcceptAsync dispose). native-parity.json seeded: 5 native (job-add-migration-mark, job-home-line, serve-exit-code, scheduler-routes-removed, utils/daemon-harness-fence), 86 bunOnly (77 pending-slice, 6 bun-runtime, 3 legacy-start). dg +301200 B raw / +111745 B zstd (over native-linux-x64.json); daemon idle peak 15.6 MB, growth 0.0 MB. Residual tests added for the serve host-failure path, a depth-cut turn with a pending request, and a large declared Content-Length.
- **Slice 4 (store-crypto), 1cb5d555, clean.** Crypto (AES-256-GCM CipherBox, Aad via JsJson, DataKeyWrap, KeyFingerprint, KeyFile 0600, KeyResolution file/keychain/auto incl. keychain store, secret-tool/security/DPAPI backends with NODE_ENV=test refusal) and Store (DaemonDb partial Sessions/Messages/Status/CryptoMeta, StoreInterpreter owns the key and nonces, StoreBootstrap) wired into serve: store open with recoverStaleClaims before bind, CloseStores stage, /status real keySource and userVersion, NeedsBunMigration -> NotNative, v17 -> exit 1. Open classifies the file before any write: blank creates v16 from the embedded generated snapshot inside BEGIN IMMEDIATE, any other version below 16 returns NeedsBunMigration with no -wal/-shm. crypto_meta first write locks only when the row is absent. Generated pkg/common/data/daemon-schema-v16.sql (rowid order), store fixtures area (crypto/, db/), Bun<->C# interop spec; claim-recovery.spec.ts moved to native. SQLite 3.53.4; dg +83088 B raw / +30308 B zstd.
- **Slice 5 (prestart-one-shot), cd8322ea, needs-attention.** Prestart gate before any log, token, id, key or store work: pure PrestartCheck over PrestartFacts (stamp, daemon.db user_version via header or read-only WAL read, tolerant config jobsVersion, active-daemon record with liveness, LegacyLayoutProbe) under <stateDir>/native-prestart.lock (owner answer), then the Bun one-shot `daemon __prestart` through ICoreRunner/CoreLauncher.Run; post-one-shot rules (stamp mismatch or db below 16 -> exit 1, jobsVersion/rival -> one warning). InstallLock port of install-lock.ts (missing file = retry, no delete); async WriteActiveDaemon after the pid file and RemoveActiveDaemon in its shutdown stage. Bun prestart.ts, migrateJobsConfig export, wider isDaemonServeArgs, layout fixtures area, --shim-log, legacy home fixtures. No breaker (slice 22). dg +265520 B raw / +103333 B zstd.
- **Slice 6 (wire-chat), 434b961c, needs-attention.** Wire validators as static WireResult classes (WireAssert, ChatFormat, ChatFrame with ValidatedFrame and the PwExtCredentialStore read, SessionConnect, PwExtCredentialFormat, CliWire, RelayWire) with JS behavior (JsToString with the No default value case, JS trim, isWellFormed, hand scanners, ISO time stamps), 16 outbound records in WireJsonContext with lossless Secret and JsValue converters. Fixture area wire (scripts/daemon-wire-fixtures.ts, 8 files under wire/chat, module registry with export marks); Bun spec runs the same rows (700). JsJsonWriter.Value made iterative (depth 4096 safe). Owner answer: meta.expiresAt is ISO-only natively, 9 legacy Date.parse rows marked divergence native-iso-only. WireJsonContext is not linked yet (no caller), so dg size is unchanged.
- **Slice 7 (sessions-http), 5ece79ec, blocked.** Sessions area (SessionsState, SessionRecord with Secret token, insertion-ordered registry, close reasons, friendly names, 10-minute closed retention, SweepTick with reap, archive maintenance and hourly pruneMessages, idle TTL controller) and Http routes /start, /attach, /chat/code, /chat/exchange, /sessions/clear, /sessions/local with pure guards, page codes and limiters in HttpState, reserved 404 rows, local pages from embedded pkg/pages/dist (missing-dist build error), strict config read/write and origin pin. Reply bodies use HttpJsonContext (source-generated, Secret and JS string converters). Close batches are one flat guarded effect list (IGuardedEffect): an ArchiveSession or claim-release save failure keeps the token file, raises nothing and stops the batch at constant turn depth. Fixture area http (8 files from real Bun daemons). DG_MAX_SESSIONS is read once at start (Bun reads it per request), kept as a JS number. dg +531600 B raw / +161318 B zstd (pages 160120 B); parity 11 of 11.
- **Slice 8 (ws-chat), c01cf45d, needs-attention.** Sockets area (SocketsState with ordered connection records, Secret capabilities, one pure reducer and an interpreter) at K4 place after Sessions; /ws upgrade guards with origin pin (pin write fails -> 500, no socket), connect handshake through Wire validators, all slice 8 frames with Bun texts, invalid-frame budget 1008, handler failure 1011, SessionClosed/SessionsChanged/AgentGone events (one 100 ms timer per event), size and parse steps on wire bytes (binary frames too). Backpressure rule (D2): no SocketDrained (System.Net.WebSockets has no high-water mark); the slice 3 per-socket lane awaits SendBytesAsync, SendFrame carries shared UTF-8 bytes, and a SendFrame with a CompletionKey posts one SendCompleted; every session-closed send is keyed and CloseSessions waits for all. Host: frame above 1048576+4096 aborts with no close frame (1006, as uWS), pings at 104 s, drop at 120 s. Fixture area ws (scripts/daemon-ws-fixtures.ts) recorded from Bun daemons; ws-native-replay.spec.ts is native-listed.
- **Slice 9 (cli-socket), ce77e5f5, clean.** /cli socket: upgrade rules, cli-recv/ack/send/progress/manifest-publish, presence and reap exemption, agent_messages and command_manifests store, ExecutableCheck. Subagent mention now reads the manifest (ReadSubagentNames) before InsertMessage. 31 cli transcripts replay on three drivers (host, ReducerHarness, native binary). Agent-message prune runs on the hourly SweepTick gate (bun-runtime divergence). NativeAOT 0 warnings; parity 24/24.
- **Slice 10 (credentials), dbb84ff2, clean.** Slice 10 delivered credentials.db v1, credentials-format, /cli credential requests with all ten operations, approval signer, secret intake, service API (get, list), pw-ext credential frames, CredentialScrub, grant files and the exec path with the shared child effect family. PendingExec has 3 fields (RequestId, SocketId, ChildKey) because the interpreter owns the kill grace (KillChild GraceMs default 2000); this deviates from the plan's four-field wording. Gates on linux-x64: AOT 0 warnings, parity 27/27 (credentials-frame, secret-intake, service-api now native), idle peak 20.6 MB, growth 0.0 MB, +3.8 MB since slice 1. CI-pending: Windows and macOS legs of exec, file-mode and FIFO tests, and DPAPI and macOS keychain interop. pw-ext-credential and pw-ext-credential-read stay pending-slice 13; service-api-refresh and job-credentials-route stay pending-slice 16.
- **Slice 11 (wire-pw-ext), 6e4c0bd4, clean.** Wire validators for pw-ext ported: PwExtFormat, PwExtStep, PwExtNetwork, PwExtLimits, KeyboardKeys, WebMcpFormat, PwExtVerbs, RelayFeatures, PhiSites, plus the RelayWire pw-ext arm. pw-ext-verbs.json now backs the five TS verb modules (deep-equal proven by pw-ext-verbs-data.spec.ts). Dg.Core/Url WhatwgUrl hand subset with IDNA table; known divergences fail closed and are pinned in url fixtures. K7 met by byte range plus JsJson tree for CLI frames (no PwExtRequest record); raw-byte counting for payload strings. Gaps: no test pins lazy JSON load or missing resource (build error); idle peak 21.98 MB local.
- **Slice 12 (wire-proto-inbox), f403ba4c, clean.** ProtoFormat and InboxFormat validators ported as static, never-throwing WireResult validators over PwExtField and RequestFields (tree or span path). RelayWire gained the proto and inbox arms; RelayFeatures gained both entries (RelayFeature.DefaultTimeoutMs is now int?, proto null). Fixtures wire/proto and wire/inbox generated; the relay-seam rows of wire/chat replay with no skipped row. Auth cache is held as Secret; browser response limit uses PwExtStringify.ByteCount, with no payload-size second buffer. Known divergence: MarkedUrlForTimeout for non-http(s) only strips the fragment; unreachable in the daemon.
- **Slice 13 (relay), f1013882, clean.** Relay area added after Sockets: RelayState, RelayReducer, RelayRoutes, per-feature checks for inbox, proto and pw-ext, with K7 byte-range payload path. Inbox store (DaemonDb.Inbox, StoreInterpreter.Inbox) with Bun interop; SendFailed message and keyed completions from long.MinValue. DeleteStagedAsset is a registered no-op until slice 14; session-close order fixed in Sockets.Announce. Daemon-relay-fixtures.ts records 29 transcripts; replay in C# and Bun; 4 relay specs move to native. Manual check with the real extension not run.
- **Slice 14 (assets), e00d3085, clean.** Assets area (state, messages, effects, reducer, interpreter) with POST/GET/DELETE /assets, assetDirectory config frames, start sweep, session-close and relay-settle cleanup. DaemonDb.Assets with Bun-interop AADs; stored-asset fixture, C# vector test and Bun interop specs; asset case map (69 cases). SocketHost now accepts chunked bodies and leaves over-cap bodies to the route (413 with the Bun asset text). Parity: 39 of 39; asset-cleanup, config-directory, asset-http, asset-upload, http-polish native; local-pages pending slice 17. Open: 25 MiB peak RSS, arm64 symlink leaf in CI, manual chat-page image check. Main loop: chunked decoder now maps premature EOF to 400 and accepts spaces before a chunk extension (2 Codex P2 findings, 7 new test cases). Relay stop and revoked transcripts gain a barrier (a wrong-token pw-ext-stop on E and its error reply) after the extension stop, because frames on two sockets have no order guarantee.
- **Slice 15 (jobs-config), c20a9dc8, clean.** Slice 15 ports jobs config, declaration, manifest, sources, pin-check, sanitize, setup-answers, feed parse, idle and the croner 11.0.1 cron to C#, plus Dg.Core/Daemon helpers and ConfigStore.WriteJobEntry. Fixtures: scripts/daemon-jobs-fixtures.ts writes 9 jobs folders and cron/next-run.json (114 rows); C# and Bun replay both pass. Dg.Core.Tests 1824 pass, Dg.Daemon.Tests 7379 pass, parity 39 of 39, NativeAOT zero warnings. dg 12794560 B raw, 4901010 B zstd; front door RSS listener 25964544 B (gate over budget, report-only). Plan wording fixed: feed `line-cap` is `line-number` (Bun has no line cap). Cron one-time schedules accept ISO-like forms only (accepted divergence).
- **Slice 16 (jobs-runtime), 006a48ea, clean.** Slice 16 delivers jobs runtime: launcher, scheduled runner, supervisor, job and service routes, job-credentials and service-api refresh, dispatch core, idle counts, StopJobs and StopServices stages. 11 specs moved to the native list (plus outside-service.spec.ts); parity 51/51. Fixture emitter covers env, env-file, feed, backoff and refresh. Plan correction: grant token file is created by the grant routes, kept at 0600, never removed at child exit or stop, never in env, argv or log. Accepted divergences: exit codes above 128 (.NET platform); idle timer re-arms when the last service exits (owner approved); no 30 s log timer (inline rotation); agent messages prune hourly; strict config read ported for job-credentials and refresh routes. Flake fixes: PinOrigin now precedes session-list send; credentials-frame startup measured, no new pre-bind work. session-friendly-name.spec.ts one unreproduced failure, not a residual.
- **Slice 17 (dispatch-overwatch), 0425a11f, clean.** Dispatch (admission, command child with cap, timeout and kill, rows) and Overwatch (board, /cli frames, open request, routes, lane store) run natively. Parity 58/58 on the native binary; dispatch/command-invocation, command-bounds, mention-routing, overwatch-frames, overwatch-http and local-pages are native. The 15-jobs daemon case now passes at 30 MB peak and 1 MB growth against the native dg. Owner-approved divergences: dispatch and cli-overwatch-set refuse a retained closed session; the exit status shows only in the command text (no column).
- **Slice 18 (commands-help), 13a85f39, clean.** Native daemon front door: CommandTree, CliParser, HelpFormatter, Suggestions and VerbGate in Dg.Daemon/Commands, with DaemonProgram replacing the serve command. Help and usage errors match Bun byte for byte: 356 help fixtures at widths 40, 80 and 120, plus 12 parse goldens. Generator scripts/daemon-help-fixtures.ts is a registry entry of daemon-fixtures.ts; the embedded tree is read only for help and usage. Parity 59 of 59; binary +137,600 bytes over pub17; listener RSS +0.07 MB (noise). CI-pending: Windows and macOS legs of the LF-only and no-BOM byte tests and of TerminalWidths.
- **Slice 19 (commands-lifecycle), a613fbf1, clean.** Lifecycle verbs (status, start, stop, restart, autostart install/remove/status, origin, sessions clear, completion) run natively over Dg.Core/Daemon ports and a Windows process identity reader. Fixtures: scripts/daemon-commands-fixtures.ts records lifecycle, autostart and completion rows; three dg-completion files are embedded. WaitForFreshAsync takes the previous instanceId (owner-approved stricter check than Bun). Parity 63 of 63; Bun specs start, stop, managed-start-stop, autostart, stop-jobs-listing are bun-runtime with C# twins. CI-pending: Windows and macOS legs.
- **Slice 20 (commands-jobs), 98acc52b, clean.** Native job verbs (add, list, status, enable, disable, start, stop, restart, remove, update, logs, schedule) run in a stamped home with no dg-core; source, wizard and credential branches return NotNative until slice 21. Dg.Core gained LogTail, JobExecutables and a FileIdentity handle overload; ExecutableLookup uses access(X_OK). runCli routes through DG_DAEMON_TEST_BIN; native-parity.json entries moved; 8 job-* fixture rows plus C# replay added. Gates: 74 of 74 parity, 3 test projects green, AOT publish clean. RSS rises 1.7 to 2.2 MB over pub17, within noise.
- **Slice 21 (commands-job-sources), ba1e455d, needs-attention.** Source verbs run native: job add (file, folder, git), job update of a source, job enable --setup wizard and job setup, over a rollback/interrupt kit (exit 130/143/129) and a Secret-only credential client on the slice 19 loopback client. SQLite-less positional source add runs native; plain add and scheduled_jobs verbs keep NotNative (K14). 34 job-source-* fixture rows added; native-parity.json has no pending-slice entry; five in-process Bun specs now run the native binary; terminal-only cases stay bun-runtime with C# unit tests. Accepted divergences: git/build children use a new process group only when stdin is not a terminal; GitLine hides a password in any URL of git stderr; piped readLine returns all lines (unreachable path); setup gate is stdin+stderr as in Bun; RestoreFile writes mode 0600. Parity 84 of 84, build clean, AOT clean; RSS listener +0.97 MB vs pub17.
- **Slice 22 (gate-flip), e526bbd1, clean.** Gate flipped: daemon.native key, DaemonGate (default native, DG_DAEMON_NATIVE 0/1, DG_FRONT=0), breaker latch with native-starts.json under InstallLock, ensureDaemonRunning launcherRoot seam; no other spawner. Harness and replay specs no longer set DG_DAEMON_NATIVE=1; native-parity.json has 0 pending-slice entries and the list spec fails on one. Breaker order amended: with an existing native-starts.json the check and start time come before the one-shot; with none, after it (a file in daemonDir before the one-shot breaks the Bun legacy move). A forced start (DG_DAEMON_NATIVE=1) clears the list and the latch; if its one-shot fails it leaves no start time and the next unforced start is not refused. Config-key completion golden: none exists in Dg.Completion; item vacuous. Parity 84 of 84; RAM near pub17 (+2.3 MB listener).
- **Slice 23 (budgets-release-docs), ae7b06cc, clean.** Daemon RAM gate (--gate, idle 120) on in native.yml; daemon measurements upload as native-budget-measurements-daemon-linux-x64; scripts/native-daemon-smoke.ts and both smoke steps (native and DG_DAEMON_NATIVE=0) in smoke-bundle on 6 RIDs. RAM gate root cause fixed: ram-budget.ts polled `dg daemon status` (exit 0 with no daemon); it now waits for /healthz 200. release.yml dry_run input (owner decision): a dispatch with dry_run builds and smokes a branch and skips release and dispatch-patches; auto bump maps to patch so detect never skips; dry runs use their own concurrency group. ensureDaemonRunning starts a sibling dg daemon serve when no launcher root exists (pair layout, fresh Windows home). ADR 0070, ADR 0018/0058 edits, covers lists, docs, runbook and school line. CI-only items, the dry-run dispatch and the last budget commit stay open.

## Agent Notes

- (slice 5) O1 decided by the owner: (b). A fourth check: when a legacy source path of a layout entry exists at a path other than its target, serve runs the one-shot and a daemon verb other than `completion` returns NotNative.
- (slice 6) Complexity set to `high` after step 6 (JS-behavior helpers, 29 frame types).
- (slice 10) `credentials exec` and the child effect family stay here; complexity `high` with effort `xhigh`; QA stays dg:security.
- (slice 21) Complexity set to `high` after step 6 (job-local.ts, signal and prompt work).
- (slice 2) Dg.Phone keeps its own stricter DaemonHandle and PrivateFile copies (owner decision R3); the follow-up PR after #305 and perf/native-listener-rss removes them.
- (slice 5) 19#2 decided by the owner: keep the wider Bun isDaemonServeArgs check.
- (slice 1, orchestrator) No Workflow tool in this session: stages ran as separate Agent calls in the runner order (Red, Yellow, Green, MiniQA, up to 2 correction rounds, final re-review). Reviews used Claude agents only.
- (slice 1, dg:csharp) Host seam: IHttpHost.Bind(port) and ServeAsync(IDaemonHandler, ct); IDaemonHandler.HandleAsync(DaemonRequest) returns a DaemonResponse that may set UpgradeToWebSocket, then OnSocketAsync(request, IDaemonSocket); IDaemonSocket is SendTextAsync, CloseAsync(code, reason), ReceiveTextAsync (null on close); DaemonRequest has an init Query property and Path has no query.
- (slice 1, dg:csharp) Process API: ProcessStart(Program, Arguments) with init Cwd, Environment (null = inherit), Stdin, StdinText, Stdout, Stderr, StdoutFile, StderrFile; ProcessLauncher.StartGroup returns ChildProcess (Pid, Stdout, Stderr, WaitForExitAsync); StartDetached returns the pid; KillTree(pid, grace, probe = 50 ms); ProcessLaunchException; SetsidWord.TryRun(args) is the hidden word, called by Dg.Cli Program.cs and the Dg.Core.Tests ModuleInitializer. StartGroup and StartDetached wait up to 5 s for the child to lead its group, then kill it and throw.
- (slice 1, dg:csharp) SocketHost: 64-connection cap, 10 s head and body deadline, Shutdown(Send) plus a bounded drain on early error replies, tracked connection tasks; WebSocketAdapter: one send gate for every send and close, 1 MiB message cap closes 1009. DaemonCommands.Create(env, error); serve cancels on SIGTERM and SIGINT.
- (slice 1, residual for slice 3) Final review left: WebSocketAdapter.SendTextAsync does not check socket state after it takes the send gate, so a send queued behind CloseAsync may hit a CloseSent socket (test SendTextAsync_RacingClose_NeverThrowsInvalidOperation passes locally); SocketHost swallows connection faults with no log (catch (Exception) around Task.WhenAll, InvalidOperationException in the connection filter, RespondAsync turns any exception into 500 with no log); ObjectDisposedException from AcceptAsync is not caught. Slice 3 builds the real serve on this host and should close these with the logger.
- (slice 1, dg:qa-writer) Run native tests with `dotnet run -c Release` inside the test project dir; `dotnet test` on a project path fails on SDK 11.
- (slice 2) The new Dg.Core and Dg.Daemon substrate code is not reachable from Dg.Cli yet, so the dg publish size did not change; the first slice that wires a caller must rerun the publish gate and record the Regex/Redact size cost (about +310 KB raw on an AOT probe).
- (slice 2) Public API: Dg.Core.Daemon {DaemonHandle, DaemonVersions, PidFile (Serialize, Read, Write, RemoveOwnedBy with an afterRename seam), OwnerToken (PathFor, Ensure, Read, Mint), DaemonId, DaemonLiveness (IsLiveAsync, Timeout), ILoopbackHttp, LoopbackResponse}; Dg.Core.Files {PrivateFile (Create, WriteAtomic, EnsureDirectory), HardLink.TryCreate}; Dg.Core.Json {JsJson (Parse, TryParse, Stringify, ByteCount), JsValue, JsKind, JsJsonWriter}; Dg.Core.Redact {Redaction (Text, Secrets, Literals, MaskJsonStrings, Unknown), RedactOptions, RedactPattern, SecretRegistry}; Dg.Core.Credentials.Secret (Reveal, FixedTimeEquals); ProcessLauncher.Capture and CaptureResult; Dg.Daemon.Errors {DaemonCli.Run, DaemonCliException, DaemonExitCodes}; Dg.Daemon.Log.DaemonLogger.
- (slice 2) The Rig structural comparer must compare Secret values with Secret.FixedTimeEquals, never Reveal() ==.
- (slice 2) DaemonLogger.LastError holds the raw text as Bun does; the slice that ports /status must pass it through Redaction.Text before it reaches a client.
- (slice 2) RedactOptions.Registry adds to SecretRegistry.Default; it does not replace it.
- (slice 2) JsJson.Parse is iterative with an explicit frame stack: depth 4096 parses on any thread stack and 4097 fails closed. JsJsonWriter.Value is still recursive; a slice that re-serializes parsed peer input on a small-stack thread must make the writer iterative or check depth first.
- (slice 2) Fixture registry: scripts/daemon-fixtures.ts exports runAreas(root, check); each area exports FixtureArea {name, dirs, files()} and owns only its own subfolders of pkg/common/fixtures/daemon; later areas add one AREAS entry.
- (slice 2) Writing C# through the tool layer turns a backslash-u escape into the literal character; generate such files with a script (Redaction.Patterns.cs is generated). An xUnit theory cannot carry a lone surrogate; use a Fact.
- (slice 2) Builds on this box: /tmp is a 16 GB tmpfs that filled during slice 2; set TMPDIR to a dir under ~/.local/state/ai for dotnet and bun runs and put publish output there.
- (slice 2, residual) [LOW] native/tests/Dg.Core.Tests/Json/JsJsonParseTests.cs:200: Parse_FourThousandNinetySevenLevels_Throws and Parse_InvalidJson_Throws use Assert.ThrowsAny<Exception>; should be Assert.Throws<FormatException> (the TryParse 4097 theory already proves fail closed).
- (slice 2, residual) [LOW] native/src/Dg.Core/Daemon/PidFile.cs:81: the fallback File.Move(claimed, pidPath, overwrite: true) can overwrite a successor pid file in the race window, and if it throws, finally deletes the claimed file; needs a race plus a hard-link failure (dg:security info, not blocking).
- (slice 3) RootReducer.Areas is [Serve, Http]; later areas insert at their K4 place (Sessions, Sockets, Relay, Assets before Serve). Test seam: internal RootReducer.Reduce(IReadOnlyList<AreaReducer>, state, message, facts).
- (slice 3) HttpReducer.BodyArrived is a placeholder that answers the Bun thrown-handler 500 for any in-cap body; slice 7 replaces it with its first body route and adds the route-level one-byte-over-cap test (reducer and SocketHost level tests exist with a test-local route).
- (slice 3) No area handles TimerFired yet (unhandled message is logged); the first slice that emits StartTimer adds the case and must tolerate one stale TimerFired after CancelTimer or re-arm (a callback already past the gate).
- (slice 3) An HttpBridge exchange ends only on Respond or HttpBridge.Abort (client abort, failed body read, 255 s idle deadline, shutdown); canceling the answer closes the connection with no reply, as Bun idleTimeout does. A client abort before the answer is detected only mid-body (slice 14 note).
- (slice 3) Bun thrown-handler answer: 500 text/plain; charset=utf-8, body internal error, X-Content-Type-Options: nosniff (DaemonResponse.NoSniff, also on every Json answer, not on 404 or the Host refusal). Bun Json Content-Type is application/json; native sends application/json; charset=utf-8 (slice 1 shape).
- (slice 3) Bun String(err) for a bind conflict: Error: Failed to start server. Is port N in use? (ported); EACCES text Error: permission denied 127.0.0.1:N is not ported.
- (slice 3) Dg.Core.Json.JsNumberParser.Parse reads a value as Bun Number() does; it is a copy of Dg.Hooks JsText.ToNumber (R3 forbids the Hooks edit; the follow-up PR dedupes).
- (slice 3) Dg.Daemon.Tests has a SetsidChildMode module initializer, so code that calls ProcessLauncher can run under the xunit host.
- (slice 3) The 64-connection SocketHost cap (slice 1) counts every connection; slice 8 must decide whether upgraded WebSockets count against it.
- (slice 3) native-daemon-parity.ts fails a listed spec that starts no native process (harness appends each spawn to DG_DAEMON_TEST_BIN_LOG); run it as bun scripts/native-daemon-parity.ts --dg <dg> (default native/publish/linux-x64/dg, CI only). The native-daemon CI job runs daemon idle report-only with --runs 3 (the idle case takes one sample).
- (slice 3) dg size is over native/budgets/native-linux-x64.json (raw 9958960 vs 9720000, zstd 3948779 vs 3870000); this is expected and stays report-only per the plan; slice 23 raises the budget files with Budget-Increase lines, and no earlier slice edits them.
- (slice 3, residual) [LOW] native/src/Dg.Daemon/Runtime/TurnEngine.cs:20: _answered holds one request id; Respond(A), Respond(B), failure on A sends a duplicate Respond(A) that HttpBridge drops via TrySetResult.
- (slice 3, residual) [LOW] native/src/Dg.Daemon/Runtime/TimerInterpreter.cs:42: if CreateTimer throws, a null-timer entry stays armed and the previous timer is already disposed (no producer today).
- (slice 3, residual) [LOW] SocketHost 10 s body ReadDeadline has no seam and no test (mid-body disconnect is tested).
- (slice 4) Crypto: Dg.Daemon.Crypto holds IRandomSource (SystemRandomSource), CipherBox (AES-256-GCM, 12-byte nonce, 16-byte tag, EncryptRecord, EncryptBytes, Decrypt, DecryptText, DecryptCount), Aad.Build (JsJson bytes of {d,s,r,v}), DataKeyWrap (nonce|tag|ct), KeyFingerprint (HKDF-SHA256, salt dg-chat-key-fingerprint-v1, 16 bytes, hex), KeyFile (Mint writes a temp file at 0600 and hard-links it, so a second minter reads a whole file), KeyResolution.Resolve (draw order data key 32, kek 32, wrap nonce 12), KeychainBackends.ForPlatform (read-through current then legacy account, both guarded; Windows returns DpapiBackend unwrapped). Error texts are the Bun texts, held by fixtures crypto/*.json.
- (slice 4) Store: DaemonDb is a partial class (Sessions, Messages, Status, CryptoMeta) and holds all SQL; StoreInterpreter owns the CipherBox and does every encrypt and decrypt, so DaemonDb methods take and return Envelope values. Slice 7 calls the session effects (EnsureSessionRow, SaveSession, LoadSessions, ArchiveSession, PruneArchive, MaintainArchive, WalPageCount, CheckpointPassive) and adds no SQL. Slices 8 and 13 call the message and status effects. A new table family adds a DaemonDb.<Family>.cs file, effect records in a new file, and one case in StoreInterpreter.Run.
- (slice 4) Effects and results: every store effect is a sealed record that implements IStoreEffect. Time stamps come from the At member (claim lease cutoff = At ms minus DG_CLAIM_LEASE_MS); a claim id is drawn from IRandomSource.NewUuid on every ClaimNext, also when no row is claimed; a nonce is drawn once for each encrypt, before BEGIN IMMEDIATE (the status event is encrypted after its insert, with the seq as row id). Results: StoreAcked, SessionsLoaded, MessageInserted, StatusEventInserted, MessageClaimed, MessageAckResult, MessagesPeeked, StatusEventsPeeked, CountResult, ArchivePruned. A SQLite failure throws, and the TurnEngine makes EffectFailed with the SQLite text ('database is locked').
- (slice 4) Serve: start order is OwnerToken, DaemonId, store open (StoreBootstrap.Open), RecoverClaims, bind, pid file. NeedsBunMigration and a missing libe_sqlite3 (DllNotFoundException, TypeInitializationException) return ExitCodes.NotNative; slice 5 replaces the NeedsBunMigration branch in DaemonServe.OpenStore with the one-shot. ForwardOnlyVersionException and KeyResolutionRefusedException exit 1 through DaemonServe.RunAsync as dg daemon: <text>. StoreBlocked prints its text and exits 1. The shutdown stage CloseStores runs the CloseStores effect, which disposes the store; StoreInterpreter.Dispose is safe to call twice. DG_KEY_SOURCE must be file in every test and harness that starts serve (the auto mode calls the real secret-tool).
- (slice 4) Fixtures: scripts/daemon-store-fixtures.ts is one AREAS entry of scripts/daemon-fixtures.ts and writes only crypto/, db/ and db/scenarios/. It uses mock.module('node:crypto') from bun:test with a pass-through default so the draw of randomBytes and randomUUID is scripted only inside its phases, and a FakeDate for new Date() and Date.now(). Scenario files hold kek, keyId, dataKey, wrappedDataKey, openAt, claimLeaseMs, nonces, uuids, ops, results, tables and reads as in the Red contract. The snapshot file pkg/common/data/daemon-schema-v16.sql is generated by scripts/daemon-schema-snapshot.ts from sqlite_master in rowid order (not type and name order as the Red note said), and Dg.Daemon embeds it as the resource daemon-schema-v16.sql; a missing file is a build error that names it.
- (slice 4) D3, Bun store-spec cases not ported because the table family is not in slice 4: commands (insertCommandInvocation, saveCommandManifest, getCommandManifest, byte-scan of command_invocations) -> slice 18 or 19 (commands); assets (insertAsset, getAsset, pruneSessionAssets, deleteAsset, asset-bytes AAD) -> slice 14; feed items and scheduled jobs (row-retention of feed_items, query plans of feed_items and scheduled_jobs, markJobsMoved, v14 moved columns) -> slices 15 and 16; agent_messages insert, claim, ack, prune (beyond recoverStaleClaims, which is ported) -> slice 8 or 13; importLegacySessionFiles and the awaiting_agent v12 reopen and any migration below 16 -> slice 5 (Bun one-shot); overwatch board and inbox profile tables -> slice 17 and slice 12; chat-store-blocked 'live-writer' and 'layout load seam' -> slice 5. The slice 4 cases map: session-records, session-row-commit (insertMessage rollback), status-events, row-retention (messages), history-tail, byte-scan (messages and status), listener-cap (wake key), query-plans (messages), chat-store-blocked (no-hook, moved), key-resolution-startup, key-resolution, keychain-backends, key-file, keychain-identity. The crypto keychain-step and main-keychain-step stay legacy-start.
- (slice 4) Measured: libe_sqlite3 is SQLite 3.53.4 (sqlite3_libversion of the published sibling library); STRICT tables, WAL (PRAGMA journal_mode = wal) and secure_delete after prune are confirmed by DaemonDbOpenTests and StoreMessagesTests. NativeAOT publish with the layout command: zero IL, trim, AOT and single-file warnings. dg raw 9958960 -> 10037904 B (+78944), zstd -19 3948779 -> 3978035 B (+29256) over slice 3. A published native dg serves a Bun-made v16 home (claim-recovery.spec.ts passes against it, 2 native processes) and reports keySource file and userVersion 16 at /status.
- (slice 4) native-parity.json: claim-recovery.spec.ts moved from bunOnly (slice 4) to native; bun scripts/native-daemon-parity.ts --dg <dg> passes 6 of 6 specs; native-parity-list.spec.ts passes.
- (slice 4, dg:security) crypto_meta is write-once: read with no lock and resolve an existing row with no lock; take BEGIN IMMEDIATE only when the row is absent, re-read, then mint, keychain Store and INSERT inside. CredentialsDb (slice 10) makes its own data key under the same KEK and needs the same shape.
- (slice 4) DaemonDb.Open creates only a blank file (no file, 0 bytes, or user_version 0 with schema cookie 0); every other user_version below 16, negative included, returns NeedsBunMigration with no write. A lone -wal without -shm gains a -shm on the read-only version read.
- (slice 4) PruneMessages leaves secure_delete ON for the connection and runs wal_checkpoint(TRUNCATE) after COMMIT (Testing Criterion; Bun pruneMessages sets neither).
- (slice 4) store-fixtures.spec.ts uses DG_DAEMON_INTEROP_DIR when set, else runs the dotnet writer when Bun.which(dotnet) finds it, else skips the interop cases; native.yml runs the C# writer first. dg-daemon-blt.yml (no .NET) skips them.
- (slice 4) Slice 17 derives the overwatch blind-index key (HMAC-SHA256 of the data key over dg-overwatch-blind-index) in StoreBootstrap at open; the data key is not kept outside the AesGcm after open.
- (slice 4, residual) [LOW] native/src/Dg.Daemon/Store/StoreBootstrap.cs:66: the conflict throw inside the write lock is unreachable and no test fails if the existing-row resolve moves back inside the transaction (dg:dba note, not blocking).
- (slice 4, residual) [LOW] native/tests/Dg.Daemon.Tests: QueryPragma allowlist throw for an unlisted name has no test; ChildLock and StoreMessagesTests lack cleanup on early assertion failure (dg:wave non-blocking).
- (slice 5, owner) Row 1 answered (a): the native start lock is `<stateDir>/native-prestart.lock`; PrestartLock.PathFor and the D5 assertions follow it. Row 2 answered (a): a daemon.db still below 16 after a one-shot that exited 0 ends serve with exit 1 and a `dg daemon:` line naming the version; no NotNative fallback.
- (slice 5, orchestrator) Red tests stayed uncommitted while paused; orchestrator decisions D1-D11 are in /tmp/claude-1000/s/167359862064/scratchpad/out/s5-decisions.md. D1: the breaker (native-starts.json, Breaker.Evaluate) is slice 22, not slice 5.
- (slice 5) Native serve start: PrestartGate (Gate/) runs first, before logger, owner token, daemon id, key and store; nothing is created under daemonDir or logDir before the one-shot ends (a file there turns a legacy daemon folder into setAside/kept). The start lock is <stateDir>/native-prestart.lock (owner answer O-A), created 0700 when absent; a 15 s wait timeout rechecks the facts, then proceeds or throws DaemonCliException (exit 1).
- (slice 5) Post-one-shot: stamp absent/other version or schema -> exit 1 with a dg daemon: line naming both versions ("stamp version none" when absent); daemon.db still below 16 -> exit 1 (owner answer O-B); missing jobsVersion and a still-live rival of another state dir -> one warning each, printed after the bind and before the pid write. A missing libe_sqlite3 still returns NotNative (K14).
- (slice 5) Gate API: PrestartStamp, PrestartFacts, PrestartCheck.Evaluate, PrestartVerdict.Evaluate, PrestartFactsGatherer.GatherAsync, ActiveDaemonFile, LegacyLayoutProbe {Entries, Exists} (hand port of moveEntries held by pkg/common/fixtures/daemon/layout; slice 18 reuses it for the verbs), PrestartLock {PathFor, WithAsync}, ConfigStore.ReadTolerant (Dg.Daemon/Config). Dg.Core: ICoreRunner.Run, ExitCodes.FromChild (outside 0..255 -> 1), InstallLock {WithAsync, With, WrittenUtc}, InstallLockOptions, InstallLockHeldException, Process/PidProbe. DaemonCommands.Create(env, error, ICoreRunner). DaemonIdentity gained Pid, Home, StateDir.
- (slice 5) active-daemon.json: WriteActiveDaemon is an asynchronous effect (InstallLock.WithAsync, 3000 x 100 ms as Bun claimSingleInstance) that posts EffectFailed on give-up (serve fails as Bun); RemoveActiveDaemon (ShutdownStage.RemoveActiveDaemon) cancels a pending write and stays synchronous; ActiveDaemonInterpreter lives in Gate/ because the reducer purity test scans Serve/. Slice 22 reuses InstallLock for the breaker file; slices 15 and 20 for the config write.
- (slice 5) The one-shot stops other daemons, rewrites autostart units and moves keychain entries, and active-daemon.json resolves with DG_HOME removed: every test that starts serve or the one-shot needs temp HOME, every XDG_* dir, DG_HOME, DG_KEY_SOURCE=file and fake systemctl/launchctl/loginctl/secret-tool (Dg.Parity.Tests/Daemon/NativeHome, ServeRun(unfenced) with ActiveDaemonPath).
- (slice 5) native-parity.json: active-daemon-record.spec.ts moved to native; prestart.spec.ts and server/single-instance.spec.ts are bun-runtime; the other candidates (main-blocked, main-keychain-step, layout-hooks, legacy-daemon-identity, layout-write-guard, crypto/keychain-step) spawn no daemon and are in neither list. native-daemon-parity.ts 7/7 with dg-core called only for daemon __prestart.
- (slice 5) The Bun daemon harness leaks Bun daemons in temp homes after some runs (older ones dated Dec 7 and 9 under /tmp are still alive); the orchestrator killed three under the slice TMPDIR. A later slice should add a harness teardown check.
- (slice 5, residual) Parity flake: StubRelayDaemon FreePort race (Address already in use) seen once by Yellow, passes on rerun.
- (slice 5, residual) [LOW] native/src/Dg.Daemon/Gate/ActiveDaemonInterpreter.cs: RemoveActiveDaemon stays synchronous; with a live lock holder it blocks about 2 s and leaves the record (Bun awaits the same lock at shutdown; readers check pid and instanceId).
- (slice 5, residual) [LOW] native/tests/Dg.Core.Tests/Files/InstallLockTests.cs: the missing-file fix is pinned only through WrittenUtc; no deterministic seam for a peer deleting the lock between create and stale check.
- (slice 5, residual) [LOW] native/tests/Dg.Daemon.Tests/Serve/PrestartServeTests.cs:348: exactly-once warning assertion runs right after the first match; ServeRun.Stderr reads a MemoryStream while serve writes.
- (slice 5, residual) [LOW] native/src/Dg.Daemon/Gate/LegacyLayoutProbe.cs: ordinal full-path compare, so case-insensitive or symlinked sources rerun the one-shot each start (never skips a needed one).
- (slice 6) Wire API: WireResult<T> (IsOk, Value, Error; ToString never prints the value); internal string?-returning checks in WireCheck (null = ok) with public WireResult wrappers; add new body checks there, never a throwing path.
- (slice 6) ChatFrame.Validate returns ValidatedFrame (sealed record: Type, SessionId, ProtocolVersion, Secret? Token, JsValue? Member(name); root tree in a private field so ToString cannot print it); ChatFrame.ReadCredentialStore returns PwExtCredentialStore (Value Secret, Meta JsValue). Slices 8, 11 and 12 add per-type reads on top; never use record equality on them and never serialize a record in place of a forwarded frame.
- (slice 6) Relay seam: RelayWire.IsRelayType, IsInbound and Validate answer not a relay frame for every type; slices 11 and 12 add arms, and ChatFrame ORs them with the hand sets in ChatFormat.IsFrameType and IsInboundType. Chat frame fixtures use the Bun hand-only rules createChatFrameValidator(chatFrameRules([])); when relay arms join, the generator must switch to the full rules for those types.
- (slice 6) Outbound records live in OutboundFrames.cs and WireJsonContext.Chat.cs; a later slice adds WireJsonContext.<Area>.cs. SecretJsonConverter writes through JsJsonWriter.String as a raw value (lone surrogates survive); JsValueJsonConverter has HandleNull true (JSON null reads as JsValue.Null, absent as null).
- (slice 6) WireJsonContext has no Dg.Cli caller, so the AOT publish does not link it (dg size unchanged at 10303424 B). The first slice that wires a Wire caller (7 or 8) must rerun the publish gate and record the size cost.
- (slice 6) JsJsonWriter.Value (Dg.Core) is iterative now; the slice 2 note that it is recursive no longer holds. JsJson.ByteCount and Stringify are safe at depth 4096 on a 256 KB stack.
- (slice 6) Fixture rows may carry divergence: native-iso-only (Bun accepts, native rejects; valid/error hold the native result). Owner answer: credential meta.expiresAt accepts only ISO forms natively; slice 10 keeps this when it ports the rest of credentials-format.ts.
- (slice 6) codex-cli 0.177.1 refuses a prompt with --uncommitted; the review ran as codex review - with a prompt that names the uncommitted working tree and the file list.
- (slice 6) Manifest owner marks chosen for non-ported exports: agentDisplayName 7, fitHistoryPage and historyItemCost 8, authorizeFrame 8, parseEvery 15, JOB_CREDENTIALS_PATH_PATTERN and jobCredentialsPath 16, applyOverwatchLaneUpdate 17, job format helpers 20, requireStringArray and requireStringRecord 10, chatFrameRules and CHAT_FRAME_RULES/TYPES 12, validateDaemonHandle 2; jsonByteLength and tryValidateSessionBootstrap not-ported. A slice that ports one flips its mark.
- (slice 7) Spec-to-test map (Bun spec -> C# test class): session/archive.spec.ts -> Sessions.ArchiveLimitsTests (shouldCheckpointWal case: SweepTickTests threshold plus existing StoreInterpreter Maintain); session/capability-set.spec.ts -> none in slice 7 (all /cli /ws; slice 9); session/frame-security.spec.ts -> none in slice 7 (all /ws; slice 8); session/friendly-names.spec.ts -> Sessions.FriendlyNamesTests; session/idle-ttl.spec.ts -> Sessions.IdleTtlServeTests (case 3 self-exit); cases 1-2 need /ws and /cli (slice 8/9); session/liveness.spec.ts -> Sessions.LivenessTests; session/local-sessions.spec.ts -> Sessions.LocalSessionsTests; session/reap.spec.ts -> Sessions.SweepTickTests + Sessions.SessionRegistryTests; the two exempt-by-open-CLI-socket cases wait for slice 9; session/registry-friendly-name.spec.ts -> Sessions.SessionRegistryTests + Sessions.FriendlyNamesTests; session/registry.spec.ts -> Sessions.SessionRegistryTests; session/restart.spec.ts -> Sessions.SessionRestartTests (order, SIGTERM saved active, reload); cli presence half slice 9; session/session-ttl.spec.ts -> Sessions.IdleTtlServeTests (case 1) + Sessions.SessionTokenFileTests (case 2 file removal); cases 3-6 need /ws /cli (slice 8/9); session/token-is-live.spec.ts -> Sessions.SessionRegistryTests; session/tokens.spec.ts -> Sessions.SessionTokenFileTests (removal); cases 1,2,4 test pkg/common helpers the daemon does not port; server/page-codes.spec.ts -> Http.PageCodesTests (intent payload cases use string payload; typed intent is slice 10); server/attach-limiter.spec.ts -> Http.AttachLimiterTests; server/config-store.spec.ts -> Config.ConfigStoreStrictTests (reader 4, locking 2); jobs writer 9 -> slice 15; two-used-folders 2 -> SPEC deferral; server/origin.spec.ts -> Http.OriginTests
- (slice 7) Host seam: DaemonResponse carries an immutable extra-header list that SocketHost writes (pages CSP, X-Frame-Options, Cache-Control); 404 sends none.
- (slice 7) Runtime: IGuardedEffect lets the TurnEngine skip a WhenOpen item when Sessions.CloseAborted is set; WhenOpen.Step messages run at depth+1 with no Raise effect. Close batches (clear, sweep, close one, close all non-shutdown) use it and run at constant depth (200-session tests). A SaveSession failure that no pending /start owns sets CloseAborted; each new close batch resets it.
- (slice 7) Fixtures: area http (scripts/daemon-http-fixtures.ts, pkg/common/fixtures/daemon/http). Rows may carry response "compare":"status" (D3: /attach non-JSON body answers 400 invalid JSON body natively). Step target-cli-attached (cliAttach) is skipped natively with the diagnostic pending slice 9: /cli socket; slice 9 must replay it. JSON Content-Type compares by media type, text/HTML with ASCII spaces removed.
- (slice 7) Bun spec cases left for later slices: idle-ttl 1-2, session-ttl 3-6, capability-set, frame-security (slices 8 and 9), reap exempt-by-open-CLI cases and restart CLI presence (slice 9), config-store jobs writer (slice 15); tokens.spec cases 1, 2, 4 test pkg/common helpers not ported; config-store two-used-folders not ported (D5). native-parity.json: restart.spec is pending-slice 9.
- (slice 7) AgentGone is raised only by the CLI-detach path (Bun noteCliDetached), not by close (D4).
- (slice 7) /sessions/clear and the sweep answer the Bun thrown-handler 500 internal error on a MaintainArchive, WalPageCount or ArchiveSession failure; the failed record stays closed in memory as in Bun.
- (slice 7) layout-fixtures.spec.ts runs daemon-fixtures --check under a 5 s test timeout and the http area now runs its Bun daemons in parallel to fit (about 3.5 s); a later area that adds daemon runs must raise that timeout.
- (slice 7) Leaked test processes (bun -e setInterval with SECRET-ARG, started 09:01-09:36, before slice 7) under the slice TMPDIR were killed; some earlier Bun spec leaks a child.
- (slice 7) closeAll(daemon-shutdown) keeps an unguarded SaveSession list and an unguarded ShutdownStageDone raise, so a save failure at shutdown never stops the stage. A non-shutdown closeAll during the CloseSessions stage would guard StageDone; serve never does that.
- (slice 7) agentDisplayName is marked owned-by-slice-7 in scripts/daemon-wire-fixtures.ts, but no daemon source uses it (only dg-agent, the extension and pages). It was not ported; the next slice that touches the wire fixtures should flip its mark to not-ported (client-side only) and regenerate wire/chat/manifest.json.
- (slice 8) Backpressure rule: no SocketDrained message; SendFrameInterpreter lane (one FIFO per socket, also carries CloseSocket so a close follows queued frames) awaits SendBytesAsync; SendFrame(SocketId, ReadOnlyMemory<byte>) with optional CompletionKey posts one SendCompleted (also on failure or a missing socket); SocketsState.Awaited holds keys and ServeReducer holds CloseSessions while it is non-empty.
- (slice 8) Upgraded WebSockets count against the 64-connection SocketHost cap (D4).
- (slice 8) IsExtensionPeer follows Bun stillPinned: a null pin means not a peer. MessageFacts flags PinnedOrigin for SocketFrameReceived, SessionClosed, SessionCreated and the /ws route; a failed pin read for SessionClosed logs once and reduces with no pin so capabilities are always revoked.
- (slice 8) Upgrade pin: PinOriginForUpgrade effect -> UpgradePinned message; a pin write failure answers 500 internal error with nosniff. Post-handshake PinOrigin carries the socket id; its failure closes that socket 1011 internal error. A failed frame-driven touch SaveSession closes the socket 1011 and the rest of the frame runs inside AfterTouch guards.
- (slice 8) Host facts recorded from Bun: an over-cap frame aborts TCP with no close frame (client 1006); ping at 104 s idle, drop at 120 s (KeepAliveInterval 104 s, KeepAliveTimeout 16 s). IDaemonSocket.LastMessageBytes (default member, -1 unknown) gives the wire byte count; binary frames decode as UTF-8 and share the text path.
- (slice 8) AgentGone: one timer per event, key agent-gone:<sessionId>:<seq> (SocketLimits.AgentGoneKey, seq from SocketsState.NextKey).
- (slice 8) Unported frame set includes cli-* on /ws (9), credentials and pw-ext-credential (10), relay frames incl. pw-ext-stop and inbox/proto/pw-ext browser result and progress (13), command-invocation and overwatch-open-result (17); they get the not-actionable error, count as not invalid, and their ws fixture rows carry pendingSlice (written literally, skipped by the Bun replay); each slice records them again.
- (slice 8) Subagent mention resolution (SubagentMention.Resolve) runs on an empty name list until the manifest table lands (slice 9/18).
- (slice 8) Wire manifest has no ported mark: authorizeFrame, fitHistoryPage, historyItemCost are not-ported with a reason naming ChatFormat.AuthorizeFrame/FitHistoryPage/HistoryItemCost; agentDisplayName is not-ported (client only).
- (slice 8) native-parity.json: session-friendly-name.spec.ts and ws-native-replay.spec.ts native; ws-fixtures.spec.ts bun-runtime (record-vs-disk checks); session-connect.spec.ts and session/frame-security.spec.ts pending-slice 9 (they use /cli). layout-fixtures.spec.ts check timeout raised to 900 s; daemon-core-fixtures.spec.ts default 120 s.
- (slice 8) ws fixture format: pass (a) added bindSession on http steps and the exact "@@port@@" string that matches a numeric port; C# WsReplay mirrors both. The ws-native-replay spec needs the parity layout (dg plus dg-core shim); bare published dg cannot start a daemon there.
- (slice 8) Slice 7 /ws cases mapped: idle-ttl case 1 -> SocketIdleTtlTests (case 2 slice 9); session-ttl case 3 -> ChatFrameRowsTests keepalive row (cases 4-6 slice 9); frame-security budget/size/history rows -> FrameBudgetTests, HistoryRequestTests, ChatFrameRowsTests (cli-recv cases slice 9).
- (slice 8, residual) [LOW] native/src/Dg.Daemon/Sessions/SessionsReducer.cs: SaveFailed still sets CloseAborted on a failed frame-driven touch save; each new close batch resets it, so only an in-flight close batch could be cut.
- (slice 8, residual) [LOW] native/tests/Dg.Daemon.Tests: one unnamed failure seen once in a full run (and one in a ws-fixtures native run during Yellow); 5 later full runs and 3 native replays were clean.
- (slice 8, residual) [LOW] native/src/Dg.Daemon/Host/WebSocketAdapter.cs: LastMessageBytes is a mutable side channel read by the single receive loop in HttpBridge; correct today, fragile if a second reader appears.
- (slice 9) cli socket: SocketOpened.Capability comes from X-Dg-Session-Id plus DaemonRequest.SessionToken (SocketHost removes the header). Slice 10 grant headers reuse the pattern.
- (slice 9) A cli-recv is a PendingRecv in SocketsState.Recvs; timer keys cli-recv-timeout:, cli-recv-backstop:, cli-manifest:.
- (slice 9) ExecutableCheck.Lookup(executable, path) in Dg.Core/Process; slice 17 reuses it. ExecutableLookup.Find was not added.
- (slice 9) Fixture area scripts/daemon-cli-fixtures.ts; files upgrade, recv, send, publish, presence, invalid; placeholders @@claim-id@@ @@uuid@@ @@seq@@ @@claim:<socket>@@; scenario flag reducerOnly, fields bin and env PATH.
- (slice 9) CliRig in native/tests/Dg.Daemon.Tests/Rig is the single seam for cli sockets.
- (slice 9) Spec-to-test map: server/agent-message-retention.spec.ts -> Sessions.SweepTickTests (bunOnly bun-runtime: native prunes agent messages on the hourly SweepTick gate).
- (slice 9) user-message reads subagent names through ReadSubagentNames before InsertMessage; a failed read aborts the pending ack with 1011.
- (slice 9) A /cli upgrade that changes the attach record waits for SaveSession before the 101; EffectFailed gives 500 nosniff.
- (slice 9) Windows and macOS legs of ExecutableCheck lookup, symlink-to-forbidden-host and manifest PATH scenarios are CI-pending.
- (slice 10) Credentials effects correlate by ticket; CredentialsState.Waits holds one wait per ticket and EffectFailed resumes the same wait with no result.
- (slice 10) IQuietEffect makes TurnEngine log only the exception type name on effect failure; use it for effects whose exception text could carry a secret.
- (slice 10) PublishAot sets IsDynamicCodeSupported=false in JIT test runs too; never use it to detect a framework-dependent host.
- (slice 10) Each ChildOutput needs exactly one AckChildOutput(Key); without it a child stops after ChildInterpreter.OutputWindow (8) chunks of 64 KiB. CredentialsReducer.Handles takes every ChildOutput, so slices 16 and 17 must limit it to the credentials-exec: prefix when they add child keys.
- (slice 10) Exec output frames use CompletionKey = minus the ticket (PendingExec.SendKey); negative keys never meet Sockets.Awaited.
- (slice 10) KillChild(Key, GraceMs = 2000) runs ProcessLauncher.KillTree; slices 16 and 17 pass their own graces (dispatch 500 ms, supervisor and job stop).
- (slice 10) ChildInterpreter resolves the program before StartGroup as Bun.spawn does; a bare name searches the env PATH when the env has PATH, else the daemon PATH; the child env stays as requested.
- (slice 10) Wire manifest: credentials-format is a registered native module; BorrowedValidators holds only proto-format/validateProtoIdentifier. Regexes are validator marks, never constant marks.
- (slice 10) A fillSitesOf wire row is valid when the returned list is not empty.
- (slice 10) ApprovalSigner.FieldCount moved to CredentialsFormat.ApprovalFieldCount; PwExtReplies.FillSites moved to CredentialsFormat.FillSitesOf; slice 6 validators stay in PwExtCredentialFormat.
- (slice 10) Credentials fixtures: scripts/daemon-credentials-fixtures.ts is the credentials area of scripts/daemon-fixtures.ts; socket kinds session, extension, localPage, none, grant:<prefix>; placeholders @@time@@ @@url@@ @@path@@ @@mac@@ @@token@@; it also emits interop-seed.json.
- (slice 10) pw-ext-credential-store and pw-ext-credential-read are native /ws handlers (SocketsReducer checks, PwExtStoreRequested or PwExtReadRequested, PwExtWait, PwExtReplies); the spec files stay pending-slice 13.
- (slice 10) The setsid hop carries host DOTNET_ROOT* variables when a child gets a replaced env; SetsidWord unsets them (DG_SETSID_UNSET) before exec.
- (slice 10) Slice 9 leftovers still open: ExecutableCheck.Lookup naming in the plan text (spec says ExecutableLookup.Which) and a real-binary SIGTERM test with a parked recv.
- (slice 10) Write tool turns \uXXXX escapes into literal characters; write (char)0xXXXX constants instead.
- (slice 10, residual) [LOW] pkg/dg-daemon: bun test of the whole directory hung over 10 min; native, crypto, store and parity-list specs ran file by file; other dirs not run alone.
- (slice 10, residual) [LOW] scripts/ram-budget.ts: report-only 'daemon with 15 jobs' failed with 'this dg daemon is older than the CLI'; several other report-only rows read OVER; not investigated, not gated.
- (slice 10, residual) [LOW] pkg/dg-daemon/__tests__/agent-start-parity.spec.ts runs 0 tests.
- (slice 10, residual) [LOW] hooks list one-shot peak 55.9 MB over its report-only budget 32 MB.
- (slice 11) Wire API: PwExtFormat.ValidateRequest, ValidateCliRequest, ValidateCliCancel take ReadOnlySpan<byte> and return WireResult<Range>. PwExtVerbs.Load() is a Lazy over the embedded pw-ext-verbs.json. ModuleOf routes navigation, pointer, input, page, storage.
- (slice 11) RelayWire has the pw-ext arm. Slice 12 adds inbox and proto arms and must keep ProtoAndInboxRows of RelayFrameRowTests and the feature-based relay-seam rules of the fixture generator in step.
- (slice 11) WhatwgUrl accepts http and https only; hand IDNA subset. Known divergences from Bun fail closed (compat-mapped letters, Hebrew/Arabic mark sequences, ZWJ/ZWNJ, U+0130, U+017F, math alphanumerics, CJK compatibility); 8 Devanagari hostname differences. Never use it alone as a security allowlist. letters.json and ranges.json depend on Bun 1.4.2 Unicode data.
- (slice 11) K7: request stays bytes; if slice 13 AllocationProbe finds a request-sized second buffer, parse only the checked range with JsJson. Use PwExtStringify, not JsJson.ByteCount, on raw PwExtField paths.
- (slice 11) Every pw-ext request row with args declares secrets. Required-edge lists (PwExtFixtures.RequiredEdges, Bun REQUIRED_EDGES, WhatwgUrlTests.RequiredEdges) must match.
- (slice 11) pw-ext-browser-request and cancel pass ChatFrame.Validate then fail at AuthorizeFrame with no token; pw-ext-browser-result stays Unported until slice 13.
- (slice 11, residual) [LOW] pkg/dg-daemon/__tests__/native/ws-fixtures.spec.ts: one flaky failure under parallel load, cause not found
- (slice 11, residual) [LOW] C# files not run through CSharpier
- (slice 12) [2026-12-13] Slice 12 divergence (owner accepted): ProtoFormat.MarkedUrlForTimeout normalizes only http(s) through WhatwgUrl; for any other parseable scheme (ftp://EXAMPLE.com:21/a#h) it cuts at the first '#' with no host or port normalization. Unreachable, since ValidateMarkedUrl accepts http(s) only and runs first. plan.md Agent Notes entry still to be written by the caller (spec is read-only here).
- (slice 12) [2026-12-13] Proto and inbox validators are written once over PwExtField and RequestFields; RelayWire uses the tree path, ValidateFrame and the browser-data validators use the span path through WireBody.Check and WireBody.Frame.
- (slice 12) [2026-12-13] RelayFeature.DefaultTimeoutMs is int?: Proto null (slice 13 picks ProtoFormat.DefaultScrapeTimeoutMs or DefaultPlantTimeoutMs by phase), Inbox 30000, PwExt from PwExtFormat.
- (slice 12) [2026-12-13] ProtoFormat.ValidateFrame and InboxFormat.ValidateFrame return RelayFrameCheck(RequestId, Ok, Range); Range is the data member for results and the request member for inbox-browser-request, else the trimmed frame.
- (slice 12) [2026-12-13] ValidateBrowserResponse validates with Utf8JsonReader and measures the 786,432 limit with PwExtStringify.ByteCount, never the received length.
- (slice 12) [2026-12-13] Fixture marks: markedUrlForTimeout, validateProtoIdentifier, PROTO_MAX_VARIATIONS, PROTO_MAX_MARKUP_CHARS are not-ported with a reason; MinimumDistinctErrors ratcheted to measured Bun counts.
- (slice 13) RelayState.NextKey starts at long.MinValue, disjoint from exec keys (-ticket) and Sockets keys (0 up); RelayCompletionKeyTests pins it.
- (slice 13) FrameTouch records RelayBefore/RelayAfter; touch SaveSession failure rolls relay state back. Later slices changing non-relay state after BeginTouch need the same rollback.
- (slice 13) PwExtFormat.ToolsError is the one tools validator for the tree and span paths.
- (slice 13) SendFrameInterpreter posts SendFailed(key) before SendCompleted(key) on exception, missing lane or closed queue.
- (slice 13) SessionRig.Patch and RelayRig.MarkSessionClosed mirror Bun specs that set record.state.
- (slice 13) Relay timeouts are double end to end; only the StartTimer due time clamps to 1ms.
- (slice 13) DeleteStagedAsset(SessionId, AssetId) has a no-op interpreter; slice 14 replaces it.
- (slice 13) Transcript steps support repeat with @@n@@; relay-cap-session-ids is reducerOnly.
- (slice 13, residual) [LOW] Parity script flaked once (33/34) and two Bun specs flaked under 4-way parallel; pass alone. Failing spec name not captured.
- (slice 13, residual) [LOW] Not run: RSS gate, whole bun test pkg/dg-daemon (hangs on this machine).
- (slice 13, residual) [LOW] Fixes after Codex round 3 have no Codex pass; verify stage checked them.
- (slice 14) AssetInterpreter (Assets/) handles StoreAsset, ServeAsset, DeleteAsset, DeleteStagedAsset, PruneSessionAssets, SweepStagedAssets and the assetDirectory config effects; config is read from config.json at each call.
- (slice 14) InterpreterContext.OwnsAssetRoot is set from PidFile.Read before PidFile.Write, as in Bun; false skips the start sweep with the Bun warn text.
- (slice 14) SocketHost no longer answers 413 itself; over-cap bodies reach the route as BodyRead.Over. Chunked request bodies are accepted through Host/ChunkedBody.cs (decoded-byte cap; malformed gives 400 'malformed chunked body').
- (slice 14) IRequestBody.ReadAsync(cap, headroom, ct): headroom above 0 gives one array of headroom + length; only the asset upload uses it.
- (slice 14) JsUri (Http/) has strict decodeURIComponent and the RFC 5987 encoder; reuse for percent-coded routes.
- (slice 14) The Assets reducer skips SessionClosed with DaemonShutdown, as Bun does.
- (slice 14) Frames from two different sockets have no order guarantee in native; replay transcripts that send on socket E then C without a wait are racy under load (relay-pw-ext-stop, relay-pw-ext-revoked flake 3 in 18 runs).
- (slice 14) local-pages parity is pending-slice 17 (/overwatch cases only).
- (slice 14) Transcripts that need a frame on socket E handled before a frame on socket C must put a round trip on E in between (for example a wrong-token pw-ext-stop and its error reply). Native reads each socket on its own task.
- (slice 14, residual) [LOW] Live fixture recording (bun scripts/daemon-fixtures.ts) sometimes fails once with a daemon that never becomes healthy on this machine; a rerun passes.
- (slice 15) Dg.Core.Daemon API: JobIntervals.TryParseEvery/TryDuration (double ms, JS trim incl. U+FEFF), JobNames, JobPaths (DgPlatform overloads), EnvNames.IsInjectionEnvName (second copy of Wire CredentialsFormat.IsInjectionEnvName; merge later), ErrorText.Describe, JsRecords.
- (slice 15) Dg.Daemon.Jobs API: JobConfig.ParseJobEntry(name, JsValue, now, zone) returns ParsedJob union; EnvKey.Matches is the ENV_KEY check slice 16 reuses; Cron.CronSchedule.NextCronRun(expr, from, TimeZoneInfo); RegularFileRead refuses FIFO with a non-regular-file text; PreservingFile ports writeFilePreserving.
- (slice 15) ConfigStore.WriteJobEntry takes no InstallLock and does not call assertNotBlocked: callers (slice 20 verbs) hold withConfigLock; InstallLock is not reentrant.
- (slice 15) Not ported: withManifestPin and pinGitRecord of plugin-manifest.ts (slice 21 needs them); moving pin to the end needs a SourceRecord.KeyOrder rewrite.
- (slice 15) Cron: croner 11.0.1 takes 7-field expressions (year); DST overlap skips the second 01:30; a lowercase z one-time suffix follows the zone-less path; legacy JSC Date.parse one-time forms are rejected with 'Invalid ISO8601 passed to timezone parser.' (accepted divergence, pinned by inline C# tests).
- (slice 15) JobConfig sorts integer-like keys first in the unknown-key message (Object.keys order). parseEvery returns double (20-digit counts stay doubles).
- (slice 15) PathFlavor Windows follows path.win32 UNC root (\\server\share\ with trailing separator).
- (slice 15) scripts/daemon-fixtures.ts write runs can rewrite relay/ends.json (timing text); revert it when regenerating another area.
- (slice 15) Main loop after round 3: Codex found that croner accepts day 29-31 in any month and rolls it into the next month, and refuses hour 24 with any nonzero fraction digit. CronOnce now does the same; 13 croner-recorded fixture rows added. Codex review of the fix: NO FINDINGS.
- (slice 15) Open for the PR: the native RAM budgets (version, completion, hooks, listener) are exceeded by the slice 14 binary too on this machine; CI linux-x64 runs them with --gate.
- (slice 16) Child keys: job:run:<label>:<runId> and job:service:<label>:<runId>; JobInterpreter is registered before ChildInterpreter; CredentialsReducer limits ChildOutput and ChildExited to the credentials-exec: prefix.
- (slice 16) Jobs table comes from DaemonConfigPath through MessageFacts.JobsConfig; MessageFacts.JobsConfigUnreadable plus FactSources.JobsConfigStrict give the strict read (slice 20 verbs reuse ConfigStore.ReadStrict).
- (slice 16) Shutdown: StopJobs sends KillChild 500 ms per run, StopServices sends KillChild with stopTimeoutMs; each stage ends at the last exit or its grace TimerFired.
- (slice 16) JobRunFinished reason order: start failure, stopped by owner, timed out, read error, output cap, exit status. TimedOut is inferred by the interpreter from KillChild.
- (slice 16) Accepted platform divergence: job exit above 128 recorded as exit 1; service exit 129/130/137/143 reads as killed by the matching signal. No own waitpid layer.
- (slice 16) Owner-approved divergence: ServicesReducer raises ActivityNoted when RunningCount goes above 0 to 0 outside shutdown; the idle timer re-arms only if IdleInputs.Of(state, facts).IsIdle. A service in backoff counts as running.
- (slice 16) Grant token file lifecycle follows Bun: only grant, ensure-grant and rotate-grant write it (GrantTokenFile.Write); launcher only reads the path.
- (slice 16) Socket connect handshake order is PinOrigin then SendFrame(session-list).
- (slice 16) daemon-store-fixtures.ts mocks node:crypto; an emitter needing a real ChatStore must run in a child bun (daemon-jobs-fixtures.ts --feed-rows).
- (slice 16) CredentialsCliRig(path:) and RequestWhenReadyAsync serve routes whose answer comes from a Task.Run fetch.
- (slice 16) Per-request route state lives on Http PendingRequest (CredentialPrefix), released with the pending entry.
- (slice 16) ServiceStartFailed.AfterPreflight marks launch-time failures that go to supervisor backoff; only preflight refusals are final.
- (slice 16) scripts/ram-budget.ts: native dg needs --layout <dir with dg-core> for CLI-verb cases. Compare idle RSS for the 15 jobs case; its peak varies about 5 MB run to run.
- (slice 16) Serve installs a SIGUSR2 heap probe only when DG_HEAP_PROBE_OUT is set (Serve/HeapProbe.cs); objects is always 0.
- (slice 17) [2026-12-14] native daemon: dispatch child keys use the prefix dispatch-; CredentialsReducer handles only credentials-exec: child failures.
- (slice 17) [2026-12-14] Slice 17 owner-approved divergence: dispatch refuses a retained closed session with `session is no longer active`; cli-overwatch-set with `overwatch publisher session is not active`. Bun accepts both. Tests pin the refusal; CliRig.CloseSession is the seam.
- (slice 17) Parity pin: a timeout after the output cap overwrites the cap result with the timeout text and Truncated=false (Bun exec.ts:136-139).
- (slice 17) Dispatch children post ChildWaited after exit and before pipe drain; the exit is posted after drain or 500 ms (StartChild.DrainGraceMs). ChildOutput.RawLength holds the raw byte count; the cap uses it.
- (slice 17) ChildInterpreter checks a missing executable or #! interpreter before start and posts ChildStartFailed(ENOENT); other exec failures in the setsid hop show as exit 126.
- (slice 17) Dispatch fixture children are printenv and a dg-argv-probe script found through a pinned PATH (env is forbidden); case field `child` selects one. Dispatch tests that need a child on every OS use DispatchChildMode (--dg-dispatch-child) through DispatchRig.SelfEntry.
- (slice 17) The commands table has no exit-code column; the plan clause `the exit code is stored` is dropped and plan.md lines 1011 and 1033 still carry it.
- (slice 17) Bun-written store scenarios for overwatch and dispatch rows live in pkg/common/fixtures/daemon/overwatch/store and dispatch/store, recorded by scripts/daemon-dispatch-fixtures.ts.
- (slice 18) Commander 15 facts measured with Bun: 'help job logs' prints the help of 'job' on stdout exit 0; 'help bogus' prints the root help to stderr exit 1; 'job help logs' prints the help of 'logs' on stdout exit 0; 'daemon --version x' and '-V' are unknown-option errors; '__prestart x' is unknown command with '(Did you mean restart?)'; a usage error is 'error: ...', a blank line, then the help, all on stderr.
- (slice 18) Never probe a daemon verb with real actions on this machine: run buildProgram with every leaf action replaced, because stop, start and restart reach the live daemon.
- (slice 18) Commands API: Dg.Daemon.Commands holds IVerbHandler.RunAsync(CliResult.Matched, ct) and DaemonProgram(Func<CommandNode> tree, handlers keyed by the space-joined path, env, TerminalWidths? widths, output, error, buildVersion?). A null widths reads the terminal at the first help. Dg.Daemon.Commands.Cli holds DaemonCommandTree.Load, CommandNode with Find, FindCommand and FindOption, CliParser.Parse, HelpFormatter.Format, Suggestions.Similar and TerminalWidths.Read. Dg.Daemon.Gate.VerbGate.IsNative(path, env) holds the stamp skip set and the legacy exemption. Slices 19 to 21 add handlers to the dictionary in DaemonCommands.Create. Production registers only serve now. DaemonCommands.Create(env, output, error, runner).
- (slice 18) The native parser supports only what the tree uses: options with a required value, boolean options, repeatable options, string defaults and argument choices. daemon-help-fixtures.ts fails when a Bun option has an optional value, is variadic, negatable or mandatory, or has choices, env, a preset or a custom parser, or a command has a summary or custom usage. A later slice that adds one must first extend CliParser and HelpFormatter.
- (slice 18) Fixtures: 356 help cases in pkg/common/fixtures/daemon/help/{root,job,autostart,origin,sessions}.json (215 at the default width) and 12 parse goldens in parse.json. The generator checks the tree first and returns 1 early on a stale tree or a completion-tree name mismatch. A full --check takes about 12 s. The generator sets DG_BUILD_VERSION=9.9.9-fixture; the replay test must set it too.
- (slice 18) A scripts/daemon-fixtures.ts registry entry can be {name, run(root, check)} for an area that writes outside the fixture root; the help area writes pkg/common/data/daemon-command-tree.json.
- (slice 18) daemon --version prints the buildVersion that CompositionRoot passes (VersionCommand.Current()). Bun commander treats `-- status` as the status verb; native matches and CliParserTests pins it.
- (slice 18) DaemonCli.RunAsync(Func<ValueTask<int>>, OutputWriter) runs each verb handler so the dg daemon: catch exists once. Help width on Linux comes from ioctl(TIOCGWINSZ) on fd 1 and 2; on Windows and macOS from Console.WindowWidth when not redirected.
- (slice 18, residual) LOW: pkg/dg-daemon/__tests__/native/ws-fixtures.spec.ts failed once alone during the slice 18 verify run and passed 3 later runs alone; root cause not found.
- (slice 19) Handlers: LifecycleHost (seams Control, Runner, Identify, Time, StartDetached, Timeouts) and LifecycleVerbs.Create(Func<LifecycleHost>, OutputWriter); DaemonCommands builds the host lazily. Slices 20 and 21 add job handlers to the same dictionary.
- (slice 19) Loopback owner-token calls use LoopbackHttp.Shared.SendAsync(port, method, path, host, headers, timeout, ct); status and sessions clear use no timeout, /jobs uses 3000 ms.
- (slice 19) scripts/daemon-commands-fixtures.ts exports createFixtureHome, seedFixtureHome, REQUIRED_COMMAND_CASES; tokens $PORT $PIDFILE $DG_HOME $DATA $DAEMON_DIR $SELF $HOME.
- (slice 19) Bun assertNotBlocked reads only the ensureLayout cache: in a blocked home status, autostart status and autostart remove exit 0; only start, restart, autostart install exit 78.
- (slice 19) Owner-approved divergences from Bun: native Windows process identity reader (OpenProcess, GetProcessTimes, NtQueryInformationProcess); WaitForFreshAsync requires a new instanceId. Plan line 1104 stays.
- (slice 19) daemon-harness runDaemonCommand stamps an unstamped home when DG_DAEMON_TEST_BIN is set.
- (slice 19) HttpRoutes /status now reports versions.extension from the last pinned extension peer.
- (slice 19) Main-loop Codex review of round 3 fixes: LoopbackHttp caps the receive buffer at the 1 MiB unsized bound and compares Content-Length alone with the 64 MiB ceiling; tests pin the exact unsized length and accept a body of exactly 64 MiB.
- (slice 19, residual) [LOW] daemon status peak RSS not measured: native-ram-budget.ts has no daemon status case.
- (slice 19, residual) [LOW] Windows and macOS legs (SystemProcessControl, Windows identity reader, macOS ps reader, unit file modes) are CI-pending.
- (slice 19, residual) [LOW] The unsized 1 MiB read cap test passed also without the cap fix on this machine (the overshoot depends on socket read sizes); the exact-ceiling test fails without its fix.
- (slice 20) Job verbs: JobVerbs.Register(handlers, Func<JobHost>) in DaemonCommands. Each handler runs a pre-output native check, then prints the dg home line to stderr, then acts.
- (slice 20) NotNative before any output for: job add with a positional source, job enable of an entry with credentials, job update of a git record or a path record with a declarationHash, and add, list, status, start or remove when SQLite cannot load. Slice 21 replaces these branches.
- (slice 20) StoreInterpreter.JobByLabel, UnmovedJobs and DeleteJob read scheduled_jobs for the CLI. Dg.Core.Files.LogTail.Read and FollowAsync port log-tail.ts.
- (slice 20) In parity tests, twin Bun and native homes that can start a daemon need separate DG_PORT values.
- (slice 20) runCli and runCliWithoutDgHome route through cliInvocation in daemon-harness.ts: with DG_DAEMON_TEST_BIN set they run <bin> daemon <args> with DG_DAEMON_NATIVE=1 and a stamped home.
- (slice 20) job-* fixture rows are recorded by spawning the Bun entry in a seeded temp home (recordJob in scripts/daemon-commands-fixtures.ts).
- (slice 20) FileIdentity.Of(SafeFileHandle) gives identity of an open file; use it instead of Of(path) when a rotation can occur between open and stat.
- (slice 20) ExecutableLookup.Which tests effective execute access with libc access(X_OK), as Bun.which does.
- (slice 20) Main-loop Codex review of round 3 fixes (access(X_OK) lookup, stored credential merge): no findings. Main loop added job- to PREFIXES in daemon-commands-fixtures.spec.ts.
- (slice 20, residual) [LOW] An earlier parity run in the workflow failed 43 of 74 (ws-native-replay connect-invalid-session) while dotnet tests ran in parallel; the workflow rerun and the main-loop verify passed 74 of 74. Cause not found.
- (slice 20, residual) [LOW] session-ttl.spec.ts failed one case once under parallel parity load in the workflow; passed alone 3 of 3 and in the main-loop verify.
- (slice 20, residual) [LOW] dg job list peak RSS and native daemon idle and 15-jobs RAM cases not measured.
- (slice 21) [slice 21] Source verbs live in Dg.Daemon/Commands/Job (AddSource, AddLocal, UpdateSource, Setup, SourceKit, SourceRollback, SourceInterrupt, Prompter) and Dg.Daemon/Jobs/Sources (SourceUrls, SourceGit, SourceRequest, SourceBuilds, SystemSourceProcesses); JobCredentialClient is in Dg.Daemon/Credentials.
- (slice 21) [slice 21] JobHost has optional seams: Prompter, Processes, Signals, Children, Stdin, OnPhase, Exit, Cwd. SourcePhase.CommitWritten fires after the config and sources writes and before the state folders.
- (slice 21) [slice 21] Setup gate is stdin and stderr terminals (JobHost.IsTerminal); add and update use Prompter.IsTerminal (stdin and stdout). SetupTests pins both.
- (slice 21) [slice 21] SourceGit.StartOf prefixes every source git run with SourceGit.Safe then SourceGit.Hardened; callers must not add those flags again.
- (slice 21) [slice 21] Children start with ProcessLauncher.StartGroup only when stdin is not a terminal; on a terminal they stay in the caller group so git and ssh keep /dev/tty. KillTree signals the negative pid, so signal a caller-group child by its own pid (CallerHandle.Kill: SIGTERM, KillGrace, SIGKILL).
- (slice 21) [slice 21] UndoList.Write holds the last write, Disarm and the finished flag under one lock; UndoList.Run closes the list under the same lock.
- (slice 21) [slice 21] ILoopbackHttp.SendAsync has a body overload; JobCredentialClient writes the body with JsJsonWriter and clears the buffer after send. LoopbackHttp sends through the internal static SendAllAsync seam.
- (slice 21) [slice 21] PrivateFile.CreateNewDirectory gives an exclusive owner-only mkdir (DirectoryExistsException on EEXIST); EnsureDirectory accepts an existing folder.
- (slice 21) [slice 21] LifecycleRig.DriveAsync advances ManualTimeProvider only while a timer is armed (HasArmedTimer); records that hold git output (GitResult) print only Code.
- (slice 21) [slice 21] Fixture rows job-source-* are recorded by recordSource in scripts/daemon-commands-fixtures.ts with tokens $REPO_, $SHA_, $SHA12_, $TREE_ and fixed GIT_* identity; spawned job specs use job-cli-sandbox.ts.
- (slice 21) [slice 21] credentials-client.ts (grant-token service client) is not ported: no source verb calls it.
- (slice 21) Owner-approved divergences: git and build children start in a new process group only when stdin is not a terminal (Bun always uses the caller group); terminal-only cases of the five migrated specs stay in a small bun-runtime spec with C# unit tests. Slice decision kept and listed for the PR: GitLine hides a password in any URL of the git stderr line (Bun hides it only in the given URL).
- (slice 21) Main-loop Codex review of the late fixes (commit disarm, exclusive clone folder, GitResult ToString, LifecycleRig timer): no production findings, one P3 test gap.
- (slice 21) Plan corrections: credentials-client.ts createCredentialClient has one caller, the plugin http transport, outside the daemon port; the minimum git version is enforced by assertGitVersion inside the CI daemon-fixtures --check step.
- (slice 21, residual) [LOW] AddSourceTests ownership test (line 668) starts the second add after the clone folder exists, so the preflight check rejects it; it does not reach the mkdir race (main-loop Codex P3). PrivateFileTests pin CreateNewDirectory itself.
- (slice 21, residual) [LOW] A bare kill -TERM of the CLI pid leaves grandchildren of a terminal-attached child (accepted cost of the owner choice: new process group only when stdin is not a terminal).
- (slice 21, residual) [LOW] RestoreFile writes mode 0600 where Bun keeps the old mode.
- (slice 21, residual) [LOW] /tmp leaks: dg-ai test runs left about 145,000 temp folders (job-tools-*, job-repo-*, hook-*, sched-cwd-*, dg-test-home-*) that filled the 16 GB /tmp tmpfs; the owner allowed a cleanup. Test cleanup is not fixed.
- (slice 22) Slice 22: DaemonGate.IsNative(env) = DG_FRONT != 0 && NativeGate.IsEnabled(env, DG_DAEMON_NATIVE, DaemonNative); IsForced = DG_DAEMON_NATIVE == 1. Breaker lives in Dg.Daemon/Gate (Breaker.Evaluate pure, BreakerStore with native-starts.lock in DaemonDir); nothing may create DaemonDir before the one-shot.
- (slice 22) Slice 22: ensureDaemonRunning seam launcherRoot; default derives root from process.execPath only when isCompiled().
- (slice 22) Slice 22 breaker order: with native-starts.json present BeginAsync runs before PrestartGate and ForgetAsync rolls back on one-shot failure or deferral; with no file Begin runs after the one-shot. The third start in 600 s sets Open and still runs. A forced start whose one-shot fails leaves an empty list with Open=false.
- (slice 22) Slice 23: native.yml RAM step still passes --env DG_DAEMON_NATIVE=1; the 15-jobs RAM case fails on this machine for pub17 and pub22 alike (dg job start reports no live daemon).
- (slice 22) Plan corrections: no config-key completion golden exists in Dg.Completion; breaker start order depends on whether native-starts.json exists (see plan line). Main loop checked BreakerServeTests: a forced start whose one-shot fails leaves no start time and a closed latch.
- (slice 22, residual) [LOW] native/tests/Dg.Daemon.Tests: one unidentified test failed on one of six full runs (not reproduced in five reruns); needs a root-cause look
- (slice 22, residual) [LOW] compiled-layout Bun `dg agent start` check and native daemon RAM cases not run on this machine; CI-pending (slices 22/23)
- (slice 22, residual) [LOW] breaker and front-door tests on Windows and macOS are CI-pending
- (slice 23) The native-daemon job gates daemon idle and daemon with 15 jobs (--gate, --idle 120, --runs 3, --env DG_DAEMON_NATIVE=1) and uploads native-daemon-ram-linux-x64.json as artifact native-budget-measurements-daemon-linux-x64; budgets.yml and budget-lower.yml pick it up by pattern.
- (slice 23) A ram-budget ready check must poll /healthz, because `dg daemon status` exits 0 when no daemon runs.
- (slice 23) scripts/native-daemon-smoke.ts imports only node: modules; the smoke-bundle job has a sparse checkout and no bun install.
- (slice 23) ensureDaemonRunning starts the native front door only when dg-core sits under <root>/bin/<version>/; a pair layout or fresh Windows home starts dg-core daemon serve (Bun) until the sibling fix lands.
- (slice 23) Main loop: a subagent added the dry_run input and the pair-layout start (siblingDir seam, siblingProgramPath in program.ts) with tests; the main loop added the dry-run concurrency group and the auto-to-patch bump after Codex review round 1.
- (slice 23, residual) [MED] ADR 0070 Consequences keeps a placeholder for measured RSS and size; fill from the CI run of the final tree.
- (slice 23, residual) [MED] native/budgets: the last-commit budget raise and the PR Budget-Increase lines need CI-measured values (local dg raw 14,875,088 B vs budget 9,720,000).
- (slice 23, residual) [LOW] A dry run fails in detect when the branch base version has no release tag (release-version.ts throws); every release tags its bump, so a branch on master has one. Main-loop Codex round 2, not changed.
- (slice 23, residual) [LOW] The pair-layout start and the dry run have no real end-to-end run yet; the dry-run dispatch is the first proof.
- (slice 23, residual) [LOW] Parity once passed 56 of 84 while other test runs shared the machine; a clean rerun passed 84 of 84.

## Issues Remediation

| id | slice | from | severity | status | description |
|----|-------|------|----------|--------|-------------|
| 1 | 5 | deferral | high | resolved | SPEC: Where does the native start lock live? The ratified <daemonDir>/native-prestart.lock is created before the one-shot, and with any file in the target daemon dir the Bun layout sets aside a used legacy daemon folder (.moved-over-set-aside) and keeps an unused one, so a legacy home does not move and the slice 5 acceptance criterion fails. Options: (a) move it to <stateDir>/native-prestart.lock (measured: no layout outcome changes with DG_HOME set or unset; edits the slice 5 checkbox, Code Structure Gate files and the slice 23 runbook line); (b) keep <daemonDir> and make Bun layout folderUnused/daemonFolderUnused ignore native-prestart.lock (changes Bun behavior outside the slice globs); (c) keep as is (not viable). Recommendation: (a). |
| 2 | 5 | deferral | high | resolved | SPEC: What does native serve do when daemon.db is still below schema 16 after a one-shot that exited 0? Options: (a) exit 1 with a dg daemon: line that names the version (matches the stamp-mismatch rule; a broken one-shot is not hidden); (b) return NotNative so the Bun daemon runs. Recommendation: (a). |
## Code Structure

Slice ids: 1 spike-measure, 2 substrate, 3 runtime-serve, 4 store-crypto, 5 prestart-one-shot, 6 wire-chat, 7 sessions-http, 8 ws-chat, 9 cli-socket, 10 credentials, 11 wire-pw-ext, 12 wire-proto-inbox, 13 relay, 14 assets, 15 jobs-config, 16 jobs-runtime, 17 dispatch-overwatch, 18 commands-help, 19 commands-lifecycle, 20 commands-jobs, 21 commands-job-sources, 22 gate-flip, 23 budgets-release-docs.

Owner decisions that these entries carry: R1 (30 MB daemon budget, no split), R2 (message records and a pure reducer), R3 (new helpers in Dg.Core, no Dg.Phone or Dg.Hooks edit), R4 (byte-exact for persisted and authenticated bytes only), R5 (native commander help and usage text), R6 (stamp plus four checks after the owner answer to O1, breaker close rule).

### Project home
- **Decision:** One library `Dg.Daemon` and one test project `Dg.Daemon.Tests`; area folders State, Runtime, Host, Serve, Http, Sockets, Wire, Store, Crypto, Sessions, Relay, Credentials, Assets, Jobs, Services, Dispatch, Overwatch, Pages, Commands, Autostart, Gate, Log, Errors; registered through the static `DaemonCommands.Create(...)` in `CompositionRoot.Commands()`.
- **Home:** `native/src/Dg.Daemon/**`, `native/tests/Dg.Daemon.Tests/**`, `native/src/Dg.Cli/CompositionRoot.cs`
- **Rationale:** Spec 027 gives one project to each command group, and a group references only Dg.Core; one dg binary gives no link gain from a split.
- **Alternatives:** Dg.Daemon.Server plus Dg.Daemon.Client — the verbs and the server share the job config parsers, the wire types and the paths; one project for each area — a csproj and slnx edit in each slice; `AddX()` on IServiceCollection — removed from the front door by #301.
- **Applies to:** slices 1 to 23

### Shared code in Dg.Core
- **Decision:** New shared code goes to Dg.Core: `Daemon/` (DaemonHandle, pid file, owner token, daemon id, liveness), `Files/` (PrivateFile, InstallLock from slice 5, log tail), `Json/` (the JsJson writer, JsJson.Parse and the JsValue tree), `Redact/` (redact port, SecretRegistry, stream scrubber), `Process/` (ProcessLauncher, ExecutableCheck), `Url/` (WhatwgUrl), `Credentials/Secret`, `Abstractions/ICoreRunner`; every new type that Dg.Daemon calls is public; no source file of Dg.Phone or Dg.Hooks changes in this bundle.
- **Home:** `native/src/Dg.Core/{Daemon,Files,Json,Redact,Process,Url,Credentials,Abstractions}/**`
- **Rationale:** Dg.Daemon cannot reference Dg.Phone or Dg.Routing; the branches for #305 and perf/native-listener-rss edit Dg.Phone, so a move now makes conflicts. A follow-up PR removes the Dg.Phone and Dg.Hooks copies after those branches merge.
- **Alternatives:** Move the Dg.Phone and Dg.Hooks files into Dg.Core now — conflicts with two open branches and a change on the hook hot path; copy into Dg.Daemon — a third copy of each helper.
- **Applies to:** slices 1, 2, 5, 9, 10, 11, 15, 16, 19, 20, 22

### State, messages and reducer
- **Decision:** `DaemonState` is one immutable sealed root record made of one state record for each area; each change is an `IDaemonMessage` (one sealed record for each event or command) applied by the pure static `RootReducer.Reduce(state, message)`, which returns the new state and an ordered list of `IDaemonEffect` records and dispatches to the area reducers by a switch on the message type; a fan-out message goes to each area reducer in one fixed order, and a reducer gives a derived message to the other areas with a `Raise(message)` effect.
- **Home:** `native/src/Dg.Daemon/State/**` (root record, marker types, root reducer); each area folder holds its state record, message records, effect records, one pure static reducer and one effect interpreter
- **Rationale:** Owner decision R2. A reducer reads no clock, no random source, no environment, no file, no socket and no database: the runtime fills a MessageFacts value for each message from one static table keyed by message type (rules K2 and K3 below). Messages, effects and state hold data only, with no delegate, so a test can compare them. State rule: the state holds only what the Bun daemon keeps in process memory (session registry, connections, pending waits, relay requests, page and intake codes, limiters, running children, timer keys); each thing that Bun reads from daemon.db, credentials.db or config.json at the time of use stays behind a store or file effect, or comes into the message as a fact (rule K2), and is never cached in the state. Start rule: serve builds the first DaemonState before the first message, in the Bun order (stores open, session registry loaded, bind, pid file); a `Started` message then lets each area emit its first effects.
- **Scope (rule K1):** The message, reducer and effect model binds the `daemon serve` process after its runtime starts. It does not bind the pre-runtime start sequence (gate, breaker, prestart check, one-shot, first state), the CLI verbs with their parser and help formatter, the Dg.Core helpers, the Wire validators and job parsers, or the resource classes that interpreters own (SecretRegistry, logger, stores, sockets, key bytes, ProcessLauncher, scrubber buffers). Those are pure functions over sealed records, plain async code over seams, or sealed resource classes; the record, idiom and spec 027 rules still apply to them.
- **Alternatives:** A single-thread executor on which ordinary async handlers resume — less code, but state changes are not explicit data (refused by the owner); locks for each component — the order differs from Bun.
- **Applies to:** slices 3, 4, 5, 7, 8, 9, 10, 13, 14, 16, 17, 22

### Effects, runtime and order
- **Decision:** `DaemonRuntime` takes one message at a time from one channel, calls the reducer, replaces the state and runs the effects in emission order; a synchronous effect (a store call, a synchronous file write) puts its result message into a turn queue that the runtime reduces to empty before it takes the next channel message; an asynchronous effect (socket send, HTTP response, timer, child process) posts its result to the channel as a new message; the turn is depth-first: the effects of a result message or of a raised message run before the rest of the parent effect list, as a synchronous Bun call or event emit does.
- **Home:** `native/src/Dg.Daemon/Runtime/**`; in `native/tests/Dg.Daemon.Tests/Rig/**`: `ReducerHarness` (messages in, state and effects out, no host and no sockets; it runs the turn queue and answers each synchronous effect from a table of interpreters: a recording fake by default, the real store interpreter on a temp database for transcript replays) and a structural comparer for states and effect lists
- **Rationale:** This keeps the order that the Bun specs observe. One turn equals one Bun run-to-completion step, so a store read and the decision made from it stay atomic. SendFrame effects for one socket leave through one first-in first-out queue. A collection that Bun iterates in insertion order (connections, sessions) keeps insertion order in the state. An effect that fails returns a failure message; a reducer exception is logged with the message type and leaves the state as it was.
- **Alternatives:** Store results as ordinary channel messages — other messages can run between a read and its use, which Bun never allows; a store view passed into the reducer — the reducer is not pure then; effects as delegates — a test cannot compare them.
- **Applies to:** slices 3, 4, 7, 8, 9, 10, 13, 14, 16, 17

### Waits and timers
- **Decision:** A long wait is a state record plus timer messages: `StartTimer(key, due)` and `CancelTimer(key)` effects, `TimerFired(key)` messages over TimeProvider; each Bun `setTimeout` or interval becomes a timer with the same delay (25 ms manifest broadcast, 100 ms agent-gone, the 5,000 ms recv backstop, job ticks, backoff, stop grace, idle TTL, session reap, row prune).
- **Home:** `native/src/Dg.Daemon/Runtime/**` (timer service); the pending-wait records live in the area state (Sockets, Relay, Jobs, Services, Dispatch, Sessions)
- **Rationale:** Owner decision R2: long polls and relay waits are explicit state. A fake TimeProvider makes each wait testable without sleep.
- **Alternatives:** Task.Delay continuations inside handlers — hidden state outside the reducer.
- **Applies to:** slices 3, 7, 8, 9, 13, 16, 17

### HTTP and WebSocket seam
- **Decision:** `IHttpHost`, the `DaemonRequest` and `DaemonResponse` records and `IDaemonSocket` are the only host types that other areas see; the host turns each request, frame and close into a message, and `Respond`, `SendFrame` and `CloseSocket` are effects; the request message carries the head only; the route reducer runs the head guards and then emits `ReadBody(requestId, cap)`, so a refused request never has its body read and the Bun order of answers holds (rule K5 below).
- **Home:** `native/src/Dg.Daemon/Host/**`; in-memory host in `native/tests/Dg.Daemon.Tests/Rig/**`
- **Rationale:** The slice 1 result for D5 (HttpListenerHost or SocketHost) changes no later slice.
- **Alternatives:** Code on HttpListenerContext — fixes the D5 answer and blocks in-memory tests; Kestrel — refused by ADR 0058.
- **Applies to:** slices 1, 3, 7, 8, 9, 10, 13, 14, 16, 17

### Process launcher
- **Decision:** `ProcessLauncher` has Capture (with a timeout), StartDetached, StartGroup and KillTree(pid, grace, probe), all over one `ProcessStart` record (program, arguments, cwd, environment, stdio modes); the child effect family (StartChild, KillChild, ChildOutput, ChildExited) is made in slice 10 and reused by slices 16 and 17; on Linux and macOS StartGroup goes through a hidden front door word that calls setsid and then execv; on Windows it uses a new process group and `taskkill /T /F /PID <pid>` as the Bun code does; child start and kill are effects, child exit is a message, and job output goes from the runtime straight to the log file.
- **Home:** `native/src/Dg.Core/Process/**`; the hidden word in `native/src/Dg.Cli/**`
- **Rationale:** The child keeps the pid that `System.Diagnostics.Process` knows, so stdio and exit codes work with no custom waitpid.
- **Alternatives:** posix_spawn through P/Invoke with file actions — its own child reaping against the runtime SIGCHLD handler; the `setsid` program — not on macOS; setpgid from the parent — fails after exec.
- **Applies to:** slices 1, 2, 4, 10, 15, 16, 17, 19, 21

### SQLite and crypto homes
- **Decision:** `DaemonDb` is a partial class with one file for each table family (Sessions, Messages, Status, AgentMessages, Manifests, Inbox, Assets, Jobs, Feed, Commands, Overwatch), plus `CredentialsDb`; key resolution and the AES-256-GCM envelope are in Crypto; each serve-path database call is a store effect record with a result message, run by the store interpreter on the runtime thread; the interpreter does the encryption, so no reducer holds a connection, a key or a nonce; Dg.Core gets no SQLite reference and there is no shared sessions reader with Dg.Phone.
- **Home:** `native/src/Dg.Daemon/Store/DaemonDb.<Family>.cs`, `native/src/Dg.Daemon/Store/CredentialsDb*.cs`, `native/src/Dg.Daemon/Crypto/**`
- **Rationale:** One file for each family lets a slice own its file. The contract with the roster branch is the v16 schema (plain `id`, `cwd`, `agent_identity`, `state`; WAL), held by a test that runs the roster SELECT.
- **Alternatives:** A SQLite open helper in Dg.Core — two callers with different open rules (phone refuses any version but 10; the daemon creates from a snapshot); a shared SessionsReader in Dg.Core — collides with the roster branch and is a local refactor later.
- **Applies to:** slices 4, 7, 8, 9, 10, 13, 14, 16, 17

### Wire types and error convention
- **Decision:** One static validator class for each TS format module; a validator returns `WireResult<T>` with the exact Bun error text and never throws; frame type is chosen by a hand switch on `type`, then validation on the JsValue tree and a hand typed read of the fields the daemon reads (rule K7 below); Dg.Daemon uses no System.Text.RegularExpressions (rule K8 below); a daemon verb fails with `DaemonCliException(message, exitCode)`, printed as `dg daemon: <redacted message>`; exit codes 1, 2, 3, 4 and 78 as in `pkg/common/src/errors.ts` (plus 129, 130 and 143 for the signal exits of the source verbs of slice 21); `ExitCodes.NotNative` only for a Bun fallback.
- **Home:** `native/src/Dg.Daemon/Wire/**`, `native/src/Dg.Daemon/Errors/**`
- **Rationale:** FrontDoor prints `dg:` and returns 1 for a DgException, which is the wrong prefix and exit code for the daemon; an exception for each bad frame costs time and StackTraceSupport is off.
- **Alternatives:** Throw as the TS validators do; reuse DgException.
- **Applies to:** slices 2, 6, 8, 9, 10, 11, 12, 13, 18, 19, 20, 21

### JSON parity level
- **Decision:** Persisted and authenticated bytes (each AAD, each encrypted JSON column, daemon.pid, the stamp, config.json writes) are byte-equal to Bun through the hand writer `JsJson`; WebSocket frames and HTTP bodies are JSON-equal (key order ignored): outbound frames are source-generated records with properties in the Bun key order, and a member that Bun forwards or stores whole stays a JsValue or a byte range, so unknown keys survive (rule K7 below).
- **Home:** `native/src/Dg.Core/Json/**`; frame records in `native/src/Dg.Daemon/Wire/**`
- **Rationale:** Owner decision R4. Each peer parses JSON; only bytes under a MAC or bytes that a golden database compares must be exact. System.Text.Json escaping and number format differ from JSON.stringify.
- **Alternatives:** Byte-exact for each frame — a hand writer for about 60 frame types with no reader that needs it.
- **Applies to:** slices 2, 4, 6, 7, 8, 9, 10, 13, 17

### CLI command, parser and help
- **Decision:** One front door command `daemon`, plus the flat words `job` and `autostart`, parses argv with a commander 15 compatible parser and help formatter that read the generated `daemon-command-tree.json`; help and usage errors are native and byte-equal to Bun and never return NotNative; a verb action returns NotNative only when the home has no current stamp (not for `serve`, `status`, `completion`, `autostart status`) when a legacy source path of a layout entry exists (every verb action but `completion`), or when its handler is not ported yet.
- **Home:** `native/src/Dg.Daemon/Commands/Cli/**` (parser, formatter, suggestions), `native/src/Dg.Daemon/Commands/**` (one handler for each verb), `pkg/common/data/daemon-command-tree.json`, `pkg/common/fixtures/daemon/help/**`, `scripts/daemon-help-fixtures.ts`
- **Rationale:** Owner decision R5. One tree from `buildProgram()` gives the help text, the usage errors and the option parse for each verb, so no verb has a hand grammar that can drift. The argv that `main.ts` handles before commander keep their Bun result: `daemon --version` alone prints the build version, bare `daemon serve` starts the daemon, and the hidden words `daemon __complete` and `daemon __prestart` return NotNative. `daemon completion <shell>` is native (owner decision R7): it prints the dg script for bash, zsh or fish from embedded data that the fixture generator writes from `completionScript(shell, "dg")`, and it needs no stamp.
- **Alternatives:** A hand grammar for each verb with a Bun fallback for help — refused by the owner; System.CommandLine — refused by spec 027 and its help text is not the commander text; static help text files — wrong at a terminal width other than 80.
- **Applies to:** slices 18, 19, 20, 21, 22

### Shared data and fixtures
- **Decision:** Data that both runtimes ship is in `pkg/common/data/` (`daemon-schema-v16.sql`, `pw-ext-verbs.json`, `daemon-command-tree.json`, `dg-completion.bash`, `dg-completion.zsh`, `dg-completion.fish`) and is embedded into Dg.Daemon; golden fixtures are in `pkg/common/fixtures/daemon/<area>/`, written by `scripts/daemon-fixtures.ts --check`, a registry with one entry for each `scripts/daemon-<area>-fixtures.ts` and for the help generator, with `createEmitter` of `native/tests/fixture-support.ts`; each emitter owns only its own folders, so a run of one area never deletes files of another; the six `pkg/pages/dist` files are embedded with a build error that names `bun pkg/pages/build.ts`.
- **Home:** `pkg/common/data/**`, `pkg/common/fixtures/daemon/**`, `scripts/daemon-*.ts`
- **Rationale:** Same pattern as the phone fixtures. A committed schema snapshot makes a schema step visible in the PR for both runtimes (D4).
- **Alternatives:** Generated C# in obj — not reviewable; fixtures below native/tests — the Bun specs must read them too.
- **Applies to:** slices 2, 4, 6 to 21

### Test layout and parity gate
- **Decision:** `Dg.Daemon.Tests` holds reducer tests (through `ReducerHarness`, no runtime), interpreter tests and fixture replay; `Dg.Core.Tests` holds the tests of the new Dg.Core helpers; `Dg.Parity.Tests/Daemon` holds real-binary cases; the Bun harness takes `DG_DAEMON_TEST_BIN`; `native-parity.json` has the lists `native` and `bunOnly` (kind `pending-slice`, `legacy-start` or `bun-runtime`); `native-parity-list.spec.ts` fails on a spawning spec that is in neither list; slice 3 seeds every spec that starts a daemon or a daemon CLI process and each later slice moves only its own entries; a spec that drives daemon functions in process is `bun-runtime`, and its owner slice maps each case to a C# test; `scripts/native-daemon-parity.ts` lays out dg plus a dg-core shim and, on Linux, the harness checks that `/proc/<pid>/exe` is the native binary.
- **Home:** `native/tests/Dg.Daemon.Tests/**`, `native/tests/Dg.Parity.Tests/Daemon/**`, `pkg/dg-daemon/__tests__/utils/**`, `pkg/dg-daemon/__tests__/native-parity.json`, `pkg/dg-daemon/__tests__/native/**`, `scripts/native-daemon-parity.ts`
- **Rationale:** D9 reuses the Bun specs. The list grows with each slice, so each slice is tested alone; the exe check finds a silent fallback to Bun.
- **Alternatives:** Port the spawning specs to C#; a separate integration test project.
- **Applies to:** slices 3 to 22

### C# idioms and records
- **Decision:** C# 14 on .NET 11: primary constructors, file-scoped namespaces, collection expressions, pattern matching and switch expressions, required and init members, readonly structs and spans on hot paths; daemon state, session, job and connection snapshots, messages, effects, frames and config are `sealed record` or `readonly record struct`; the spec 027 rules stay (no reflection, System.Text.Json source generation, sealed types, no LINQ on hot paths, NativeAOT warnings as errors).
- **Home:** all of `native/src/Dg.Daemon/**` and the new `native/src/Dg.Core/**` folders
- **Rationale:** Owner rule. Where a record conflicts with a hot path or with NativeAOT, the resolution is: (1) a record prints its members in ToString and compares an array by reference, so each key, token and credential value is in the `Secret` holder (redacting ToString), payload bytes are `ReadOnlyMemory<byte>`, and no code uses record equality on a type that holds a collection; (2) each message makes a message record, an effect list and new state records, so the root is small, the area maps are immutable maps that change only when membership changes, effects are sealed record classes (a struct behind an interface would box), and `readonly record struct` is for keys, ids and frame headers; (3) sockets, send queues, receive buffers, timers and SQLite statements are sealed classes inside the runtime and its interpreters, because they are resources and not state; (4) a relay payload gets no record: it is checked with Utf8JsonReader over spans and forwarded as the same bytes, and an AllocationProbe test holds this; (5) job child output goes from the runtime to the log file and does not become messages; (6) records with primary constructors, required and init members are safe for System.Text.Json source generation; frame polymorphism is a hand switch on `type`, not `[JsonPolymorphic]`; (7) messages, effects and state hold no delegate.
- **Alternatives:** Mutable classes with fields — refused by the owner; struct effects — boxing through the effect interface; records for raw relay payloads — a copy of each payload.
- **Applies to:** slices 1 to 22

### Gate files, one-shot and breaker
- **Decision:** `DG_DAEMON_NATIVE` and `[daemon] native` go through `NativeGate` (the env var wins; default on from slice 22; `DG_FRONT=0` also opts out); the Bun one-shot `daemon __prestart` writes `<daemonDir>/native-prestart.json` = `{version, schema}`; native serve runs the one-shot under the native lock file `<stateDir>/native-prestart.lock` (owner answer, slice 5 row 1: a file in daemonDir before the one-shot breaks the Bun legacy layout move) (InstallLock itself covers only short sections that end before a child starts), before any key or store work and before the bind, when the stamp is absent, unreadable or names another version or schema, when daemon.db is below 16, when config.json has no `jobsVersion` of 2 or more, when active-daemon.json names a live daemon of another state directory, or when a legacy source path of a layout entry exists at a path other than its target (the fourth check, owner answer O1; a daemon verb other than `completion` returns NotNative in that case); the breaker file `<daemonDir>/native-starts.json` opens after 3 start times inside 600 s and is then a latch (the window governs the opening only): it closes on a new dg version, on `DG_DAEMON_NATIVE=1` or on a start that reaches the pid write; Dg.Daemon runs dg-core through `ICoreRunner`, which `CoreLauncher` implements.
- **Home:** `native/src/Dg.Daemon/Gate/**`, `native/src/Dg.Core/Abstractions/ICoreRunner.cs`, `native/src/Dg.Routing/CoreLauncher.cs`, `pkg/dg-daemon/src/prestart.ts`
- **Rationale:** Owner decisions D3 and R6. The stamp is a contract between two runtimes. The Bun daemon writes `jobsVersion` and stops another home's daemon at each start, so a stamp alone misses both. The start time is written before the attempt and cleared after the pid write, so a hard crash still counts.
- **Alternatives:** Stamp only — a new config.json breaks each job verb and a DG_HOME change leaves two daemons; the stamp inside config.json — the config lock and user edits; a breaker in memory — a crash loses it.
- **Applies to:** slices 5, 18, 22

### Budgets
- **Decision:** The daemon peak RSS budget is 30 MB, a hard gate, in `native-daemon-ram-linux-x64.json` for the `daemon idle` and `daemon with 15 jobs` cases of `scripts/ram-budget.ts`, with growthMB 4.31 for idle and 1 for 15 jobs (owner decision R8, the Bun limits); the file gets no exemption from the weekly budget-lower job, so its peakMB values can go down to the measured values; slices 1, 10 and 17 run the gate and stop for the owner only above 30 MB, and slices 3 and 16 run the cases report-only; the dg size and the version, completion and hooks numbers are report-only until slice 23 raises those budgets to the measured values plus a small fixed margin with `Budget-Increase:` lines.
- **Home:** `native/budgets/native-daemon-ram-linux-x64.json`, `native/budgets/native-linux-x64.json`, `native/budgets/native-ram-linux-x64.json`, `.github/workflows/native.yml`
- **Rationale:** Owner decision R1: 30 MB is acceptable for now, with no split of the binary; RAM work is a later follow-up. The existing Bun cases are reused, so the Bun and native numbers compare directly.
- **Alternatives:** A budget from the slice 1 measurement plus slack — replaced by R1; a separate dg-daemon binary — not taken.
- **Applies to:** slices 1, 3, 10, 16, 17, 23

### Rules from the step 6 synthesis
- **K1 Reducer scope:** see `Scope (rule K1)` in `State, messages and reducer`.
- **K2 Facts:** before each Reduce call, also for raised and result messages, the runtime fills MessageFacts from one static table keyed by message type: Now always; a random block, the owner token (Secret), the pinned origin and the jobs config only for the flagged types. A fact that only an interpreter needs is read by that interpreter when it runs the effect. Nothing read from a file is kept in state.
- **K3 Random and time:** a value that a reducer branches on, or that the state or a frame holds, comes in the message. A value that is only stored or returned through a result message (AES nonce, grant token, approval key) is made by the interpreter through an injectable IRandomSource. Every time stamp comes from MessageFacts.Now.
- **K4 Turn:** depth-first; `Raise(message)` for derived messages; fan-out in the fixed area order Sessions, Sockets, Relay, Assets, then the other areas in slice order; a turn deeper than 64 levels is cut with one log line.
- **K5 HTTP body:** head guards first, then `ReadBody(requestId, cap)` and an HttpBodyRead message; the cap is CHAT_MAX_ASSET_BYTES (Bun.serve maxRequestBodySize, http.ts 281) for the routes that Bun reads with req.json(), and each route's own cap for /assets and secret intake.
- **K6 Shutdown:** the state ShuttingDown(stage) over one ordered stage list that slice 3 defines; a later slice fills its stage and adds none.
- **K7 JSON model:** `JsJson.Parse` gives a JsValue tree with JSON.parse results (slice 2). An inbound frame is validated on the tree, and a hand typed read builds a record only for the fields the daemon reads. A subtree that Bun forwards or stores whole stays a JsValue and is written with JsJson. The large member of a relay frame is validated with Utf8JsonReader over its byte range and copied as bytes into a new envelope. Outbound frames are records in WireJsonContext (one partial file for each slice). No record is serialized in place of a forwarded frame.
- **K8 Regex:** no System.Text.RegularExpressions in Dg.Daemon; anchored patterns are hand scanners with the JS meaning. Dg.Core/Redact alone may use `[GeneratedRegex]`, with explicit classes where JS and .NET differ.
- **K12 Parity list:** see `Test layout and parity gate`.
- **K14 Time zone:** serve resolves the local zone one time before the breaker step; a TZ that TimeZoneInfo cannot resolve makes serve return NotNative, as a missing libe_sqlite3 does. Cron is a hand port of croner 11.0.1.
- **Slice moves of step 6 (ids and order did not change):** InstallLock and the tolerant config read to slice 5; all session SQL to slice 4; ExecutableCheck to slice 9; `credentials exec` stays in slice 10 with the child effect family; isSiteKey, WhatwgUrl and PROTO_PREVIEW_MAX_CHARS to slice 11; PROTO_WIRE and INBOX_WIRE whole and the inbox and proto relay entries to slice 12; the `assetDirectory` config key to slice 14; the dispatch core (daemon-wide admission, Limits, EnvAllowlist) to slice 16; the plain `job enable`, removeJobFromSource, assertPrefixFree, credentialListFor and sourceStateOf to slice 20; job-local.ts to slice 21.
