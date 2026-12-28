---
feature: "DeeGee taskbar ghost (dg tray)"
feature_snake_case: "taskbar_ghost"
date: "2026-12-26"
version: "1.0"
status: "draft"
current_slice: 0
pr_strategy: "single"
execution:
  profile: "balance"
bundle: ".agents/spec/042_taskbar_ghost"
plan_path: ".agents/spec/042_taskbar_ghost/plan.md"
slices:
  - id: 1
    name: "config-tray-section"
    depends_on: []
    files:
      - "native/src/Dg.Core/Config/**"
      - "native/src/Dg.Config/**"
      - "native/tests/Dg.Core.Tests/Config/**"
      - "native/tests/Dg.Config.Tests/**"
      - "pkg/common/src/node/dg-toml.ts"
      - "pkg/common/__tests__/dg-toml.spec.ts"
      - "pkg/skills-cli/src/config/cli.ts"
      - "pkg/skills-cli/__tests__/config-command.spec.ts"
      - "pkg/skills-test/__tests__/config-docs.spec.ts"
      - "docs/config.md"
    agents:
      primary: "dg:csharp"
      effort: "low"
      complexity: "low"
  - id: 2
    name: "spikes"
    depends_on: []
    files:
      - "native/spikes/**"
      - "native/src/Dg.Cli/**"
      - "native/Dg.slnx"
      - "native/Directory.Packages.props"
      - "scripts/native-ram-budget.ts"
      - "scripts/tray-glyphs.ts"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:qa-perf"
  - id: 3
    name: "tray-core"
    depends_on:
      - 1
      - 2
    files:
      - "native/src/Dg.Tray/Dg.Tray.csproj"
      - "native/src/Dg.Tray/*.cs"
      - "native/src/Dg.Tray/Model/**"
      - "native/src/Dg.Cli/TrayWiring.cs"
      - "native/src/Dg.Cli/CompositionRoot.cs"
      - "native/src/Dg.Cli/Dg.Cli.csproj"
      - "native/Dg.slnx"
      - "native/src/Dg.Core/Daemon/OwnerToken.cs"
      - "native/src/Dg.Daemon/Wire/CliWire.cs"
      - "native/src/Dg.Routing/**"
      - "native/src/Dg.Completion/**"
      - "native/tests/Dg.Tray.Tests/Dg.Tray.Tests.csproj"
      - "native/tests/Dg.Tray.Tests/*.cs"
      - "native/tests/Dg.Tray.Tests/Model/**"
      - "native/tests/Dg.Tray.Tests/fixtures/**"
      - "native/tests/Dg.Daemon.Tests/Services/**"
      - "native/tests/Dg.Routing.Tests/**"
      - "native/tests/Dg.Completion.Tests/**"
      - "native/tests/Dg.Parity.Tests/**"
      - "pkg/dg/src/**"
      - "pkg/dg/__tests__/**"
      - "pkg/common/data/**"
      - "scripts/native-routes.ts"
      - "scripts/native-completion.ts"
      - "native/budgets/**"
      - ".agents/prototype/**"
      - "docs/adr/**"
      - ".agents/decisions/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:security"
  - id: 4
    name: "render"
    depends_on:
      - 3
    files:
      - "native/src/Dg.Tray/Render/**"
      - "native/src/Dg.Tray/Model/**"
      - "native/src/Dg.Tray/Host/Pixmap.cs"
      - "native/src/Dg.Tray/Dg.Tray.csproj"
      - "native/tests/Dg.Tray.Tests/Render/**"
      - "native/tests/Dg.Tray.Tests/Model/**"
      - "native/tests/Dg.Tray.Tests/Shared/**"
      - "native/tests/Dg.Tray.Tests/refs/**"
      - "native/tests/Dg.Tray.Tests/golden/**"
      - "native/tests/Dg.Tray.Tests/Dg.Tray.Tests.csproj"
      - "scripts/tray-ghost-refs.ts"
      - "scripts/tray-glyphs.ts"
      - "THIRD_PARTY_NOTICES.md"
      - "native/budgets/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
    prototype:
      path: "prototype/slice_4_ACCEPTED.md"
      variant: "A"
      accepted: "prototype/slice_4_ACCEPTED.md"
      record: "prototype/slice_4_accepted.json"
  - id: 5
    name: "linux-icon-menu"
    depends_on:
      - 4
    files:
      - "native/src/Dg.Tray/Host/**"
      - "native/src/Dg.Tray/Linux/Sni/**"
      - "native/src/Dg.Tray/Linux/Native/**"
      - "native/src/Dg.Tray/Linux/Desktop/**"
      - "native/src/Dg.Tray/Linux/*.cs"
      - "native/src/Dg.Tray/*.cs"
      - "native/src/Dg.Tray/Dg.Tray.csproj"
      - "native/src/Dg.Core/Files/**"
      - "native/src/Dg.Daemon/Services/**"
      - "native/src/Dg.Daemon/Jobs/JobInterpreter.cs"
      - "native/Directory.Packages.props"
      - "THIRD_PARTY_NOTICES.md"
      - "native/tests/Dg.Tray.Tests/Host/**"
      - "native/tests/Dg.Tray.Tests/Linux/**"
      - "native/tests/Dg.Tray.Tests/*.cs"
      - "native/tests/Dg.Tray.Tests/Dg.Tray.Tests.csproj"
      - "native/tests/Dg.Core.Tests/Files/**"
      - "native/tests/Dg.Daemon.Tests/Services/**"
      - "native/budgets/**"
      - "scripts/native-ram-budget.ts"
      - ".github/workflows/**"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
      qa:
        - "dg:qa-perf"
    prototype:
      path: "prototype/slice_5_ACCEPTED.md"
      variant: "E"
      accepted: "prototype/slice_5_ACCEPTED.md"
      record: "prototype/slice_5_accepted.json"
  - id: 6
    name: "linux-panel"
    depends_on:
      - 5
    files:
      - "native/src/Dg.Tray/Linux/Wayland/**"
      - "native/src/Dg.Tray/Linux/Native/**"
      - "native/src/Dg.Tray/Linux/Sni/**"
      - "native/src/Dg.Tray/Linux/*.cs"
      - "native/src/Dg.Tray/Host/**"
      - "native/src/Dg.Tray/*.cs"
      - "native/tests/Dg.Tray.Tests/Linux/**"
      - "native/tests/Dg.Tray.Tests/Host/**"
      - "native/tests/Dg.Tray.Tests/*.cs"
      - "native/budgets/**"
    agents:
      primary: "dg:csharp"
      effort: "xhigh"
      complexity: "high"
  - id: 7
    name: "settings-api"
    depends_on:
      - 6
    files:
      - "native/src/Dg.Daemon/**"
      - "native/tests/Dg.Daemon.Tests/**"
      - "native/src/Dg.Core/Config/**"
      - "native/src/Dg.Config/**"
      - "native/tests/Dg.Core.Tests/Config/**"
      - "native/tests/Dg.Config.Tests/**"
      - "native/src/Dg.Tray/*.cs"
      - "native/tests/Dg.Tray.Tests/*.cs"
      - "native/src/Dg.Cli/TrayWiring.cs"
      - "native/src/Dg.Cli/CompositionRoot.cs"
      - "native/src/Dg.Completion/**"
      - "native/tests/Dg.Completion.Tests/**"
      - "pkg/dg/src/**"
      - "pkg/dg/__tests__/**"
      - "pkg/common/data/**"
      - "pkg/skills-cli/src/config/cli.ts"
      - "pkg/skills-cli/__tests__/config-command.spec.ts"
      - "pkg/skills-test/__tests__/config-docs.spec.ts"
      - "docs/config.md"
      - "native/budgets/**"
    agents:
      primary: "dg:csharp"
      complexity: "high"
      qa:
        - "dg:security"
  - id: 8
    name: "page-install-docs"
    depends_on:
      - 7
    files:
      - "pkg/pages/**"
      - "pkg/dg-daemon/src/server/page-assets.ts"
      - "pkg/dg-daemon/__tests__/build-pages-shim.ts"
      - "native/src/Dg.Daemon/Dg.Daemon.csproj"
      - "native/src/Dg.Daemon/Pages/**"
      - "native/src/Dg.Daemon/Http/HttpRoutes.cs"
      - "native/tests/Dg.Daemon.Tests/Pages/**"
      - "native/tests/Dg.Daemon.Tests/Http/**"
      - "native/budgets/**"
      - "pkg/skills-cli/src/install/**"
      - "pkg/skills-cli/src/commands/install.ts"
      - "pkg/skills-cli/src/update/run.ts"
      - "pkg/skills-cli/__tests__/tray-autostart.spec.ts"
      - "pkg/skills-cli/__tests__/install*.spec.ts"
      - "pkg/skills-cli/__tests__/update*.spec.ts"
      - "pkg/skills-cli/__tests__/daemon-autostart.spec.ts"
      - "pkg/skills-cli/__tests__/agent-only-install.spec.ts"
      - "pkg/skills-cli/__tests__/bootstrap-*.spec.ts"
      - "pkg/skills-test/__tests__/bootstrap-*.spec.ts"
      - "pkg/skills-cli/src/completion/tree.json"
      - "pkg/skills-cli/bootstrap.sh"
      - "pkg/skills-cli/bootstrap.ps1"
      - "docs/tray.md"
      - "docs/install.md"
      - "docs/AGENT-INSTALL.md"
      - "docs/DEVELOPER.md"
      - "docs/jobs-and-services.md"
      - "docs/runbooks/taskbar-ghost.md"
      - "docs/runbooks/INDEX.md"
      - "docs/adr/**"
      - ".agents/decisions/**"
      - "README.md"
      - "pkg/skills-test/__tests__/tray-docs.spec.ts"
    agents:
      primary: "dg:js"
      complexity: "medium"
      qa:
        - "dg:security"
---

## === school pointers ===

- .agents/school/security.md
- .agents/school/performance.md
- .agents/school/engineering.md
- .agents/school/quality.md
- .agents/school/tooling.md

## Slice Summaries
