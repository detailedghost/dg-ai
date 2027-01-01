import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { installPhiGuard, SHARED_LOGIN_NOTICE } from "../../../src/pw/core/phi-guard";
import { fakeEvents, fakePhiList } from "../../../src/pw/test-support";

const LISTED = ["https://ehr.clinic.example", "https://portal.other.example"];
const shared = (name: string, domain = ".clinic.example") => ({ name, value: "TOKEN", domain, path: "/" });

type Rig = {
	guard: Awaited<ReturnType<typeof installPhiGuard>>;
	cleared: string[];
	cleaned: Page[];
	notes: string[];
	discards: number;
	jar: ReturnType<typeof shared>[];
	failClear: { error?: Error; hang?: boolean };
};

async function rigWith(jar: ReturnType<typeof shared>[], failClear: Rig["failClear"] = {}, view: { get: readonly string[]; all?: readonly string[] } = { get: LISTED }): Promise<Rig> {
	const page = { isClosed: () => false, frames: () => [], on: () => undefined, off: () => undefined } as unknown as Page;
	const rig = { cleared: [], cleaned: [], notes: [], discards: 0, jar, failClear } as unknown as Rig;
	const context = {
		pages: () => [page],
		on: () => undefined,
		route: async () => undefined,
		routeWebSocket: async () => undefined,
		cookies: async () => rig.jar,
		clearCookies: async ({ domain }: { domain: string }) => {
			if (rig.failClear.hang) return new Promise<void>(() => undefined);
			if (rig.failClear.error) throw rig.failClear.error;
			rig.cleared.push(domain);
			rig.jar = rig.jar.filter((cookie) => cookie.domain !== domain);
		},
	};
	const events = fakeEvents({
		clearRequests: (target) => void rig.cleaned.push(target),
		announce: (text) => void rig.notes.push(text),
	});
	const list = { ...fakePhiList(() => view.get), ...(view.all ? { all: () => view.all as readonly string[] } : {}) };
	rig.guard = await installPhiGuard(context as never, events, list, undefined, async () => void rig.discards++);
	return rig;
}

describe("a clear that removes a shared login", () => {
	test("also clears the recorded requests of each page and discards a running trace", async () => {
		const rig = await rigWith([shared("sso")]);
		expect(rig.cleared).toEqual([".clinic.example"]);
		expect(rig.cleaned).toHaveLength(1);
		expect(rig.discards).toBe(1);
	});

	test("clears each domain one time, because each clear reads all cookies of the browser", async () => {
		const rig = await rigWith([shared("a"), shared("b"), shared("c", ".other.example"), shared("own", "idp.clinic.example")]);
		expect(rig.cleared).toEqual([".clinic.example", ".other.example"]);
		expect(rig.jar.map(({ name }) => name)).toEqual(["own"]);
	});

	test("leaves requests and trace alone when no shared login was there", async () => {
		const rig = await rigWith([shared("own", "idp.clinic.example")]);
		expect(rig.cleared).toEqual([]);
		expect(rig.cleaned).toHaveLength(0);
		expect(rig.discards).toBe(0);
	});
});

describe("the clear follows the whole list, not the list that leaves allowed entries out", () => {
	test("a shared login of an allowed entry is still cleared", async () => {
		const rig = await rigWith([shared("sso")], {}, { get: [], all: LISTED });
		expect(rig.cleared).toEqual([".clinic.example"]);
	});

	test("an empty whole list clears nothing", async () => {
		const rig = await rigWith([shared("sso")], {}, { get: [], all: [] });
		expect(rig.cleared).toEqual([]);
	});
});

describe("the notice that a shared login was withheld", () => {
	test("shows once for a host in one session, and again for a new host", async () => {
		const rig = await rigWith([shared("a")]);
		rig.jar.push(shared("b"));
		await rig.guard.enforce();
		rig.jar.push(shared("c", ".other.example"));
		await rig.guard.enforce();
		rig.jar.push(shared("d", ".other.example"));
		await rig.guard.enforce();
		expect(rig.notes.filter((note) => note === SHARED_LOGIN_NOTICE)).toHaveLength(2);
	});

	test("tells the person that a sign-in on the parent domain does not last, and names no cookie", () => {
		expect(SHARED_LOGIN_NOTICE).toMatch(/does not (?:stay|last)/);
		expect(SHARED_LOGIN_NOTICE).not.toContain("the user can sign in on this site");
	});
});

describe("a clear that fails", () => {
	test("fails the start", async () => {
		await expect(rigWith([shared("sso")], { error: new Error("cookie store gone") })).rejects.toThrow(/shared login/);
	});

	test("fails the start when it takes more than the time limit", async () => {
		await expect(rigWith([shared("sso")], { hang: true })).rejects.toThrow(/shared login/);
	}, 10_000);

	test("is reported by the guard until a clear works", async () => {
		const failClear: Rig["failClear"] = {};
		const rig = await rigWith([], failClear);
		expect(rig.guard.clearFailure()).toBeUndefined();
		rig.jar.push(shared("sso"));
		failClear.error = new Error("cookie store gone");
		await rig.guard.enforce();
		expect(rig.guard.clearFailure()).toMatch(/shared login/);
		expect(rig.discards).toBe(1);
		failClear.error = undefined;
		await rig.guard.enforce();
		expect(rig.guard.clearFailure()).toBeUndefined();
	});

	test("clears the recorded requests at once and again when the login is gone later", async () => {
		const failClear: Rig["failClear"] = {};
		const rig = await rigWith([], failClear);
		rig.jar.push(shared("sso"));
		failClear.error = new Error("cookie store gone");
		await rig.guard.enforce();
		expect(rig.cleaned).toHaveLength(1);
		rig.jar = [];
		await rig.guard.enforce();
		expect(rig.guard.clearFailure()).toBeUndefined();
		expect(rig.cleaned).toHaveLength(2);
		await rig.guard.enforce();
		expect(rig.cleaned).toHaveLength(2);
	});
});
