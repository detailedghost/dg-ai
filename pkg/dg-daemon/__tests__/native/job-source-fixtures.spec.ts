import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";

const COMMANDS_DIR = join(DAEMON_FIXTURE_DIR, "commands");
const PASSWORD = "hunter2";
const GIT_KEYS = [
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_AUTHOR_DATE",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
	"GIT_COMMITTER_DATE",
	"GIT_CONFIG_GLOBAL",
	"GIT_CONFIG_NOSYSTEM",
];

const REQUIRED = [
	"job-source-add-git-yes",
	"job-source-add-git-ref-tag",
	"job-source-add-git-no-terminal",
	"job-source-add-git-declined",
	"job-source-add-git-password-refused",
	"job-source-add-git-percent-password-refused",
	"job-source-add-git-ext-refused",
	"job-source-add-git-dash-url-refused",
	"job-source-add-git-dash-ref-refused",
	"job-source-add-git-already-added",
	"job-source-add-git-no-block",
	"job-source-add-git-bad-ref",
	"job-source-add-git-build-failed",
	"job-source-add-git-symlink-package",
	"job-source-add-git-package-too-large",
	"job-source-add-git-clone-failed-stderr-with-password",
	"job-source-add-local-file",
	"job-source-add-local-file-symlink",
	"job-source-add-local-file-not-executable",
	"job-source-add-local-folder",
	"job-source-add-local-folder-no-block",
	"job-source-add-local-folder-package-too-large",
	"job-source-add-local-missing",
	"job-source-update-git-up-to-date",
	"job-source-update-git-changed-no-terminal",
	"job-source-update-git-changed-yes",
	"job-source-update-local-folder",
	"job-source-enable-setup-missing-answer",
	"job-source-enable-setup-not-private",
	"job-source-url-ipv6-host",
	"job-source-url-at-in-path",
	"job-source-url-uppercase-scheme",
	"job-source-url-drive-path",
	"job-source-url-percent-encoded-user",
];

type Case = {
	name: string;
	argv: string[];
	repos?: Record<string, unknown>;
	gitEnv?: Record<string, string>;
	expect: { stdout: string; stderr: string; exit: number; files: Record<string, unknown> };
};

const sourceCases = (): Case[] =>
	existsSync(COMMANDS_DIR)
		? readdirSync(COMMANDS_DIR)
				.filter((name) => name.startsWith("job-source") && name.endsWith(".json"))
				.flatMap((file) => (JSON.parse(readFileSync(join(COMMANDS_DIR, file), "utf8")) as { cases: Case[] }).cases)
		: [];

describe("pkg/common/fixtures/daemon/commands job source rows", () => {
	it("holds each row the contract names, once", () => {
		const names = sourceCases().map((item) => item.name);

		for (const name of REQUIRED) expect(names).toContain(name);
		expect(new Set(names).size).toBe(names.length);
	});

	it("prints the dg home line first on stderr of every row", () => {
		expect(sourceCases().length).toBeGreaterThan(0);
		for (const item of sourceCases()) {
			expect(item.expect.stderr.startsWith("dg home: ")).toBe(true);
		}
	});

	it("pins the git identity, dates and config of every row that builds a repository", () => {
		const withRepos = sourceCases().filter((item) => item.repos !== undefined);

		expect(withRepos.length).toBeGreaterThan(0);
		for (const item of withRepos) {
			for (const key of GIT_KEYS) expect(item.gitEnv?.[key]).toBeDefined();
			expect(item.gitEnv?.GIT_CONFIG_GLOBAL).toBe("/dev/null");
			expect(item.gitEnv?.GIT_CONFIG_NOSYSTEM).toBe("1");
		}
	});

	it("holds no password in any recorded stdout, stderr or file", () => {
		expect(sourceCases().length).toBeGreaterThan(0);
		for (const item of sourceCases()) {
			expect(JSON.stringify(item.expect)).not.toContain(PASSWORD);
		}
	});

	it("names the repository of an expected text with a token and never a temp path", () => {
		expect(sourceCases().length).toBeGreaterThan(0);
		for (const item of sourceCases()) {
			expect(JSON.stringify(item.expect)).not.toMatch(/\/tmp\/|\/var\/folders\//);
		}
	});
});
