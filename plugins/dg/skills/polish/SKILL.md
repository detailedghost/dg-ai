---
name: polish
description: 'Quality-cleanup verify step: review changed code for reuse, simplification, dead code, and hygiene, then apply fixes.'
---

# Skill: polish

Quality-only cleanup pass over the current diff, meant to run as a verify step (e.g. after implementation work, before a final review). Finds and fixes, doesn't just report. Unlike a single generalist pass, this skill delegates: each file group goes to the subagent that actually owns that language, and a dedicated judgment call decides what's worth touching before anything gets applied.

## CLI

The PR flow calls the `dg chain` helper. First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg chain --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" chain --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor install polish chain.

## Scope

- No args: `git diff --name-only $(git merge-base HEAD origin/<default-branch>)` (fall back to working-tree diff if the branch has no upstream base, or to `git status --short` paths if there's no diff at all — e.g. mid-edit on uncommitted work).
- With args: treat each as a path/glob and scope the review to those files instead of the full diff.
- Skip files that are pure test/doc/config unless the diff shows a test re-implementing production logic (see `standard-test` skill) or a comment that's now stale. "Config" here means *declarative* config only (JSON/YAML/TOML/`.env`) — **code-bearing source files are always in scope even when they're named `*Config`/`*Settings`/`*.Models`**: a `SomethingConfig.FromEnv()` or settings/model source file that declares parsing/helper logic is production code, and its little private helpers are a prime utility-placement target (dimension 1), not something to skip.

## Dimensions (quality only)

1. Reuse
2. Simplification
3. Efficiency
4. Altitude
5. Dead code we introduced
6. Latest-feature appropriateness
7. Hygiene
8. Preferred constructs
9. Comment bloat

Names only — the full per-dimension criteria, examples, and out-of-scope redirect table live in [references/dimensions.md](references/dimensions.md). Read that file at steps 3 and 4 below; its text is what goes into each Find-phase brief, not this list.

## Process

1. **Compute scope** (see above).
2. **Group by owning agent.** Bucket the changed files using the same language→agent heuristics `/dg:assign` already uses ([../assign/SKILL.md](../assign/SKILL.md), "Picking heuristics" — reuse that table, don't re-derive it: C#→`dg:csharp`, Python→`dg:python`, TS/JS→`dg:js`, shell→`dg:shell`, Terraform/Docker/CI→`dg:devops`, Snowflake/migrations→`dg:dba`, docs→`dg:lore`). No strong signal → `dg:reviewer`.
3. **Clean imports (mechanical, before Find).** For each group, run the language's unused-import check from the Hygiene import table in [references/dimensions.md](references/dimensions.md) over the scoped files and remove each unused or duplicate import it reports. Keep an import that exists for a side effect, such as module initialization, or for a public re-export. Repeat the check while removals make progress: one removal can expose another, for example a `using` that a `global using` already covers. This step skips the Judge, because removing a truly unused import is not a taste call. Pass every import you kept or could not resolve to Find. Run the tests after it, and list the cleaned files in the Report.
4. **Find (parallel, one Agent call per group).** Launch the owning agent for each group — session-inherited model, no special pin, this is bulk detection not judgment. Read [references/dimensions.md](references/dimensions.md) and brief each with: its file list, the full per-dimension text from that file (not just the names in Dimensions above), and explicit instructions to find candidates ONLY, not edit yet, and not to hunt correctness/security/test-coverage issues (that's out of scope — have it flag those separately instead of silently dropping them; the same file has the exact redirect routing). Each returns a findings list: `{file, dimension, issue, suggestedFix}`.
5. **Judge (single Agent call).** This is the taste call, not detection — hand it every group's raw findings together. It must: dedupe overlapping findings, drop anything that's speculative/low-value churn relative to the diff (YAGNI applies to the cleanup itself, not just the code), reclassify anything that's actually a correctness/security/test-coverage concern into a `redirects` list instead of a fix, and emit a final `{group, approvedFixes[]}` plan plus the `redirects[]`.
6. **Apply (parallel, one Agent call per group with an approved fix).** Re-launch each group's owning agent, Edit access, briefed with ONLY that group's `approvedFixes` from step 5 — apply exactly those, nothing else, keep each fix minimal and scoped.
7. **Report.** Assemble the summary directly from step 3's cleaned files and step 6's returns (no extra agent call needed): one line per fix (file, dimension, what changed). Append the `redirects[]` from step 5 as pointers, not auto-run actions ([references/dimensions.md](references/dimensions.md) has the exact routing). If nothing was found, say so plainly rather than inventing busywork.

## References (load on demand)

| When you need to… | Read |
|---|---|
| Full per-dimension criteria/examples, and the out-of-scope redirect table (correctness/security/test-coverage/reformatting/design-decision handoffs) | [references/dimensions.md](references/dimensions.md) |
| Know what runs after polish finishes (code-review pass, then opening a PR) | [references/after-polish.md](references/after-polish.md) |
| Write the PR description (4-sentence limit, table/bullet/demo-video shape, `unslop` de-slop pass, prose check, stacked-PR arrow chain, cross-repo links) | [references/pr.md](references/pr.md) |
| Check a PR body for plain English, active voice, and short sentences before `gh` or `glab` blocks it | [pr-body-style.md](../sdlc/references/pr-body-style.md) |
