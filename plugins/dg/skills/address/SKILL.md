---
name: address
description: Address PR review comments and failing CI checks, then push and resolve threads. Not for rebasing (/dg:catchup).
---

# Skill: Address

Fix PR review comments, CI/CD failures, and local code-review findings. Test-first for code changes, QA, commit, push, reply+resolve threads.

**Scope:** `/dg:address` = review + CI + local. `/dg:catchup` = merge conflicts and rebasing.

**Usage:** `/dg:address [-l] [-a <agent>[,agent2,...]] [-m "<context>"] [--round N] [--verdicts <path>] [--no-ci]`

## Runtime and skill paths

Resolve the compiled CLI before running any command:

```bash
dg address --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" address --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor address proxy stash.

Repeat this resolution in every fresh shell, including delegated execution and
resumed commands; shell variables do not persist between tool calls. Use the
host's existing narrow approvals for the specific operation and honor permission
already granted in this session. Do not edit permission files or assume that the
compiled binary grants blanket approval to its subcommands.

Resolve cross-skill instructions from this installed tree using sibling paths
(`../<skill>/SKILL.md` from this directory, `../../<skill>/SKILL.md` from
`references/`). If an unmigrated skill is missing, use only an explicitly
configured personal skill root (`DG_PERSONAL_SKILLS_DIR/<skill>/SKILL.md`). Pass
the resulting real absolute paths to delegates. Report missing instructions;
never assume a private checkout or cache location. Agent names below refer to
the host's configured personas; resolve their files through the host registry or
explicit `DG_PERSONAS_DIR` / `DG_AGENTS_DIR` configuration when needed.
The plugin ships its personas in `agents/` (Claude Code loads them as
`dg:<name>`; `dg proxy` embeds them), so use those when the host has none.

## Phases

- Phase 0: parse args
- Phase 0.25: worktree merge-detection + cleanup
- Phase 0.5: permissions probe
- Phase 1: gather: local code-review file (resolved to PR's worktree dir, always) + PR threads + CI checks + Wiz findings (via the Wiz MCP, when a Wiz bot comment or `Wiz *` check exists)
- Phase 1a: reply-only items (a thread someone else resolved with no bot reply) get one inline reply with the fixing sha and are never resolved again; with no fixing commit they become fix items
- Phase 1e: Copilot overview (`gather-overview`) items join triage and fix; no thread to reply to, so after the push run `request-copilot` once if any was fixed
- Phase 1.45: apply `#explain` threads (reply + resolve, no fix)
- Phase 1.5: antagonist triage (skip if `--verdicts` supplied)
- Phase 1.6: apply rejections
- Phase 1b: auto-detect agents
- Phase 2: fix: CI first, then comments (test-first → apply)
- Phase 3: QA (max 3 cycles)
- Phase 4: document
- Phase 5: commit + push
- Phase 6: reply + resolve (PR/MR comment items only — GitHub or GitLab, CI and local skip this)
- Phase 7: local review cleanup — delete each local code-review file once all its findings are accomplished (fixed+committed or rejected); keep files with blocked/skipped findings

Phase 7 cleanup also runs in a subagent: `-l` still deletes each accomplished `.agents/code-review` file.

**Review reply invariant:** reply inline to the gathered review comment, then resolve that same thread. A reply-only item gets the reply and no resolve.
Never use a top-level PR/MR comment as the response. A reply must be confirmed published before resolution; if
replying fails, leave the thread open.

## Comment Flags

| Flag | Effect |
|------|--------|
| `#ignore` | Drop entirely — no reply, no resolve. |
| `#explain` | Reply with explanation, resolve. No code change. `#ignore` wins if both set. |

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--local` | `-l` | Address only the latest `.agents/code-review/YYYY-MM-DD-HHMMSS-NNN.md`. Skip PR/MR threads and CI. | off |
| none | `-a <agent>[,agent2,...]` | Comma-separated agent list. | auto-pick |
| none | `-m "<context>"` | Extra context passed to fix agents. | none |
| `--round N` | none | Tag the commit `(review-loop round N)`. | none |
| `--verdicts <path>` | none | Pre-filtered verdict JSON that skips triage. Pauses on `strange` items. | triage runs |
| `--no-ci` | none | Skip CI gathering. | off (CI is gathered) |

Bare args treated as agent list. All replies prefixed `🤖 ` by `dg address` — never construct it yourself.
Set `ADDRESS_BOT_PREFIX="[bot] "` on a host that mangles emoji. Both markers, plus the legacy `[bot] ` on
replies already posted, count as bot replies on read.

## References (load on demand)

- [references/workflow.md](references/workflow.md) — phases, I/O, gates
- [references/agents.md](references/agents.md) — roster + file-extension routing
- [references/github-api.md](references/github-api.md) — human reference; runtime uses `dg address`
