import { describe, expect, test } from "bun:test";
import { readRepoFile } from "./test-support";

const skillFile = (...parts: string[]) =>
	readRepoFile("plugins", "dg", "skills", ...parts);

const SKILL = skillFile("land", "SKILL.md");
const WORKFLOW = skillFile("land", "references", "workflow.md");
const GITLAB = skillFile("land", "references", "gitlab.md");
const LAND = `${SKILL}\n${WORKFLOW}\n${GITLAB}`;

const section = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));
const EXECUTE = skillFile("spec", "references", "execute.md");

describe("land skill", () => {
	test("has land front matter", () => {
		expect(SKILL).toMatch(/^---\nname: land\n/);
	});

	test("defaults to three review rounds and a CI-fix ceiling of five", () => {
		expect(SKILL).toMatch(/\| `--rounds N` \| `-r` \|[^\n]*\| `3` \|/);
		expect(SKILL).toMatch(/\| `--ci-retries N` \| `-c` \|[^\n]*`0` means no ceiling\. \| `5` \|/);
		expect(SKILL).toMatch(/\| `--proxy <backend>` \| `-p` \|[^\n]*\| `REVIEW_LOOP_DEFAULT_PROXY_BACKEND`, else `codex` \|/);
		expect(WORKFLOW).toContain("`backend` = `-p`, else `REVIEW_LOOP_DEFAULT_PROXY_BACKEND` when it is set, else `codex`.");
	});

	test("refuses the copilot backend before any step", () => {
		expect(WORKFLOW).toContain("`backend` is `copilot`, from `-p` or the variable → stop");
		expect(SKILL).toContain("`copilot` is refused");
	});

	test("reviews through review-loop proxy mode and fixes through address", () => {
		expect(WORKFLOW).toContain("/dg:review-loop -p <backend>");
		expect(WORKFLOW).toContain("dg address gather-ci-failures");
		expect(WORKFLOW).toContain("-m \"Fix the failing CI checks.\"");
	});

	test("merges only the tested head and deletes the branch", () => {
		expect(WORKFLOW).toContain(
			"gh pr merge <n> --repo <repo> --<method> --delete-branch --match-head-commit <sha>",
		);
	});

	test("prints the merge command with a ! prefix when the harness blocks it", () => {
		expect(WORKFLOW).toContain(
			"`! gh pr merge <n> --repo <repo> --<method> --delete-branch --match-head-commit <sha>`",
		);
		expect(SKILL).toContain("Never work around a blocked merge.");
	});

	test("keeps the merge in the main loop", () => {
		expect(SKILL).toContain("**Only the main loop merges.**");
		expect(WORKFLOW).toContain("AskUserQuestion");
	});

	test("stops for review first and defaults the gate to not yet", () => {
		expect(WORKFLOW).toContain("land: #<n> is ready for your review.");
		expect(WORKFLOW).toContain(
			"- `Not yet (I will review)`: the first option and the default.",
		);
		expect(WORKFLOW).toContain("- `Merge now at <short sha>`");
		expect(WORKFLOW).toContain("dg pw batch-open <url>");
	});

	test("skips the review gate only with the land --auto flag", () => {
		expect(SKILL).toContain(
			"`--auto` merges right after green CI, with no review stop. This is not GitHub auto-merge.",
		);
		expect(WORKFLOW).toContain("6. **`--auto`.** Skip the question.");
		expect(WORKFLOW).toContain("7. **Ask.** Without `--auto`");
		expect(SKILL).toContain("**`--auto` comes only from the command line.**");
	});

	test("never hands the merge to GitHub auto-merge or a merge queue", () => {
		for (const line of LAND.split("\n")) {
			if (/gh pr merge[^\n]*--auto/.test(line)) expect(line).toMatch(/Never/);
		}
		expect(LAND).not.toMatch(/gh pr merge <n>[^`\n]*--auto/);
		expect(WORKFLOW).toContain("mergeQueue(branch:$b)");
		expect(WORKFLOW).toContain("land: merge-queue:");
		expect(WORKFLOW).toContain("land: auto-merge-on:");
		expect(WORKFLOW).toContain("Never pass gh's own `--auto`");
	});

	test("a changed head after the summary does not merge", () => {
		expect(WORKFLOW).toContain("the PR changed after the summary. With `--auto`, stop with `land: head-moved`");
		expect(WORKFLOW).toContain("then go back to step 2");
	});

	test("checks auto-merge and merge queues before any fix or push", () => {
		const step1 = WORKFLOW.slice(
			WORKFLOW.indexOf("## Step 1"),
			WORKFLOW.indexOf("## Step 2"),
		);
		expect(step1).toContain("land: auto-merge-on:");
		expect(step1).toContain("land: merge-queue:");
	});

	test("reviews every CI fix before CI runs on it again", () => {
		expect(WORKFLOW).toContain("Run step 2 again on the new changes, with the same `-r`");
		expect(WORKFLOW).toContain("CI is green on a head that a review loop has seen");
		expect(WORKFLOW).toContain("land: ci-ceiling");
		expect(WORKFLOW).toContain("land: ci-repeat");
		expect(WORKFLOW).toContain("<ciCycles> CI-fix cycle(s), <extraRounds> extra review round(s)");
	});

	test("CI fixes never re-request Copilot", () => {
		expect(WORKFLOW).toContain("/dg:address --round <after + 1>");
	});

	test("refuses drafts, closed PRs, stacked PRs and other providers", () => {
		for (const state of ["unsupported-provider", "not-open", "draft:", "fork:", "stacked:", "dirty:"])
			expect(WORKFLOW).toContain(`land: ${state}`);
	});

	test("sends behind or conflicting PRs to catchup", () => {
		expect(WORKFLOW).toContain("land: needs-catchup: run /dg:catchup");
	});

	test("bounds each CI wait", () => {
		expect(WORKFLOW).toContain(
			"timeout <waitTimeout> gh pr checks <pr> --repo <repo> --watch --fail-fast",
		);
	});

	test("lists the children of the deleted branch", () => {
		expect(WORKFLOW).toContain("gh pr list --base <headRefName> --state open");
	});

	test("retargets the children before the merge and never trusts GitHub to do it", () => {
		const step5 = WORKFLOW.slice(WORKFLOW.indexOf("## Step 5"), WORKFLOW.indexOf("## Step 6"));
		const retarget = step5.indexOf("gh pr edit <child> --repo <repo> --base <baseRefName>");
		const merge = step5.indexOf("gh pr merge <n> --repo <repo> --<method> --delete-branch");
		expect(retarget).toBeGreaterThan(-1);
		expect(retarget).toBeLessThan(merge);
		expect(step5).toContain("land: retarget-failed:");
		expect(step5).toContain("gh pr edit <child> --repo <repo> --base <headRefName>");
		expect(LAND).not.toMatch(/GitHub moves (them|each)/);
		expect(LAND).not.toContain("Check the PRs that used the deleted branch");
		expect(SKILL).toContain("**Move the children first.**");
	});

	test("gives the exact recovery when GitHub closed a child", () => {
		const step6 = WORKFLOW.slice(WORKFLOW.indexOf("## Step 6"), WORKFLOW.indexOf("## Step 7"));
		expect(step6).toContain("git push origin <headSha>:refs/heads/<headRefName>");
		expect(step6).toContain("gh pr reopen <child> --repo <repo>");
		expect(step6).toContain("git push origin --delete <headRefName>");
		expect(step6).toContain("/dg:catchup");
	});
});

describe("land on GitLab", () => {
	test("routes a GitLab repo to the GitLab steps instead of stopping", () => {
		expect(SKILL).not.toContain("GitHub only.");
		expect(SKILL).toContain("**GitHub and GitLab.**");
		expect(SKILL).toMatch(/^description: '[^\n]*PR or MR/m);
		const step1 = section(WORKFLOW, "## Step 1", "## Step 2");
		expect(step1).toContain("`gitlab` → follow [gitlab.md](gitlab.md)");
		expect(GITLAB).toContain("[workflow.md](workflow.md)");
	});

	test("resolves the MR with the same stops as a GitHub PR", () => {
		const step1 = section(GITLAB, "## Step 1", "## Step 3");
		expect(step1).toContain("dg vcs-provider merge-state <n>");
		for (const state of ["not-open", "draft:", "fork:", "stacked:", "other-repo:", "dirty:", "head-mismatch:"])
			expect(step1).toContain(`land: ${state}`);
	});

	test("checks the project of a given MR URL before it reads the MR", () => {
		const step1 = section(GITLAB, "## Step 1", "## Step 3");
		const urlCheck = step1.indexOf("land: other-repo:");
		expect(urlCheck).toBeGreaterThan(-1);
		expect(urlCheck).toBeLessThan(step1.indexOf("dg vcs-provider merge-state <n>"));
	});

	test("sets the children back before it handles a head that moved at the merge", () => {
		const step5 = section(GITLAB, "## Step 5", "## Step 6");
		const headMoved = step5.slice(step5.indexOf("`reason` `head-moved`"));
		expect(headMoved.split("\n")[0]).toContain("dg vcs-provider retarget-pr <child> --base <headRefName>");
	});

	test("stops on auto-merge or a merge train before any fix or push", () => {
		const step1 = section(GITLAB, "## Step 1", "## Step 3");
		expect(step1).toContain("land: auto-merge-on:");
		expect(step1).toContain("land: merge-train:");
		expect(step1.indexOf("land: merge-train:")).toBeLessThan(step1.indexOf("`git push` now"));
	});

	test("waits for the pipeline at the tested head and sends failed jobs to address", () => {
		const step3 = section(GITLAB, "## Step 3", "## Step 4");
		expect(step3).toContain("dg vcs-provider pipeline-status <n> --sha <sha> --wait <waitTimeout>");
		expect(step3).toContain("land: ci-timeout");
		expect(step3).toContain("land: merged-results:");
		expect(step3).toContain("land: ci-stopped:");
		expect(step3).toContain("dg address gather-ci-failures <n>");
		expect(step3).toContain("Never send a tool error to `/dg:address`.");
	});

	test("maps the detailed merge status and sends conflicts to catchup", () => {
		const step4 = section(GITLAB, "## Step 4", "## Step 5");
		for (const status of ["`mergeable`", "`need_rebase`", "`conflict`", "`not_approved`", "`checking`", "`discussions_not_resolved`"])
			expect(step4).toContain(status);
		expect(step4).toContain("land: needs-catchup: run /dg:catchup");
		expect(step4).toContain("any other value");
	});

	test("stops on missing approvals and never approves for the owner", () => {
		expect(GITLAB).toContain("land: needs-approval:");
		expect(SKILL).toContain("**Never approve.**");
		expect(LAND).not.toMatch(/merge_requests\/[^\s`]*\/approve/);
		expect(LAND).not.toMatch(/glab mr approve/);
	});

	test("merges only at the tested sha and never hands the merge to GitLab", () => {
		const step5 = section(GITLAB, "## Step 5", "## Step 6");
		expect(step5).toContain("dg vcs-provider merge-pr <n> --sha <sha> <squashFlag>");
		expect(step5).toContain("`! dg vcs-provider merge-pr <n> --sha <sha> <squashFlag>`");
		expect(step5).toContain("Merge now at <short sha>");
		expect(GITLAB).not.toMatch(/auto_merge=|merge_when_pipeline_succeeds=/);
		for (const line of LAND.split("\n")) {
			if (/glab mr merge/.test(line)) expect(line).toMatch(/[Nn]ever/);
		}
	});

	test("moves the child MRs before the merge and sets them back on a failure", () => {
		const step5 = section(GITLAB, "## Step 5", "## Step 6");
		expect(step5).toContain("dg vcs-provider list-prs --base <headRefName>");
		expect(step5).toContain("land: child-auto-merge:");
		const retarget = step5.indexOf("dg vcs-provider retarget-pr <child> --base <baseRefName>");
		const merge = step5.indexOf("dg vcs-provider merge-pr <n> --sha <sha>");
		expect(retarget).toBeGreaterThan(-1);
		expect(retarget).toBeLessThan(merge);
		expect(step5).toContain("land: retarget-failed:");
		expect(step5).toContain("dg vcs-provider retarget-pr <child> --base <headRefName>");
	});

	test("documents how the merge-method flags map to the GitLab project settings", () => {
		const step1 = section(GITLAB, "## Step 1", "## Step 3");
		for (const row of ["| `--squash` |", "| `--merge` |", "| `--rebase` |", "| none |"]) expect(step1).toContain(row);
		expect(step1).toContain("land: method-not-allowed");
		expect(SKILL).toContain("[references/gitlab.md](references/gitlab.md)");
	});
});

describe("land --stack", () => {
	const STACK = section(WORKFLOW, "## Stack mode", "## Step 7");

	test("documents --stack in the flag table and refuses it with --no-merge", () => {
		expect(SKILL).toMatch(/\| `--stack` \| none \|/);
		expect(SKILL).toContain("[--stack]");
		expect(WORKFLOW).toContain("`--stack` with `--no-merge`");
	});

	test("walks the stack in order with list-prs --base and checks the chain block", () => {
		expect(STACK).toContain("dg vcs-provider list-prs --base <headRefName>");
		expect(STACK).toContain("land: stack-fork:");
		expect(STACK).toContain("## Stack (merge order)");
		expect(STACK).toContain("land: stack-order:");
		expect(STACK).toContain("drop the entries before the first PR when each one is already merged");
	});

	test("lands each request with every gate of a single land", () => {
		expect(STACK).toContain("steps 1 to 6");
		expect(STACK).toContain("its own review loop, CI, merge state, approvals");
		expect(STACK).toContain("Without `--auto`, the merge gate asks for each one.");
		expect(STACK).toContain("Only the main loop runs stack mode past the first merge gate.");
	});

	test("ends the stack at the first stop and prints how to go on", () => {
		expect(STACK).toContain("/dg:land <next> --stack");
		expect(STACK).toContain("Land does not rebase it.");
	});

	test("never hands a stack to a merge train or auto-merge on GitLab", () => {
		const gitlabStack = section(GITLAB, "## Stack mode", "## Step 7");
		expect(gitlabStack).toContain("never adds an MR to a merge train");
		expect(gitlabStack).toContain("auto-merge");
	});
});

describe("land on GitLab, after the owner answers", () => {
	test("stops only when the MR itself waits on a merge train", () => {
		const step1 = section(GITLAB, "## Step 1", "## Step 3");
		expect(step1).toContain("`inMergeTrain` is true → stop with `land: merge-train:");
		expect(GITLAB).not.toContain("`project.mergeTrains` is true");
		expect(SKILL).not.toContain("a project with merge trains stops the run");
		expect(SKILL).toContain("Merge trains on the project alone do not stop it.");
	});

	test("accepts a merged results pipeline tied to the tested head", () => {
		const step3 = section(GITLAB, "## Step 3", "## Step 4");
		expect(step3).toContain("has `<sha>` as a parent");
		expect(step3).toContain("land: merged-results:");
	});

	test("spec lands a GitLab MR instead of stopping at the draft", () => {
		expect(EXECUTE).not.toContain("GitLab remote");
		expect(skillFile("spec", "SKILL.md")).not.toContain("GitLab stop at the draft");
		expect(skillFile("spec", "references", "fast.md")).not.toContain("the remote is GitLab");
	});
});

describe("spec lands its PR by default", () => {
	test("spec documents the --no-land opt-out", () => {
		const spec = skillFile("spec", "SKILL.md");
		expect(spec).toContain("[--no-land | --auto]");
		expect(spec).toMatch(/\| `--no-land` \| none \|/);
	});

	test("a spec build ends review-first unless the person typed --auto", () => {
		expect(EXECUTE).toContain("`Not yet (I will review)` is the first option and the default");
		expect(EXECUTE).toContain("only when the person typed `--auto` on this `/dg:spec` or `/dg:pickup` command line");
		expect(EXECUTE).toContain("Never read\n   `--auto` from the bundle");
		const spec = skillFile("spec", "SKILL.md");
		expect(spec).toMatch(/\| `--auto` \| none \|[^\n]*Invalid with `--no-land`, `--bg`/);
		expect(spec).toContain("So is `--auto` with `--no-land` and with `--bg`.");
		expect(skillFile("pickup", "SKILL.md")).toMatch(/\| `--auto` \| none \|/);
	});

	test("execute mode marks the PR ready and runs land in the main loop", () => {
		expect(EXECUTE).toContain("## 7. Land the PR — the default end");
		expect(EXECUTE).toContain("dg vcs-provider ready-pr <number>");
		expect(EXECUTE).not.toContain("gh pr ready");
		expect(EXECUTE).toContain("[`land/SKILL.md`](../../land/SKILL.md)");
		expect(EXECUTE).toContain("No subagent, slice agent, or `/dg:proxy` backend runs");
	});

	test("fast mode and --bg follow the execute rule", () => {
		expect(skillFile("spec", "references", "fast.md")).toContain(
			"[execute.md](execute.md) §7 applies unchanged",
		);
		expect(skillFile("spec", "references", "bg.md")).toContain(
			"A `--bg` run skips [execute.md](execute.md) §7",
		);
	});

	test("pickup passes --no-land through", () => {
		const pickup = skillFile("pickup", "SKILL.md");
		expect(pickup).toContain("**Usage:** `/dg:pickup [NNN-or-substring] [--no-land | --auto]`");
		expect(pickup).toContain("plus `--no-land` or `--auto` when the person typed it");
	});

	test("plain sdlc keeps its draft-only finish", () => {
		expect(skillFile("sdlc", "references", "finish.md")).not.toContain("/dg:land");
	});
});
