import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Lists = { native: string[]; bunOnly: { path: string; kind: string; slice?: number }[] };

const TESTS = join(import.meta.dir, "..");
const REPO = join(TESTS, "..", "..", "..");
const lists = JSON.parse(readFileSync(join(TESTS, "native-parity.json"), "utf8")) as Lists;
const native = new Set(lists.native);
const bunOnly = new Map(lists.bunOnly.map((entry) => [entry.path, entry]));

const SOCKET_HELPERS = ["connectCli", "wsExtensionSocket", "cliSocket", "connectPage", "sendConnectHandshake", "readSessionList"];
const rel = (name: string): string => `pkg/dg-daemon/__tests__/${name}`;
const usesSocket = (name: string): boolean => {
	const source = readFileSync(join(REPO, rel(name)), "utf8");
	return SOCKET_HELPERS.some((helper) => source.includes(helper));
};

describe("native-parity.json after the sessions and http slice", () => {
	for (const name of ["server/chat-code.spec.ts", "server/loopback-and-health.spec.ts", "server/session-cap.spec.ts"]) {
		it(`lists ${name} as native because it needs only /start, /chat/code and the guards`, () => {
			expect(usesSocket(name)).toBe(false);
			expect(native.has(rel(name))).toBe(true);
			expect(bunOnly.has(rel(name))).toBe(false);
		});
	}

	for (const name of ["session/restart.spec.ts", "session/idle-ttl.spec.ts", "session/session-ttl.spec.ts", "session/capability-set.spec.ts", "session/frame-security.spec.ts"]) {
		it(`keeps ${name} pending a later slice because it drives /ws or /cli`, () => {
			const entry = bunOnly.get(rel(name));

			expect(usesSocket(name)).toBe(true);
			expect(entry?.kind).toBe("pending-slice");
			expect([8, 9]).toContain(entry?.slice ?? 0);
			expect(native.has(rel(name))).toBe(false);
		});
	}

	it("lists the dg agent start parity spec as native", () => {
		expect(native.has(rel("native/agent-start-parity.spec.ts"))).toBe(true);
	});
});
