import { describe, expect, it } from "bun:test";
import { DG_SITE_BUSY, dgSiteAnswer, type PwExtRequest } from "@dg/common";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createDgBrowserUse } from "@/lib/background/dg-browser-use";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import type { DgSiteOutcome, DgSiteRequest } from "@/lib/background/site-allow-prompt";
import { createSessionControl } from "@/lib/background/session-control";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const ENTRY = "https://ehr.example.org";
const ID = "0123456789abcdef";

function harness(outcome: DgSiteOutcome | Promise<DgSiteOutcome> = "allow", identity = "claude") {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: 3 })],
		lastFocusedWindowId: 3,
		tabs: [tabOf({ id: 7, windowId: 3, groupId: 10, url: "https://app.example.test/home", active: true })],
		groups: [{ id: 10, windowId: 3, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: 10, selectedTabId: 7 }));
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	const asked: DgSiteRequest[] = [];
	let realAsks = 0;
	const dgUse = createDgBrowserUse({ storage: fake.api.storage });
	const handler = createPwExtHandler({
		browserApi: fake.api,
		dgUse,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		runningThirdParty: async () => [],
		lock,
		control,
		closeGroupOnStop: async () => false,
		siteAllow: {
			requestSiteAllow: async () => (realAsks++, { answer: "deny" as const }),
			siteMarked: async () => false,
			assertCaptureAllowed: async () => undefined,
			requestDgBrowser: async (request) => (asked.push(request), outcome),
		},
	});
	const run = (request: PwExtRequest, signal: AbortSignal = new AbortController().signal) =>
		handler({ request, timeoutMs: 60_000, signal, progress: () => undefined, context: { sessionId: SESSION, agentIdentity: identity } } as never);
	return { run, asked, realAsks: () => realAsks, control, handler, dgUse };
}

const ask: PwExtRequest = { verb: "dg-site", url: ENTRY, session: "default", id: ID, instance: 1, mode: "ask", phiSites: [ENTRY] };

describe("a removal wins over what is still on its way", () => {
	it("refuses alive and a new question after Revoke all, and asks nobody", async () => {
		const { run, asked, dgUse } = harness("allow");
		await run(ask);
		await dgUse.clear();
		expect(await run({ verb: "dg-site", mode: "alive", session: "default" })).toMatchObject({ ok: false, error: expect.stringContaining("The person ended the access") });
		expect(await run(ask)).toMatchObject({ ok: false, error: expect.stringContaining("The person ended the access") });
		expect(asked).toHaveLength(1);
	});

	it("does not record an Allow for a question that was open during Revoke all or Unpair", async () => {
		for (const end of ["clear", "remove"] as const) {
			let answer = (_outcome: DgSiteOutcome): void => undefined;
			const { run, asked, dgUse } = harness(new Promise<DgSiteOutcome>((resolve) => (answer = resolve)));
			const open = run(ask);
			while (asked.length === 0) await Bun.sleep(1);
			await dgUse[end](SESSION);
			answer("allow");
			expect(await open).toMatchObject({ ok: false });
			expect(await dgUse.has(SESSION)).toBe(false);
		}
	});
});

describe("pw --ext dg-site", () => {
	it("records no access when the request was canceled before the answer came", async () => {
		let answer = (_outcome: DgSiteOutcome): void => undefined;
		const { run, asked, dgUse } = harness(new Promise<DgSiteOutcome>((resolve) => (answer = resolve)));
		const caller = new AbortController();
		const open = run(ask, caller.signal);
		while (asked.length === 0) await Bun.sleep(1);
		caller.abort();
		answer("allow");
		expect(await open).toMatchObject({ ok: false });
		expect(await dgUse.has(SESSION)).toBe(false);
	});

	it("asks for the entry and answers allow", async () => {
		const h = harness();
		expect(await h.run(ask)).toEqual({ ok: true, data: { text: dgSiteAnswer({ mode: "ask", id: ID, url: ENTRY, session: "default" }) } });
		expect(h.asked).toEqual([{ browser: "dg", kind: "allow", sessionId: SESSION, agent: "claude (session-)", id: ID, siteKey: ENTRY, browserSession: "default" }]);
		expect(h.realAsks()).toBe(0);
	});

	it("cuts an agent name down to plain characters before the popup shows it", async () => {
		const h = harness("allow", 'evil"\nAgent: the bank <b>x</b>' + "a".repeat(80));
		await h.run(ask);
		const shown = h.asked[0]?.agent ?? "";
		expect(shown).not.toMatch(/["\n<>]/);
		expect(shown.length).toBeLessThanOrEqual(40 + " (session-)".length);
	});

	it("asks the shared login question with the site that the login would reach", async () => {
		const h = harness();
		const site = "https://portal.example.org";
		expect(await h.run({ ...ask, mode: "login", site })).toEqual({ ok: true, data: { text: dgSiteAnswer({ mode: "login", id: ID, url: ENTRY, session: "default", site }) } });
		expect(h.asked[0]).toMatchObject({ kind: "login", site: "https://portal.example.org" });
	});

	it.each([
		["deny", "did not allow this site"],
		["held", "10 minutes"],
		["unopened", "could not open"],
		["busy", DG_SITE_BUSY],
	] as const)("answers a refusal for %s and never says to change the list", async (outcome, text) => {
		const answer = await harness(outcome).run(ask);
		expect(answer.ok).toBe(false);
		const error = answer.ok ? "" : answer.error;
		expect(error).toContain(text);
		expect(error).not.toMatch(/config\.toml|phi_sites|remove|edit/i);
	});

	it("refuses an entry that the dg daemon did not list", async () => {
		const h = harness();
		const answer = await h.run({ ...ask, phiSites: ["https://other.example.org"] });
		expect(answer.ok).toBe(false);
		expect(h.asked).toEqual([]);
	});

	it("answers alive with no question once the session holds access in dg's browser", async () => {
		const h = harness();
		await h.run(ask);
		expect(await h.run({ verb: "dg-site", session: "default", mode: "alive" })).toEqual({ ok: true, data: { text: "alive" } });
		expect(h.asked).toHaveLength(1);
	});

	it("answers alive with an error for a session that holds nothing, so the pw daemon ends everything it asked for", async () => {
		const h = harness();
		expect((await h.run({ verb: "dg-site", session: "default", mode: "alive" })).ok).toBe(false);
		await h.run(ask);
		await h.dgUse.remove(SESSION);
		expect((await h.run({ verb: "dg-site", session: "default", mode: "alive" })).ok).toBe(false);
	});

	it("lists the session that got an Allow and the one that got a login through Always", async () => {
		const h = harness();
		await h.run(ask);
		expect(await h.dgUse.list()).toEqual([{ sessionId: SESSION, agent: "claude" }]);
		const always = harness("always");
		await always.run({ ...ask, mode: "login", site: "https://portal.example.org" });
		expect(await always.dgUse.list()).toHaveLength(1);
		await always.dgUse.removeAlways();
		expect(await always.dgUse.list()).toEqual([]);
	});

	it("records nothing for a refusal", async () => {
		const h = harness("deny");
		await h.run(ask);
		expect(await h.dgUse.list()).toEqual([]);
	});

	it("Stop removes the session from the list", async () => {
		const h = harness();
		await h.run(ask);
		await h.handler.stop(SESSION);
		expect(await h.dgUse.list()).toEqual([]);
	});

	it("refuses an Allow that arrives after a Stop that the question did not see, and records nothing", async () => {
		let release: (outcome: DgSiteOutcome) => void = () => undefined;
		const h = harness(new Promise<DgSiteOutcome>((resolve) => (release = resolve)));
		const pending = h.run(ask);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await h.control.stop(SESSION, "stop");
		release("allow");
		const answer = await pending;
		expect(answer.ok).toBe(false);
		expect(await h.dgUse.list()).toEqual([]);
	});

	it("answers a stopped session with the Stop text, alive and ask alike", async () => {
		const h = harness();
		await h.control.stop(SESSION, "stop");
		for (const request of [ask, { verb: "dg-site", session: "default", mode: "alive" } as PwExtRequest]) {
			const answer = await h.run(request);
			expect(answer.ok).toBe(false);
		}
		expect(h.asked).toEqual([]);
	});

	it("ends an open question when the person clicks Stop", async () => {
		const never = new Promise<DgSiteOutcome>(() => undefined);
		const h = harness(never);
		const pending = h.run(ask);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await h.handler.stop(SESSION);
		const answer = await pending;
		expect(answer.ok).toBe(false);
	});

	it("an extension without requestDgBrowser refuses", async () => {
		const h = harness();
		const bare = createPwExtHandler({ browserApi: createFakeBrowser({ windows: [windowOf({ id: 3 })] }).api, isChromium: () => true, runningThirdParty: async () => [] });
		const answer = await bare({ request: ask, timeoutMs: 1, signal: new AbortController().signal, progress: () => undefined, context: { sessionId: SESSION, agentIdentity: "claude" } } as never);
		expect(answer.ok).toBe(false);
		expect(h.asked).toEqual([]);
	});
});
