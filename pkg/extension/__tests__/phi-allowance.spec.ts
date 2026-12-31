import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { effectiveFrameUrl } from "@/lib/background/frames";
import {
	allowanceMoment,
	createPhiAllowances,
	createPhiGate,
	PHI_ALLOWANCE_MSG,
	registerPhiAllowance,
} from "@/lib/background/phi-allowance";

const ID = "ext-id";
const POPUP = `chrome-extension://${ID}/popup.html`;
const SITE = "https://chart.phi.test";
const TAB = 4;

function area() {
	const held = new Map<string, unknown>();
	return {
		held,
		get: async (keys: string | string[] | null) =>
			keys === null
				? Object.fromEntries(held)
				: Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)])),
		set: async (items: Record<string, unknown>) => {
			for (const [key, value] of Object.entries(items)) held.set(key, value);
		},
		remove: async (keys: string | string[]) => {
			for (const key of Array.isArray(keys) ? keys : [keys]) held.delete(key);
		},
	};
}

type List = { sites: string[]; readable: boolean };
const KNOWN_EMPTY: List = { sites: [], readable: true };

async function harness({ marked = true, list = KNOWN_EMPTY }: { marked?: boolean; list?: List | null } = {}) {
	const session = area();
	const local = area();
	const allowances = createPhiAllowances({ storage: { session } });
	const marks = { marked, listeners: [] as (() => void)[] };
	const siteAllow = {
		siteMarked: async () => marks.marked,
		onMark: (listener: () => void) => marks.listeners.push(listener),
	};
	const gate = createPhiGate({ siteAllow, allowances, storage: { session } });
	if (list) await gate.noteConfigList(list);
	const listeners: ((message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown)[] = [];
	registerPhiAllowance({
		runtime: {
			id: ID,
			getURL: (path) => `chrome-extension://${ID}/${path}`,
			onMessage: { addListener: (listener) => listeners.push(listener) },
		},
		allowances,
		gate,
		tabUrl: async () => `${SITE}/chart/1`,
	});
	const send = async (message: unknown, sender: unknown) => {
		let reply: unknown = "unanswered";
		const kept = listeners[0]?.(message, sender, (value) => {
			reply = value;
		});
		if (kept === true) await new Promise((resolve) => setTimeout(resolve, 0));
		return reply;
	};
	return { session, local, allowances, gate, marks, send };
}

const give = (choice: string) => ({ type: PHI_ALLOWANCE_MSG.set, tabId: TAB, choice, origin: SITE });

describe("the PHI allowance store", () => {
	it("keeps an allowance for one exact origin and not for a subdomain", async () => {
		const h = await harness();
		await h.allowances.set(`${SITE}/a`, "capture");

		expect(await h.allowances.levelOf(`${SITE}/b?x=1`)).toBe("capture");
		expect(await h.allowances.levelOf("https://other.chart.phi.test/")).toBeUndefined();
		expect(await h.allowances.levelOf("http://chart.phi.test/")).toBeUndefined();
	});

	it("writes to storage.session only and never to storage.local", async () => {
		const session = area();
		const written: unknown[] = [];
		const local = { ...area(), set: async (items: unknown) => void written.push(items) };
		const allowances = createPhiAllowances({ storage: { session, local } });
		await allowances.set(SITE, "all");
		await allowances.levelOf(SITE);
		await allowances.all();
		await allowances.clearSite(SITE);
		await allowances.clearAll();

		expect(written).toEqual([]);
		await allowances.set(SITE, "capture");
		expect([...session.held.keys()]).toEqual(["phiAllowances"]);
	});

	it("reads no allowance when the read fails", async () => {
		const failing = createPhiAllowances({ storage: { session: { ...area(), get: async () => Promise.reject(new Error("no")) } } });

		expect(await failing.levelOf(SITE)).toBeUndefined();
	});

	it("clears every allowance on clearAll", async () => {
		const h = await harness();
		await h.allowances.set(SITE, "all");
		await h.allowances.set("https://b.test", "capture");
		await h.allowances.clearAll();

		expect(await h.allowances.all()).toEqual({});
	});
});

describe("an allowance ends when the storage cannot remove it", () => {
	const broken = (names: readonly ("get" | "set" | "remove")[]) => {
		const session = area();
		const whole = { ...session };
		return {
			session,
			fail: () => names.forEach((name) => Object.assign(session, { [name]: async () => Promise.reject(new Error("the storage is busy")) })),
			heal: () => Object.assign(session, whole),
		};
	};

	it.each([
		["clearAll", ["remove"]],
		["clearAll", ["get"]],
		["clearAll", ["get", "remove"]],
		["clearSite", ["remove"]],
		["clearSite", ["get"]],
		["clearSite", ["get", "remove"]],
	] as const)("%s ends it when %p fails, also for a worker that starts right after", async (clear, names) => {
		const { session, fail, heal } = broken(names);
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		const since = allowanceMoment();
		let told = 0;
		allowances.onChange(() => void told++);
		fail();

		await allowances[clear](SITE);
		heal();

		expect(told).toBeGreaterThan(0);
		expect(allowances.endedSince(SITE, "all", since)).toBe(true);
		expect(await allowances.all()).toEqual({});
		expect(await createPhiAllowances({ storage: { session } }).all()).toEqual({});
	});

	it.each([
		["clearAll", ["set", "remove"]],
		["clearAll", ["get", "set", "remove"]],
		["clearSite", ["set", "remove"]],
		["clearSite", ["get", "set", "remove"]],
	] as const)("%s reports it when %p fails, ends it at once and removes it later", async (clear, names) => {
		const { session, fail, heal } = broken(names);
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		fail();

		await expect(allowances[clear](SITE)).rejects.toThrow("busy");
		heal();

		expect(await allowances.levelOf(SITE)).toBeUndefined();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(session.held.size).toBe(0);
	});

	it.each(["clearAll", "clearSite"] as const)("%s ends it for a worker that starts right after, also when the storage takes no change", async (clear) => {
		const { session, fail, heal } = broken(["set", "remove"]);
		const local = area();
		const worker = () => createPhiAllowances({ storage: { session, local } });
		const allowances = worker();
		await allowances.set(SITE, "all");
		fail();
		await allowances[clear](SITE).catch(() => undefined);
		heal();

		expect(await worker().levelOf(SITE)).toBeUndefined();
		expect(JSON.stringify([...local.held])).not.toContain("phi.test");
		const next = worker();
		expect(await next.set(SITE, "capture")).toBe(true);
		expect(await next.levelOf(SITE)).toBe("capture");
		expect(await worker().levelOf(SITE)).toBe("capture");
		expect(local.held.size).toBe(0);
	});

	it.each([[["get"]], [["get", "set", "remove"]]] as const)("ends the allowance of every site when one site ends while %p fails", async (names) => {
		const { session, fail, heal } = broken(names);
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		await allowances.set("https://b.test", "capture");
		const since = allowanceMoment();
		fail();

		await allowances.clearSite(SITE).catch(() => undefined);
		heal();

		expect(allowances.endedSince("https://b.test", "capture", since)).toBe(true);
		expect(await allowances.all()).toEqual({});
	});

	it("keeps the allowance of another site when one site ends", async () => {
		const { session } = broken([]);
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		await allowances.set("https://b.test", "capture");

		await allowances.clearSite(SITE);

		expect(await createPhiAllowances({ storage: { session } }).all()).toEqual({ "https://b.test": "capture" });
	});

	it("ends Everything when the smaller choice cannot be stored", async () => {
		const { session, fail, heal } = broken(["set"]);
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		fail();

		expect(await allowances.set(SITE, "capture")).toBe(false);
		heal();

		expect(await allowances.levelOf(SITE)).toBeUndefined();
		expect(await createPhiAllowances({ storage: { session } }).all()).toEqual({});
	});

	it("keeps a new allowance that the person gives after the failed end", async () => {
		const { session, fail, heal } = broken(["set", "remove"]);
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		fail();
		await allowances.clearAll().catch(() => undefined);
		heal();

		void allowances.levelOf(SITE);
		expect(await allowances.set(SITE, "capture")).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(await allowances.levelOf(SITE)).toBe("capture");
		expect(await createPhiAllowances({ storage: { session } }).levelOf(SITE)).toBe("capture");
	});
});

describe("an end of an allowance tells the listeners at once", () => {
	it.each(["clearAll", "clearSite"] as const)("%s tells them before the storage answers, and no allowance is left then", async (clear) => {
		const session = area();
		const allowances = createPhiAllowances({ storage: { session } });
		await allowances.set(SITE, "all");
		const levels: Promise<string | undefined>[] = [];
		allowances.onChange(() => void levels.push(allowances.levelOf(SITE)));
		session.remove = () => new Promise(() => undefined);

		void allowances[clear](SITE);

		expect(levels).toHaveLength(1);
		expect(await levels[0]).toBeUndefined();
	});
});

describe("an end of the allowances also ends a choice that is not saved yet", () => {
	it.each(["clearAll", "clearSite"] as const)("%s wins over a choice whose write still runs", async (clear) => {
		const session = area();
		let write: () => void = () => undefined;
		const slow = { ...session, set: async (items: Record<string, unknown>) => (await new Promise<void>((resolve) => (write = resolve)), session.set(items)) };
		const allowances = createPhiAllowances({ storage: { session: slow } });

		const saved = allowances.set(SITE, "all");
		await new Promise((resolve) => setTimeout(resolve, 0));
		const cleared = allowances[clear](SITE);
		await new Promise((resolve) => setTimeout(resolve, 0));
		write();

		expect(await saved).toBe(false);
		await cleared;
		expect(await allowances.all()).toEqual({});
	});
});

describe("only the person can give a PHI allowance", () => {
	const popup = { id: ID, url: POPUP };
	const senders: [string, unknown][] = [
		["a content script in a page", { id: ID, url: "https://chart.phi.test/", tab: { id: TAB } }],
		["a page script posting as a web page", { url: "https://chart.phi.test/" }],
		["a frame inside a tab", { id: ID, url: POPUP, tab: { id: TAB }, frameId: 3 }],
		["popup.html opened in a tab", { id: ID, url: POPUP, tab: { id: 9 } }],
		["a frame of the popup", { ...popup, frameId: 2 }],
		["the options page", { id: ID, url: `chrome-extension://${ID}/options.html` }],
		["the site-allow prompt page", { id: ID, url: `chrome-extension://${ID}/site-allow.html?id=1` }],
		["the review page", { id: ID, url: `chrome-extension://${ID}/review.html?tab=1` }],
		["the offscreen document", { id: ID, url: `chrome-extension://${ID}/offscreen.html` }],
		["another extension", { id: "other-ext", url: `chrome-extension://other-ext/popup.html` }],
		["a popup url with no extension id", { url: POPUP }],
		["no sender", undefined],
	];

	for (const [name, sender] of senders)
		it(`gives nothing to ${name}`, async () => {
			const h = await harness();

			const reply = await h.send(give("all"), sender);

			expect(reply).toBeUndefined();
			expect(await h.allowances.levelOf(SITE)).toBeUndefined();
		});

	it("gives nothing for a choice that is not on the list", async () => {
		const h = await harness();

		expect(await h.send(give("everything-forever"), popup)).toEqual({ ok: false });
		expect(await h.allowances.levelOf(SITE)).toBeUndefined();
	});

	it("gives the allowance from the popup page", async () => {
		const h = await harness();

		const reply = (await h.send(give("capture"), popup)) as { ok: boolean; view: { level: string } };

		expect(reply.ok).toBe(true);
		expect(reply.view.level).toBe("capture");
		expect(await h.allowances.levelOf(SITE)).toBe("capture");
	});

	it("ends the allowance on off from the popup page", async () => {
		const h = await harness();
		await h.send(give("all"), popup);
		await h.send(give("off"), popup);

		expect(await h.allowances.levelOf(SITE)).toBeUndefined();
	});

	it("does not let a read from a content script learn the allowance", async () => {
		const h = await harness();
		await h.send(give("all"), popup);

		expect(await h.send({ type: PHI_ALLOWANCE_MSG.get, tabId: TAB }, { id: ID, url: "https://chart.phi.test/", tab: { id: TAB } })).toBeUndefined();
	});

	it("is written by one source file and by nothing that takes daemon, relay or page input", () => {
		const root = join(import.meta.dir, "..");
		const files = ["lib", "entrypoints"].flatMap((dir) => walk(join(root, dir)));
		const writers = files.filter((file) => /allowances\.(set|clearSite)\(|PHI_ALLOWANCE_MSG\.set/.test(readFileSync(file, "utf8")));

		expect(writers.map((file) => file.slice(root.length + 1)).sort()).toEqual(["lib/background/phi-allowance.ts", "lib/features/popup.ts"]);
		expect(writers.some((file) => /pw-ext|relay|daemon-link|proto|webmcp/.test(file))).toBe(false);
	});
});

describe("the PHI list of the config", () => {
	it("is written by the daemon link only, from a daemon frame", () => {
		const root = join(import.meta.dir, "..");
		const files = ["lib", "entrypoints"].flatMap((dir) => walk(join(root, dir)));
		const writers = files.filter((file) => /\.noteConfigList\(/.test(readFileSync(file, "utf8")));

		expect(writers.map((file) => file.slice(root.length + 1))).toEqual(["lib/background/daemon-link.ts"]);
	});
});

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
	);
}

describe("the capture gate", () => {
	it("refuses a PHI site with no allowance and says who can give one", async () => {
		const h = await harness();

		const text = await h.gate.captureRefusal(`${SITE}/chart`);

		expect(text).toContain("popup");
		expect(text).toContain(SITE);
	});

	it("lets a site that is not PHI through", async () => {
		const h = await harness({ marked: false });

		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
	});

	it("refuses a site from the config list the daemon sent, and calls it a PHI site", async () => {
		const h = await harness({ marked: false, list: { sites: [SITE], readable: true } });

		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toContain("is a PHI site");
		expect(await h.gate.captureRefusal(`https://sub.${SITE.slice(8)}/`)).toContain("is a PHI site");
		expect(await h.gate.captureRefusal("https://other.example/")).toBeUndefined();
	});

	it("refuses every page before the daemon has sent the list, and does not call the page a PHI site", async () => {
		const h = await harness({ marked: false, list: null });

		const text = await h.gate.captureRefusal("https://other.example/");

		expect(text).toContain("has not sent its PHI site list");
		expect(text).toContain("dg session");
		expect(text).toContain("Start the dg daemon");
		expect(text).not.toContain("is a PHI site");
	});

	it("refuses every page when the daemon could not read config.toml, and does not call the page a PHI site", async () => {
		const h = await harness({ marked: false, list: { sites: [], readable: false } });

		const text = await h.gate.captureRefusal("https://other.example/");

		expect(text).toContain("could not read config.toml");
		expect(text).not.toContain("is a PHI site");
	});

	it("keeps the last list through a service worker restart and a daemon that is gone", async () => {
		const first = await harness({ marked: false, list: { sites: [SITE], readable: true } });
		const reborn = createPhiGate({
			siteAllow: { siteMarked: async () => false },
			allowances: createPhiAllowances({ storage: { session: first.session } }),
			storage: { session: first.session },
		});

		expect(await reborn.captureRefusal(`${SITE}/chart`)).toContain("is a PHI site");
		expect(await reborn.captureRefusal("https://other.example/")).toBeUndefined();
	});

	it("asks for the list again in a browser that has none stored", async () => {
		const fresh = createPhiGate({
			siteAllow: { siteMarked: async () => false },
			allowances: createPhiAllowances({ storage: { session: area() } }),
			storage: { session: area() },
		});

		expect(await fresh.captureRefusal("https://other.example/")).toContain("has not sent");
	});

	it("lets an allowance for the exact origin through before the list is known, and a mark still says PHI", async () => {
		const open = await harness({ marked: false, list: null });
		await open.allowances.set(SITE, "capture");
		const marked = await harness({ marked: true, list: { sites: [], readable: false } });

		expect(await open.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
		expect(await open.gate.captureRefusal("https://other.example/")).toContain("has not sent");
		expect(await marked.gate.captureRefusal(`${SITE}/chart`)).toContain("is a PHI site");
	});

	it("tells the listeners when the list changes and not when the same list arrives again", async () => {
		const h = await harness({ list: null });
		let heard = 0;
		h.gate.onChange(() => heard++);
		await h.gate.noteConfigList({ sites: [SITE], readable: true });
		await h.gate.noteConfigList({ sites: [SITE], readable: true });
		await h.gate.noteConfigList({ sites: [], readable: false });

		expect(heard).toBe(2);
	});

	it("tells the popup that a listed site is PHI once the list is known", async () => {
		const h = await harness({ marked: false, list: { sites: [SITE], readable: true } });

		expect((await h.gate.viewOf(`${SITE}/chart`)).phi).toBe(true);
		expect((await h.gate.viewOf("https://other.example/")).phi).toBe(false);
	});

	it("lets a PHI site through while either allowance is on, for that origin only", async () => {
		const h = await harness();
		await h.allowances.set(SITE, "capture");

		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
		expect(await h.gate.captureRefusal("https://x.chart.phi.test/")).toContain("PHI");
		await h.allowances.set(SITE, "all");
		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
	});

	it("refuses again at once when the allowance ends, and tells the listeners", async () => {
		const h = await harness();
		let heard = 0;
		h.gate.onChange(() => heard++);
		await h.allowances.set(SITE, "capture");
		await h.allowances.set(SITE, "off");

		expect(heard).toBe(2);
		expect(await h.gate.captureRefusal(SITE)).toContain("PHI");
	});

	it("tells the listeners when a site is marked as PHI", async () => {
		const h = await harness();
		let heard = 0;
		h.gate.onChange(() => heard++);
		for (const listener of h.marks.listeners) listener();

		expect(heard).toBe(1);
	});

	it("judges a blob:, filesystem: or view-source: page by its inner origin", async () => {
		const h = await harness();
		const pages = [`blob:${SITE}/0b1f`, `filesystem:${SITE}/temporary/a`, `view-source:${SITE}/chart`];

		for (const page of pages) expect(await h.gate.captureRefusal(page)).toContain(SITE);
		await h.allowances.set(SITE, "capture");
		for (const page of pages) expect(await h.gate.captureRefusal(page)).toBeUndefined();
		expect(await h.allowances.levelOf(`blob:${SITE}/0b1f`)).toBe("capture");
	});

	it.each(["", "about:blank", "about:blank#1", "about:srcdoc", "blob:null/0b1f", "data:text/html,x"])("refuses the page %p, since any site can have filled it", async (page) => {
		const h = await harness({ marked: false });
		await h.allowances.set(SITE, "all");

		const text = await h.gate.captureRefusal(page);

		expect(text).toContain("no site of its own");
		expect(text).not.toContain("is a PHI site");
	});

	it("lets a local file through", async () => {
		const h = await harness({ marked: false });

		expect(await h.gate.captureRefusal("file:///tmp/page.html")).toBeUndefined();
	});

	it.each([
		["before the dg daemon sent its list", null, "has not sent its PHI site list"],
		["while the dg daemon cannot read config.toml", { sites: [], readable: false }, "could not read config.toml"],
	] as [string, { sites: string[]; readable: boolean } | null, string][])("refuses a local file %s, and names no path", async (_, list, why) => {
		const h = await harness({ marked: false, list });

		const text = await h.gate.captureRefusal("file:///home/test/records/page.html");

		expect(text).toContain(why);
		expect(text).not.toContain("records");
	});

	describe("for a tab and its frames", () => {
		type F = { frameId: number; parentFrameId: number; url?: string };
		const top = (url: string): F => ({ frameId: 0, parentFrameId: -1, url });
		async function tabGate(frames: F[] | undefined, list: List = { sites: [SITE], readable: true }) {
			const session = area();
			const allowances = createPhiAllowances({ storage: { session } });
			const gate = createPhiGate({
				siteAllow: { siteMarked: async () => false },
				allowances,
				storage: { session },
				frames: { webNavigation: { getAllFrames: async () => frames ?? null } },
			});
			await gate.noteConfigList(list);
			return { gate, allowances };
		}
		const plain = "https://plain.example";

		it("refuses a PHI frame of another origin in a page that is not PHI, and names the frame's site", async () => {
			const { gate } = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 0, url: `${SITE}/embed` }]);

			const text = await gate.tabRefusal({ id: 1, url: `${plain}/p` });

			expect(text).toContain(`A frame of this page is on ${SITE}`);
		});

		it("does not let an allowance for the page cover a PHI frame, but lets the frame's own allowance through", async () => {
			const { gate, allowances } = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 0, url: `${SITE}/embed` }]);
			await allowances.set(plain, "all");
			expect(await gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain("A frame of this page");

			await allowances.set(SITE, "capture");
			expect(await gate.tabRefusal({ id: 1, url: `${plain}/p` })).toBeUndefined();
		});

		it("finds a PHI frame nested in a frame, and a blob: frame by its inner origin", async () => {
			const nested = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 0, url: "https://ads.example/a" }, { frameId: 3, parentFrameId: 2, url: `${SITE}/deep` }]);
			const blob = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 0, url: `blob:${SITE}/0b1f` }]);

			expect(await nested.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain("A frame of this page");
			expect(await blob.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain("A frame of this page");
		});

		it("refuses a blank tab, also when only its top frame says so, and lets a blank frame in a page through", async () => {
			const blank = await tabGate([top("about:blank")]);
			const inner = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 0, url: "about:blank" }]);

			expect(await blank.gate.tabRefusal({ id: 1, url: "about:blank" })).toContain("no site of its own");
			expect(await blank.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain("no site of its own");
			expect(await inner.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toBeUndefined();
		});

		it("lets a tab through when no frame is PHI", async () => {
			const { gate } = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 0, url: "https://ads.example/a" }]);

			expect(await gate.tabRefusal({ id: 1, url: `${plain}/p` })).toBeUndefined();
		});

		it("refuses when the frames cannot be listed or the tab has no id, and never calls that PHI", async () => {
			const unlisted = await tabGate(undefined);
			const empty = await tabGate([]);
			const noId = await tabGate([top(`${plain}/p`)]);

			for (const text of [await unlisted.gate.tabRefusal({ id: 1, url: `${plain}/p` }), await empty.gate.tabRefusal({ id: 1, url: `${plain}/p` }), await noId.gate.tabRefusal({ url: `${plain}/p` })]) {
				expect(text).toContain("frames of this page cannot be listed");
				expect(text).not.toContain("is a PHI site");
			}
		});

		it("refuses when a frame of the tab has no address, or takes it from a frame that is not listed", async () => {
			for (const frame of [{ frameId: 2, parentFrameId: 0 }, { frameId: 2, parentFrameId: 9, url: "about:blank" }]) {
				const { gate } = await tabGate([top(`${plain}/p`), frame]);

				expect(await gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain("cannot be listed");
			}
		});

		const nest = (depth: number, outer: F): F[] => [
			outer,
			...Array.from({ length: depth }, (_, n) => ({ frameId: outer.frameId + n + 1, parentFrameId: outer.frameId + n, url: "about:blank" })),
		];

		it("judges a blank frame below many blank frames by the page that holds them", async () => {
			const open = await tabGate(nest(20, top(`${plain}/p`)));
			const phi = await tabGate([top(`${plain}/p`), ...nest(20, { frameId: 1, parentFrameId: 0, url: `${SITE}/embed` })]);
			const loop = await tabGate([top(`${plain}/p`), { frameId: 2, parentFrameId: 3, url: "about:blank" }, { frameId: 3, parentFrameId: 2, url: "about:blank" }]);

			expect(await open.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toBeUndefined();
			expect(await phi.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain(`A frame of this page is on ${SITE}`);
			expect(await loop.gate.tabRefusal({ id: 1, url: `${plain}/p` })).toContain("cannot be listed");
		});

		it("takes the address of a deep blank frame from its own ancestor and not from the tab", () => {
			const frames = nest(20, { frameId: 1, parentFrameId: 0, url: `${SITE}/embed` });
			const byId = new Map(frames.map((frame) => [frame.frameId, frame]));

			expect(effectiveFrameUrl(frames[20] as F, byId, `${plain}/p`)).toBe(`${SITE}/embed`);
		});

		it("asks once for each origin and shares one pass between them", async () => {
			const asked: string[] = [];
			const passes = new Set<unknown>();
			const session = area();
			const gate = createPhiGate({
				siteAllow: { siteMarked: async (key, pass) => (asked.push(key), passes.add(pass), false) },
				allowances: createPhiAllowances({ storage: { session } }),
				storage: { session },
				frames: { webNavigation: { getAllFrames: async () => [top(`${plain}/p`), ...["https://a.example/1", "https://a.example/2", "https://b.example/"].map((url, n) => ({ frameId: n + 1, parentFrameId: 0, url }))] } },
			});
			await gate.noteConfigList({ sites: [], readable: true });

			expect(await gate.tabRefusal({ id: 1, url: `${plain}/p` })).toBeUndefined();
			expect(asked).toEqual([plain, "https://a.example", "https://b.example"]);
			expect(passes.size).toBe(1);
			expect(passes.has(undefined)).toBe(false);

			await gate.tabRefusal({ id: 1, url: `${plain}/p` });
			expect(passes.size).toBe(2);
		});

		it("refuses the page itself before it lists any frame", async () => {
			const { gate } = await tabGate(undefined);

			expect(await gate.tabRefusal({ id: 1, url: `${SITE}/p` })).toContain("is a PHI site");
		});
	});

	it("refuses when the allowance cannot be read", async () => {
		const session = area();
		const gate = createPhiGate({
			siteAllow: { siteMarked: async () => true },
			allowances: { stateOf: async () => "unknown", levelOf: async () => Promise.reject(new Error("no")), endedSince: () => false, onChange: () => undefined },
			storage: { session },
		});

		expect(await gate.captureRefusal(SITE)).toContain("could not be checked");
	});

	it("tells the popup that the state is unknown when the marks cannot be read, also with an allowance on", async () => {
		const allowances = createPhiAllowances({ storage: { session: area() } });
		await allowances.set(SITE, "capture");
		const gate = createPhiGate({ siteAllow: { siteMarked: async () => Promise.reject(new Error("no")) }, allowances, storage: { session: area() } });
		await gate.noteConfigList({ sites: [SITE], readable: true });

		expect(await gate.viewOf(`${SITE}/chart`)).toEqual({ origin: SITE, phi: true, level: "capture", unknown: true });
	});

	it("refuses when the marks cannot be read", async () => {
		const gate = createPhiGate({
			siteAllow: { siteMarked: async () => Promise.reject(new Error("no")) },
			allowances: createPhiAllowances({ storage: { session: area() } }),
			storage: { session: area() },
		});

		expect(await gate.captureRefusal(SITE)).toContain("could not be checked");
	});
});
