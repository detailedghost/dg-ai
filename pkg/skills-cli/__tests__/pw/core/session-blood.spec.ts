import { describe, expect, test } from "bun:test";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import type { PhiList } from "../../../src/pw/core/phi-guard";
import { openSession, prepareVerb, type Session } from "../../../src/pw/core/session";

const list: PhiList = { get: () => [], refresh: () => [], failure: () => undefined };

const sessionWith = (blood: Session["blood"]): Session =>
	({
		ctx: { state: {}, phiSites: [] },
		state: {},
		guard: undefined,
		unguarded: true,
		blood,
		launchSites: [],
	}) as unknown as Session;

describe("openSession", () => {
	test("starts no Blood Browser when the list cannot be read, also when the last list was empty", async () => {
		const spec = { mode: "local", browser: "blood", executablePath: "/nope/blood-browser", headless: true, scratch: true, profileDir: null } as LaunchSpec;
		const opening = openSession(spec, { ...list, failure: () => "config.toml cannot be read: bad" });
		await expect(opening).rejects.toThrow("config.toml cannot be read: bad. Blood Browser does not start when dg cannot read [pw] phi_sites. Next: ask the person to fix config.toml.");
	});
});

describe("prepareVerb", () => {
	test("hands the Blood facts of the session to the verb gate", async () => {
		const gate = await prepareVerb(sessionWith({ fallback: true }), list);
		expect(gate.blood).toEqual({ fallback: true });
	});

	test("hands no Blood facts for a session that is not Blood Browser", async () => {
		const gate = await prepareVerb(sessionWith(undefined), list);
		expect(gate.blood).toBeUndefined();
	});
});
