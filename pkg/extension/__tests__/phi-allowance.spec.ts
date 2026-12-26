import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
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

function harness({ marked = true }: { marked?: boolean } = {}) {
	const session = area();
	const local = area();
	const allowances = createPhiAllowances({ storage: { session } });
	const marks = { marked, listeners: [] as (() => void)[] };
	const siteAllow = {
		siteMarked: async () => marks.marked,
		onMark: (listener: () => void) => marks.listeners.push(listener),
	};
	const gate = createPhiGate({ siteAllow, allowances, storage: { session } });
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

const give = (choice: string) => ({ type: PHI_ALLOWANCE_MSG.set, tabId: TAB, choice });

describe("the PHI allowance store", () => {
	it("keeps an allowance for one exact origin and not for a subdomain", async () => {
		const h = harness();
		await h.allowances.set(`${SITE}/a`, "capture");

		expect(await h.allowances.levelOf(`${SITE}/b?x=1`)).toBe("capture");
		expect(await h.allowances.levelOf("https://other.chart.phi.test/")).toBeUndefined();
		expect(await h.allowances.levelOf("http://chart.phi.test/")).toBeUndefined();
	});

	it("writes to storage.session only and never touches storage.local", async () => {
		const session = area();
		const touched: string[] = [];
		const local = new Proxy({}, { get: (_, name) => (touched.push(String(name)), () => undefined) });
		const allowances = createPhiAllowances({ storage: { session, local } as never });
		await allowances.set(SITE, "all");
		await allowances.levelOf(SITE);
		await allowances.all();
		await allowances.clearSite(SITE);
		await allowances.clearAll();

		expect(touched).toEqual([]);
		await allowances.set(SITE, "capture");
		expect([...session.held.keys()]).toEqual([`phiAllowance:${SITE}`]);
	});

	it("reads no allowance when the read fails", async () => {
		const failing = createPhiAllowances({ storage: { session: { ...area(), get: async () => Promise.reject(new Error("no")) } } });

		expect(await failing.levelOf(SITE)).toBeUndefined();
	});

	it("clears every allowance on clearAll", async () => {
		const h = harness();
		await h.allowances.set(SITE, "all");
		await h.allowances.set("https://b.test", "capture");
		await h.allowances.clearAll();

		expect(await h.allowances.all()).toEqual({});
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
			const h = harness();

			const reply = await h.send(give("all"), sender);

			expect(reply).toBeUndefined();
			expect(await h.allowances.levelOf(SITE)).toBeUndefined();
		});

	it("gives nothing for a choice that is not on the list", async () => {
		const h = harness();

		expect(await h.send(give("everything-forever"), popup)).toEqual({ ok: false });
		expect(await h.allowances.levelOf(SITE)).toBeUndefined();
	});

	it("gives the allowance from the popup page", async () => {
		const h = harness();

		const reply = (await h.send(give("capture"), popup)) as { ok: boolean; view: { level: string } };

		expect(reply.ok).toBe(true);
		expect(reply.view.level).toBe("capture");
		expect(await h.allowances.levelOf(SITE)).toBe("capture");
	});

	it("ends the allowance on off from the popup page", async () => {
		const h = harness();
		await h.send(give("all"), popup);
		await h.send(give("off"), popup);

		expect(await h.allowances.levelOf(SITE)).toBeUndefined();
	});

	it("does not let a read from a content script learn the allowance", async () => {
		const h = harness();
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

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
	);
}

describe("the capture gate", () => {
	it("refuses a PHI site with no allowance and says who can give one", async () => {
		const h = harness();

		const text = await h.gate.captureRefusal(`${SITE}/chart`);

		expect(text).toContain("popup");
		expect(text).toContain(SITE);
	});

	it("lets a site that is not PHI through", async () => {
		const h = harness({ marked: false });

		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
	});

	it("refuses a site from the config list the daemon sent", async () => {
		const h = harness({ marked: false });
		await h.gate.noteConfigSites([SITE]);

		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toContain("PHI");
	});

	it("lets a PHI site through while either allowance is on, for that origin only", async () => {
		const h = harness();
		await h.allowances.set(SITE, "capture");

		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
		expect(await h.gate.captureRefusal("https://x.chart.phi.test/")).toContain("PHI");
		await h.allowances.set(SITE, "all");
		expect(await h.gate.captureRefusal(`${SITE}/chart`)).toBeUndefined();
	});

	it("refuses again at once when the allowance ends, and tells the listeners", async () => {
		const h = harness();
		let heard = 0;
		h.gate.onChange(() => heard++);
		await h.allowances.set(SITE, "capture");
		await h.allowances.set(SITE, "off");

		expect(heard).toBe(2);
		expect(await h.gate.captureRefusal(SITE)).toContain("PHI");
	});

	it("tells the listeners when a site is marked as PHI", () => {
		const h = harness();
		let heard = 0;
		h.gate.onChange(() => heard++);
		for (const listener of h.marks.listeners) listener();

		expect(heard).toBe(1);
	});

	it("judges a blob:, filesystem: or view-source: page by its inner origin", async () => {
		const h = harness();
		const pages = [`blob:${SITE}/0b1f`, `filesystem:${SITE}/temporary/a`, `view-source:${SITE}/chart`];

		for (const page of pages) expect(await h.gate.captureRefusal(page)).toContain(SITE);
		await h.allowances.set(SITE, "capture");
		for (const page of pages) expect(await h.gate.captureRefusal(page)).toBeUndefined();
		expect(await h.allowances.levelOf(`blob:${SITE}/0b1f`)).toBe("capture");
	});

	it("judges a blank frame by its opener", async () => {
		const h = harness();

		expect(await h.gate.captureRefusal("about:blank", `${SITE}/chart`)).toContain(SITE);
		expect(await h.gate.captureRefusal("about:srcdoc", `${SITE}/chart`)).toContain(SITE);
		await h.allowances.set(SITE, "all");
		expect(await h.gate.captureRefusal("about:blank", `${SITE}/chart`)).toBeUndefined();
	});

	it("refuses when the allowance cannot be read", async () => {
		const session = area();
		const gate = createPhiGate({
			siteAllow: { siteMarked: async () => true },
			allowances: { levelOf: async () => Promise.reject(new Error("no")), onChange: () => undefined },
			storage: { session },
		});

		expect(await gate.captureRefusal(SITE)).toContain("could not be checked");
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
