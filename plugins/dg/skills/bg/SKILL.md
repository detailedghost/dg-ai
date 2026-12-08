---
name: bg
description: 'Run a task in the background: "do this in the background", "background this", /dg:bg <task>.'
---

# /dg:bg: Run This In The Background

One verb for "do this work in the background and let me keep going." The work runs off to the side. You, the foreground agent, stay free and report back how to check on it. You never block while it runs.

The mechanism differs by runtime. `/dg:bg` picks it for you: detect the runtime, classify the task, launch on the matching primitive, tell the user how to check back.

**Claude Code** (you have the Agent and Workflow tools): skip the CLI block below and the two lines after it, and read [references/claude-code.md](references/claude-code.md) now. Claude Code never starts a background job through the dg CLI. It uses background Bash, a background Agent, or the Workflow tool.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg bg --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" bg --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor bg proxy stat.

## Usage

**Usage:** `/dg:bg <task or shell command> [-w|--workflow]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--workflow` | `-w` | Force a Workflow for any class of task. Without it, a class C task still runs as a Workflow. Claude Code only; see [references/claude-code.md](references/claude-code.md). | off (the class picks the primitive) |

Everything up to a flag is the task. It is either a natural-language task ("where is the auth client's retry limit set?") or a literal shell command ("npx nx test web").

Managing a launched CLI job, for other agents (see [references/job-management.md](references/job-management.md)). Claude Code uses TaskStop, SendMessage and `/workflows`. The one verb Claude Code still calls is `dg bg prune`, from `/dg:cls`:

- `dg bg cancel <id>` (alias `dg bg kill <id>`) stops a running background job.
- `dg bg update <id> '<context>'` feeds more context into an in-flight or finished agentic job.
- `dg bg prune --cwd <dir>` drops the records of finished jobs for a directory tree. `/dg:cls` calls it when it removes a worktree. Live jobs are reported, never killed.
- A job keeps the session that started it. `dg bg list --session <id>` lists only that session's jobs.

## The decision (runtime-independent)

**1. Classify the task:**

- **A: Shell command or long process.** A build, test run, script, or data pull. It has a command line and an exit code.
- **B: One-shot agentic task.** One agent does one pass: read, investigate, answer, or make one contained edit. It reads as an instruction, not a command.
- **C: Multi-step work.** Two or more steps or roles: build then review, investigate then fix, a fan-out then a synthesis, or a loop until a check passes. Each step is its own stage. A task that names a second action ("then", "and fix", "and review", "and summarize") is class C.

Classification is automatic. Shape and consent are separate. The shape (A, B, or C) comes from the task. In Claude Code, when unsure between B and C, choose C. Other agents have no Workflow, so they choose B. For class C, typing `/dg:bg <task>` is the opt-in to a Workflow, because these instructions tell the agent to call Workflow. This matches the Workflow tool rule: the user invoked a skill or slash command whose instructions tell you to call Workflow. Before launch, print one cost line: items x stages x model tier, with a rough token range. Then launch. `-w` forces a Workflow for any class.

**2. Detect your runtime:**

- You have the **Agent** and **Workflow** tools: you are **Claude Code**. Read [references/claude-code.md](references/claude-code.md).
- Otherwise (codex, copilot, pi, opencode, grok, or anything else) read [references/other-agent.md](references/other-agent.md). Grok Build has `spawn_subagent` and a workflow tool. It is not Claude Code. Use the same path.

**3. Launch, then report how to check back. Do not block.** Print the handle (background shell id, agent notification, or `bg` job id and log path). Return control to the user at once.

## Routing

| Task | Read |
|---|---|
| Pick the launch primitive as Claude Code (Agent and Workflow tools available) | [references/claude-code.md](references/claude-code.md) |
| Launch as any other CLI agent (codex, copilot, pi, opencode, grok) through `dg bg` | [references/other-agent.md](references/other-agent.md) |
| Check status, read logs, or cancel and update a running job | [references/job-management.md](references/job-management.md) |

## Guardrails

- **Do not background what needs a human mid-flight.** No interactive prompts (stdin) and no destructive one-offs the user has not confirmed. Background work runs unattended.
- **Small Workflows.** Give each stage the cheapest model that can do it, and keep fan-out narrow.
- **One verb, three substrates.** You pick the mechanism from the task and the runtime. The user types `/dg:bg <task>`.
- **Wait on the job, never on `pgrep -f`.** To wait for background work, wait on its exit or its output: the task notification, `wait <pid>`, `tail --pid=<known pid>`, `dg bg status <id>` (other agents), or a command that exits by itself, such as `gh pr checks --watch`. Never write `until ! pgrep -f "<pattern>"` or `while pgrep -f "<pattern>"`. `pgrep -f` also matches the loop's own command line, so the loop never ends. `/dg:stat` stops these loops.
