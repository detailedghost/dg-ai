import { describe, expect, test } from "bun:test";
import { DG_SITE_BUSY, dgSiteAnswer } from "@dg/common";
import type { BrowserContext, Cookie } from "playwright-core";
import { createSharedLogins, clearSharedLogins, visibleCookies } from "../../../src/pw/core/cookies";
import { BUSY_ERROR, CHANGED_ERROR, NO_EXTENSION_ERROR, createAllowFlow, DENIED_ERROR, LIST_CHANGED_ERROR, NO_ASK_ERROR, withAllowances } from "../../../src/pw/core/phi-allow";
import { askExtension, type AskLink } from "../../../src/pw/core/phi-ask";
import type { AskInput, Asked } from "../../../src/pw/core/phi-ask";
import type { PhiList } from "../../../src/utils/phi-config";

const EHR = "https://ehr.clinic.example";
const LAB = "https://lab.clinic.example";
const PORTAL = "https://portal.clinic.example";

const config = (initial: string[]): PhiList & { set(next: string[]): void } => {
	let sites = initial;
	return { get: () => sites, refresh: () => sites, failure: () => undefined, set: (next) => void (sites = next) };
};

const cookie = (name: string, domain: string, value = "SECRET-VALUE"): Cookie => ({ name, value, domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" });

function fakeContext(initial: Cookie[]) {
	let jar = [...initial];
	const context = {
		cookies: async () => [...jar],
		clearCookies: async ({ name, domain, path }: { name: string; domain: string; path: string }) => void (jar = jar.filter((c) => !(c.name === name && c.domain === domain && c.path === path))),
		addCookies: async (added: Cookie[]) => void jar.push(...added),
	} as unknown as BrowserContext;
	return { context, jar: () => jar };
}

function rig(options: { entries?: string[]; answers?: (input: AskInput) => Asked | Promise<Asked> } = {}) {
	const list = config(options.entries ?? [EHR]);
	const logins = createSharedLogins();
	const asked: AskInput[] = [];
	let instance = 1;
	const flow = createAllowFlow({
		list,
		logins,
		browserSession: "default",
		instance: () => instance,
		newId: () => "00000000aaaaaaaa",
		ask: async (input) => {
			asked.push(input);
			return (await options.answers?.(input)) ?? { yes: true };
		},
	});
	const view = withAllowances(list, flow.allowed);
	const ops = { relaunched: 0, context: fakeContext([]).context };
	return { list, logins, flow, view, asked, ops, bump: () => void (instance += 1), launch: { relaunch: async () => void (ops.relaunched += 1), context: () => ops.context } };
}

describe("one entry at a time", () => {
	test("asks once for each entry that covers the address", async () => {
		const { flow, asked } = rig({ entries: [EHR, "https://clinic.example"] });
		const plan = await flow.plan("https://ehr.clinic.example/a", "agent-1", true);
		expect(asked.map((a) => a.entry)).toEqual([EHR, "https://clinic.example"]);
		expect(plan).toMatchObject({ kind: "go", allow: [EHR, "https://clinic.example"] });
	});

	test("one refusal among several entries allows none of them", async () => {
		const { flow, asked } = rig({ entries: [EHR, "https://clinic.example"], answers: (input) => (input.entry === EHR ? { yes: true } : { yes: false, reason: "no" }) });
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		expect(asked).toHaveLength(2);
		expect(plan).toEqual({ kind: "refused", text: DENIED_ERROR("https://clinic.example", "no") });
		expect(flow.allowed.size).toBe(0);
	});

	test("no extension: the text says to connect it and does not say that the person said no", async () => {
		const flow = createAllowFlow({
			list: config([EHR]),
			logins: createSharedLogins(),
			browserSession: "default",
			instance: () => 1,
			ask: (input) => askExtension({ connect: () => Promise.reject(new Error("no live dg daemon")) }, input),
		});
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		expect(plan).toEqual({ kind: "refused", text: NO_EXTENSION_ERROR(EHR) });
		const text = (plan as { text: string }).text;
		expect(text).toContain("connect the extension");
		expect(text).not.toContain("did not allow");
		expect(text).not.toMatch(/config\.toml|phi_sites/);
	});

	test("an old extension answers with an error that is not a known refusal: the same text", async () => {
		const flow = createAllowFlow({
			list: config([EHR]),
			logins: createSharedLogins(),
			browserSession: "default",
			instance: () => 1,
			ask: (input) => askExtension({ connect: async () => ({ request: async () => ({ ok: false, error: "pw --ext dg-site needs a newer dg-ai-extension; update the extension, reload it, and reconnect this session." }), close: () => undefined }) }, input),
		});
		expect(await flow.plan("https://ehr.clinic.example/", "agent-1", true)).toEqual({ kind: "refused", text: NO_EXTENSION_ERROR(EHR) });
	});

	test("a busy refusal does not say that the person said no", async () => {
		const { flow } = rig({ answers: () => ({ yes: false, reason: DG_SITE_BUSY }) });
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		expect(plan).toEqual({ kind: "refused", text: BUSY_ERROR(EHR) });
		expect(BUSY_ERROR(EHR)).not.toContain("did not allow");
	});

	test("does not ask about an address that no entry covers", async () => {
		const { flow, asked } = rig();
		expect(await flow.plan("https://other.example/", "agent-1", true)).toMatchObject({ kind: "go", allow: [] });
		expect(asked).toEqual([]);
	});

	test("two asks for one entry at once share one question", async () => {
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { flow, asked } = rig({ answers: async () => (await gate, { yes: true }) });
		const first = flow.plan("https://ehr.clinic.example/a", "agent-1", true);
		const second = flow.plan("https://ehr.clinic.example/b", "agent-1", true);
		release();
		await Promise.all([first, second]);
		expect(asked.filter((a) => a.mode === "ask")).toHaveLength(1);
	});

	test("asks about a listed entry for an agent that has no session id: refused, nothing asked", async () => {
		const { flow, asked } = rig();
		expect(await flow.plan("https://ehr.clinic.example/", undefined, true)).toEqual({ kind: "refused", text: NO_ASK_ERROR(EHR) });
		expect(asked).toEqual([]);
	});
});

describe("the answer applies to the browser that asked", () => {
	test("sends the entry, the browser session, the instance and a one-time id", async () => {
		const { flow, asked } = rig();
		await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		expect(asked[0]).toMatchObject({ mode: "ask", entry: EHR, browserSession: "default", instance: 1, agentSession: "agent-1", id: "00000000aaaaaaaa" });
	});

	test("an allow that comes after the browser was launched again is dropped", async () => {
		const { flow, ops, bump, launch } = rig();
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		bump();
		if (plan.kind !== "go") throw new Error("plan");
		expect(await flow.apply(plan, launch)).toBe(CHANGED_ERROR);
		expect(flow.allowed.size).toBe(0);
		expect(ops.relaunched).toBe(0);
	});

	test("a plan with no asking session allows nothing", async () => {
		const { flow, ops, launch } = rig();
		expect(await flow.apply({ kind: "go", instance: 1, allow: [EHR], yes: [], owner: undefined }, launch)).toBe(CHANGED_ERROR);
		expect(flow.allowed.size).toBe(0);
		expect(ops.relaunched).toBe(0);
	});

	test("an entry that left the list while the question was open is not allowed", async () => {
		const { flow, list, launch } = rig();
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		list.set([]);
		if (plan.kind !== "go") throw new Error("plan");
		expect(await flow.apply(plan, launch)).toBe(LIST_CHANGED_ERROR);
		expect(flow.allowed.size).toBe(0);
	});

	test("an allow relaunches once and the view then leaves the entry out while all keeps it", async () => {
		const { flow, view, ops, launch } = rig({ entries: [EHR, LAB] });
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		expect(await flow.apply(plan, launch)).toBeUndefined();
		expect(ops.relaunched).toBe(1);
		expect(view.get()).toEqual([LAB]);
		expect(view.all?.()).toEqual([EHR, LAB]);
	});

	test("a failed relaunch leaves nothing allowed", async () => {
		const { flow } = rig();
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await expect(flow.apply(plan, { relaunch: async () => Promise.reject(new Error("no start")), context: () => fakeContext([]).context })).rejects.toThrow("no start");
		expect(flow.allowed.size).toBe(0);
	});
});

describe("Stop ends an allowance", () => {
	const allowed = async (answers?: Parameters<typeof rig>[0] extends infer O ? O extends { answers?: infer A } ? A : never : never) => {
		const r = rig({ ...(answers ? { answers } : {}) });
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, r.launch);
		return r;
	};

	test("a live session keeps the allowance", async () => {
		const { flow } = await allowed();
		expect(await flow.sweep()).toBe(false);
		expect(flow.allowed.has(EHR)).toBe(true);
	});

	test.each([
		["the extension reports Stop", { yes: false, reason: "stopped" } as Asked],
		["the dg daemon cannot be reached", { yes: false, reason: "connect failed" } as Asked],
	])("%s: the allowance ends and the browser must relaunch", async (_name, dead) => {
		const r = rig({ answers: (input) => (input.mode === "alive" ? dead : { yes: true }) });
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, r.launch);
		expect(await r.flow.sweep()).toBe(true);
		expect(r.flow.allowed.size).toBe(0);
		expect(r.flow.active()).toBe(false);
		expect(r.asked.at(-1)).toMatchObject({ mode: "alive", agentSession: "agent-1" });
	});
});

describe("an allowance ends when its entry leaves the list", () => {
	const allowedRig = async () => {
		const r = rig({ entries: [EHR, LAB] });
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, r.launch);
		return r;
	};

	test("the entry is blocked again when it comes back", async () => {
		const r = await allowedRig();
		expect(r.view.get()).toEqual([LAB]);
		r.list.set([LAB]);
		expect(r.view.refresh()).toEqual([LAB]);
		r.list.set([EHR, LAB]);
		expect(r.view.get()).toEqual([EHR, LAB]);
		expect(r.view.refresh()).toEqual([EHR, LAB]);
		expect(r.flow.allowed.size).toBe(0);
		expect(r.flow.active()).toBe(false);
	});

	test("the next listed address asks the person again", async () => {
		const r = await allowedRig();
		r.list.set([LAB]);
		r.view.refresh();
		r.list.set([EHR, LAB]);
		const before = r.asked.length;
		expect(await r.flow.plan("https://ehr.clinic.example/", "agent-1", true)).toMatchObject({ kind: "go", allow: [EHR] });
		expect(r.asked.length).toBe(before + 1);
	});

	test("an entry that stays on the list stays allowed when another entry changes", async () => {
		const r = await allowedRig();
		r.list.set([EHR]);
		expect(r.view.refresh()).toEqual([]);
		expect(r.flow.allowed.has(EHR)).toBe(true);
	});

	test("a later sweep does not ask for or relaunch an allowance that already ended", async () => {
		const r = await allowedRig();
		r.list.set([LAB]);
		r.view.refresh();
		r.list.set([EHR, LAB]);
		const before = r.asked.length;
		expect(await r.flow.sweep()).toBe(false);
		expect(r.asked.length).toBe(before);
	});
});

describe("no extension, no answer", () => {
	const link = (reply: () => Promise<{ ok: boolean; data?: { text?: string }; error?: string }>): { connect(): Promise<AskLink> } => ({ connect: async () => ({ request: reply, close: () => undefined }) });

	test("a connection error is a no", async () => {
		const answer = await askExtension({ connect: () => Promise.reject(new Error("no live dg daemon")) }, { mode: "ask", agentSession: "a", browserSession: "default", entry: EHR, id: "00000000aaaaaaaa", instance: 1 });
		expect(answer.yes).toBe(false);
		expect((answer as { reason: string }).reason).toContain("connect the extension");
	});

	const ASK = { mode: "ask", agentSession: "a", browserSession: "default", entry: EHR, id: "00000000aaaaaaaa", instance: 1 } as const;
	const LOGIN = { mode: "login", agentSession: "a", browserSession: "default", entry: EHR, site: PORTAL, id: "00000000aaaaaaaa", instance: 1 } as const;
	const reply = (text: string) => link(async () => ({ ok: true, data: { text } }));

	test("an error reply and any other text are a no", async () => {
		expect((await askExtension(link(async () => ({ ok: false, error: "unsupported" })), ASK)).yes).toBe(false);
		expect((await askExtension(reply("yes"), ASK)).yes).toBe(false);
		expect((await askExtension(reply("allow"), ASK)).yes).toBe(false);
	});

	test("an answer that repeats the id, the entry and the browser session is a yes", async () => {
		expect((await askExtension(reply(dgSiteAnswer({ mode: "ask", id: ASK.id, url: EHR, session: "default" })), ASK)).yes).toBe(true);
	});

	test.each([
		["another id", { id: "00000000bbbbbbbb" }],
		["another entry", { url: LAB }],
		["another browser session", { session: "other" }],
	])("an answer with %s is dropped", async (_name, change) => {
		const echoed = { mode: "ask" as const, id: ASK.id, url: EHR, session: "default", ...change };
		const answer = await askExtension(reply(dgSiteAnswer(echoed)), ASK);
		expect(answer.yes).toBe(false);
	});

	test("a login answer needs the id, the entry, the browser session and the site", async () => {
		const full = { mode: "login" as const, id: LOGIN.id, url: EHR, session: "default", site: PORTAL };
		expect((await askExtension(reply(dgSiteAnswer(full)), LOGIN)).yes).toBe(true);
		expect((await askExtension(reply(dgSiteAnswer({ ...full, site: "https://other.clinic.example" })), LOGIN)).yes).toBe(false);
		expect((await askExtension(reply(dgSiteAnswer({ ...full, site: undefined })), LOGIN)).yes).toBe(false);
		expect((await askExtension(reply("allow"), LOGIN)).yes).toBe(false);
	});

	test("an ask answer is not a login answer", async () => {
		expect((await askExtension(reply(dgSiteAnswer({ mode: "ask", id: LOGIN.id, url: EHR, session: "default" })), LOGIN)).yes).toBe(false);
	});

	test("the alive answer is the one word", async () => {
		expect((await askExtension(reply("alive"), { mode: "alive", agentSession: "a", browserSession: "default" })).yes).toBe(true);
	});

	test("the busy refusal reaches the reason text", async () => {
		const answer = await askExtension(link(async () => ({ ok: false, error: DG_SITE_BUSY })), ASK);
		expect(answer).toEqual({ yes: false, reason: DG_SITE_BUSY });
	});
});

describe("shared logins", () => {
	const shared = () => cookie("sso", ".clinic.example");

	async function cleared(sites = [EHR]) {
		const jar = fakeContext([shared(), cookie("own", "ehr.clinic.example")]);
		const logins = createSharedLogins();
		await clearSharedLogins(jar.context, sites, logins);
		return { jar, logins };
	}

	test("a clear holds a copy in memory and removes the cookie from the browser", async () => {
		const { jar, logins } = await cleared();
		expect(jar.jar().map((c) => c.name)).toEqual(["own"]);
		expect(logins.pending([EHR], "portal.clinic.example")).toEqual([EHR]);
	});

	test("the copy is offered only to a host that the cookie domain reaches", async () => {
		const { logins } = await cleared();
		expect(logins.pending([EHR], "other.example")).toEqual([]);
	});

	test("Yes puts the cookies back and later clears leave them", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, [EHR]);
		expect(jar.jar().map((c) => c.name).sort()).toEqual(["own", "sso"]);
		await clearSharedLogins(jar.context, [EHR], logins);
		expect(jar.jar().map((c) => c.name).sort()).toEqual(["own", "sso"]);
		expect(logins.pending([EHR], "portal.clinic.example")).toEqual([]);
	});

	test("Yes for one entry does not put back a login that another listed entry shares", async () => {
		const { jar, logins } = await cleared([EHR, LAB]);
		await logins.approve(jar.context, EHR, [EHR, LAB]);
		expect(jar.jar().map((c) => c.name)).toEqual(["own"]);
		await clearSharedLogins(jar.context, [EHR, LAB], logins);
		expect(jar.jar().map((c) => c.name)).toEqual(["own"]);
	});

	test("No drops the copy, so a later Yes has nothing to restore", async () => {
		const { jar, logins } = await cleared();
		logins.drop(EHR);
		await logins.approve(jar.context, EHR, [EHR]);
		expect(jar.jar().map((c) => c.name)).toEqual(["own"]);
	});

	test("an approval that ends clears the login again", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, [EHR]);
		logins.revoke(EHR);
		await clearSharedLogins(jar.context, [EHR], logins);
		expect(jar.jar().map((c) => c.name)).toEqual(["own"]);
	});

	test("a restored login stays hidden from cookie reads while its entry is listed", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, [EHR]);
		expect(visibleCookies(await jar.context.cookies(), [EHR]).map((c) => c.name)).toEqual([]);
	});

	test("Yes in the flow restores after the relaunch and is owned by the asking session", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "alive" ? { yes: false, reason: "stopped" } : { yes: true }) });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		expect(plan).toMatchObject({ kind: "go", allow: [], yes: [EHR] });
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		expect(jar.jar().map((c) => c.name)).toEqual(["sso"]);
		expect(r.asked.find((a) => a.mode === "login")).toMatchObject({ entry: EHR, site: PORTAL });
		await r.flow.sweep();
		expect(r.logins.approved(EHR)).toBe(false);
	});

	test("No in the flow keeps the login cleared and drops the copy", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "login" ? { yes: false, reason: "no" } : { yes: true }) });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		expect(plan).toMatchObject({ kind: "go", yes: [] });
		expect(r.logins.pending([EHR], "portal.clinic.example")).toEqual([]);
	});

	test("a Yes ends when its entry leaves the list, so the login is cleared and asked about again when the entry comes back", async () => {
		const r = rig({ entries: [EHR] });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		expect(r.logins.approved(EHR)).toBe(true);
		r.list.set([]);
		expect(r.flow.active()).toBe(false);
		r.list.set([EHR]);
		expect(r.logins.approved(EHR)).toBe(false);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		expect(jar.jar().map((c) => c.name)).toEqual([]);
		expect(r.logins.pending([EHR], "portal.clinic.example")).toEqual([EHR]);
	});

	test("a busy refusal keeps the copy, so the next address can ask again", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "login" ? { yes: false, reason: DG_SITE_BUSY } : { yes: true }) });
		await clearSharedLogins(fakeContext([shared()]).context, [EHR], r.logins);
		expect(await r.flow.plan("https://portal.clinic.example/", "agent-1", true)).toMatchObject({ kind: "go", yes: [] });
		expect(r.logins.pending([EHR], "portal.clinic.example")).toEqual([EHR]);
	});

	test("an agent without a session id gets no login question", async () => {
		const r = rig();
		await clearSharedLogins(fakeContext([shared()]).context, [EHR], r.logins);
		await r.flow.plan("https://portal.clinic.example/", undefined, true);
		expect(r.asked).toEqual([]);
	});
});
