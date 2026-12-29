import { describe, expect, test } from "bun:test";
import { SESSION_ENV_VARS } from "../../common/src/session-id";
import { readRepoFile } from "./test-support";

const skillFile = (...parts: string[]) => readRepoFile("plugins", "dg", "skills", ...parts);

const SDLC = skillFile("sdlc", "SKILL.md");
const SETUP = skillFile("sdlc", "references", "setup.md");
const FINISH = skillFile("sdlc", "references", "finish.md");
const CLEANUP = skillFile("sdlc", "references", "cleanup.md");
const EXECUTE = skillFile("spec", "references", "execute.md");
const FAST = skillFile("spec", "references", "fast.md");
const LAND = skillFile("land", "references", "workflow.md");
const ADDRESS = skillFile("address", "references", "workflow.md");

describe("sdlc cleanup step", () => {
	test("is a required step of the pipeline", () => {
		expect(SDLC).toMatch(/\| 9 \| \*\*Cleanup \(required\)\*\*[^\n]*references\/cleanup\.md \|/);
		expect(SDLC).toContain("A run is not done before step 9 is.");
		expect(SDLC).not.toContain("No cleanup step needed");
	});

	test("is queued when the PR opens, so that a later session still owes it", () => {
		expect(FINISH).toContain('dg stat add "Clean up <slug> after PR/MR <number>" --status queued');
		expect(FINISH).not.toContain("This is also where the run ends");
	});

	test("waits for a merged or closed PR and never treats an approval as final", () => {
		expect(CLEANUP).toContain("dg vcs-provider view-pr <number>");
		expect(CLEANUP).toContain("Its `url` must be equal to `pr_url` of the record, and its `headRefName` to `BRANCH`.");
		expect(CLEANUP).toMatch(/\| Open, approved or not \| [^\n]*Remove nothing/);
		expect(CLEANUP.indexOf("is merged. Remove its worktree")).toBeGreaterThan(CLEANUP.indexOf("| `merged` is true |"));
		expect(CLEANUP).toMatch(/\| Closed, not merged \| [^\n]*[Aa]sk/);
	});

	test("compares the local tip with the merged head before it removes the branch", () => {
		const compare = CLEANUP.indexOf("`headSha`");
		const remove = CLEANUP.indexOf('git worktree remove "$CHECKOUT"');
		expect(compare).toBeGreaterThan(-1);
		expect(compare).toBeLessThan(remove);
		expect(CLEANUP).toContain("Never force a removal without the person's yes.");
	});

	test("confirms that the branch is checked out at the recorded path before it removes it", () => {
		const mapping = CLEANUP.indexOf('git -C "$ORIGIN" worktree list --porcelain');
		expect(mapping).toBeGreaterThan(-1);
		expect(mapping).toBeLessThan(CLEANUP.indexOf('git worktree remove "$CHECKOUT"'));
	});

	test("keeps one record for each PR outside the repo, in both modes", () => {
		const block = CLEANUP.slice(CLEANUP.indexOf("```json\n") + 8);
		const record = JSON.parse(block.slice(0, block.indexOf("```")));
		expect(Object.keys(record).sort()).toEqual(
			["auto_cleanup", "branch", "branch_created", "checkout", "origin_repo", "pr_url", "processes", "result", "scratch", "source", "spec", "stat", "worktree"],
		);
		for (const text of [CLEANUP, LAND]) expect(text).toContain("$(dg stash -s sdlc cleanup-");
		expect(ADDRESS).toContain("$(dg stash -s sdlc)/cleanup-*.json");
		const queue = FINISH.slice(FINISH.indexOf("- h. **Queue the cleanup**"));
		expect(queue).toContain("`-T` mode");
		expect(queue).toContain("(cleanup.md#the-cleanup-record)");
		expect(FAST).toContain("keep step 8h");
		expect(FAST).toContain("Commit them before the push of step 8a");
	});

	test("names each session variable that dg stat reads, in the same order", () => {
		const queue = FINISH.slice(FINISH.indexOf("- h. **Queue the cleanup**"));
		const at = SESSION_ENV_VARS.map((name) => queue.indexOf(`\`${name}\``));
		expect(at).not.toContain(-1);
		expect(at).toEqual([...at].sort((a, b) => a - b));
	});

	test("removes by exact path and never through the command that finds a worktree by name", () => {
		const blocks = CLEANUP.slice(CLEANUP.indexOf("## 9.4"), CLEANUP.indexOf("## 9.5"));
		expect(blocks).toContain("only when `worktree` is `true`");
		expect(blocks).toContain("A paused rebase owns it");
		expect(blocks).toContain("When a process or a job that still runs has its directory in `CHECKOUT`, remove nothing");
		expect(blocks).not.toMatch(/dg worktree remove "/);
		expect(blocks.indexOf("git worktree remove")).toBeLessThan(blocks.indexOf('git update-ref -d "refs/heads/$BRANCH" <headSha>'));
	});

	test("keeps the files of a kept PR and edits no bundle", () => {
		expect(CLEANUP).toContain("`result` `waiting` or `kept` means");
		expect(CLEANUP).toContain("A slice of the spec that is not built yet means the same");
		expect(CLEANUP).toContain("A newer run with the same slug uses the same paths.");
		expect(CLEANUP).not.toContain("dg spec set");
	});

	test("never lets git replace an ignored file in -T mode", () => {
		const commands = CLEANUP.match(/`git (switch|merge) [^`]*`/g) ?? [];
		expect(commands.length).toBe(3);
		for (const command of commands) expect(command).toContain("--no-overwrite-ignore");
	});

	test("asks about ignored files that the removal would delete, without showing contents", () => {
		const check = CLEANUP.slice(CLEANUP.indexOf("## 9.2"), CLEANUP.indexOf("## 9.3"));
		expect(check).toContain("ls-files --others --ignored --exclude-standard");
		expect(check).toContain("Show only paths, never the contents");
		expect(check).toContain("status --porcelain --untracked-files=all");
		expect(CLEANUP.slice(CLEANUP.indexOf("## 9.4"))).toContain("do the checkout, hidden-change and ignored-file checks of 9.2 again now");
		expect(check).toContain("never over a file that exists");
		expect(check).toContain("check-ignore -q");
		expect(check).toContain("`realpath` of that file is not inside `CHECKOUT`");
	});

	test("finds changes that an index flag hides from git status", () => {
		const check = CLEANUP.slice(CLEANUP.indexOf("- **Hidden changes**"), CLEANUP.indexOf("- **Ignored files**"));
		expect(check).toContain('git -C "$CHECKOUT" ls-files -v');
		expect(check).toContain("a lowercase letter or `S`");
		expect(check).toContain("hash-object --path=<file> <file>");
		expect(CLEANUP.slice(CLEANUP.indexOf("## 9.4"))).toContain("do the checkout, hidden-change and ignored-file checks of 9.2 again now");
	});

	test("treats a missing file with an assume-unchanged flag as a change", () => {
		const check = CLEANUP.slice(CLEANUP.indexOf("- **Hidden changes**"), CLEANUP.indexOf("- **Ignored files**"));
		expect(check).toContain("A file with a lowercase letter that is not on disk is a hidden deletion");
		expect(check).toContain("A missing file with `S` is a normal sparse checkout");
	});

	test("lets the last PR stop the processes that an earlier cleanup left", () => {
		const step = CLEANUP.slice(CLEANUP.indexOf("## 9.3"), CLEANUP.indexOf("## 9.4"));
		expect(step).toContain("also take the processes from the `done` records with the same `spec`");
	});

	test("never overwrites the open record of another PR with the same number", () => {
		const record = CLEANUP.slice(CLEANUP.indexOf("## The cleanup record"), CLEANUP.indexOf("```json"));
		expect(record).toContain("another `pr_url` and `result` `waiting`");
		expect(record).toContain("do not overwrite it");
	});

	test("compares the executable bit of a flagged file too", () => {
		const check = CLEANUP.slice(CLEANUP.indexOf("- **Hidden changes**"), CLEANUP.indexOf("- **Ignored files**"));
		expect(check).toContain("its executable bit must match the mode that `ls-files -s` gives");
	});

	test("reports the real error of a failed fast-forward", () => {
		expect(CLEANUP).toContain("when only that command fails, go on, and put the error of git in the report");
		expect(CLEANUP).not.toContain("say in the report that `<default>` has local commits");
	});

	test("lets an idle shell stay in a checkout that is not removed", () => {
		const step = CLEANUP.slice(CLEANUP.indexOf("## 9.4"), CLEANUP.indexOf("## 9.5"));
		expect(step).toContain("When `worktree` is `true`, first move every working directory out of it.");
		expect(step).toContain("In `-T` mode the checkout stays, so an idle shell in it is no reason to wait");
	});

	test("leaves shared processes to a PR that was kept", () => {
		const step = CLEANUP.slice(CLEANUP.indexOf("## 9.3"), CLEANUP.indexOf("## 9.4"));
		expect(step).toContain("When another record with the same `spec` has `result` `waiting` or `kept`");
	});

	test("takes the permission from the record and checks the owner before the delete", () => {
		expect(FINISH).toContain("in `auto_cleanup` the `permissions.auto_cleanup_worktree`");
		expect(CLEANUP).not.toContain("permissions.auto_cleanup_worktree");
		expect(CLEANUP).toContain("A yes to the merge is not one.");
		expect(FAST).toContain("Record who made the branch");
		expect(SETUP).toContain("a resume of the same run");
		expect(CLEANUP).toContain("Then steps 1 to 3 need a yes that names the worktree path and the branch.");
		for (const text of [SETUP, CLEANUP]) expect(text).toContain("`branch_created: true <branch>`");
		expect(CLEANUP.indexOf("`branch_created` is not `true`")).toBeLessThan(CLEANUP.indexOf('git worktree remove "$CHECKOUT"'));
	});

	test("waits while another open PR uses the same branch", () => {
		const other = CLEANUP.indexOf("**Other open PRs/MRs**");
		expect(other).toBeGreaterThan(CLEANUP.indexOf("## 9.2"));
		expect(other).toBeLessThan(CLEANUP.indexOf("## 9.3"));
	});

	test("keeps a remote branch that moved after the merge", () => {
		const remote = CLEANUP.slice(CLEANUP.indexOf("4. **Remote branch**"), CLEANUP.indexOf("## 9.5"));
		expect(remote).toContain("compare its commit with `headSha`");
		expect(remote).toContain("as its head or its base");
		expect(remote).toContain('--force-with-lease="refs/heads/$BRANCH:<headSha>"');
	});

	test("moves the recorded checkout and not the main one in -T mode", () => {
		expect(CLEANUP).toContain("Run these in `CHECKOUT`");
		expect(CLEANUP).toContain("still lists `CHECKOUT` on `BRANCH`");
		expect(CLEANUP).toContain("git switch --no-overwrite-ignore --detach origin/<default>");
	});

	test("keeps a branch that is older than the run, and stays queued while waiting", () => {
		expect(CLEANUP).toContain("`auto_cleanup` does not cover it.");
		expect(CLEANUP).toContain("leave the record and the checklist item as they are");
		expect(CLEANUP).toContain("A worktree still has it checked out, `CHECKOUT` included: stop with `waiting`");
	});

	test("runs once and needs no check for what the person kept", () => {
		expect(CLEANUP).toContain("stop, and do not ask again");
		expect(CLEANUP).toContain("--git-common-dir");
		expect(CLEANUP).toContain("for each record with `source` `spec`, also in a later try, show the worktree path and the branch, and always ask");
		expect(CLEANUP).toContain("needs no check");
		expect(EXECUTE).toContain("If merged with no `cleanup:` block, run it now.");
	});

	test("stops only what the run started", () => {
		expect(CLEANUP).toContain("Stop only what this run started");
		expect(CLEANUP).toContain("leave the others for the last PR/MR");
		expect(CLEANUP).toContain("ask before you cancel it, also with `auto_cleanup`");
		expect(CLEANUP).toContain("ps -o lstart= -p <pid>");
		expect(CLEANUP).toContain("Close a browser session only when its name is in `processes`");
		expect(FINISH).toContain("List in `processes` each server, watcher, container and job");
		expect(CLEANUP).toContain('dg bg prune --cwd "$CHECKOUT" --session <stat.session>');
	});

	test("ends with a check and a report that names what stayed", () => {
		expect(CLEANUP).toContain("cleanup: <done|waiting|kept>");
	});
});

describe("skills that end a run", () => {
	test("spec runs the cleanup right after a merge", () => {
		expect(EXECUTE).toContain("(../../sdlc/references/cleanup.md)");
		expect(EXECUTE).not.toContain("removes the worktree in a later session");
		expect(FAST).toContain("(../../sdlc/references/cleanup.md)");
	});

	test("land runs the cleanup after a merge when a run owns the PR", () => {
		expect(LAND).toContain("(../../sdlc/references/cleanup.md)");
		expect(LAND).toContain("For a record that is `done` or `kept`, print that result and suggest nothing.");
	});

	test("address uses only the record of its target PR", () => {
		expect(ADDRESS).toContain("Never use the record of another PR");
		expect(ADDRESS).toContain("when there is exactly one");
		expect(ADDRESS).toContain("Only with no target PR, a spec whose `worktree.path` is `pwd` also matches");
	});

	test("address skips the cleanup for a local review and never asks about another run", () => {
		const phase = ADDRESS.slice(ADDRESS.indexOf("## Phase 0.25"), ADDRESS.indexOf("## Phase 0.5"));
		expect(phase).toContain("Skip this phase when `localOnly` is true.");
		expect(phase).not.toContain("ask which");
	});

	test("address sends a closed PR to the cleanup too", () => {
		expect(ADDRESS).toMatch(/`CLOSED` \(any letter case\) → run the \[required cleanup\]/);
	});

	test("address uses the same cleanup and keeps no copy of it", () => {
		expect(ADDRESS).toContain("(../../sdlc/references/cleanup.md)");
		expect(ADDRESS).not.toContain('worktree remove "$worktree.path"');
	});
});
