import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isReleaseCommit } from "../../../scripts/release-version";
import { SUPPORTED_PLATFORMS } from "./supported-platforms";
import { readRepoFile } from "./test-support";
import {
	createStepSandbox,
	findStep,
	jobNeeds,
	parseWorkflow,
	type StepSandbox,
	type WorkflowJob,
	type WorkflowStep,
	stepText,
	workflowFiles,
	workflowText,
} from "./workflow-support";

const STEP = {
	tag: "Look for an existing tag",
	stale: "Refuse to cut a release from a stale commit",
	tagged: "Check out the tagged release commit",
	stamp: "Stamp the release version",
	changelog: "Write the changelog entry",
	commit: "Commit the release as dg-release",
	push: "Push the release commit and tag together",
	notes: "Extract the release notes from the changelog",
	chat: "Package the chat skills",
	assets: "Add the bootstrap scripts and checksums",
	publish: "Publish the release",
	latest: "Move the latest tag to the release commit",
} as const;

const BUILD_JOBS = ["build-bundle", "build-ext"];
const BOT = "dg-release";
const BOT_EMAIL = "dante+release@detailedghost.com";

const text = workflowText("release.yml");
const workflow = parseWorkflow("release.yml");
const releaseJob = workflow.jobs.release;
const step = (name: string) => findStep(releaseJob, name);

function grantsWrite(source: string): boolean {
	return /\bcontents:\s*write\b|\bwrite-all\b/.test(source);
}

function forkReachable(source: string): boolean {
	return /\b(pull_request_target|issue_comment|workflow_run)\b/.test(source);
}

function withSandbox(body: (sandbox: StepSandbox) => void): void {
	const sandbox = createStepSandbox();
	try {
		body(sandbox);
	} finally {
		sandbox.cleanup();
	}
}

function ghCalls(sandbox: StepSandbox): string[] {
	return readFileSync(sandbox.ghLog, "utf8").split("\n").filter(Boolean);
}

describe("only the release job can write to the repository", () => {
	test("the workflow grants read access by default", () => {
		expect(workflow.permissions).toEqual({ contents: "read" });
	});

	test("the release job is the only job with contents: write", () => {
		const grants: Record<string, Record<string, string>> = {
			release: { contents: "write" },
			"dispatch-patches": { actions: "write" },
			"request-retry": { actions: "write" },
		};
		expect(releaseJob.permissions).toEqual(grants.release);
		for (const [id, job] of Object.entries(workflow.jobs)) {
			expect([id, job.permissions ?? { contents: "read" }]).toEqual([
				id,
				grants[id] ?? { contents: "read" },
			]);
		}
		expect(text.match(/:\s*write\b/g)?.length).toBe(Object.keys(grants).length);
		expect(text).not.toContain("write-all");
	});

	test("the dispatch-patches job only starts the patches workflow", () => {
		const commands = (workflow.jobs["dispatch-patches"]?.steps ?? []).map((s) => s.run ?? "");
		expect(commands).toEqual([expect.stringMatching(/^gh workflow run release-patches\.yml /)]);
	});

	test("the release job runs no install, so no dependency script sees the write token", () => {
		const commands = (releaseJob.steps ?? [])
			.map((s) => s.run ?? "")
			.join("\n");

		expect(commands).not.toContain("bun install");
		expect(commands).not.toContain("npm ");
	});
});

describe("a job that never got a runner is retried", () => {
	const request = workflow.jobs["request-retry"] as WorkflowJob;

	test("the retry request waits for every other job", () => {
		const others = Object.keys(workflow.jobs).filter((id) => id !== "request-retry");

		expect(jobNeeds(request).sort()).toEqual(others.sort());
	});

	test("it asks after a failed or canceled job, never on a dry run", () => {
		expect(request.if).toContain("always()");
		expect(request.if).not.toContain("cancelled()");
		expect(request.if).toContain("!inputs.dry_run");
		expect(request.if).toContain("contains(needs.*.result, 'failure')");
		expect(request.if).toContain("contains(needs.*.result, 'cancelled')");
	});

	test("it also asks when a needed release did not succeed, whatever result its needs report", () => {
		expect(request.if).toContain(
			"(needs.detect.outputs.mode != 'skip' && needs.release.result != 'success')",
		);
	});

	test("it only starts the retry workflow", () => {
		const commands = (request.steps ?? []).map((s) => s.run ?? "");

		expect(commands).toEqual([expect.stringMatching(/^gh workflow run release-retry\.yml /)]);
	});

	test("the retry workflow checks out no ref from the run it judges", () => {
		const source = workflowText("release-retry.yml");

		expect(source).not.toContain("ref:");
		expect(source).toContain("persist-credentials: false");
	});
});

describe("no workflow hands a write token to a fork-reachable trigger", () => {
	test("the guard flags each risky combination and passes a safe one", () => {
		const write = "permissions:\n  contents: write\n";

		expect(
			grantsWrite(write) &&
				forkReachable(`on:\n  pull_request_target:\n${write}`),
		).toBe(true);
		expect(
			grantsWrite(write) && forkReachable(`on:\n  issue_comment:\n${write}`),
		).toBe(true);
		expect(
			grantsWrite(write) && forkReachable(`on:\n  workflow_run:\n${write}`),
		).toBe(true);
		expect(
			grantsWrite("permissions: write-all") &&
				forkReachable("on: workflow_run"),
		).toBe(true);
		expect(grantsWrite(write) && forkReachable("on:\n  push:\n")).toBe(false);
		expect(grantsWrite("permissions:\n  contents: read\n")).toBe(false);
	});

	for (const name of workflowFiles()) {
		test(`${name} does not combine contents: write with pull_request_target, issue_comment or workflow_run`, () => {
			const source = workflowText(name);

			expect(grantsWrite(source) && forkReachable(source)).toBe(false);
		});
	}
});

describe("every workflow is valid YAML and pins every action by commit", () => {
	for (const name of workflowFiles()) {
		test(`${name} parses and pins each external action to a full sha with a version comment`, () => {
			expect(() => parseWorkflow(name)).not.toThrow();

			const uses = workflowText(name)
				.split("\n")
				.filter((line) => /^\s*(- )?uses:/.test(line))
				.filter((line) => !/uses:\s*\.\//.test(line));
			for (const line of uses) {
				expect(line).toMatch(/uses:\s*\S+@[0-9a-f]{40} # v\d/);
			}
		});
	}
});

describe("the release job pushes with the deploy key that bypasses the master ruleset", () => {
	test("only the release job checks out with RELEASE_DEPLOY_KEY", () => {
		const workflow = parseWorkflow("release.yml");
		const users = Object.entries(workflow.jobs)
			.filter(([, job]) =>
				(job.steps ?? []).some((s) => JSON.stringify(s.with ?? {}).includes("RELEASE_DEPLOY_KEY")),
			)
			.map(([id]) => id);
		expect(users).toEqual(["release"]);
		const checkout = (workflow.jobs.release.steps ?? []).find((s) =>
			String(s.uses ?? "").startsWith("actions/checkout@"),
		);
		expect(checkout?.with?.["ssh-key"]).toBe("${{ secrets.RELEASE_DEPLOY_KEY }}");
		expect(checkout?.with?.["persist-credentials"]).toBe(true);
	});
});

describe("the release workflow changes no repository settings", () => {
	test("it never touches rulesets, branch protection or repo settings", () => {
		expect(text).not.toContain("rulesets");
		expect(text).not.toContain("protection");
		expect(text).not.toContain("gh repo edit");
	});
});

describe("every part is stamped with the release version before it is built", () => {
	for (const id of BUILD_JOBS) {
		test(`${id} stamps the version, then installs`, () => {
			const steps = workflow.jobs[id].steps ?? [];
			const stampAt = steps.findIndex((s) => s.name === STEP.stamp);
			const installAt = steps.findIndex((s) => /bun install/.test(s.run ?? ""));

			expect(stampAt).toBeGreaterThan(-1);
			expect(installAt).toBeGreaterThan(stampAt);
			expect(steps[stampAt].run).toContain(
				"scripts/release-version.ts stamp --version",
			);
			expect(steps[stampAt].env?.VERSION).toBe(
				"${{ needs.detect.outputs.version }}",
			);
		});
	}

	test("the release job stamps the same way before it commits", () => {
		expect(step(STEP.stamp).run).toContain(
			"scripts/release-version.ts stamp --version",
		);
	});

	test("the extension build ships both browser zips under the stamped version", () => {
		const upload = (workflow.jobs["build-ext"].steps ?? []).find((s) =>
			s.uses?.startsWith("actions/upload-artifact@"),
		);
		const paths = String(upload?.with?.path);

		expect(paths).toContain(
			"dg-ai-extension-${{ needs.detect.outputs.version }}-chrome.zip",
		);
		expect(paths).toContain(
			"dg-ai-extension-${{ needs.detect.outputs.version }}-firefox.zip",
		);
	});
});

describe("the release is cut in one fixed order and recovers only forward", () => {
	test("detect, stale check, stamp, changelog, commit, push, notes, assets, publish, latest", () => {
		const names = (releaseJob.steps ?? []).map((s) => s.name);
		const order = [
			STEP.tag,
			STEP.stale,
			STEP.stamp,
			STEP.changelog,
			STEP.commit,
			STEP.push,
			STEP.notes,
			STEP.chat,
			STEP.assets,
			STEP.publish,
			STEP.latest,
		].map((name) => names.indexOf(name));

		expect(order.every((at) => at > -1)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
	});

	test("the steps that write a commit run only when the tag is new", () => {
		for (const name of [
			STEP.stale,
			STEP.stamp,
			STEP.changelog,
			STEP.commit,
			STEP.push,
		]) {
			expect(step(name).if).toBe("steps.tag.outputs.exists == 'false'");
		}
		expect(step(STEP.tagged).if).toBe("steps.tag.outputs.exists == 'true'");
	});

	test("the changelog and the notes read the commits since the previous release, not the stamped version", () => {
		expect(step(STEP.changelog).run).toContain('--from "$PREVIOUS_TAG"');
		expect(releaseJob.env?.PREVIOUS_TAG).toBe(
			"${{ needs.detect.outputs.previous_tag }}",
		);
	});

	test("the commit and the tag land on master in one atomic push, never forced", () => {
		expect(step(STEP.push).run).toContain(
			'git push --atomic origin HEAD:master "refs/tags/${TAG}"',
		);
	});

	test("no git push is forced except the move of the latest tag", () => {
		const pushes = text.split("\n").filter((line) => /git push/.test(line));

		expect(pushes.length).toBeGreaterThanOrEqual(2);
		for (const line of pushes) {
			expect(line).not.toMatch(/--force|\s-f\b|--mirror|--delete/);
			if (line.includes("+")) expect(line).toContain(":refs/tags/latest");
		}
		expect(text).not.toMatch(/git (tag|branch) .*(-f\b|--force)/);
	});

	test("no step deletes a tag", () => {
		expect(text).not.toContain("--cleanup-tag");
		expect(text).not.toMatch(/git tag (-d|--delete)/);
		expect(text).not.toMatch(/git push [^\n]*(--delete|\s:refs\/)/);
		expect(text).not.toContain("git/refs/tags");
		for (const line of text.split("\n").filter((l) => l.includes("DELETE"))) {
			expect(line).toContain("/releases/");
		}
	});

	test("the release is created as a draft, then published and marked latest in one call", () => {
		const publish = step(STEP.publish).run ?? "";
		const create = publish.indexOf("gh release create");
		const edit = publish.indexOf(
			'gh release edit "$TAG" --draft=false --latest',
		);

		expect(publish).toContain("--draft");
		expect(create).toBeGreaterThan(-1);
		expect(edit).toBeGreaterThan(create);
	});

	test("the release commit message matches the loop guard", () => {
		const message = /--message "(chore\(release\): cut \$\{VERSION\})"/.exec(
			step(STEP.commit).run ?? "",
		)?.[1];

		expect(message).toBeDefined();
		expect(
			isReleaseCommit((message ?? "").replace("${VERSION}", "1.22.0")),
		).toBe(true);
	});

	test("the bot identity is set for both author and committer", () => {
		const commit = step(STEP.commit).run ?? "";

		expect(commit).toContain(`git config user.name ${BOT}`);
		expect(commit).toContain(`git config user.email ${BOT_EMAIL}`);
	});
});

describe("the release carries every part, with one SHA256SUMS over all of it", () => {
	test("both bootstrap scripts and the checksums join the build output before the upload", () => {
		const assets = step(STEP.assets).run ?? "";

		expect(assets).toContain("pkg/skills-cli/bootstrap.sh");
		expect(assets).toContain("pkg/skills-cli/bootstrap.ps1");
		expect(assets.indexOf("bootstrap.ps1")).toBeLessThan(
			assets.indexOf("SHA256SUMS"),
		);
		expect(step(STEP.publish).run).toContain("dist/*");
	});

	test("every build output reaches the release job through one merged download", () => {
		const download = (releaseJob.steps ?? []).find((s) =>
			s.uses?.startsWith("actions/download-artifact@"),
		);

		expect(download?.with?.path).toBe("dist");
		expect(download?.with?.["merge-multiple"]).toBe(true);
	});

	test("the checksums cover each file and are not listed in themselves", () => {
		withSandbox((sandbox) => {
			mkdirSync(join(sandbox.work, "pkg", "skills-cli"), { recursive: true });
			mkdirSync(join(sandbox.work, "dist"));
			writeFileSync(join(sandbox.work, "pkg/skills-cli/bootstrap.sh"), "sh\n");
			writeFileSync(
				join(sandbox.work, "pkg/skills-cli/bootstrap.ps1"),
				"ps1\n",
			);
			writeFileSync(join(sandbox.work, "dist/dg-skills-linux-x64"), "bin\n");
			writeFileSync(
				join(sandbox.work, "dist/dg-ai-extension-1.22.0-chrome.zip"),
				"zip\n",
			);

			const result = sandbox.run(step(STEP.assets));
			const sums = readFileSync(
				join(sandbox.work, "dist", "SHA256SUMS"),
				"utf8",
			);
			const named = sums
				.split("\n")
				.filter(Boolean)
				.map((line) => line.split(/\s+/)[1]);

			expect(result.code, result.stderr).toBe(0);
			expect(named.sort()).toEqual([
				"bootstrap.ps1",
				"bootstrap.sh",
				"dg-ai-extension-1.22.0-chrome.zip",
				"dg-skills-linux-x64",
			]);
			const verify = Bun.spawnSync(["sha256sum", "--check", "SHA256SUMS"], {
				cwd: join(sandbox.work, "dist"),
			});
			expect(verify.exitCode).toBe(0);
		});
	});

	test("the release page shows the changelog entry of this version and nothing else", () => {
		withSandbox((sandbox) => {
			writeFileSync(
				join(sandbox.work, "CHANGELOG.md"),
				[
					"# Changelog",
					"",
					"## v1.23.0 (2026-11-02)",
					"",
					"### Fixes",
					"",
					"- newer",
					"",
					"## v1.22.0 (2026-10-28)",
					"",
					"### Features",
					"",
					"- this one",
					"",
					"## v1.21.1 (2026-10-01)",
					"",
					"- older",
					"",
				].join("\n"),
			);

			const result = sandbox.run(step(STEP.notes), { VERSION: "1.22.0" });
			const notes = readFileSync(join(sandbox.root, "tmp", "notes.md"), "utf8");

			expect(result.code, result.stderr).toBe(0);
			expect(notes).toContain("- this one");
			expect(notes).not.toContain("newer");
			expect(notes).not.toContain("older");
			expect(sandbox.run(step(STEP.notes), { VERSION: "9.9.9" }).code).not.toBe(
				0,
			);
		});
	});
});

describe("the commit, the tag and the push behave as one release", () => {
	const env = { VERSION: "1.22.0", TAG: "v1.22.0" };

	test("the bot commits the stamp and the changelog, and tags that commit", () => {
		withSandbox((sandbox) => {
			writeFileSync(join(sandbox.work, "README.md"), "stamped\n");
			writeFileSync(join(sandbox.work, "CHANGELOG.md"), "# Changelog\n");

			expect(sandbox.run(step(STEP.commit), env).code).toBe(0);

			const [author, authorEmail, committer, committerEmail, subject] = sandbox
				.git(["log", "-1", "--format=%an|%ae|%cn|%ce|%s"])
				.split("|");
			expect([author, authorEmail, committer, committerEmail]).toEqual([
				BOT,
				BOT_EMAIL,
				BOT,
				BOT_EMAIL,
			]);
			expect(isReleaseCommit(subject)).toBe(true);
			expect(
				sandbox
					.git(["show", "--name-only", "--format=", "HEAD"])
					.split("\n")
					.sort(),
			).toEqual(["CHANGELOG.md", "README.md"]);
			expect(sandbox.git(["rev-parse", "v1.22.0^{commit}"])).toBe(
				sandbox.git(["rev-parse", "HEAD"]),
			);
		});
	});

	test("one push moves master and creates the tag together", () => {
		withSandbox((sandbox) => {
			writeFileSync(join(sandbox.work, "CHANGELOG.md"), "# Changelog\n");
			sandbox.run(step(STEP.commit), env);

			const result = sandbox.run(step(STEP.push), env);
			const head = sandbox.git(["rev-parse", "HEAD"]);

			expect(result.code, result.stderr).toBe(0);
			expect(
				sandbox.git([
					"--git-dir",
					sandbox.origin,
					"rev-parse",
					"refs/heads/master",
				]),
			).toBe(head);
			expect(
				sandbox.git([
					"--git-dir",
					sandbox.origin,
					"rev-parse",
					"refs/tags/v1.22.0^{commit}",
				]),
			).toBe(head);
		});
	});

	test("when master moved, the push fails and leaves no tag and no lost commit", () => {
		withSandbox((sandbox) => {
			writeFileSync(join(sandbox.work, "CHANGELOG.md"), "# Changelog\n");
			sandbox.run(step(STEP.commit), env);

			const other = sandbox.cloneOrigin("other");
			writeFileSync(join(other, "other.txt"), "newer\n");
			sandbox.git(["add", "other.txt"], other);
			sandbox.git(["commit", "--message", "feat(other): move master"], other);
			sandbox.git(["push", "origin", "HEAD:refs/heads/master"], other);
			const moved = sandbox.git(["rev-parse", "HEAD"], other);

			expect(sandbox.run(step(STEP.push), env).code).not.toBe(0);
			expect(
				sandbox.git([
					"--git-dir",
					sandbox.origin,
					"rev-parse",
					"refs/heads/master",
				]),
			).toBe(moved);
			expect(
				sandbox.git(["--git-dir", sandbox.origin, "tag", "--list", "v1.22.0"]),
			).toBe("");
		});
	});

	test("the stale check fails when master is not the commit this run started from", () => {
		withSandbox((sandbox) => {
			const start = sandbox.git(["rev-parse", "HEAD"]);
			const run = { MODE: "release", TAG: "v1.22.0", GITHUB_SHA: start };

			expect(sandbox.run(step(STEP.stale), run).code).toBe(0);

			const other = sandbox.cloneOrigin("other");
			writeFileSync(join(other, "other.txt"), "newer\n");
			sandbox.git(["add", "other.txt"], other);
			sandbox.git(["commit", "--message", "fix(other): move master"], other);
			sandbox.git(["push", "origin", "HEAD:refs/heads/master"], other);

			const stale = sandbox.run(step(STEP.stale), run);
			expect(stale.code).not.toBe(0);
			expect(stale.stderr + stale.stdout).toContain("No tag was created");
		});
	});

	test("a republish with no tag fails, since there is nothing to republish", () => {
		withSandbox((sandbox) => {
			const start = sandbox.git(["rev-parse", "HEAD"]);
			const result = sandbox.run(step(STEP.stale), {
				MODE: "republish",
				TAG: "v1.22.0",
				GITHUB_SHA: start,
			});

			expect(result.code).not.toBe(0);
		});
	});

	test("the tagged commit must be the release commit for this version", () => {
		withSandbox((sandbox) => {
			const start = sandbox.git(["rev-parse", "HEAD"]);
			const run = { ...env, MODE: "release", GITHUB_SHA: start };
			sandbox.git(["tag", "v1.22.0"]);
			const wrong = sandbox.run(step(STEP.tagged), run);

			writeFileSync(join(sandbox.work, "CHANGELOG.md"), "# Changelog\n");
			sandbox.run(step(STEP.commit), { VERSION: "1.22.0", TAG: "v1.22.1" });
			sandbox.git(["tag", "--force", "v1.22.0", "HEAD"]);
			const right = sandbox.run(step(STEP.tagged), run);

			expect(wrong.code).not.toBe(0);
			expect(right.code, right.stderr).toBe(0);
		});
	});

	test("the latest tag moves to the release commit and nothing else is forced", () => {
		withSandbox((sandbox) => {
			const first = sandbox.git(["rev-parse", "HEAD"]);
			sandbox.git(["tag", "v1.0.1"]);
			expect(sandbox.run(step(STEP.latest), { TAG: "v1.0.1" }).code).toBe(0);
			const latest = () =>
				sandbox.git([
					"--git-dir",
					sandbox.origin,
					"rev-parse",
					"refs/tags/latest^{commit}",
				]);
			expect(latest()).toBe(first);

			writeFileSync(join(sandbox.work, "next.txt"), "next\n");
			sandbox.git(["add", "next.txt"]);
			sandbox.git(["commit", "--message", "chore(release): cut 1.0.2"]);
			sandbox.git(["tag", "v1.0.2"]);
			const second = sandbox.git(["rev-parse", "HEAD"]);
			const master = sandbox.git([
				"--git-dir",
				sandbox.origin,
				"rev-parse",
				"refs/heads/master",
			]);

			expect(sandbox.run(step(STEP.latest), { TAG: "v1.0.2" }).code).toBe(0);
			expect(latest()).toBe(second);
			expect(
				sandbox.git([
					"--git-dir",
					sandbox.origin,
					"rev-parse",
					"refs/heads/master",
				]),
			).toBe(master);
		});
	});
});

describe("an older release never moves latest backward", () => {
	function originRef(sandbox: StepSandbox, ref: string): string {
		return sandbox.git(["--git-dir", sandbox.origin, "rev-parse", ref]);
	}

	function tagTwoReleases(
		sandbox: StepSandbox,
		older: string,
		newer: string,
	): { first: string; second: string } {
		const first = sandbox.git(["rev-parse", "HEAD"]);
		sandbox.git(["tag", older]);
		writeFileSync(join(sandbox.work, "next.txt"), "next\n");
		sandbox.git(["add", "next.txt"]);
		sandbox.git(["commit", "--message", "chore(release): cut next"]);
		sandbox.git(["tag", newer]);
		sandbox.git(["tag", "skills-v9.9.9"]);
		return { first, second: sandbox.git(["rev-parse", "HEAD"]) };
	}

	test("rerunning an older release leaves the latest tag on the newest release", () => {
		withSandbox((sandbox) => {
			const { second } = tagTwoReleases(sandbox, "v1.0.1", "v1.0.2");
			expect(sandbox.run(step(STEP.latest), { TAG: "v1.0.2" }).code).toBe(0);

			const result = sandbox.run(step(STEP.latest), { TAG: "v1.0.1" });

			expect(result.code, result.stderr).toBe(0);
			expect(originRef(sandbox, "refs/tags/latest^{commit}")).toBe(second);
		});
	});

	test("rerunning the newest release still moves the latest tag", () => {
		withSandbox((sandbox) => {
			const { first, second } = tagTwoReleases(sandbox, "v1.0.1", "v1.0.2");
			sandbox.git(["push", "origin", `${first}:refs/tags/latest`]);
			expect(originRef(sandbox, "refs/tags/latest^{commit}")).toBe(first);

			const result = sandbox.run(step(STEP.latest), { TAG: "v1.0.2" });

			expect(result.code, result.stderr).toBe(0);
			expect(originRef(sandbox, "refs/tags/latest^{commit}")).toBe(second);
		});
	});

	test("versions compare as numbers, so v1.10.0 is newer than v1.9.0", () => {
		withSandbox((sandbox) => {
			const { second } = tagTwoReleases(sandbox, "v1.9.0", "v1.10.0");

			expect(sandbox.run(step(STEP.latest), { TAG: "v1.9.0" }).code).toBe(0);
			expect(
				sandbox.git(["--git-dir", sandbox.origin, "tag", "--list", "latest"]),
			).toBe("");

			expect(sandbox.run(step(STEP.latest), { TAG: "v1.10.0" }).code).toBe(0);
			expect(originRef(sandbox, "refs/tags/latest^{commit}")).toBe(second);
		});
	});
});

describe("a rerun accepts a tag only when its own commit produced it", () => {
	const env = { VERSION: "1.22.0", TAG: "v1.22.0" };

	function cutRelease(sandbox: StepSandbox): {
		older: string;
		start: string;
		release: string;
	} {
		const older = sandbox.git(["rev-parse", "HEAD"]);
		writeFileSync(join(sandbox.work, "fix.txt"), "fix\n");
		sandbox.git(["add", "fix.txt"]);
		sandbox.git(["commit", "--message", "fix(other): newer fix"]);
		const start = sandbox.git(["rev-parse", "HEAD"]);
		writeFileSync(join(sandbox.work, "CHANGELOG.md"), "# Changelog\n");
		sandbox.run(step(STEP.commit), env);
		return { older, start, release: sandbox.git(["rev-parse", "HEAD"]) };
	}

	test("a release run takes the tag whose parent is the commit it started from", () => {
		withSandbox((sandbox) => {
			const { start } = cutRelease(sandbox);

			const result = sandbox.run(step(STEP.tagged), {
				...env,
				MODE: "release",
				GITHUB_SHA: start,
			});

			expect(result.code, result.stderr + result.stdout).toBe(0);
		});
	});

	test("an older failed run that computes the same version refuses the tag a later run created", () => {
		withSandbox((sandbox) => {
			const { older } = cutRelease(sandbox);

			const result = sandbox.run(step(STEP.tagged), {
				...env,
				MODE: "release",
				GITHUB_SHA: older,
			});

			expect(result.code).not.toBe(0);
			expect(result.stderr + result.stdout).toContain("different commit");
		});
	});

	test("a republish run takes the tag on its own commit and refuses a tag on any other", () => {
		withSandbox((sandbox) => {
			const { start, release } = cutRelease(sandbox);

			const own = sandbox.run(step(STEP.tagged), {
				...env,
				MODE: "republish",
				GITHUB_SHA: release,
			});
			const other = sandbox.run(step(STEP.tagged), {
				...env,
				MODE: "republish",
				GITHUB_SHA: start,
			});

			expect(own.code, own.stderr + own.stdout).toBe(0);
			expect(other.code).not.toBe(0);
			expect(other.stderr + other.stdout).toContain("different commit");
		});
	});
});

describe("publishing is a draft first, then one call that publishes and marks latest", () => {
	function prepare(sandbox: StepSandbox): { target: string; files: string[] } {
		sandbox.git(["tag", "v1.22.0"]);
		mkdirSync(join(sandbox.work, "dist"));
		const files = ["dg-skills-linux-x64", "bootstrap.sh", "SHA256SUMS"];
		for (const name of files)
			writeFileSync(join(sandbox.work, "dist", name), `${name}\n`);
		writeFileSync(join(sandbox.root, "tmp", "notes.md"), "notes\n");
		return { target: sandbox.git(["rev-parse", "HEAD"]), files };
	}

	const env = { TAG: "v1.22.0" };

	test("a fresh release uploads every file to a draft, then publishes it as latest", () => {
		withSandbox((sandbox) => {
			const { target, files } = prepare(sandbox);

			const result = sandbox.run(step(STEP.publish), env);
			const calls = ghCalls(sandbox);
			const create = calls.findIndex((call) =>
				call.startsWith("release create v1.22.0"),
			);
			const edit = calls.findIndex(
				(call) => call === "release edit v1.22.0 --draft=false --latest",
			);

			expect(result.code, result.stderr).toBe(0);
			expect(create).toBeGreaterThan(-1);
			expect(edit).toBeGreaterThan(create);
			expect(calls[create]).toContain("--draft");
			expect(calls[create]).toContain(`--target ${target}`);
			for (const name of files) expect(calls[create]).toContain(`dist/${name}`);
			expect(calls.some((call) => call.includes("DELETE"))).toBe(false);
		});
	});

	test("an older release is published without the latest mark when a newer release exists", () => {
		withSandbox((sandbox) => {
			prepare(sandbox);
			sandbox.git(["tag", "v1.23.0"]);
			sandbox.git(["tag", "skills-v9.9.9"]);

			const result = sandbox.run(step(STEP.publish), env);
			const edits = ghCalls(sandbox).filter((call) =>
				call.startsWith("release edit"),
			);

			expect(result.code, result.stderr).toBe(0);
			expect(edits).toEqual(["release edit v1.22.0 --draft=false --latest=false"]);
		});
	});

	test("a leftover draft is deleted first, and only the draft", () => {
		withSandbox((sandbox) => {
			prepare(sandbox);

			const result = sandbox.run(step(STEP.publish), {
				...env,
				STUB_DRAFTS: "11 12",
			});
			const calls = ghCalls(sandbox);
			const lastDelete = calls
				.map((c) => c.includes("DELETE"))
				.lastIndexOf(true);
			const create = calls.findIndex((call) =>
				call.startsWith("release create"),
			);

			expect(result.code, result.stderr).toBe(0);
			expect(calls.filter((call) => call.includes("DELETE"))).toEqual([
				"api --method DELETE repos/owner/repo/releases/11",
				"api --method DELETE repos/owner/repo/releases/12",
			]);
			expect(create).toBeGreaterThan(lastDelete);
		});
	});

	test("an already published release is left alone", () => {
		withSandbox((sandbox) => {
			prepare(sandbox);

			const result = sandbox.run(step(STEP.publish), {
				...env,
				STUB_PUBLISHED: "v1.22.0",
			});
			const calls = ghCalls(sandbox);

			expect(result.code, result.stderr).toBe(0);
			expect(calls.some((call) => call.startsWith("release create"))).toBe(
				false,
			);
			expect(calls.some((call) => call.startsWith("release edit"))).toBe(false);
		});
	});
});

describe("the step text names its release parts the same way the install code reads them", () => {
	test("the release page title and the tag are both vX.Y.Z", () => {
		expect(step(STEP.publish).run).toContain('--title "$TAG"');
		expect(releaseJob.env?.TAG).toBe("v${{ needs.detect.outputs.version }}");
		expect(stepText(step(STEP.publish))).not.toContain("skills-v");
	});
});

const VERSION_EXPR = "${{ needs.detect.outputs.version }}";
const COMPILED_ASSETS = [
	"dg-linux-x64",
	"dg-linux-x64-baseline",
	"dg-linux-arm64",
	"dg-darwin-x64",
	"dg-darwin-arm64",
	"dg-windows-x64.exe",
	"dg-windows-x64-baseline.exe",
	"dg-windows-arm64.exe",
];
const FRONT_ASSETS = [
	"dg-front-linux-x64",
	"dg-front-linux-arm64",
	"dg-front-osx-x64",
	"dg-front-osx-arm64",
	"dg-front-win-x64.exe",
	"dg-front-win-arm64.exe",
];
const SQLITE_ASSETS = [
	"dg-sqlite-linux-x64.so",
	"dg-sqlite-linux-arm64.so",
	"dg-sqlite-osx-x64.dylib",
	"dg-sqlite-osx-arm64.dylib",
	"dg-sqlite-win-x64.dll",
	"dg-sqlite-win-arm64.dll",
];
const COMPANION_ASSETS = ["dg-pw-<v>.tar.zst", "dg-db-<v>.tar.zst"];
const COMPRESSED_ASSETS = [...COMPILED_ASSETS, ...FRONT_ASSETS].flatMap((name) => [`${name}.zst`, `${name}.gz`]);
const DOCUMENTED_ASSETS = [
	"dg-ai-extension-<v>-chrome.zip",
	"dg-ai-extension-<v>-firefox.zip",
	"SHA256SUMS",
	"bootstrap.ps1",
	"bootstrap.sh",
	"dg-demo-narration-<v>.zip",
	"dg-lib-<v>.tar.gz",
	"dg-chat-skills-<v>.zip",
	"runtime.json",
	...COMPANION_ASSETS,
	...COMPILED_ASSETS,
	...FRONT_ASSETS,
	...SQLITE_ASSETS,
	...COMPRESSED_ASSETS,
];

function frontUploads(): string[] {
	const job = workflow.jobs["build-front"] as WorkflowJob;
	const upload = (job.steps ?? []).find((s) => s.uses?.startsWith("actions/upload-artifact@"));
	const lines = String(upload?.with?.path ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
	return (job.strategy?.matrix?.include ?? []).flatMap((entry) =>
		lines.map(
			(line) =>
				line
					.replaceAll("${{ matrix.rid }}", entry.rid ?? "")
					.replaceAll("${{ matrix.ext }}", entry.ext ?? "")
					.replaceAll("${{ matrix.sqlite_ext }}", String(entry.sqlite_ext ?? ""))
					.split("/")
					.pop() ?? "",
		),
	);
}

function uploadedNames(jobId: string): string[] {
	const upload = (workflow.jobs[jobId]?.steps ?? []).find((s) =>
		s.uses?.startsWith("actions/upload-artifact@"),
	);
	return String(upload?.with?.path ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((path) => (path.split("/").pop() ?? "").replaceAll(VERSION_EXPR, "<v>"));
}

const SMOKE_ACTION = "./.github/actions/smoke-compiled-dg";
const smokeActionRuns = (
	Bun.YAML.parse(readRepoFile(".github", "actions", "smoke-compiled-dg", "action.yml")) as { runs: { steps: WorkflowStep[] } }
).runs.steps
	.map((s) => s.run ?? "")
	.join("\n");

function smokeJobIds(): string[] {
	return Object.keys(workflow.jobs).filter((id) => id.startsWith("smoke"));
}

describe("the release builds one bundle and smokes it on all six platforms", () => {
	test("exactly one job builds the bundle and no per-binary build job remains", () => {
		const builders = Object.keys(workflow.jobs).filter((id) => id.startsWith("build-"));

		expect(builders.sort()).toEqual(["build-bundle", "build-ext", "build-front", "build-narration"]);
		expect(workflow.jobs["build-bundle"].strategy).toBeUndefined();
	});

	test("build-bundle cross-compiles the eight compiled dg assets without companions and packs the companions in a second step", () => {
		const runs = (workflow.jobs["build-bundle"]?.steps ?? []).map((s) => s.run ?? "");
		expect(runs).toContain("bun run build.ts --outdir dist --compiled all --without-companions");
		expect(runs).toContain("bun run build.ts --outdir dist --companions");
	});

	test("build-bundle uploads the eight compiled assets, the two companion bundles, the 6.3 bridge tarball and runtime.json", () => {
		expect(uploadedNames("build-bundle").sort()).toEqual([`dg-lib-<v>.tar.gz`, "runtime.json", ...COMPANION_ASSETS, ...COMPILED_ASSETS].sort());
		expect(text).toContain(`dg-lib-${VERSION_EXPR}.tar.gz`);
	});

	test("the smoke job runs the compiled dg of its platform through the shared smoke action", () => {
		const id = smokeJobIds()[0] as string;
		const smoke = (workflow.jobs[id]?.steps ?? []).find((s) => s.uses === SMOKE_ACTION);
		expect(smoke?.with).toEqual({ runtime: "${{ matrix.runtime }}", version: "${{ needs.build-bundle.outputs.version }}" });
	});

	test("the smoke action runs --version, skills --version and pw --help, and checks the removed-name notice", () => {
		expect(smokeActionRuns).toContain('program="./dg-${RUNTIME_KEY}"');
		expect(smokeActionRuns).toContain("run_dg --version");
		expect(smokeActionRuns).toContain("run_dg skills --version");
		expect(smokeActionRuns).toContain("run_dg pw --help");
		expect(smokeActionRuns).toContain("the dg-skills command is removed");
	});

	test("the smoke action prints the exit code and stderr of each dg call, so a failure is never silent", () => {
		expect(smokeActionRuns).toContain('out="$("$program" "$@" 2>"$err")" || code=$?');
		expect(smokeActionRuns).toContain('echo "dg $* exited ${code}"');
		expect(smokeActionRuns).toContain('cat "$err"');
	});

	test("one smoke job runs a six-runner matrix, one native runner per supported platform", () => {
		const ids = smokeJobIds();
		expect(ids.length).toBe(1);
		const matrix = workflow.jobs[ids[0] as string]?.strategy?.matrix?.include ?? [];

		expect(matrix.length).toBe(SUPPORTED_PLATFORMS.length);
		for (const { runners } of SUPPORTED_PLATFORMS) {
			expect(matrix.filter((entry) => runners.includes(entry.os)).length).toBe(1);
		}
	});

	test("the smoke job waits for the bundle and the release waits for the smoke job", () => {
		const id = smokeJobIds()[0] as string;

		expect(jobNeeds(workflow.jobs[id] as WorkflowJob)).toContain("build-bundle");
		expect(jobNeeds(releaseJob)).toEqual(expect.arrayContaining(["build-bundle", "build-ext", "build-front", "build-narration", id]));
	});
});

describe("the release publishes exactly the documented asset names", () => {
	test("the build jobs, the bootstrap scripts and SHA256SUMS add up to the documented list and nothing else", () => {
		const fromBuilds = [...["build-bundle", "build-ext", "build-narration"].flatMap(uploadedNames), ...frontUploads()];
		const extras = ["bootstrap.sh", "bootstrap.ps1", "SHA256SUMS"].filter((name) =>
			(step(STEP.assets).run ?? "").includes(name),
		);
		const chat = /--out dist --version "\$VERSION"/.test(step(STEP.chat).run ?? "") ? ["dg-chat-skills-<v>.zip"] : [];
		const compress = step("Compress the compiled dg assets").run ?? "";
		const compressed = compress.includes("zstd") && compress.includes("gzip") ? COMPRESSED_ASSETS : [];
		const published = [...fromBuilds, ...extras, ...chat, ...compressed]
			.sort();

		expect(published).toEqual([...DOCUMENTED_ASSETS].sort());
	});

	test("the chat skills are packaged into dist before the checksums are written, so SHA256SUMS covers them", () => {
		expect(step(STEP.chat).run).toBe('bun scripts/package-chat-skills.ts --out dist --version "$VERSION"');
		expect(step(STEP.chat).if).toBeUndefined();
	});

	test("no other job uploads an artifact that reaches the release", () => {
		const uploaders = Object.entries(workflow.jobs)
			.filter(([, job]) => (job.steps ?? []).some((s) => s.uses?.startsWith("actions/upload-artifact@")))
			.map(([id]) => id);

		expect(uploaders.sort()).toEqual(["build-bundle", "build-ext", "build-front", "build-narration"]);
	});
});

const FRONT_RIDS = ["linux-x64", "linux-arm64", "win-x64", "win-arm64", "osx-x64", "osx-arm64"];
const buildFront = workflow.jobs["build-front"] as WorkflowJob;
const frontSteps = buildFront?.steps ?? [];
const frontRuns = frontSteps.map((s) => s.run ?? "").join("\n");

describe("the release builds the C# front door on six native runners", () => {
	test("one build-front job runs a matrix of the six RIDs on the runners native.yml uses, with no cross-OS publish", () => {
		const nativeMatrix = parseWorkflow("native.yml").jobs.native?.strategy?.matrix?.include ?? [];
		const front = buildFront.strategy?.matrix?.include ?? [];

		expect(front.map((entry) => entry.rid)).toEqual(FRONT_RIDS);
		expect(front.map(({ os, rid }) => ({ os, rid }))).toEqual(nativeMatrix.map(({ os, rid }) => ({ os, rid })));
		expect(front.filter((entry) => entry.rid.startsWith("win-")).map((entry) => entry.ext)).toEqual([".exe", ".exe"]);
		expect(front.filter((entry) => !entry.rid.startsWith("win-")).every((entry) => entry.ext === "")).toBe(true);
		expect(buildFront.permissions).toEqual({ contents: "read" });
	});

	test("it publishes with the release version so --version matches the Bun dg, and treats AOT and trim warnings as errors", () => {
		const publish = frontSteps.find((s) => /dotnet publish/.test(s.run ?? ""));
		const command = (publish?.run ?? "").replace(/\s+/g, " ");

		expect(command).toContain("native/src/Dg.Cli");
		expect(command).toContain('-r "$RID"');
		expect(command).toContain('-p:Version="$VERSION"');
		expect(command).toContain("-p:TreatWarningsAsErrors=true");
		expect(buildFront.env?.VERSION).toBe("${{ needs.detect.outputs.version }}");
		expect(buildFront.env?.RID).toBe("${{ matrix.rid }}");
	});

	test("it generates the route table and the completion copy before it publishes", () => {
		const runs = frontSteps.map((s) => s.run ?? "");
		const publishAt = runs.findIndex((run) => /dotnet publish/.test(run));

		expect(runs.findIndex((run) => run.includes("bun scripts/native-routes.ts"))).toBeGreaterThan(-1);
		expect(runs.findIndex((run) => run.includes("bun scripts/native-routes.ts"))).toBeLessThan(publishAt);
		expect(runs.findIndex((run) => run.includes("bun scripts/native-completion.ts"))).toBeLessThan(publishAt);
	});

	test("it stamps the detect version into the sources before it publishes the front door", () => {
		const stampAt = frontSteps.findIndex((s) => /release-version\.ts stamp --version/.test(s.run ?? ""));
		const publishAt = frontSteps.findIndex((s) => s.name === "Publish the NativeAOT front door with the release version");

		expect(stampAt).toBeGreaterThan(-1);
		expect(publishAt).toBeGreaterThan(-1);
		expect(stampAt).toBeLessThan(publishAt);
		const stamp = frontSteps[stampAt] as WorkflowStep;
		const passesDetectVersion = stamp.env?.VERSION === "${{ needs.detect.outputs.version }}";
		const reusesJobVersion = buildFront.env?.VERSION === "${{ needs.detect.outputs.version }}" && stamp.env?.VERSION === undefined;
		expect(passesDetectVersion || reusesJobVersion).toBe(true);
	});

	test("every job that publishes a daemon-bearing binary stamps the version before its build step", () => {
		const builders: Record<string, RegExp> = {
			"build-bundle": /build\.ts|dotnet publish/,
			"build-front": /dotnet publish/,
		};
		for (const [id, buildPattern] of Object.entries(builders)) {
			const steps = (workflow.jobs[id] as WorkflowJob).steps ?? [];
			const stampAt = steps.findIndex((s) => /release-version\.ts stamp --version/.test(s.run ?? ""));
			const buildAt = steps.findIndex((s) => buildPattern.test(s.run ?? ""));
			expect([id, stampAt > -1]).toEqual([id, true]);
			expect([id, buildAt > -1]).toEqual([id, true]);
			expect([id, stampAt < buildAt]).toEqual([id, true]);
		}
	});

	test("it builds the page files after the Bun install and before the front door is published", () => {
		const runs = frontSteps.map((s) => s.run ?? "");
		const installAt = runs.findIndex((run) => run.includes("bun install"));
		const pagesAt = runs.findIndex((run) => run.includes("bun pkg/pages/build.ts"));
		const publishAt = runs.findIndex((run) => /dotnet publish/.test(run));

		expect(pagesAt).toBeGreaterThan(-1);
		expect(installAt).toBeGreaterThan(-1);
		expect(pagesAt).toBeGreaterThan(installAt);
		expect(pagesAt).toBeLessThan(publishAt);
		expect(runs.filter((run) => run.includes("bun pkg/pages/build.ts"))).toHaveLength(1);
	});

	test("it stamps the release version after the Bun install and before the pages and every dotnet publish", () => {
		const runs = frontSteps.map((s) => s.run ?? "");
		const installAt = runs.findIndex((run) => run.includes("bun install"));
		const stampAt = frontSteps.findIndex((s) => s.name === STEP.stamp);
		const pagesAt = runs.findIndex((run) => run.includes("bun pkg/pages/build.ts"));
		const publishAts = runs.flatMap((run, i) => (/dotnet publish/.test(run) ? [i] : []));

		expect(stampAt).toBeGreaterThan(installAt);
		expect(stampAt).toBeLessThan(pagesAt);
		expect(publishAts.length).toBeGreaterThan(0);
		expect(publishAts.every((at) => at > stampAt)).toBe(true);
		expect(frontSteps[stampAt].run).toBe('bun scripts/release-version.ts stamp --version "$VERSION"');
		expect(frontSteps[stampAt].env?.VERSION).toBe("${{ needs.detect.outputs.version }}");
	});

	test("it names the asset dg-front-<rid>, runs it, and fails unless --version prints the release version", () => {
		const check = frontSteps.find((s) => /dg-front-\$\{RID\}.*--version/.test(s.run ?? ""));

		expect(check?.run).toContain('"front/dg-front-${RID}${EXT}"');
		expect(check?.run).toContain('[ "$reported" != "$VERSION" ]');
		expect(check?.run).toContain("exit 1");
		expect(frontUploads().sort()).toEqual([...FRONT_ASSETS, ...SQLITE_ASSETS].sort());
	});

	test("it copies the SQLite library of each RID next to the front door under dg-sqlite-<rid>.<ext>", () => {
		const entries = buildFront.strategy?.matrix?.include ?? [];
		const copy = frontSteps.find((s) => s.name === "Name the SQLite library asset");

		expect(copy?.run).toContain('cp "native/publish/${RID}/${SQLITE}" "front/dg-sqlite-${RID}.${SQLITE_EXT}"');
		expect(buildFront.env?.SQLITE).toBe("${{ matrix.sqlite }}");
		expect(buildFront.env?.SQLITE_EXT).toBe("${{ matrix.sqlite_ext }}");
		expect(entries.map((entry) => [entry.rid, entry.sqlite])).toEqual([
			["linux-x64", "libe_sqlite3.so"],
			["linux-arm64", "libe_sqlite3.so"],
			["win-x64", "e_sqlite3.dll"],
			["win-arm64", "e_sqlite3.dll"],
			["osx-x64", "libe_sqlite3.dylib"],
			["osx-arm64", "libe_sqlite3.dylib"],
		]);
	});

	test("the library is not compressed, and SHA256SUMS is written over everything in dist", () => {
		const compress = step("Compress the compiled dg assets").run ?? "";
		const sums = step(STEP.assets).run ?? "";

		expect(compress).not.toContain("dg-sqlite");
		expect(sums).toContain("sha256sum -- * > SHA256SUMS");
	});

	test("a release smoke runs the native phone listener from the packaged layout before the release job can start", () => {
		const names = frontSteps.map((s) => s.name);
		const smoke = frontSteps.find((s) => s.name === "Smoke the native phone listener from the packaged layout");
		const command = (smoke?.run ?? "").replace(/\s+/g, " ");

		expect(command).toContain("bun scripts/native-phone-smoke.ts");
		expect(command).toContain('--front "front/dg-front-${RID}${EXT}"');
		expect(command).toContain('--sqlite "front/dg-sqlite-${RID}.${SQLITE_EXT}"');
		expect(command).toContain('--version "$VERSION"');
		expect(names.indexOf(smoke?.name)).toBeGreaterThan(names.indexOf("Name the SQLite library asset"));
		expect(frontSteps.findIndex((s) => s.uses?.startsWith("actions/upload-artifact@"))).toBeGreaterThan(frontSteps.indexOf(smoke as WorkflowStep));
		expect(jobNeeds(releaseJob)).toContain("build-front");
	});

	test("the release job waits for the front doors and compresses each one with zstd and gzip", () => {
		const compress = step("Compress the compiled dg assets").run ?? "";

		expect(jobNeeds(releaseJob)).toContain("build-front");
		expect(compress).toContain("dist/dg-front-*");
		expect(compress).toContain("zstd");
		expect(compress).toContain("gzip");
	});

	test("the compress step leaves every front door beside a .zst and a .gz", () => {
		withSandbox((sandbox) => {
			mkdirSync(join(sandbox.work, "dist"));
			for (const name of [...COMPILED_ASSETS, ...FRONT_ASSETS]) writeFileSync(join(sandbox.work, "dist", name), `${name} body ${"x".repeat(200)}\n`);

			const result = sandbox.run(step("Compress the compiled dg assets"));

			expect(result.code, result.stderr).toBe(0);
			const names = readdirSync(join(sandbox.work, "dist")).sort();
			expect(names).toEqual([...COMPILED_ASSETS, ...FRONT_ASSETS, ...COMPRESSED_ASSETS].sort());
		});
	});

	test("the smoke job puts each front door next to the Bun dg as dg-core and checks the pair", () => {
		const smoke = workflow.jobs[smokeJobIds()[0] as string] as WorkflowJob;
		const runs = (smoke.steps ?? []).map((s) => s.run ?? "").join("\n");
		const downloads = (smoke.steps ?? []).filter((s) => s.uses?.startsWith("actions/download-artifact@")).map((s) => s.with?.name);

		expect(jobNeeds(smoke)).toEqual(expect.arrayContaining(["build-bundle", "build-front"]));
		expect(downloads).toContain("front-door-${{ matrix.front }}");
		expect(runs).toContain("dg-core");
		expect(runs).toContain("DG_FRONT=0");
		expect(runs).toContain("DG_PHONE_NATIVE=0");
		expect(runs).toContain("agent phone listen --help");
		expect(smoke.strategy?.matrix?.include?.map((entry) => entry.front).sort()).toEqual([...FRONT_RIDS].sort());
	});
});

describe("the smoke job runs the native daemon smoke on all six platforms", () => {
	const smoke = () => workflow.jobs[smokeJobIds()[0] as string] as WorkflowJob;
	const steps = () => smoke().steps ?? [];
	const textOf = (step: WorkflowStep): string => `${JSON.stringify(step.env ?? {})}\n${step.run ?? ""}`;
	const smokeScriptSteps = () => steps().filter((s) => (s.run ?? "").includes("scripts/native-daemon-smoke.ts"));
	const daemonSteps = () => smokeScriptSteps().filter((s) => !(s.run ?? "").includes("--live"));
	const liveSteps = () => smokeScriptSteps().filter((s) => (s.run ?? "").includes("--live"));
	const bunStep = () => daemonSteps().find((s) => textOf(s).includes("DG_DAEMON_NATIVE=0") || s.env?.DG_DAEMON_NATIVE === "0");
	const nativeStep = () => daemonSteps().find((s) => s !== bunStep());
	const copyIndex = () => steps().findIndex((s) => (s.run ?? "").includes("dg-sqlite-") && (s.run ?? "").includes("pair"));

	test("one step runs the daemon smoke native and one runs it with DG_DAEMON_NATIVE=0", () => {
		expect(daemonSteps()).toHaveLength(2);
		expect(nativeStep()).toBeDefined();
		expect(bunStep()).toBeDefined();
		expect(textOf(nativeStep() as WorkflowStep)).not.toContain("DG_DAEMON_NATIVE=0");
	});

	test("exactly one --live step runs after both daemon smoke steps, with no dry_run guard", () => {
		expect(liveSteps()).toHaveLength(1);
		const live = liveSteps()[0] as WorkflowStep;
		expect(steps().indexOf(live)).toBeGreaterThan(Math.max(steps().indexOf(nativeStep() as WorkflowStep), steps().indexOf(bunStep() as WorkflowStep)));
		expect(live.if).toBeUndefined();
		expect(textOf(live)).not.toContain("dry_run");
	});

	test("both steps come after the step that copies dg-sqlite-<rid> beside dg", () => {
		const names = steps();
		expect(copyIndex()).toBeGreaterThan(-1);
		expect(names.indexOf(nativeStep() as WorkflowStep)).toBeGreaterThan(copyIndex());
		expect(names.indexOf(bunStep() as WorkflowStep)).toBeGreaterThan(copyIndex());
	});

	test("both steps run on every platform in bash with the release version", () => {
		for (const step of daemonSteps()) {
			expect(step.if).toBeUndefined();
			expect((step as WorkflowStep & { shell?: string }).shell).toBe("bash");
			expect(step.run).toContain('"$VERSION"');
		}
		expect(smoke().strategy?.matrix?.include).toHaveLength(6);
	});

	test("both steps find dg and dg-core still beside each other in the pair layout", () => {
		const removal = steps().findIndex((s) => (s.run ?? "").includes('rm "pair/dg-core'));
		for (const step of daemonSteps()) {
			const at = steps().indexOf(step);
			const restored = steps().slice(removal + 1, at).some((s) => (s.run ?? "").includes("cp") && (s.run ?? "").includes("dg-core"));
			expect(removal === -1 || removal > at || restored).toBe(true);
			expect(step.run).toContain("pair");
		}
	});

	test("the smoke job has a bun to run the script and the script itself", () => {
		const hasBun = steps().some((s) => s.uses?.startsWith("oven-sh/setup-bun@")) || daemonSteps().every((s) => (s.run ?? "").includes("runtime/") || (s.run ?? "").includes("$bun"));
		expect(hasBun).toBe(true);
		const checkout = steps().find((s) => s.uses?.startsWith("actions/checkout@"));
		const sparse = String(checkout?.with?.["sparse-checkout"] ?? "scripts");
		expect(sparse).toContain("scripts");
	});

	test("the release job still waits for the smoke job", () => {
		expect(jobNeeds(workflow.jobs.release as WorkflowJob)).toContain(smokeJobIds()[0]);
	});
});

describe("a dispatch with dry_run builds and smokes a branch and publishes nothing", () => {
	const DRY_GUARD = "!inputs.dry_run";
	const PUBLISH = /\bgit push\b|\bgit tag\b|\bgh release\b|\bgh workflow run\b|\bgh api\b/;

	const publishes = (job: WorkflowJob): boolean =>
		Object.values(job.permissions ?? {}).includes("write") || (job.steps ?? []).some((s) => PUBLISH.test(s.run ?? ""));
	const publishingJobs = () => Object.entries(workflow.jobs).filter(([, job]) => publishes(job)).map(([id]) => id);
	const mentionsDryRun = (value: unknown): boolean => JSON.stringify(value ?? null).includes("dry_run");

	test("only the dispatch trigger takes a boolean dry_run input that defaults to false", () => {
		const input = workflow.on.workflow_dispatch?.inputs?.dry_run;
		expect(input?.type).toBe("boolean");
		expect(input?.default).toBe(false);
		const owners = Object.entries(workflow.on).filter(([, trigger]) => mentionsDryRun(trigger)).map(([name]) => name);
		expect(owners).toEqual(["workflow_dispatch"]);
	});

	test("every condition reads the typed inputs.dry_run, never the string github.event.inputs form", () => {
		expect(text).not.toContain("github.event.inputs");
		expect(text).toContain(DRY_GUARD);
	});

	test("detect lets a branch through only when dry_run is true", () => {
		const refuse = findStep(workflow.jobs.detect as WorkflowJob, "Refuse to run outside master");
		expect(refuse.if).toBe(`github.ref != 'refs/heads/master' && ${DRY_GUARD}`);
		expect(refuse.run).toContain("exit 1");
	});

	test("a dry run with the auto bump detects as a patch, so detect never skips the build and smoke jobs", () => {
		const step = findStep(workflow.jobs.detect as WorkflowJob, "Work out the next version");
		expect(step.env?.DRY_RUN).toBe("${{ inputs.dry_run }}");
		expect(step.run).toContain('if [ "$DRY_RUN" = true ] && [ "$bump" = auto ]; then');
		expect(step.run).toContain("bump=patch");
		expect(step.run).toContain('--bump "$bump"');
	});

	test("the jobs that tag, push, publish or dispatch are exactly release, dispatch-patches and request-retry", () => {
		expect(publishingJobs().sort()).toEqual(["dispatch-patches", "release", "request-retry"]);
	});

	test("each publishing job carries the dry_run guard beside the skip guard", () => {
		for (const id of publishingJobs().filter((job) => job !== "request-retry")) {
			expect([id, workflow.jobs[id]?.if]).toEqual([id, `needs.detect.outputs.mode != 'skip' && ${DRY_GUARD}`]);
		}
	});

	test("no job that is not publishing names dry_run, so the builds and the smoke run in a dry run", () => {
		const publishing = new Set(publishingJobs());
		for (const [id, job] of Object.entries(workflow.jobs)) {
			if (publishing.has(id) || id === "detect") continue;
			expect([id, mentionsDryRun(job)]).toEqual([id, false]);
		}
	});

	test("the smoke job and both native daemon smoke steps carry no dry_run guard", () => {
		const smoke = workflow.jobs["smoke-bundle"] as WorkflowJob;
		expect(smoke.if).toBeUndefined();
		expect(mentionsDryRun(smoke)).toBe(false);
		const daemonSteps = (smoke.steps ?? []).filter((s) => (s.run ?? "").includes("scripts/native-daemon-smoke.ts") && !(s.run ?? "").includes("--live"));
		expect(daemonSteps).toHaveLength(2);
		for (const s of daemonSteps) expect(s.if).toBeUndefined();
		expect(smoke.strategy?.matrix?.include).toHaveLength(6);
	});

	test("only a publishing job needs a publishing job, so a skipped publish breaks no other job", () => {
		const publishing = new Set(publishingJobs());
		for (const [id, job] of Object.entries(workflow.jobs)) {
			if (jobNeeds(job).some((need) => publishing.has(need))) expect([id, publishing.has(id)]).toEqual([id, true]);
		}
	});
});

const patchesWorkflow = parseWorkflow("release-patches.yml");
const patchStep = findStep(patchesWorkflow.jobs.patches as WorkflowJob, "Build one patch per target and the PATCHSUMS file");
const BUN_KEYS = ["linux-x64", "linux-x64-baseline", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64", "windows-x64-baseline", "windows-arm64"];
const ZSTD = Bun.which("zstd");

const GH_DOWNLOAD_STUB = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
if [ "$1 $2" = "release view" ]; then
  [ -z "\${GH_FAIL_VIEW:-}" ] || { echo "HTTP 401" >&2; exit 1; }
  ls "$RELEASES/$3"
  exit 0
fi
[ "$1 $2" = "release download" ] || exit 0
[ -z "\${GH_FAIL_DOWNLOAD:-}" ] || { echo "HTTP 503" >&2; exit 1; }
tag="$3"; shift 3
pattern=""; dir=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --pattern) pattern="$2"; shift 2 ;;
    --dir) dir="$2"; shift 2 ;;
    *) shift ;;
  esac
done
[ -f "$RELEASES/$tag/$pattern" ] || { echo "no assets match the file pattern" >&2; exit 1; }
cp "$RELEASES/$tag/$pattern" "$dir/$pattern"
`;

function seedRelease(releases: string, tag: string, names: string[], salt: string): void {
	mkdirSync(join(releases, tag), { recursive: true });
	for (const name of names) {
		const raw = join(releases, tag, name);
		writeFileSync(raw, `${name} ${salt} ${"payload ".repeat(300)}\n`);
		const zst = Bun.spawnSync([ZSTD as string, "-q", "-19", "--force", raw, "-o", `${raw}.zst`]);
		if (zst.exitCode !== 0) throw new Error(zst.stderr.toString());
		rmSync(raw);
	}
}

const compiledName = (key: string): string => (key.startsWith("windows-") ? `dg-${key}.exe` : `dg-${key}`);

describe("the release patches cover the front doors", () => {
	test.skipIf(ZSTD === null).each(["GH_FAIL_VIEW", "GH_FAIL_DOWNLOAD"])("%s fails the step instead of skipping the patch", (failing) => {
		const sandbox = createStepSandbox();
		const releases = join(sandbox.root, "releases");
		writeFileSync(join(sandbox.root, "bin", "gh"), GH_DOWNLOAD_STUB);
		seedRelease(releases, "v7.0.0", BUN_KEYS.map(compiledName), "old");
		seedRelease(releases, "v7.0.1", [...BUN_KEYS.map(compiledName), ...FRONT_ASSETS], "new");
		try {
			const result = sandbox.run(patchStep, { TAG: "v7.0.1", PREV: "v7.0.0", RELEASES: releases, [failing]: "1" });
			expect(result.code).not.toBe(0);
			expect(result.stdout).not.toContain("has no");
		} finally {
			sandbox.cleanup();
		}
	});

	function runPatches(previousHasFront: boolean) {
		const sandbox = createStepSandbox();
		const releases = join(sandbox.root, "releases");
		writeFileSync(join(sandbox.root, "bin", "gh"), GH_DOWNLOAD_STUB);
		seedRelease(releases, "v7.0.0", [...BUN_KEYS.map(compiledName), ...(previousHasFront ? FRONT_ASSETS : [])], "old");
		seedRelease(releases, "v7.0.1", [...BUN_KEYS.map(compiledName), ...FRONT_ASSETS], "new");
		const result = sandbox.run(patchStep, { TAG: "v7.0.1", PREV: "v7.0.0", RELEASES: releases });
		return { sandbox, result, patches: join(sandbox.work, "patches") };
	}

	const patchName = (asset: string): string => `${asset.replace(/\.exe$/, "")}-from-7.0.0.zpatch`;

	test.skipIf(ZSTD === null)("builds one patch for each of the six front doors next to the eight Bun patches, and lists all of them in PATCHSUMS", () => {
		const { sandbox, result, patches } = runPatches(true);
		try {
			expect(result.code, result.stderr).toBe(0);
			const names = readdirSync(patches).sort();
			const expected = [...BUN_KEYS.map((key) => patchName(compiledName(key))), ...FRONT_ASSETS.map(patchName)];
			expect(names).toEqual([...expected, "PATCHSUMS"].sort());
			const sums = readFileSync(join(patches, "PATCHSUMS"), "utf8").split("\n").filter(Boolean).map((line) => line.split(/\s+/)[1]);
			expect(sums.sort()).toEqual(expected.sort());
			expect(FRONT_ASSETS.map(patchName)).toContain("dg-front-win-x64-from-7.0.0.zpatch");
		} finally {
			sandbox.cleanup();
		}
	});

	test.skipIf(ZSTD === null)("a previous release with no front doors still gets the Bun patches, and the front door patches are skipped", () => {
		const { sandbox, result, patches } = runPatches(false);
		try {
			expect(result.code, result.stderr).toBe(0);
			expect(readdirSync(patches).sort()).toEqual([...BUN_KEYS.map((key) => patchName(compiledName(key))), "PATCHSUMS"].sort());
			expect(result.stdout).toContain("no front door patch");
		} finally {
			sandbox.cleanup();
		}
	});

	test.skipIf(ZSTD === null)("a previous release with no compressed Bun asset skips that key instead of failing the job", () => {
		const sandbox = createStepSandbox();
		const releases = join(sandbox.root, "releases");
		writeFileSync(join(sandbox.root, "bin", "gh"), GH_DOWNLOAD_STUB);
		seedRelease(releases, "v7.0.0", BUN_KEYS.filter((key) => key !== "linux-arm64").map(compiledName), "old");
		seedRelease(releases, "v7.0.1", [...BUN_KEYS.map(compiledName), ...FRONT_ASSETS], "new");
		try {
			const result = sandbox.run(patchStep, { TAG: "v7.0.1", PREV: "v7.0.0", RELEASES: releases });
			expect(result.code, result.stderr).toBe(0);
			const names = readdirSync(join(sandbox.work, "patches"));
			expect(names).not.toContain(patchName("dg-linux-arm64"));
			expect(names).toContain(patchName("dg-linux-x64"));
			expect(result.stdout).toContain("no patch for linux-arm64");
		} finally {
			sandbox.cleanup();
		}
	});
});
