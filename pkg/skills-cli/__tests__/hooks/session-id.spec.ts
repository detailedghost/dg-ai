import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { editInput, hookWorld, SESSION } from "./hook-fixtures";

let world: ReturnType<typeof hookWorld>;
beforeEach(() => {
	world = hookWorld();
});
afterEach(() => world.cleanup());

type Case = { name: string; env: Record<string, string>; id: string };

const CASES: Case[] = [
	{ name: "no variable uses the event session_id", env: {}, id: SESSION },
	{ name: "CLAUDE_CODE_SESSION_ID wins", env: { CLAUDE_CODE_SESSION_ID: "code", CLAUDE_SESSION_ID: "legacy", CODEX_THREAD_ID: "codex" }, id: "code" },
	{ name: "CLAUDE_SESSION_ID before CODEX_THREAD_ID", env: { CLAUDE_SESSION_ID: "legacy", CODEX_THREAD_ID: "codex" }, id: "legacy" },
	{ name: "CODEX_THREAD_ID before the event", env: { CODEX_THREAD_ID: "codex" }, id: "codex" },
	{ name: "DG_STAT_SESSION_ID changes nothing", env: { DG_STAT_SESSION_ID: "outer" }, id: SESSION },
	{ name: "DG_STAT_SESSION_ID with a Claude id keeps the Claude id", env: { DG_STAT_SESSION_ID: "outer", CLAUDE_CODE_SESSION_ID: "inner" }, id: "inner" },
	{ name: "a sanitized Codex id", env: { CODEX_THREAD_ID: "a b/c" }, id: "a_b_c" },
];

describe("hook session ids", () => {
	for (const c of CASES) {
		test(`${c.name}: the marker for ${c.id} bypasses the hook`, async () => {
			world.disableMarker("comment-disabled", c.id);
			const r = await world.run("spelling", editInput("colour"), { env: c.env });
			expect(r.code).toBe(0);
		});
	}

	test("a marker named for DG_STAT_SESSION_ID does not bypass the hook", async () => {
		world.disableMarker("comment-disabled", "outer");
		const r = await world.run("spelling", editInput("colour"), {
			env: { DG_STAT_SESSION_ID: "outer" },
		});
		expect(r.code).toBe(2);
	});

	test("markerSession ignores CODEX_THREAD_ID and falls back to NOSESSION", async () => {
		world.disableMarker("comment-disabled", "NOSESSION");
		const r = await world.run("spelling", editInput("colour"), {
			env: { CODEX_THREAD_ID: "codex" },
		});
		expect(r.code).toBe(0);
	});
});
