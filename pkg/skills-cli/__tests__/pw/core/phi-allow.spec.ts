import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DG_SITE_BUSY, dgSiteAnswer } from "@dg/common";
import type { BrowserContext, Cookie } from "playwright-core";
import { createSharedLogins, clearSharedLogins, visibleCookies } from "../../../src/pw/core/cookies";
import { BUSY_ERROR, CHANGED_ERROR, STOPPED_ERROR, NO_EXTENSION_ERROR, createAllowFlow, DENIED_ERROR, GONE_ERROR, LATE_LOGIN_ERROR, LIST_CHANGED_ERROR, NO_ASK_ERROR, OTHER_OWNER_ERROR, SISTER_ERROR, withAllowances } from "../../../src/pw/core/phi-allow";
import { askExtension, type AskLink, NO_EXTENSION } from "../../../src/pw/core/phi-ask";
import { sisterHostBlocked } from "../../../src/utils/phi-block";
import type { AskInput, Asked } from "../../../src/pw/core/phi-ask";
import type { PhiList } from "../../../src/utils/phi-config";
import { readSeed } from "../../../src/pw/core/states";
import { fakePhiList } from "../../../src/pw/test-support";

const parentOf = async (_context: unknown, host: string): Promise<string | undefined> => (host.endsWith(".clinic.example") ? "clinic.example" : undefined);
const EHR = "https://ehr.clinic.example";
const LAB = "https://lab.clinic.example";
const PORTAL = "https://portal.clinic.example";

const config = (initial: string[]): PhiList & { set(next: string[]): void } => {
	let sites = initial;
	return { ...fakePhiList(() => sites), set: (next) => void (sites = next) };
};

const cookie = (name: string, domain: string, value = "SECRET-VALUE"): Cookie => ({ name, value, domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" });

const shared = () => cookie("sso", ".clinic.example");
const PORTAL_HOST = "portal.clinic.example";

const names = (jar: ReturnType<typeof fakeContext>) => jar.jar().map((c) => `${c.name}@${c.domain}`).sort();

function fakeContext(initial: Cookie[]) {
	let jar = [...initial];
	const context = {
		cookies: async () => [...jar],
		clearCookies: async ({ name, domain, path }: { name?: string; domain: string; path?: string }) => void (jar = jar.filter((c) => !((name === undefined || c.name === name) && c.domain === domain && (path === undefined || c.path === path)))),
		addCookies: async (added: Cookie[]) => void (jar = [...jar.filter((c) => !added.some((a) => a.name === c.name && a.domain === c.domain && a.path === c.path)), ...added]),
	} as unknown as BrowserContext;
	return { context, jar: () => jar };
}

function rig(options: { entries?: string[]; answers?: (input: AskInput) => Asked | Promise<Asked> } = {}) {
	const list = config(options.entries ?? [EHR]);
	const logins = createSharedLogins();
	const asked: AskInput[] = [];
	let instance = 1;
	const flow = createAllowFlow({
		parentOf, list,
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
			parentOf, list: config([EHR]),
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
			parentOf, list: config([EHR]),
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
		expect(await flow.apply({ kind: "go", instance: 1, allow: [EHR], yes: [], host: undefined, owner: undefined, stamp: undefined }, launch)).toBe(CHANGED_ERROR);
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
		let down = false;
		const r = rig({ answers: (input) => (input.mode === "alive" && down ? dead : { yes: true }) });
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, r.launch);
		down = true;
		expect(await r.flow.sweep()).toBe(true);
		expect(r.flow.allowed.size).toBe(0);
		expect(r.flow.active()).toBe(false);
		expect(r.asked.at(-1)).toMatchObject({ mode: "alive", agentSession: "agent-1" });
	});

	test("an Allow whose asking session was stopped while the goto waited is not applied", async () => {
		let down = false;
		const r = rig({ answers: (input) => (input.mode === "alive" && down ? { yes: false, reason: "stopped" } : { yes: true }) });
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		down = true;
		expect(await r.flow.apply(plan, r.launch)).toBe(STOPPED_ERROR);
		expect(r.flow.allowed.size).toBe(0);
		expect(r.ops.relaunched).toBe(0);
	});

	test("ended() counts an allowance that Stop ended, so a verb that ran meanwhile has its reply dropped", async () => {
		let down = false;
		const r = rig({ answers: (input) => (input.mode === "alive" && down ? { yes: false, reason: "stopped" } : { yes: true }) });
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, r.launch);
		const before = r.flow.ended();
		expect(r.flow.ended()).toBe(before);
		down = true;
		await r.flow.sweep();
		expect(r.flow.ended()).not.toBe(before);
	});
});

describe("a change of config.toml ends every allowance", () => {
	const stamped = (initial: string[]) => {
		let stamp = "1";
		const list = { ...config(initial), stamp: () => stamp, touch: () => void (stamp = String(Number(stamp) + 1)) };
		return list;
	};

	async function allowedWith(list: ReturnType<typeof stamped>) {
		const logins = createSharedLogins();
		const flow = createAllowFlow({ parentOf, list, logins, browserSession: "default", instance: () => 1, newId: () => "00000000aaaaaaaa", ask: async () => ({ yes: true }) });
		const plan = await flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await flow.apply(plan, { relaunch: async () => undefined, context: () => fakeContext([]).context });
		return flow;
	}

	test("an entry that leaves and returns between two polls ends the allowance and asks for a relaunch", async () => {
		const list = stamped([EHR]);
		const flow = await allowedWith(list);
		list.touch();
		expect(flow.settle()).toBe(true);
		expect(flow.allowed.size).toBe(0);
		expect(flow.settle()).toBe(false);
	});

	test("the same stamp keeps the allowance", async () => {
		const list = stamped([EHR]);
		const flow = await allowedWith(list);
		expect(flow.settle()).toBe(false);
		expect(flow.allowed.has(EHR)).toBe(true);
	});

	test("withAllowances passes the stamp on", () => {
		const list = stamped([EHR]);
		expect(withAllowances(list, new Set()).stamp?.()).toBe("1");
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
		expect(r.flow.settle()).toBe(true);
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

	test("a later sweep asks nobody, and asks for one relaunch because the browser still runs without the block", async () => {
		const r = await allowedRig();
		r.list.set([LAB]);
		r.view.refresh();
		r.list.set([EHR, LAB]);
		const before = r.asked.length;
		expect(await r.flow.sweep()).toBe(true);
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
	async function cleared(sites = [EHR]) {
		const jar = fakeContext([shared(), cookie("own", "ehr.clinic.example")]);
		const logins = createSharedLogins();
		await clearSharedLogins(jar.context, sites, logins);
		return { jar, logins };
	}

	test("a clear holds a copy in memory and removes the cookie from the browser", async () => {
		const { jar, logins } = await cleared();
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
		expect(logins.pending([EHR], PORTAL_HOST)).toEqual([EHR]);
	});

	test("a shared login of a saved state stays out of the browser, and a Yes puts back a host-only copy", async () => {
		const dir = mkdtempSync(join(tmpdir(), "phi-seed-"));
		try {
			const file = join(dir, "state.json");
			writeFileSync(file, JSON.stringify({ cookies: [shared(), cookie("open", "other.example")], origins: [] }));
			const { state, withheld } = readSeed(file, [EHR]);
			expect(state.cookies.map(({ name }) => name)).toEqual(["open"]);
			const jar = fakeContext([]);
			const logins = createSharedLogins();
			logins.hold(withheld);
			expect(logins.pending([EHR], PORTAL_HOST)).toEqual([EHR]);
			expect(jar.jar()).toEqual([]);
			await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			expect(names(jar)).toEqual([`sso@${PORTAL_HOST}`]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the copy is offered only to a host that the cookie domain reaches", async () => {
		const { logins } = await cleared();
		expect(logins.pending([EHR], "other.example")).toEqual([]);
	});

	test("Yes puts back a host-only session copy for that host only, and the parent-domain cookie stays cleared", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(names(jar)).toEqual(["own@ehr.clinic.example", `sso@${PORTAL_HOST}`]);
		expect(jar.jar().find((c) => c.name === "sso")).toMatchObject({ domain: PORTAL_HOST, expires: -1, httpOnly: true });
		await clearSharedLogins(jar.context, [EHR], logins);
		expect(names(jar)).toEqual(["own@ehr.clinic.example", `sso@${PORTAL_HOST}`]);
		expect(logins.pending([EHR], PORTAL_HOST)).toEqual([]);
	});

	test("a sister host that the person did not name is asked about on its own and gets no cookie", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(logins.pending([EHR], "third.clinic.example")).toEqual([EHR]);
		expect(names(jar).some((name) => name.endsWith("@third.clinic.example"))).toBe(false);
	});

	test("a parent-domain cookie that the site sets again after the Yes is replaced by a host-only copy for the same host", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		await jar.context.addCookies([cookie("sso", ".clinic.example", "NEW-VALUE")]);
		await clearSharedLogins(jar.context, [EHR], logins);
		expect(jar.jar().filter((c) => c.name === "sso").map((c) => [c.domain, c.value])).toEqual([[PORTAL_HOST, "NEW-VALUE"]]);
	});

	test("a cookie that script can read is never put back", async () => {
		const jar = fakeContext([{ ...shared(), httpOnly: false }]);
		const logins = createSharedLogins();
		await clearSharedLogins(jar.context, [EHR], logins);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		await clearSharedLogins(jar.context, [EHR], logins);
		expect(names(jar)).toEqual([]);
	});

	test("Yes for one entry does not put back a login that another listed entry shares", async () => {
		const { jar, logins } = await cleared([EHR, LAB]);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR, LAB]);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
		await clearSharedLogins(jar.context, [EHR, LAB], logins);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
	});

	test("Yes for both entries does not put back a login that they share", async () => {
		const jar = fakeContext([shared()]);
		const logins = createSharedLogins();
		await clearSharedLogins(jar.context, [EHR, LAB], logins);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR, LAB]);
		await logins.approve(jar.context, LAB, PORTAL_HOST, [EHR, LAB]);
		expect(names(jar)).toEqual([]);
	});

	test("a login that expired is not offered, not put back, and its copy leaves the browser", async () => {
		const jar = fakeContext([{ ...shared(), expires: Date.now() / 1000 + 0.05 }]);
		const logins = createSharedLogins();
		await clearSharedLogins(jar.context, [EHR], logins);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(names(jar)).toEqual([`sso@${PORTAL_HOST}`]);
		await logins.flush(jar.context);
		expect(names(jar)).toEqual([`sso@${PORTAL_HOST}`]);
		await Bun.sleep(60);
		await logins.flush(jar.context);
		expect(names(jar)).toEqual([]);
		expect(logins.pending([EHR], "other.clinic.example")).toEqual([]);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(names(jar)).toEqual([]);
	});

	test("No drops the copy, so a later Yes has nothing to restore", async () => {
		const { jar, logins } = await cleared();
		logins.drop(EHR);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
	});

	test("an approval that ends removes the host-only copy on the next flush and keeps it ended", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		logins.revoke(EHR);
		expect(logins.isRestored({ name: "sso", domain: PORTAL_HOST, path: "/" })).toBe(true);
		await logins.flush(jar.context);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
		expect(logins.isRestored({ name: "sso", domain: PORTAL_HOST, path: "/" })).toBe(false);
		await clearSharedLogins(jar.context, [EHR], logins);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
	});

	const THIRD_HOST = "third.clinic.example";
	const ssoOf = (jar: ReturnType<typeof fakeContext>) => jar.jar().filter((c) => c.name === "sso").map((c) => `${c.value}@${c.domain}`).sort();

	test("a held login stays out when a parent domain that covers it joined the list, on a Yes and on a new cookie", async () => {
		const parent = "https://clinic.example";
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR, parent]);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
		await logins.approve(jar.context, EHR, THIRD_HOST, [EHR]);
		await jar.context.addCookies([cookie("sso", ".clinic.example", "NEW-VALUE")]);
		await clearSharedLogins(jar.context, [EHR, LAB], logins);
		expect(ssoOf(jar)).toEqual([`SECRET-VALUE@${THIRD_HOST}`]);
	});

	describe("a copy that its host changed or deleted", () => {
		const changes: [string, (jar: ReturnType<typeof fakeContext>) => Promise<void>, string[]][] = [
			["changed", (jar) => jar.context.addCookies([cookie("sso", PORTAL_HOST, "ROTATED")]), [`ROTATED@${PORTAL_HOST}`]],
			["deleted", (jar) => jar.context.clearCookies({ name: "sso", domain: PORTAL_HOST }), []],
		];

		test.each(changes)("stays %s after a Yes for another host", async (_name, change, left) => {
			const { jar, logins } = await cleared();
			await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			await change(jar);
			await logins.approve(jar.context, EHR, THIRD_HOST, [EHR]);
			expect(ssoOf(jar)).toEqual([...left, `SECRET-VALUE@${THIRD_HOST}`]);
		});

		test.each(changes)("stays %s after a Yes of another agent for the same host", async (_name, change, left) => {
			const { jar, logins } = await cleared();
			await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			await change(jar);
			await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			expect(ssoOf(jar)).toEqual(left);
		});

		test.each(changes)("that was %s does not come back with a new Yes after the approval ended, and a new login does", async (_name, change) => {
			const { jar, logins } = await cleared();
			await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			await change(jar);
			logins.endAll();
			await logins.flush(jar.context);
			expect(logins.pending([EHR], PORTAL_HOST)).toEqual([]);
			expect(logins.pending([EHR], THIRD_HOST)).toEqual([EHR]);
			await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			expect(ssoOf(jar)).toEqual([]);
			await jar.context.addCookies([cookie("sso", ".clinic.example", "NEW-VALUE")]);
			await clearSharedLogins(jar.context, [EHR], logins);
			expect(ssoOf(jar)).toEqual([`NEW-VALUE@${PORTAL_HOST}`]);
		});
	});

	test("a cookie that the host set itself is not replaced, not hidden and not deleted", async () => {
		const { jar, logins } = await cleared();
		await jar.context.addCookies([cookie("sso", PORTAL_HOST, "ITS-OWN")]);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(ssoOf(jar)).toEqual([`ITS-OWN@${PORTAL_HOST}`]);
		expect(logins.isRestored({ name: "sso", domain: PORTAL_HOST, path: "/" })).toBe(false);
		logins.endAll();
		await logins.flush(jar.context);
		expect(ssoOf(jar)).toEqual([`ITS-OWN@${PORTAL_HOST}`]);
	});

	test("a new Yes before the delete of the last copy keeps the new copy", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		logins.revokePair(EHR, PORTAL_HOST);
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		await logins.flush(jar.context);
		expect(ssoOf(jar)).toEqual([`SECRET-VALUE@${PORTAL_HOST}`]);
		expect(logins.isRestored({ name: "sso", domain: PORTAL_HOST, path: "/" })).toBe(true);
	});

	test("an approval that ends before the write puts nothing in the browser", async () => {
		const { jar, logins } = await cleared();
		const work = logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		logins.revokePair(EHR, PORTAL_HOST);
		await work;
		await logins.flush(jar.context);
		expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
	});

	describe("an approval that ends while the browser writes the copy", () => {
		async function writing() {
			const { jar, logins } = await cleared();
			const add = jar.context.addCookies.bind(jar.context);
			let land = (): void => undefined;
			const landed = new Promise<void>((resolve) => (land = resolve));
			let enter = (): void => undefined;
			const entered = new Promise<void>((resolve) => (enter = resolve));
			Object.assign(jar.context, { addCookies: async (added: Cookie[]) => (enter(), await landed, add(added as never)) });
			const work = logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
			await entered;
			return { jar, logins, work, land };
		}
		const COPY = { name: "sso", domain: PORTAL_HOST, path: "/" };

		test("leaves no copy in the browser", async () => {
			const { jar, logins, work, land } = await writing();
			expect(logins.isRestored(COPY)).toBe(true);
			logins.revokePair(EHR, PORTAL_HOST);
			const flushing = logins.flush(jar.context);
			land();
			await Promise.all([work, flushing]);
			expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
			expect(logins.isRestored(COPY)).toBe(false);
		});

		test("keeps the copy of another host", async () => {
			const { jar, logins, work, land } = await writing();
			const third = logins.approve(jar.context, EHR, "third.clinic.example", [EHR]);
			logins.revokePair(EHR, PORTAL_HOST);
			const flushing = logins.flush(jar.context);
			land();
			await Promise.all([work, third, flushing]);
			expect(names(jar)).toEqual(["own@ehr.clinic.example", "sso@third.clinic.example"]);
		});

		test("hides the copy while the browser still deletes it", async () => {
			const { jar, logins, work, land } = await writing();
			land();
			await work;
			const clear = jar.context.clearCookies;
			let finish = (): void => undefined;
			Object.assign(jar.context, { clearCookies: async (options: never) => (await new Promise<void>((resolve) => (finish = resolve)), clear(options)) });
			logins.revokePair(EHR, PORTAL_HOST);
			const flushing = logins.flush(jar.context);
			await Bun.sleep(1);
			expect(names(jar)).toContain(`sso@${PORTAL_HOST}`);
			expect(logins.isRestored(COPY)).toBe(true);
			finish();
			await flushing;
			expect(logins.isRestored(COPY)).toBe(false);
			expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
		});

		test("reports a delete that fails, hides the copy, and deletes it on the next flush", async () => {
			const { jar, logins, work, land } = await writing();
			const clear = jar.context.clearCookies;
			logins.revokePair(EHR, PORTAL_HOST);
			Object.assign(jar.context, { clearCookies: async () => Promise.reject(new Error("busy")) });
			land();
			await expect(work).rejects.toThrow("could not be removed");
			await expect(logins.flush(jar.context)).rejects.toThrow("could not be removed");
			expect(logins.isRestored(COPY)).toBe(true);
			Object.assign(jar.context, { clearCookies: clear });
			await logins.flush(jar.context);
			expect(names(jar)).toEqual(["own@ehr.clinic.example"]);
		});
	});

	test("a restored login is hidden from cookie reads", async () => {
		const { jar, logins } = await cleared();
		await logins.approve(jar.context, EHR, PORTAL_HOST, [EHR]);
		expect(visibleCookies(await jar.context.cookies(), [EHR], logins.isRestored).map((c) => c.name)).toEqual([]);
	});

	test("Yes in the flow restores for the host and is owned by the asking session", async () => {
		let down = false;
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "alive" && down ? { yes: false, reason: "stopped" } : { yes: true }) });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		expect(plan).toMatchObject({ kind: "go", allow: [], yes: [EHR], host: PORTAL_HOST });
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		expect(names(jar)).toEqual([`sso@${PORTAL_HOST}`]);
		expect(r.asked.find((a) => a.mode === "login")).toMatchObject({ entry: EHR, site: PORTAL });
		down = true;
		await r.flow.sweep();
		expect(r.logins.approved(EHR, PORTAL_HOST)).toBe(false);
		await r.logins.flush(jar.context);
		expect(names(jar)).toEqual([]);
	});

	test("a login Yes ends with the launch that it was given for", async () => {
		const r = rig({ entries: [EHR] });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		r.flow.relaunched();
		expect(r.logins.approved(EHR, PORTAL_HOST)).toBe(false);
		await r.logins.flush(jar.context);
		expect(names(jar)).toEqual([]);
		expect(await r.flow.plan("https://portal.clinic.example/", "agent-1", true)).toMatchObject({ yes: [EHR] });
	});

	test("an Allow that relaunches drops a login Yes asked for in the same plan and asks again on the next goto", async () => {
		const r = rig({ entries: [EHR, "https://clinic.example"] });
		await clearSharedLogins(fakeContext([shared()]).context, [EHR, "https://clinic.example"], r.logins);
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		expect(plan).toMatchObject({ kind: "go", yes: [] });
		expect(r.asked.filter((a) => a.mode === "login")).toEqual([]);
	});

	test("No in the flow keeps the login cleared and drops the copy", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "login" ? { yes: false, reason: "no" } : { yes: true }) });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		expect(plan).toMatchObject({ kind: "go", yes: [] });
		expect(r.logins.pending([EHR], PORTAL_HOST)).toEqual([]);
	});

	test("a Yes ends when its entry leaves the list, and the login is asked about again when the entry comes back", async () => {
		const r = rig({ entries: [EHR] });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan("https://portal.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		expect(r.logins.approved(EHR, PORTAL_HOST)).toBe(true);
		r.list.set([]);
		expect(r.flow.active()).toBe(false);
		r.list.set([EHR]);
		expect(r.logins.approved(EHR, PORTAL_HOST)).toBe(false);
		await r.logins.flush(jar.context);
		expect(names(jar)).toEqual([]);
		expect(r.logins.pending([EHR], PORTAL_HOST)).toEqual([EHR]);
	});

	test("a busy refusal keeps the copy, so the next address can ask again", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "login" ? { yes: false, reason: DG_SITE_BUSY } : { yes: true }) });
		await clearSharedLogins(fakeContext([shared()]).context, [EHR], r.logins);
		expect(await r.flow.plan("https://portal.clinic.example/", "agent-1", true)).toMatchObject({ kind: "go", yes: [] });
		expect(r.logins.pending([EHR], PORTAL_HOST)).toEqual([EHR]);
	});

	test("a question that nobody could answer keeps the copy, so the next address can ask again", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "login" ? { yes: false, reason: NO_EXTENSION } : { yes: true }) });
		await clearSharedLogins(fakeContext([shared()]).context, [EHR], r.logins);
		expect(await r.flow.plan("https://portal.clinic.example/", "agent-1", true)).toMatchObject({ kind: "go", yes: [] });
		expect(r.logins.pending([EHR], PORTAL_HOST)).toEqual([EHR]);
	});

	test("an agent without a session id gets no login question", async () => {
		const r = rig();
		await clearSharedLogins(fakeContext([shared()]).context, [EHR], r.logins);
		await r.flow.plan("https://portal.clinic.example/", undefined, true);
		expect(r.asked).toEqual([]);
	});
});

describe("a sign-in on the allowed entry itself", () => {
	const OWN_HOST = "ehr.clinic.example";
	const names = (jar: ReturnType<typeof fakeContext>) => jar.jar().map((c) => `${c.name}@${c.domain}`).sort();

	async function allowedEntry() {
		const r = rig({ entries: [EHR] });
		const jar = fakeContext([]);
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		return { r, jar };
	}

	test("survives the guard as a host-only copy for the entry host, with no question", async () => {
		const { r, jar } = await allowedEntry();
		await jar.context.addCookies([cookie("sso", ".clinic.example", "TOKEN")]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		expect(jar.jar().map((c) => [c.name, c.domain, c.value, c.expires])).toEqual([["sso", OWN_HOST, "TOKEN", -1]]);
		expect(r.asked.filter((a) => a.mode === "login")).toEqual([]);
		expect(r.logins.pending([EHR], OWN_HOST)).toEqual([]);
	});

	test("the next goto to the entry asks no login question", async () => {
		const { r, jar } = await allowedEntry();
		await jar.context.addCookies([cookie("sso", ".clinic.example")]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		await r.flow.plan("https://ehr.clinic.example/next", "agent-1", true);
		expect(r.asked.filter((a) => a.mode === "login")).toEqual([]);
	});

	test("a sister host gets no cookie and has to be asked on its own", async () => {
		const { r, jar } = await allowedEntry();
		await jar.context.addCookies([cookie("sso", ".clinic.example")]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		expect(names(jar).some((name) => name.endsWith("@portal.clinic.example"))).toBe(false);
		expect(r.logins.pending([EHR], "portal.clinic.example")).toEqual([EHR]);
	});

	test("a cookie that script can read is cleared", async () => {
		const { r, jar } = await allowedEntry();
		await jar.context.addCookies([{ ...cookie("sso", ".clinic.example"), httpOnly: false }]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		expect(names(jar)).toEqual([]);
	});

	test("Stop removes it", async () => {
		let down = false;
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "alive" && down ? { yes: false, reason: "stopped" } : { yes: true }) });
		const jar = fakeContext([]);
		const plan = await r.flow.plan("https://ehr.clinic.example/", "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		await jar.context.addCookies([cookie("sso", ".clinic.example")]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		down = true;
		expect(await r.flow.sweep()).toBe(true);
		await r.logins.flush(jar.context);
		expect(names(jar)).toEqual([]);
	});

	test("no cookie read shows it", async () => {
		const { r, jar } = await allowedEntry();
		await jar.context.addCookies([cookie("sso", ".clinic.example", "TOKEN")]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		expect(visibleCookies(await jar.context.cookies(), [EHR], r.logins.isRestored)).toEqual([]);
	});
});

describe("each approval belongs to one asking session, entry and host", () => {
	const twoOwners = async (alive: Record<string, boolean>) => {
		const r = rig({ entries: [EHR], answers: (input) => (input.mode === "alive" && alive[input.agentSession ?? ""] === false ? { yes: false, reason: "stopped" } : { yes: true }) });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const login = async (session: string, address: string) => {
			const plan = await r.flow.plan(address, session, true);
			if (plan.kind !== "go") throw new Error(plan.text);
			expect(await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context })).toBeUndefined();
		};
		const settle = async () => (await r.flow.sweep(), await r.logins.flush(jar.context), names(jar));
		return { r, jar, login, settle };
	};

	test("a Yes of a second session for another host does not take over the first one: a Stop ends the login of its own session only", async () => {
		const alive: Record<string, boolean> = {};
		const { login, settle } = await twoOwners(alive);
		await login("agent-1", "https://portal.clinic.example/");
		await login("agent-2", "https://third.clinic.example/");
		alive["agent-1"] = false;
		expect(await settle()).toEqual(["sso@third.clinic.example"]);
		alive["agent-2"] = false;
		expect(await settle()).toEqual([]);
	});

	test("two sessions with a Yes for one host: the login stays while one of them runs and goes with the last", async () => {
		const alive: Record<string, boolean> = {};
		const { r, login, settle } = await twoOwners(alive);
		await login("agent-1", "https://portal.clinic.example/");
		await login("agent-2", "https://portal.clinic.example/");
		expect(r.asked.filter((a) => a.mode === "login").map((a) => a.agentSession)).toEqual(["agent-1", "agent-2"]);
		const before = { one: r.flow.ended("agent-1"), two: r.flow.ended("agent-2") };
		alive["agent-1"] = false;
		expect(await settle()).toEqual([`sso@${PORTAL_HOST}`]);
		expect(r.flow.ended("agent-1")).toBeGreaterThan(before.one);
		expect(r.flow.ended("agent-2")).toBe(before.two);
		alive["agent-2"] = false;
		expect(await settle()).toEqual([]);
	});

	test("a session with no Yes of its own cannot open a host that uses the login of another session", async () => {
		const r = rig({ entries: [EHR], answers: (input) => (input.agentSession === "agent-2" && input.mode === "login" ? { yes: false, reason: "The person clicked Stop" } : { yes: true }) });
		const jar = fakeContext([shared()]);
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const plan = await r.flow.plan(PORTAL, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, { relaunch: async () => undefined, context: () => jar.context });
		expect(await r.flow.plan(PORTAL, "agent-2", true)).toMatchObject({ kind: "refused", text: OTHER_OWNER_ERROR(PORTAL, EHR, "The person clicked Stop") });
		expect(await r.flow.plan(PORTAL, "agent-1", true)).toMatchObject({ kind: "go", yes: [] });
	});

	test("a goto that was let through before another session got its login is refused when its turn comes", async () => {
		const jar = fakeContext([shared()]);
		const r = rig({ answers: (input) => (input.agentSession === "agent-2" ? { yes: false, reason: DG_SITE_BUSY } : { yes: true }) });
		await clearSharedLogins(jar.context, [EHR], r.logins);
		const [first, second] = await Promise.all([r.flow.plan(PORTAL, "agent-1", true), r.flow.plan(PORTAL, "agent-2", true)]);
		if (first.kind !== "go" || second.kind !== "go") throw new Error("plan");
		const ops = { relaunch: async () => undefined, context: () => jar.context };
		expect(await r.flow.apply(first, ops)).toBeUndefined();
		expect(names(jar)).toEqual([`sso@${PORTAL_HOST}`]);
		expect(await r.flow.apply(second, ops)).toBe(LATE_LOGIN_ERROR);
	});

	test.each(["the question", "the wait in the queue", "the look for the parent domain", "the relaunch"])("a change of config.toml during %s ends the answer", async (during) => {
		let stamp = "1";
		const change = (at: string) => void (at === during && (stamp = "2"));
		const flow = createAllowFlow({
			parentOf: async (...args) => (change("the look for the parent domain"), parentOf(...args)),
			list: { ...config([EHR]), stamp: () => stamp }, logins: createSharedLogins(), browserSession: "default", instance: () => 1,
			ask: async (input) => (input.mode === "ask" && change("the question"), { yes: true }),
		});
		const plan = await flow.plan(EHR, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		change("the wait in the queue");
		expect(await flow.apply(plan, { relaunch: async () => change("the relaunch"), context: () => fakeContext([]).context })).toBe(LIST_CHANGED_ERROR);
		flow.settle();
		expect([...flow.allowed]).toEqual([]);
	});

	test("a question from before a change of config.toml does not answer a later command", async () => {
		let stamp = "1";
		let answer = (_asked: Asked): void => undefined;
		let asked = 0;
		const flow = createAllowFlow({
			parentOf, list: { ...config([EHR]), stamp: () => stamp }, logins: createSharedLogins(), browserSession: "default", instance: () => 1,
			ask: () => ((asked += 1), new Promise<Asked>((resolve) => (answer = resolve))),
		});
		const first = flow.plan(EHR, "agent-1", true);
		stamp = "2";
		const second = flow.plan(EHR, "agent-1", true);
		expect(asked).toBe(2);
		answer({ yes: false, reason: DG_SITE_BUSY });
		expect(await second).toMatchObject({ kind: "refused" });
		void first;
	});

	test.each(["the alive check", "the look for the parent domain"])("an Allow is not used when the command goes away during %s", async (during) => {
		let gone = false;
		const list = config([EHR]);
		const leave = (at: string) => void (gone ||= at === during);
		const flow = createAllowFlow({
			parentOf: async (...args) => (leave("the look for the parent domain"), parentOf(...args)),
			list, logins: createSharedLogins(), browserSession: "default", instance: () => 1,
			ask: async (input) => (input.mode === "alive" && leave("the alive check"), { yes: true }),
		});
		const plan = await flow.plan(EHR, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		let relaunched = 0;
		expect(await flow.apply(plan, { relaunch: async () => void relaunched++, context: () => fakeContext([]).context, gone: () => gone })).toBe(GONE_ERROR);
		expect([relaunched, flow.allowed.size, flow.sisters().parents.length]).toEqual([0, 0, 0]);
	});

	test("an Allow does not stay when the command goes away during the relaunch, and the next command asks again", async () => {
		const r = rig();
		let gone = false;
		const plan = await r.flow.plan(EHR, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		expect(await r.flow.apply(plan, { relaunch: async () => void (gone = true), context: () => fakeContext([]).context, gone: () => gone })).toBe(GONE_ERROR);
		expect([r.flow.allowed.size, r.flow.due(), r.flow.sisters().parents.length]).toEqual([0, true, 0]);
		await r.flow.plan(EHR, "agent-1", true);
		expect(r.asked.filter(({ mode }) => mode === "ask")).toHaveLength(2);
	});

	test.each([
		["for a sister host of an allowed site, during the relaunch", true],
		["for a shared login, during the write", false],
	])("a login Yes does not stay when the command goes away %s", async (_when, sister) => {
		const r = rig();
		const jar = fakeContext([]);
		r.logins.hold([shared()]);
		let gone = false;
		const go = async (address: string, ops: { relaunch(): Promise<void>; context(): BrowserContext }): Promise<string | undefined> => {
			const plan = await r.flow.plan(address, "agent-1", true);
			if (plan.kind !== "go") throw new Error("plan");
			return r.flow.apply(plan, { ...ops, gone: () => gone });
		};
		const stay = { relaunch: async () => undefined, context: () => jar.context };
		if (sister) await go(EHR, stay);
		const leaving = { relaunch: async () => void (gone = true), context: () => ((gone ||= !sister), jar.context) };
		expect(await go(PORTAL, leaving)).toBe(GONE_ERROR);
		await r.logins.flush(jar.context);
		expect([r.logins.approved(EHR, PORTAL_HOST), names(jar).includes(`sso@${PORTAL_HOST}`), r.flow.due()]).toEqual([false, false, sister]);
		gone = false;
		const before = r.asked.filter(({ mode }) => mode === "login").length;
		await r.flow.plan(PORTAL, "agent-1", true);
		expect(r.asked.filter(({ mode }) => mode === "login")).toHaveLength(before + 1);
	});

	test.each([
		["first", [true, false], [GONE_ERROR, undefined]],
		["second", [false, true], [undefined, GONE_ERROR]],
	] as const)("two commands share one login Yes, and the %s that leaves takes nothing from the other", async (_which, leaves, results) => {
		const r = rig();
		const jar = fakeContext([]);
		r.logins.hold([shared()]);
		const plans = await Promise.all([r.flow.plan(PORTAL, "agent-1", true), r.flow.plan(PORTAL, "agent-1", true)]);
		expect(r.asked.filter(({ mode }) => mode === "login")).toHaveLength(1);
		const given: (string | undefined)[] = [];
		for (const [at, plan] of plans.entries()) {
			if (plan.kind !== "go") throw new Error("plan");
			let gone = false;
			given.push(await r.flow.apply(plan, { relaunch: async () => undefined, context: () => ((gone = leaves[at] === true), jar.context), gone: () => gone }));
		}
		await r.logins.flush(jar.context);
		expect(given).toEqual([...results]);
		expect([r.logins.approved(EHR, PORTAL_HOST), names(jar).includes(`sso@${PORTAL_HOST}`)]).toEqual([true, true]);
	});

	test.each(["alive", "ask", "login"] as const)("a connection that comes after the limit sends no %s request and is closed", async (mode) => {
		let connected: (link: AskLink) => void = () => undefined;
		const seen: string[] = [];
		const input: AskInput = { mode, agentSession: "a", browserSession: "default", ...(mode === "alive" ? {} : { entry: EHR, id: "00000000aaaaaaaa", instance: 1 }), ...(mode === "login" ? { site: PORTAL } : {}) };
		expect(await askExtension({ connect: () => new Promise((resolve) => (connected = resolve)) }, input, 20)).toEqual({ yes: false, reason: NO_EXTENSION });
		connected({ request: () => (seen.push("request"), new Promise(() => undefined)), close: () => void seen.push("close") });
		await Bun.sleep(5);
		expect(seen).toEqual(["close"]);
	});

	test("a question that is still open at the limit loses its connection, so the popup closes", async () => {
		const seen: string[] = [];
		const link: AskLink = { request: () => (seen.push("request"), new Promise(() => undefined)), close: () => void seen.push("close") };
		const input: AskInput = { mode: "ask", agentSession: "a", browserSession: "default", entry: EHR, id: "00000000aaaaaaaa", instance: 1 };
		expect((await askExtension({ connect: async () => link }, input, 20)).yes).toBe(false);
		expect(seen).toEqual(["request", "close"]);
	});

	test("tells the caller about each question when it opens and when it is answered", async () => {
		const { flow } = rig({ entries: [EHR, "https://clinic.example"] });
		let told = 0;
		await flow.plan("https://ehr.clinic.example/a", "agent-1", true, () => void told++);
		expect(told).toBe(4);
	});

	test("two sessions that ask at once do not share one answer", async () => {
		const { flow, asked } = rig();
		await Promise.all([flow.plan(EHR, "agent-1", true), flow.plan(EHR, "agent-2", true)]);
		expect(asked.map((a) => a.agentSession)).toEqual(["agent-1", "agent-2"]);
	});
});

describe("sister hosts of an allowed entry stay closed", () => {
	const allow = async (r: ReturnType<typeof rig>, address: string, session = "agent-1") => {
		const plan = await r.flow.plan(address, session, true);
		if (plan.kind !== "go") throw new Error(plan.text);
		expect(await r.flow.apply(plan, { ...r.launch, relaunch: async () => (r.flow.relaunched(), r.launch.relaunch()) })).toBeUndefined();
	};
	const closed = (r: ReturnType<typeof rig>, host: string) => sisterHostBlocked(host, r.flow.sisters());

	test("nothing is closed before an Allow, and only hosts below the shared parent domain after it", async () => {
		const r = rig();
		expect(r.flow.sisters().parents).toEqual([]);
		await allow(r, EHR);
		expect(["portal.clinic.example", "clinic.example", "a.portal.clinic.example"].map((host) => closed(r, host))).toEqual([true, true, true]);
		expect(["ehr.clinic.example", "sub.ehr.clinic.example", "other.example", "notclinic.example"].map((host) => closed(r, host))).toEqual([false, false, false, false]);
	});

	test("a Yes opens that one host after a relaunch, and not its subdomains", async () => {
		const r = rig();
		await allow(r, EHR);
		await allow(r, PORTAL);
		expect(r.ops.relaunched).toBe(2);
		expect(["portal.clinic.example", "a.portal.clinic.example", "third.clinic.example"].map((host) => closed(r, host))).toEqual([false, true, true]);
	});

	test("a No keeps the host closed until the access ends, and asks no second time", async () => {
		const r = rig({ answers: (input) => (input.mode === "login" ? { yes: false, reason: "The person did not allow it" } : { yes: true }) });
		await allow(r, EHR);
		const text = SISTER_ERROR(PORTAL, EHR, "The person did not allow it");
		expect(await r.flow.plan(PORTAL, "agent-1", true)).toMatchObject({ kind: "refused", text });
		expect(await r.flow.plan(PORTAL, "agent-1", true)).toMatchObject({ kind: "refused", text });
		expect(r.asked.filter((a) => a.mode === "login")).toHaveLength(1);
		expect(closed(r, PORTAL_HOST)).toBe(true);
	});

	test("a login Yes is not used when the access ended during the relaunch", async () => {
		const r = rig();
		await allow(r, EHR);
		const plan = await r.flow.plan(PORTAL, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		expect(await r.flow.apply(plan, { ...r.launch, relaunch: async () => void r.flow.allowed.delete(EHR) })).toBe(STOPPED_ERROR);
		expect(r.logins.approved(EHR, PORTAL_HOST)).toBe(false);
		expect(r.flow.settle()).toBe(true);
	});

	test("a sister host with a trailing dot asks the same question as without it", async () => {
		const r = rig();
		await allow(r, EHR);
		expect(await r.flow.plan(`https://${PORTAL_HOST}./a`, "agent-1", true)).toMatchObject({ kind: "go", host: PORTAL_HOST, yes: [EHR] });
		expect(r.asked.at(-1)).toMatchObject({ mode: "login", entry: EHR, site: `https://${PORTAL_HOST}` });
	});

	test("an alive check that fails before a second answer ends the access that the agent already has", async () => {
		let down = false;
		const r = rig({ answers: (input) => (down && input.mode === "alive" ? { yes: false, reason: "the dg daemon did not answer" } : { yes: true }) });
		await allow(r, EHR);
		const plan = await r.flow.plan(PORTAL, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		down = true;
		expect(await r.flow.apply(plan, r.launch)).toBe(STOPPED_ERROR);
		down = false;
		expect([...r.flow.allowed]).toEqual([]);
		expect(r.flow.ended("agent-1")).toBeGreaterThan(0);
		expect(r.flow.settle()).toBe(true);
	});

	test("a failed alive check of one agent leaves the access of another", async () => {
		const r = rig({ entries: [EHR, "https://other.example"], answers: (input) => (input.agentSession === "agent-2" && input.mode === "alive" ? { yes: false, reason: "stopped" } : { yes: true }) });
		await allow(r, EHR);
		const plan = await r.flow.plan("https://other.example", "agent-2", true);
		if (plan.kind !== "go") throw new Error("plan");
		expect(await r.flow.apply(plan, r.launch)).toBe(STOPPED_ERROR);
		expect([...r.flow.allowed]).toEqual([EHR]);
		expect(r.flow.settle()).toBe(false);
	});

	test("a hold after a No for another host refuses now and asks again later", async () => {
		let reason = "The person was asked a short time ago and did not allow it. The question does not show again for 10 minutes.";
		const r = rig({ answers: (input) => (input.mode === "login" && reason !== "" ? { yes: false, reason } : { yes: true }) });
		await allow(r, EHR);
		expect(await r.flow.plan(PORTAL, "agent-1", true)).toMatchObject({ kind: "refused", text: SISTER_ERROR(PORTAL, EHR, reason) });
		reason = "";
		expect(await r.flow.plan(PORTAL, "agent-1", true)).toMatchObject({ kind: "go", yes: [EHR] });
	});

	test("no extension and an agent with no session id keep it closed too", async () => {
		const r = rig({ answers: (input) => (input.mode === "login" ? { yes: false, reason: NO_EXTENSION } : { yes: true }) });
		await allow(r, EHR);
		expect(await r.flow.plan(PORTAL, "agent-1", true)).toMatchObject({ kind: "refused", text: expect.stringContaining("Nobody was asked") });
		expect(await r.flow.plan(PORTAL, undefined, true)).toMatchObject({ kind: "refused", text: NO_ASK_ERROR(PORTAL) });
	});

	test("the end of the Yes closes the host at once and asks for a relaunch; the end of the Allow opens the sisters", async () => {
		const down = new Set<string>();
		const r = rig({ answers: (input) => (input.mode === "alive" && down.has(input.agentSession ?? "") ? { yes: false, reason: "stopped" } : { yes: true }) });
		await allow(r, EHR);
		await allow(r, PORTAL, "agent-2");
		down.add("agent-2");
		expect(await r.flow.sweep()).toBe(true);
		expect(closed(r, PORTAL_HOST)).toBe(true);
		expect([...r.flow.allowed]).toEqual([EHR]);
		down.add("agent-1");
		expect(await r.flow.sweep()).toBe(true);
		expect(r.flow.sisters().parents).toEqual([]);
	});

	test("a second listed entry opens with its own Allow", async () => {
		const r = rig({ entries: [EHR, LAB] });
		await allow(r, EHR);
		await allow(r, LAB);
		expect(["lab.clinic.example", "ehr.clinic.example", PORTAL_HOST].map((host) => closed(r, host))).toEqual([false, false, true]);
	});

	test("a host that two allowed entries can share a login with needs a Yes for each of them", async () => {
		const r = rig({ entries: [EHR, LAB] });
		await allow(r, EHR);
		await allow(r, PORTAL);
		const plan = await r.flow.plan(LAB, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await r.flow.apply(plan, r.launch);
		expect(closed(r, PORTAL_HOST)).toBe(true);
	});

	test("an entry with no parent domain closes nothing, and an unknown parent gives no access", async () => {
		const r = rig({ entries: ["https://example.test"] });
		await allow(r, "https://example.test");
		expect(r.flow.sisters().parents).toEqual([]);
		const broken = createAllowFlow({ list: config([EHR]), logins: createSharedLogins(), ask: async () => ({ yes: true }), parentOf: () => Promise.reject(new Error("cannot tell")), browserSession: "default", instance: () => 1 });
		const plan = await broken.plan(EHR, "agent-1", true);
		if (plan.kind !== "go") throw new Error("plan");
		await expect(broken.apply(plan, r.launch)).rejects.toThrow("cannot tell");
		expect(broken.allowed.size).toBe(0);
	});
});
