import { describe, expect, test } from "bun:test";
import type { PhiList } from "../../../src/pw/core/phi-guard";
import { prepareVerb, type Session } from "../../../src/pw/core/session";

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
