import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSessionAdopt } from "@dg/common";
import {
	groupKeyOf,
	groupLabelOf,
	sessionAdoptPayload,
} from "../../src/server/connection";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "dg-group-key-")));
	dirs.push(dir);
	return dir;
}

const link = { port: 47823, daemonId: "daemon-a" };

describe("groupKeyOf", () => {
	it("returns the same 16-hex key for the same cwd and agent name", () => {
		const cwd = tempDir();
		expect(groupKeyOf(cwd, "claude")).toBe(groupKeyOf(cwd, "claude"));
		expect(groupKeyOf(cwd, "claude")).toMatch(/^[0-9a-f]{16}$/);
	});

	it("returns a different key for another agent name or another cwd", () => {
		const cwd = tempDir();
		const other = tempDir();
		expect(groupKeyOf(cwd, "claude")).not.toBe(groupKeyOf(cwd, "codex"));
		expect(groupKeyOf(cwd, "claude")).not.toBe(groupKeyOf(other, "claude"));
	});

	it("keeps the agent name and the cwd apart in the hash input", () => {
		expect(groupKeyOf("/a/b", "c")).not.toBe(groupKeyOf("/a", "b/c"));
	});

	it("gives a symlinked cwd the key of its real path", () => {
		const real = tempDir();
		const holder = tempDir();
		mkdirSync(join(real, "repo"));
		symlinkSync(join(real, "repo"), join(holder, "link"));
		expect(groupKeyOf(join(holder, "link"), "claude")).toBe(
			groupKeyOf(join(real, "repo"), "claude"),
		);
	});
});

describe("groupLabelOf", () => {
	it("joins the friendly name and the folder name", () => {
		expect(groupLabelOf("/home/u/code/psych-now-core", "amber-otter")).toBe(
			"amber-otter · psych-now-core",
		);
	});

	it("cuts the label to 33 characters", () => {
		expect(groupLabelOf(`/x/${"f".repeat(60)}`, "claude")).toHaveLength(33);
	});
});

describe("sessionAdoptPayload", () => {
	it("carries the group key and label but never the raw cwd", () => {
		const cwd = tempDir();
		const payload = sessionAdoptPayload(
			{ sessionId: "s1", token: "t1", agentIdentity: "claude", friendlyName: "amber-otter", cwd },
			link,
		);
		const adopted = validateSessionAdopt(JSON.parse(payload));
		expect(adopted.bootstrap.groupKey).toBe(groupKeyOf(cwd, "claude"));
		expect(adopted.bootstrap.groupLabel).toBe(groupLabelOf(cwd, "amber-otter"));
		expect(payload).not.toContain(cwd);
	});

	it("carries the friendly name beside the agent identity", () => {
		const payload = sessionAdoptPayload(
			{ sessionId: "s1", token: "t1", agentIdentity: "claude", friendlyName: "amber-otter", cwd: tempDir() },
			link,
		);
		const { bootstrap } = validateSessionAdopt(JSON.parse(payload));
		expect(bootstrap.agentIdentity).toBe("claude");
		expect(bootstrap.friendlyName).toBe("amber-otter");
	});

	it("gives two sessions in one folder with one agent name the same key", () => {
		const cwd = tempDir();
		const first = validateSessionAdopt(
			JSON.parse(
				sessionAdoptPayload(
					{ sessionId: "s1", token: "t1", agentIdentity: "claude", friendlyName: "amber-otter", cwd },
					link,
				),
			),
		);
		const second = validateSessionAdopt(
			JSON.parse(
				sessionAdoptPayload(
					{ sessionId: "s2", token: "t2", agentIdentity: "claude", friendlyName: "teal-fox", cwd },
					link,
				),
			),
		);
		expect(first.bootstrap.groupKey).toBe(second.bootstrap.groupKey);
	});
});
