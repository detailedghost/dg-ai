import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	harnessSessionId,
	resolveSession,
	SESSION_ENV_VARS,
	sanitizeSessionId,
} from "../src/session-id";

describe("session-id", () => {
	test("SESSION_ENV_VARS lists the precedence order", () => {
		expect([...SESSION_ENV_VARS]).toEqual([
			"DG_STAT_SESSION_ID",
			"CLAUDE_CODE_SESSION_ID",
			"CLAUDE_SESSION_ID",
			"CODEX_THREAD_ID",
		]);
	});

	test("resolveSession follows DG_STAT_SESSION_ID, CLAUDE_CODE_SESSION_ID, CLAUDE_SESSION_ID, CODEX_THREAD_ID", () => {
		const all = {
			DG_STAT_SESSION_ID: "outer",
			CLAUDE_CODE_SESSION_ID: "code",
			CLAUDE_SESSION_ID: "legacy",
			CODEX_THREAD_ID: "codex",
		};
		expect(resolveSession(all)).toEqual({ id: "outer" });
		expect(resolveSession({ ...all, DG_STAT_SESSION_ID: "" })).toEqual({ id: "code" });
		expect(
			resolveSession({ ...all, DG_STAT_SESSION_ID: "", CLAUDE_CODE_SESSION_ID: "" }),
		).toEqual({ id: "legacy" });
		expect(resolveSession({ CODEX_THREAD_ID: "codex" })).toEqual({ id: "codex" });
	});

	test("DG_STAT_SESSION_ID wins over CLAUDE_CODE_SESSION_ID", () => {
		expect(
			resolveSession({ DG_STAT_SESSION_ID: "outer", CLAUDE_CODE_SESSION_ID: "inner" }),
		).toEqual({ id: "outer" });
	});

	test("ids are sanitized to letters, digits, underscore and hyphen", () => {
		expect(resolveSession({ CODEX_THREAD_ID: "a b/c" })).toEqual({ id: "a_b_c" });
		expect(resolveSession({ DG_STAT_SESSION_ID: "a b/c" })).toEqual({ id: "a_b_c" });
		expect(sanitizeSessionId("x.y z/w-1_2")).toBe("x_y_z_w-1_2");
	});

	test("no variable or only empty values resolves to null", () => {
		expect(resolveSession({})).toBeNull();
		expect(
			resolveSession(Object.fromEntries(SESSION_ENV_VARS.map((name) => [name, ""]))),
		).toBeNull();
		expect(harnessSessionId({ DG_STAT_SESSION_ID: "outer" })).toBeNull();
	});

	test("the source imports no node: or bun module", () => {
		const source = readFileSync(join(import.meta.dir, "../src/session-id.ts"), "utf8");
		expect(source).not.toMatch(/from\s+["'](node:|bun)/);
		expect(source).not.toMatch(/\bBun\./);
	});
});
