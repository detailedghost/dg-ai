import { describe, expect, it } from "bun:test";
import type { GrantAnswer } from "@/lib/background/grant-store";
import { createSessionControl } from "@/lib/background/session-control";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";
import type { GrantNonces } from "@/lib/background/webmcp-grant-nonces";
import { createSiteAllow, DG_ALWAYS_KEY, DG_HOLD_MS, DG_OPEN_MAX, type DgSiteRequest, type SiteAllowWindows } from "@/lib/background/site-allow-prompt";
import { dgSiteView, promptViewOf } from "@/lib/features/prompt-page";

function area() {
	const data: Record<string, unknown> = {};
	return {
		data,
		get: async (key: string | null) => (key === null ? { ...data } : { [key]: data[key] }),
		set: async (items: Record<string, unknown>) => void Object.assign(data, items),
		remove: async (key: string) => void delete data[key],
	};
}

const ENTRY = "https://ehr.example.org";
const ALLOW: GrantAnswer = { choice: "allow", scope: "session", remember: "session" };
const DENY: GrantAnswer = { ...ALLOW, choice: "deny" };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function alwaysDeps() {
	const held = new Set<string>();
	const nonces: GrantNonces = {
		has: async (nonce) => held.has(nonce),
		add: async (nonce) => void held.add(nonce),
		remove: async (nonce) => void held.delete(nonce),
		removeGrant: async () => void held.clear(),
		clear: async () => void held.clear(),
	};
	const key = crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
	return { signer: createWebMcpSigner({ loadKey: () => key }), nonces };
}

function setup({ timeoutMs = 60_000 }: { timeoutMs?: number } = {}) {
	const storage = { session: area(), local: area() };
	const real = createSessionControl({ storage: storage as never });
	const touched: string[] = [];
	const control = {
		allowed: async (...args: Parameters<typeof real.allowed>) => (touched.push("allowed"), real.allowed(...args)),
		allow: async (...args: Parameters<typeof real.allow>) => (touched.push("allow"), real.allow(...args)),
		removeSite: real.removeSite,
		phiGroupKey: real.phiGroupKey,
		revokeMark: real.revokeMark,
		groupHeld: real.groupHeld,
		grantScoped: real.grantScoped,
		revokeScoped: real.revokeScoped,
	};
	const opened: string[] = [];
	const closed: number[] = [];
	const removed: ((windowId: number) => void)[] = [];
	let ids = 0;
	let clock = 1_000_000;
	const windows: SiteAllowWindows = {
		open: async (url) => (opened.push(url), 500 + opened.length),
		close: async (windowId) => void closed.push(windowId),
		onRemoved: (listener) => void removed.push(listener),
	};
	const allow = createSiteAllow({ control, storage: storage as never, windows, pageUrl: (path) => `chrome-extension://dg${path}`, timeoutMs, always: alwaysDeps(), newId: () => `id${++ids}`, now: () => clock });
	return { allow, storage, touched, opened, closed, removed, advance: (ms: number) => void (clock += ms) };
}

const other = (over: Partial<DgSiteRequest> = {}): DgSiteRequest => ask({ browserSession: "other", id: "fedcba9876543210", ...over });
const ask = (over: Partial<DgSiteRequest> = {}): DgSiteRequest => ({ browser: "dg", kind: "allow", sessionId: "agent-1", agent: "claude (agent-1)", id: "0123456789abcdef", siteKey: ENTRY, browserSession: "default", ...over });

describe("a question for dg's own browser", () => {
	it("opens the popup and resolves allow after the person's click", async () => {
		const { allow, opened } = setup();
		const pending = allow.requestDgBrowser(ask());
		await tick();
		expect(opened).toHaveLength(1);
		expect(allow.show("id1")).toMatchObject({ browser: "dg", kind: "allow", siteKey: ENTRY, browserSession: "default" });
		allow.answer("id1", ALLOW);
		expect(await pending).toBe("allow");
	});

	it("never reads or writes the real browser: no allowed site, no grant, no PHI mark", async () => {
		const { allow, touched, storage } = setup();
		const pending = allow.requestDgBrowser(ask());
		await tick();
		allow.answer("id1", { ...ALLOW, scope: "all", remember: "30d" });
		await pending;
		expect(touched).toEqual([]);
		expect(Object.keys(storage.session.data)).toEqual([]);
		expect(Object.keys(storage.local.data).filter((key) => !key.startsWith("dgSiteHold:"))).toEqual([]);
	});

	it("closes the popup of an asker that went away, takes no late click and holds nothing", async () => {
		const { allow, opened, closed, storage } = setup();
		const asker = new AbortController();
		const pending = allow.requestDgBrowser(ask({ kind: "login" }), asker.signal);
		const joined = allow.requestDgBrowser(other({ kind: "login", sessionId: "agent-2" }));
		await tick();
		asker.abort();
		allow.answer("id1", { ...ALLOW, always: true });
		expect([await pending, await joined]).toEqual(["canceled", "busy"]);
		await tick();
		expect(closed).toEqual([501]);
		expect(await allow.dgSharedLoginsAlways()).toBe(false);
		expect(Object.keys(storage.local.data)).toEqual([]);
		void allow.requestDgBrowser(ask({ kind: "login" }));
		await tick();
		expect(opened).toHaveLength(2);
	});

	it("opens no popup for an asker that is already gone", async () => {
		const { allow, opened } = setup();
		expect(await allow.requestDgBrowser(ask(), AbortSignal.abort())).toBe("canceled");
		expect(opened).toEqual([]);
	});

	it("reads a PHI choice as a no, so the page cannot send an answer that the card does not offer", async () => {
		const { allow } = setup();
		const pending = allow.requestDgBrowser(ask());
		await tick();
		allow.answer("id1", { ...ALLOW, choice: "phi" });
		expect(await pending).toBe("deny");
	});

	it.each([
		["a Deny", (allow: ReturnType<typeof setup>["allow"], removed: ((id: number) => void)[]) => allow.answer("id1", DENY)],
		["a closed window", (_allow: ReturnType<typeof setup>["allow"], removed: ((id: number) => void)[]) => removed.forEach((listener) => listener(501))],
	])("holds the entry for ten minutes after %s, for every agent session and browser session", async (_name, end) => {
		const { allow, opened, removed, advance } = setup();
		const first = allow.requestDgBrowser(ask());
		await tick();
		end(allow, removed);
		expect(["deny", "closed"]).toContain(await first);
		expect(await allow.requestDgBrowser(ask({ sessionId: "agent-2" }))).toBe("held");
		expect(await allow.requestDgBrowser(other())).toBe("held");
		expect(opened).toHaveLength(1);
		advance(DG_HOLD_MS - 1);
		expect(await allow.requestDgBrowser(ask())).toBe("held");
		advance(2);
		const later = allow.requestDgBrowser(ask());
		await tick();
		expect(opened).toHaveLength(2);
		allow.answer("id2", ALLOW);
		expect(await later).toBe("allow");
	});

	it("holds the entry after a timeout", async () => {
		const { allow, opened } = setup({ timeoutMs: 5 });
		expect(await allow.requestDgBrowser(ask())).toBe("timeout");
		expect(await allow.requestDgBrowser(ask())).toBe("held");
		expect(opened).toHaveLength(1);
	});

	it("keeps the hold after the service worker restarts", async () => {
		const first = setup();
		const pending = first.allow.requestDgBrowser(ask());
		await tick();
		first.allow.answer("id1", DENY);
		await pending;
		const restarted = createSiteAllow({
			control: { allowed: async () => false, allow: async () => undefined, removeSite: async () => undefined, groupKey: async () => undefined } as never,
			storage: first.storage as never,
			windows: { open: async () => 1, close: async () => undefined, onRemoved: () => undefined },
			pageUrl: (path) => path,
			now: () => 1_000_001,
		});
		expect(await restarted.requestDgBrowser(ask())).toBe("held");
	});

	it("does not hold an entry when no window could open", async () => {
		const storage = { session: area(), local: area() };
		const allow = createSiteAllow({
			control: { allowed: async () => false, allow: async () => undefined, removeSite: async () => undefined, groupKey: async () => undefined } as never,
			storage: storage as never,
			windows: { open: async () => undefined, close: async () => undefined, onRemoved: () => undefined },
			pageUrl: (path) => path,
		});
		expect(await allow.requestDgBrowser(ask())).toBe("unopened");
		expect(await allow.requestDgBrowser(ask())).toBe("unopened");
	});

	it("joins a second ask for the same browser session and entry to the held question", async () => {
		const { allow, opened } = setup();
		const first = allow.requestDgBrowser(ask());
		const second = allow.requestDgBrowser(ask());
		await tick();
		expect(opened).toHaveLength(1);
		allow.answer("id1", ALLOW);
		expect(await Promise.all([first, second])).toEqual(["allow", "allow"]);
	});

	it("joins a second dg browser to the open question for the entry: one popup, and the Allow counts only for the browser that the popup names", async () => {
		const { allow, opened } = setup();
		const first = allow.requestDgBrowser(ask());
		const second = allow.requestDgBrowser(other({ agent: "codex (agent-2)" }));
		await tick();
		expect(opened).toHaveLength(1);
		expect(allow.show("id1")).toMatchObject({ browserSession: "default", agent: "claude (agent-1)" });
		allow.answer("id1", ALLOW);
		expect(await Promise.all([first, second])).toEqual(["allow", "busy"]);
	});

	it("counts an Allow only for the asker that opened the popup, even when another daemon uses the same browser session name", async () => {
		const { allow } = setup();
		const first = allow.requestDgBrowser(ask());
		const same = allow.requestDgBrowser(ask({ id: "fedcba9876543210" }));
		await tick();
		allow.answer("id1", ALLOW);
		expect(await Promise.all([first, same])).toEqual(["allow", "busy"]);
	});

	it.each([
		["browser session", { browserSession: "other" }],
		["agent session", { sessionId: "agent-2" }],
		["agent name", { agent: "codex (agent-1)" }],
		["login host", { site: "https://third.example.org" }],
	])("gives no Allow to a request with the same id and another %s", async (_name, change) => {
		const { allow } = setup();
		const shown = ask({ kind: "login", site: "https://portal.example.org" });
		const first = allow.requestDgBrowser(shown);
		const second = allow.requestDgBrowser({ ...shown, ...change });
		await tick();
		allow.answer("id1", ALLOW);
		expect(await Promise.all([first, second])).toEqual(["allow", "busy"]);
	});

	it("gives a joined question about another login host a hold after a No, because the person did not see that host", async () => {
		const { allow } = setup();
		const first = allow.requestDgBrowser(ask({ kind: "login", site: "https://portal.example.org" }));
		const second = allow.requestDgBrowser(other({ kind: "login", site: "https://third.example.org" }));
		await tick();
		allow.answer("id1", DENY);
		expect(await Promise.all([first, second])).toEqual(["deny", "held"]);
	});

	it("lets the joined browser ask again at once after an Allow, with no hold", async () => {
		const { allow, opened } = setup();
		const first = allow.requestDgBrowser(ask());
		const second = allow.requestDgBrowser(other());
		await tick();
		allow.answer("id1", ALLOW);
		await Promise.all([first, second]);
		const later = allow.requestDgBrowser(other());
		await tick();
		expect(opened).toHaveLength(2);
		expect(allow.show("id2")).toMatchObject({ browserSession: "other" });
		allow.answer("id2", ALLOW);
		expect(await later).toBe("allow");
	});

	it("gives a joined browser the same refusal and one shared hold after a No", async () => {
		const { allow, opened } = setup();
		const first = allow.requestDgBrowser(ask());
		const second = allow.requestDgBrowser(other());
		await tick();
		allow.answer("id1", DENY);
		expect(await Promise.all([first, second])).toEqual(["deny", "deny"]);
		expect(await allow.requestDgBrowser(ask({ browserSession: "third" }))).toBe("held");
		expect(opened).toHaveLength(1);
	});

	it("keeps a login question and an entry question for the same entry apart", async () => {
		const { allow, opened } = setup();
		void allow.requestDgBrowser(ask());
		void allow.requestDgBrowser(other({ kind: "login", site: "https://portal.example.org", sessionId: "agent-2" }));
		await tick();
		expect(opened).toHaveLength(2);
	});

	it("ends a question when its agent session is forgotten", async () => {
		const { allow } = setup();
		const pending = allow.requestDgBrowser(ask());
		await tick();
		await allow.forget("agent-1");
		expect(await pending).toBe("closed");
	});
});

describe("a question about a shared login", () => {
	const login = (over: Partial<DgSiteRequest> = {}) => ask({ kind: "login", site: "https://portal.example.org", ...over });

	it("shows one popup for an entry however many sites of the shared domain ask, and counts the Yes only for the site that the popup names", async () => {
		const { allow, opened } = setup();
		const first = allow.requestDgBrowser(login());
		const second = allow.requestDgBrowser(login({ site: "https://lab.example.org", id: "00000000000000aa" }));
		const third = allow.requestDgBrowser(login({ site: "https://other.example.org", browserSession: "other", id: "fedcba9876543210" }));
		await tick();
		expect(opened).toHaveLength(1);
		expect(allow.show("id1")).toMatchObject({ site: "https://portal.example.org" });
		allow.answer("id1", ALLOW);
		expect(await Promise.all([first, second, third])).toEqual(["allow", "busy", "busy"]);
	});

	it("asks in the popup and holds a No separately from the question about the entry", async () => {
		const { allow, opened } = setup();
		const pending = allow.requestDgBrowser(login());
		await tick();
		allow.answer("id1", DENY);
		expect(await pending).toBe("deny");
		expect(await allow.requestDgBrowser(login())).toBe("held");
		const entry = allow.requestDgBrowser(ask());
		await tick();
		expect(opened).toHaveLength(2);
		allow.answer("id2", DENY);
		await entry;
	});

	it("turns Always on only from a click on Yes in the popup", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestDgBrowser(login());
		await tick();
		allow.answer("id1", { ...ALLOW, always: true });
		expect(await pending).toBe("allow");
		expect(Object.keys(storage.local.data[DG_ALWAYS_KEY] as object).sort()).toEqual(["mac", "nonce"]);
		expect(await allow.dgSharedLoginsAlways()).toBe(true);
	});

	it("does not turn Always on after a No, or for a question about an entry", async () => {
		const { allow, storage } = setup();
		const no = allow.requestDgBrowser(login());
		await tick();
		allow.answer("id1", { ...DENY, always: true });
		await no;
		const entry = allow.requestDgBrowser(ask({ siteKey: "https://lab.example.org" }));
		await tick();
		allow.answer("id2", { ...ALLOW, always: true });
		await entry;
		expect(storage.local.data[DG_ALWAYS_KEY]).toBeUndefined();
	});

	const turnedOn = async () => {
		const made = setup();
		const pending = made.allow.requestDgBrowser(login());
		await tick();
		made.allow.answer("id1", { ...ALLOW, always: true });
		await pending;
		return made;
	};

	it("answers Yes at once while Always is on, and still never for an entry", async () => {
		const { allow, opened } = await turnedOn();
		const before = opened.length;
		expect(await allow.requestDgBrowser(login({ id: "aaaa000000000001", sessionId: "agent-2" }))).toBe("always");
		expect(opened).toHaveLength(before);
		void allow.requestDgBrowser(ask());
		await tick();
		expect(opened).toHaveLength(before + 1);
	});

	it.each([
		["true", true],
		["an object that nobody signed", { nonce: "n1", mac: "00" }],
		["a damaged value", { nonce: 5, mac: null }],
		["a string", "on"],
	])("reads %s that a content script wrote as off, and asks the person", async (_name, forged) => {
		const { allow, storage, opened } = setup();
		storage.local.data[DG_ALWAYS_KEY] = forged;
		expect(await allow.dgSharedLoginsAlways()).toBe(false);
		void allow.requestDgBrowser(login());
		while (opened.length === 0) await tick();
		expect(opened).toHaveLength(1);
		expect(allow.show("id1")).toMatchObject({ kind: "login" });
	});

	it("reads a signed value with a nonce that Turn off removed as off, so an old copy cannot come back", async () => {
		const { allow, storage } = await turnedOn();
		const copy = storage.local.data[DG_ALWAYS_KEY];
		await allow.turnOffDgSharedLoginsAlways();
		storage.local.data[DG_ALWAYS_KEY] = copy;
		expect(await allow.dgSharedLoginsAlways()).toBe(false);
	});

	it("reads a value as off when no signer is wired", async () => {
		const storage = { session: area(), local: area() };
		storage.local.data[DG_ALWAYS_KEY] = true;
		const bare = createSiteAllow({ control: createSessionControl({ storage: storage as never }), storage: storage as never, windows: { open: async () => 1, close: async () => undefined, onRemoved: () => undefined }, pageUrl: (path) => path });
		expect(await bare.dgSharedLoginsAlways()).toBe(false);
	});

	it("Turn off wins over an Always answer that is still being saved", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestDgBrowser(login());
		await tick();
		const { set } = storage.local;
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		storage.local.set = async (items) => (await gate, set(items));
		allow.answer("id1", { ...ALLOW, always: true });
		await tick();
		const off = allow.turnOffDgSharedLoginsAlways();
		await tick();
		release();
		await Promise.all([pending, off]);
		expect(await allow.dgSharedLoginsAlways()).toBe(false);
		expect(storage.local.data[DG_ALWAYS_KEY]).toBeUndefined();
	});

	it("turns Always off and has no way to turn it on", async () => {
		const { allow, storage } = setup();
		storage.local.data[DG_ALWAYS_KEY] = true;
		await allow.turnOffDgSharedLoginsAlways();
		expect(storage.local.data[DG_ALWAYS_KEY]).toBeUndefined();
		expect(await allow.dgSharedLoginsAlways()).toBe(false);
		expect(Object.keys(allow)).not.toContain("turnOnDgSharedLoginsAlways");
	});
});

describe("how many questions are open at once", () => {
	const lines = (n: number) => ask({ sessionId: `agent-${n}`, id: `00000000000000${String(10 + n)}`, siteKey: `https://ehr${n}.example.org`, browserSession: `b${n}` });

	it("gives a second question of the same asking session the busy refusal, with no hold", async () => {
		const { allow, opened, storage } = setup();
		const first = allow.requestDgBrowser(ask());
		await tick();
		expect(await allow.requestDgBrowser(ask({ siteKey: "https://lab.example.org", id: "aaaa000000000002" }))).toBe("busy");
		expect(opened).toHaveLength(1);
		expect(Object.keys(storage.local.data).filter((key) => key.startsWith("dgSiteHold:"))).toEqual([]);
		allow.answer("id1", ALLOW);
		await first;
		const next = allow.requestDgBrowser(ask({ siteKey: "https://lab.example.org", id: "aaaa000000000003" }));
		await tick();
		expect(opened).toHaveLength(2);
		allow.answer("id2", DENY);
		await next;
	});

	it(`opens at most ${DG_OPEN_MAX} popups in total and gives the rest the busy refusal with no hold`, async () => {
		const { allow, opened, storage } = setup();
		const open = Array.from({ length: DG_OPEN_MAX }, (_, n) => allow.requestDgBrowser(lines(n)));
		await tick();
		expect(opened).toHaveLength(DG_OPEN_MAX);
		expect(await allow.requestDgBrowser(lines(DG_OPEN_MAX))).toBe("busy");
		expect(opened).toHaveLength(DG_OPEN_MAX);
		expect(Object.keys(storage.local.data).filter((key) => key.startsWith("dgSiteHold:"))).toEqual([]);
		for (let n = 0; n < DG_OPEN_MAX; n += 1) allow.answer(`id${n + 1}`, DENY);
		await Promise.all(open);
		const again = allow.requestDgBrowser(lines(DG_OPEN_MAX));
		await tick();
		expect(opened).toHaveLength(DG_OPEN_MAX + 1);
		allow.answer(`id${DG_OPEN_MAX + 1}`, DENY);
		await again;
	});

	it("lets a second asker of the same entry join the one popup", async () => {
		const { allow, opened } = setup();
		const first = allow.requestDgBrowser(ask());
		await tick();
		const second = allow.requestDgBrowser(other({ sessionId: "agent-2" }));
		await tick();
		expect(opened).toHaveLength(1);
		allow.answer("id1", ALLOW);
		expect(await first).toBe("allow");
		expect(await second).toBe("busy");
	});
});

describe("the popup for dg's own browser", () => {
	it("shows only No and Allow, with No first, and hides the PHI card, the scope, the 30 days and the reason", () => {
		const view = dgSiteView(ask());
		expect(view.cards.map((card) => card.choice)).toEqual(["deny", "allow"]);
		expect(view.durations).toBe(false);
		expect(view.reasons).toBe(false);
		expect(view.intro).toContain("Every agent that uses this browser");
		expect(view.intro).toContain("closes the tabs of every agent");
		expect(view.subject).toContain("all its subdomains and ports");
	});

	it("shows the asking agent and the browser session as their own lines, for both kinds of question", () => {
		for (const view of [dgSiteView(ask()), dgSiteView(ask({ kind: "login", site: "https://portal.example.org" }))]) {
			expect(view.lines).toEqual(["Agent: claude (agent-1)", "Browser session: default"]);
			expect(view.intro).not.toContain("claude");
		}
	});

	it("names both sites in the login question and defaults to No", () => {
		const view = dgSiteView(ask({ kind: "login", site: "https://portal.example.org" }));
		expect(view.cards[0]?.choice).toBe("deny");
		expect(view.intro).toContain("https://portal.example.org shares a login with https://ehr.example.org");
		expect(view.intro).toContain("Default: No");
		expect(view.always).toBeDefined();
	});

	it("says in the Allow popup that a sign-in there works on this site only until the access ends", () => {
		const view = dgSiteView(ask());
		expect(view.intro).toContain("works on this site only, until the access ends");
		expect(view.intro).not.toMatch(/stays in the browser profile/);
	});

	it("says that the login goes to the named site only, and never that a site shares a login with itself", () => {
		const view = dgSiteView(ask({ kind: "login", site: "https://portal.example.org" }));
		expect(view.intro).toContain("to https://portal.example.org only");
		expect(view.cards[1]?.hint).toContain("that site only");
		expect(view.rule).toContain("only");
		expect(view.intro).not.toContain("https://ehr.example.org shares a login with https://ehr.example.org");
	});

	it("says that agents get no login value from dg, and that a page script can read a cookie without HttpOnly", () => {
		const { intro } = dgSiteView(ask({ kind: "login", site: "https://portal.example.org" }));
		expect(intro).not.toContain("Agents cannot read its value");
		expect(intro).toContain("Agents do not get its value from dg");
		expect(intro).toMatch(/script on an allowed or approved page can read a login cookie that has no HttpOnly mark/);
	});

	it("reads the text from the request, so a real-browser request keeps its own view", () => {
		expect(promptViewOf({ sessionId: "s", siteKey: ENTRY }).cards.map((card) => card.choice)).toContain("phi");
		expect(promptViewOf(ask()).cards.map((card) => card.choice)).not.toContain("phi");
	});
});

describe("Revoke all and open questions of dg's browser", () => {
	it("answers an open question with No, closes its window, and a later click changes nothing", async () => {
		const { allow, closed, opened } = setup();
		const open = allow.requestDgBrowser(ask());
		await tick();
		await tick();
		allow.revokeAll();
		allow.answer("id1", ALLOW);
		expect(await open).toBe("deny");
		expect(opened).toHaveLength(1);
		expect(closed).toEqual([501]);
	});

	it("does not leave Always on when Revoke all comes while the Yes is stored", async () => {
		const { allow } = setup();
		const open = allow.requestDgBrowser(ask({ kind: "login", site: "https://portal.example.org" }));
		await tick();
		await tick();
		allow.answer("id1", { ...ALLOW, always: true });
		await Promise.resolve();
		allow.revokeAll();
		expect(await open).toBe("deny");
		expect(await allow.dgSharedLoginsAlways()).toBe(false);
	});

	it("says in the Allow popup that sister sites stay closed, and does not say that the profile is safe by encryption", () => {
		const { intro } = dgSiteView(ask());
		expect(intro).toContain("Sister sites of this site");
		expect(intro).toContain("stay closed in this browser until the access ends");
		expect(intro).not.toContain("encrypted");
	});

	it("says in the login popup what a Stop does when two agents share the browser", () => {
		expect(dgSiteView(ask({ kind: "login", site: "https://portal.example.org" })).intro).toContain("a Stop of one agent leaves the login in the browser for the other");
	});
});
