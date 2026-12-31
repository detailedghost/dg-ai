import { describe, expect, it } from "bun:test";
import { allowanceMoment, CONFIG_READABLE_KEY, CONFIG_SITES_PREFIX, createPhiAllowances, createPhiGate, SeenOrigins } from "@/lib/background/phi-allowance";

const PHI_SITE = "https://phi.test";
const OTHER_SITE = "https://clinic.test";
const PAGE = "https://chart.phi.test/patient/1";
const OTHER_PAGE = "https://app.clinic.test/";

function area(delayMs = 0) {
	const held = new Map<string, unknown>();
	const wait = () => (delayMs > 0 ? new Promise((resolve) => setTimeout(resolve, delayMs)) : Promise.resolve());
	return {
		held,
		get: async (keys: string | string[] | null) => {
			await wait();
			return keys === null ? Object.fromEntries(held) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)]));
		},
		set: async (items: Record<string, unknown>) => {
			await wait();
			for (const [key, value] of Object.entries(items)) held.set(key, value);
		},
		remove: async (keys: string | string[]) => {
			for (const key of Array.isArray(keys) ? keys : [keys]) held.delete(key);
		},
	};
}

type StoredArea = { held: Map<string, unknown> };
const stored = ({ held }: StoredArea) => ({
	readable: held.get(CONFIG_READABLE_KEY),
	lists: [...held].filter(([key]) => key.startsWith(CONFIG_SITES_PREFIX)).map(([, sites]) => sites),
});
const kept = (sites: unknown, readable: unknown = true) => ({ [CONFIG_READABLE_KEY]: readable, [`${CONFIG_SITES_PREFIX}earlier`]: sites });

function gateOf(session = area()) {
	const allowances = createPhiAllowances({ storage: { session } });
	const gate = createPhiGate({ siteAllow: { siteMarked: async () => false }, allowances, storage: { session } });
	return { gate, session, allowances };
}

describe("the PHI list in the extension only grows until the browser restarts", () => {
	it("keeps a site when a later list is empty", async () => {
		const { gate } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: [], readable: true });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
		expect(await gate.configSites()).toEqual([PHI_SITE]);
	});

	it("keeps a site when a later list drops it and lists another", async () => {
		const { gate } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: [OTHER_SITE], readable: true });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
		expect(await gate.captureRefusal(OTHER_PAGE)).toContain("PHI site");
	});

	it("keeps a site when a later list narrows it to a smaller host", async () => {
		const { gate } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: ["https://chart.phi.test"], readable: true });

		expect(await gate.captureRefusal("https://other.phi.test/")).toContain("PHI site");
	});

	it("applies a list that the storage did not keep, tells its listeners, and keeps it with the next list", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		let told = 0;
		gate.onChange(() => void told++);
		const set = session.set;
		session.set = async () => Promise.reject(new Error("the quota is used up"));

		await expect(gate.noteConfigList({ sites: [PHI_SITE], readable: true })).rejects.toThrow("quota");

		expect(told).toBe(2);
		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
		expect(await gate.captureRefusal(OTHER_PAGE)).toContain("PHI site");
		expect(await gate.configSites()).toEqual([OTHER_SITE, PHI_SITE]);

		session.set = set;
		await gate.noteConfigList({ sites: [OTHER_SITE], readable: true });

		expect(stored(session)).toEqual({ readable: true, lists: [[OTHER_SITE, PHI_SITE]] });
	});

	it("tells its listeners when the write of a list fails, after the list counts as lost", async () => {
		const { gate, session } = gateOf();
		const since = allowanceMoment();
		const lost: boolean[] = [];
		gate.onChange(() => void lost.push(gate.listLostSince(since)));
		session.set = async () => Promise.reject(new Error("the quota is used up"));

		await gate.noteConfigList({ sites: [PHI_SITE], readable: true }).catch(() => undefined);

		expect(lost).toEqual([false, true]);
	});

	it("refuses every page after a worker restart when the storage did not keep a list", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		const set = session.set;
		session.set = async () => Promise.reject(new Error("the quota is used up"));
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true }).catch(() => undefined);
		session.set = set;

		const restarted = gateOf(session).gate;

		expect(await restarted.captureRefusal(PAGE)).toContain("has not sent its PHI site list");
	});

	it.each(["the write fails", "the worker ends during the write"])("forgets no stored site when %s and the next list names another", async (cut) => {
		const session = area();
		await gateOf(session).gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		const set = session.set;
		session.set = () => (cut === "the write fails" ? Promise.reject(new Error("the quota is used up")) : new Promise(() => undefined));
		void gateOf(session).gate.noteConfigList({ sites: [OTHER_SITE], readable: true }).catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 1));
		session.set = set;

		const next = gateOf(session).gate;
		expect(await next.captureRefusal("https://plain.test/")).toContain("has not sent its PHI site list");
		await next.noteConfigList({ sites: [OTHER_SITE], readable: true });

		for (const page of [PAGE, OTHER_PAGE]) expect(await next.captureRefusal(page)).toContain("is a PHI site");
		expect(await next.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("refuses every page after a worker restart when the storage took no change at all, until a list is kept", async () => {
		const session = area();
		const local = area();
		const worker = () => createPhiGate({ siteAllow: { siteMarked: async () => false }, allowances: createPhiAllowances({ storage: { session } }), storage: { session, local } });
		const gate = worker();
		await gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		const { set, remove } = session;
		const dead = async () => Promise.reject(new Error("the storage is dead"));
		Object.assign(session, { set: dead, remove: dead });
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true }).catch(() => undefined);
		Object.assign(session, { set, remove });

		expect(await worker().captureRefusal(PAGE)).toContain("has not sent its PHI site list");
		expect(await worker().captureRefusal(OTHER_PAGE)).toContain("is a PHI site");
		expect(JSON.stringify([...local.held])).not.toContain("test");
		await worker().noteConfigList({ sites: [PHI_SITE], readable: true });

		expect(await worker().captureRefusal("https://plain.test/")).toBeUndefined();
		expect(await worker().captureRefusal(PAGE)).toContain("is a PHI site");
		expect(local.held.size).toBe(0);
	});

	it("keeps the old list and the new one when the old one cannot be read while the new one arrives", async () => {
		const session = area();
		await gateOf(session).gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		const { gate } = gateOf(session);
		const get = session.get;
		session.get = async () => Promise.reject(new Error("the storage is busy"));
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true }).catch(() => undefined);
		session.get = get;

		for (const worker of [gate, gateOf(session).gate]) for (const page of [PAGE, OTHER_PAGE]) expect(await worker.captureRefusal(page)).toContain("is a PHI site");
		await gate.noteConfigList({ sites: [], readable: true });
		for (const page of [PAGE, OTHER_PAGE]) expect(await gateOf(session).gate.captureRefusal(page)).toContain("is a PHI site");
		expect(await gate.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("keeps each list that came while the old one could not be read, also from an earlier worker", async () => {
		const session = area();
		await gateOf(session).gate.noteConfigList({ sites: [], readable: true });
		const get = session.get;
		session.get = async () => Promise.reject(new Error("the storage is busy"));
		for (const site of [PHI_SITE, OTHER_SITE]) await gateOf(session).gate.noteConfigList({ sites: [site], readable: true }).catch(() => undefined);
		session.get = get;

		for (const page of [PAGE, OTHER_PAGE]) expect(await gateOf(session).gate.captureRefusal(page)).toContain("is a PHI site");
		await gateOf(session).gate.noteConfigList({ sites: [], readable: true });
		expect(stored(session)).toEqual({ readable: true, lists: [expect.arrayContaining([PHI_SITE, OTHER_SITE])] });
	});

	it("keeps a newer list that arrives while the write beside the old one fails", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [], readable: true });
		const { get, set } = session;
		let fail: () => void = () => undefined;
		const first = async () => {
			await new Promise<void>((resolve) => (fail = resolve));
			Object.assign(session, { get, set });
			throw new Error("the storage is busy");
		};
		Object.assign(session, { get: async () => Promise.reject(new Error("the storage is busy")), set: first });
		const older = gate.noteConfigList({ sites: [OTHER_SITE], readable: true }).catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 1));
		const newer = gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		fail();
		await Promise.all([older, newer]);

		for (const worker of [gate, gateOf(session).gate]) {
			for (const page of [PAGE, OTHER_PAGE]) expect(await worker.captureRefusal(page)).toContain("is a PHI site");
			expect(await worker.captureRefusal("https://plain.test/")).toBeUndefined();
		}
	});

	it("refuses every page after a restart when a write of the list was cut off", async () => {
		const session = area();
		await session.set({ [`${CONFIG_SITES_PREFIX}earlier`]: [PHI_SITE] });

		const { gate } = gateOf(session);

		expect(await gate.captureRefusal(PAGE)).toContain("is a PHI site");
		expect(await gate.captureRefusal("https://plain.test/")).toContain("cannot be checked");
	});

	it("keeps the sites that it knows when the storage neither reads nor writes for a moment", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		const { get, set } = session;
		const busy = async () => Promise.reject(new Error("the storage is busy"));
		Object.assign(session, { get: busy, set: busy });
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true }).catch(() => undefined);
		Object.assign(session, { get, set });

		expect(await gateOf(session).gate.captureRefusal(PAGE)).toContain("has not sent its PHI site list");
		expect(await gateOf(session).gate.captureRefusal(OTHER_PAGE)).toContain("is a PHI site");
		await gate.noteConfigList({ sites: [], readable: true });

		for (const page of [PAGE, OTHER_PAGE]) expect(await gate.captureRefusal(page)).toContain("is a PHI site");
		expect(await gate.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("keeps the sites of the last worker when the first of two writes fails", async () => {
		const session = area();
		await gateOf(session).gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		const { gate } = gateOf(session);
		const set = session.set;
		session.set = async () => {
			session.set = set;
			throw new Error("the quota is used up");
		};
		const first = gate.noteConfigList({ sites: [PHI_SITE], readable: true }).catch(() => undefined);
		await Promise.all([first, gate.noteConfigList({ sites: [], readable: true })]);

		const restarted = gateOf(session).gate;

		expect(await restarted.captureRefusal(OTHER_PAGE)).toContain("PHI site");
		expect(await restarted.captureRefusal(PAGE)).toContain("PHI site");
	});

	it("keeps the stored sites in force for a new worker while it writes a list", async () => {
		const session = area();
		await gateOf(session).gate.noteConfigList({ sites: [OTHER_SITE], readable: true });
		const { gate } = gateOf(session);
		session.set = () => new Promise(() => undefined);
		void gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await new Promise((resolve) => setTimeout(resolve, 1));

		expect(await gate.captureRefusal(OTHER_PAGE)).toContain("PHI site");
		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
	});

	it("applies a list from the moment it arrives, before the storage keeps it", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [], readable: true });
		let write: () => void = () => undefined;
		const set = session.set;
		session.set = async (items) => {
			await new Promise<void>((resolve) => (write = resolve));
			await set(items);
		};

		const first = gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		const second = gate.noteConfigList({ sites: [], readable: false });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
		expect(await gate.captureRefusal("https://plain.test/")).toContain("config.toml");
		write();
		await first;
		expect(await gate.captureRefusal("https://plain.test/")).toContain("config.toml");
		write();
		await second;
		expect(stored(session)).toEqual({ readable: false, lists: [[PHI_SITE]] });
	});

	it("tells its listeners the moment a list arrives, before the storage holds it", async () => {
		const { gate, session } = gateOf();
		session.set = () => new Promise(() => undefined);
		const refusals: Promise<string | undefined>[] = [];
		gate.onChange(() => void refusals.push(gate.captureRefusal(PAGE)));

		void gate.noteConfigList({ sites: [PHI_SITE], readable: true });

		expect(refusals).toHaveLength(1);
		expect(await refusals[0]).toContain("PHI site");
	});

	it("counts a list for a check that read the storage before the write", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [], readable: true });
		const get = session.get;
		let answer: () => void = () => undefined;
		session.get = async (keys) => {
			const old = await get(keys);
			if (keys === null) await new Promise<void>((resolve) => (answer = resolve));
			return old;
		};
		const refusal = gate.captureRefusal(PAGE);
		await new Promise((resolve) => setTimeout(resolve, 1));
		session.get = get;
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		answer();

		expect(await refusal).toContain("PHI site");
	});

	it("refuses every page when a list that could not be read was not kept", async () => {
		const { gate, session } = gateOf();
		await gate.noteConfigList({ sites: [], readable: true });
		session.set = async () => Promise.reject(new Error("the quota is used up"));

		await gate.noteConfigList({ sites: [], readable: false }).catch(() => undefined);

		expect(await gate.captureRefusal("https://plain.test/")).toContain("config.toml");
	});

	it("keeps the sites when the daemon cannot read config.toml, and still refuses everything", async () => {
		const { gate } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: [], readable: false });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
		expect(await gate.captureRefusal("https://plain.test/")).toContain("config.toml");
		expect(await gate.configSites()).toEqual([PHI_SITE]);
	});

	it("keeps the sites through an unreadable list and an empty one after it", async () => {
		const { gate } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: [], readable: false });
		await gate.noteConfigList({ sites: [], readable: true });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
		expect(await gate.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("does not list a site that no list ever named", async () => {
		const { gate } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });

		expect(await gate.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("refuses a site from the list even when an allowance is gone and the list was replaced by an empty one", async () => {
		const { gate, allowances } = gateOf();
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await allowances.set(PAGE, "capture");
		await gate.noteConfigList({ sites: [], readable: true });
		await allowances.clearAll();

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
	});

	it("keeps a site that an earlier worker stored", async () => {
		const session = area();
		await session.set(kept([PHI_SITE]));
		const { gate } = gateOf(session);
		await gate.noteConfigList({ sites: [], readable: true });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
	});

	it.each([[kept("none")], [kept([PHI_SITE, 7])], [kept([`${PHI_SITE}/`])], [kept([OTHER_SITE, "phi.test"])], [kept([""])], [kept([], null)], [kept([], "text")], [{ [CONFIG_READABLE_KEY]: true }]])("refuses every page while the stored list is not a whole one (%p)", async (damaged) => {
		const session = area();
		await session.set(damaged);
		const { gate } = gateOf(session);

		expect(await gate.captureRefusal("https://plain.test/")).toContain("cannot be checked");
		await gate.noteConfigList({ sites: [], readable: true });

		expect(await gateOf(session).gate.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("tells its listeners when a site is added, and not when nothing new came", async () => {
		const { gate } = gateOf();
		let calls = 0;
		gate.onChange(() => void calls++);
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await gate.noteConfigList({ sites: [], readable: true });

		expect(calls).toBe(1);
	});
});

describe("list frames are applied in the order they arrive", () => {
	it("keeps the older list when an empty frame and the same list arrive close together", async () => {
		const { gate } = gateOf(area(1));
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await Promise.all([gate.noteConfigList({ sites: [], readable: true }), gate.noteConfigList({ sites: [PHI_SITE], readable: true })]);

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
	});

	it("keeps both lists when two different frames arrive together", async () => {
		const { gate } = gateOf(area(1));
		await Promise.all([gate.noteConfigList({ sites: [PHI_SITE], readable: true }), gate.noteConfigList({ sites: [OTHER_SITE], readable: true })]);

		expect(new Set(await gate.configSites())).toEqual(new Set([PHI_SITE, OTHER_SITE]));
	});

	it("ends readable when the last frame is readable, even if the frames overlap", async () => {
		const { gate } = gateOf(area(1));
		await Promise.all([gate.noteConfigList({ sites: [], readable: false }), gate.noteConfigList({ sites: [PHI_SITE], readable: true })]);

		expect(await gate.captureRefusal("https://plain.test/")).toBeUndefined();
	});

	it("ends unreadable when the last frame is unreadable, even if the frames overlap", async () => {
		const { gate } = gateOf(area(1));
		await Promise.all([gate.noteConfigList({ sites: [PHI_SITE], readable: true }), gate.noteConfigList({ sites: [], readable: false })]);

		expect(await gate.captureRefusal("https://plain.test/")).toContain("config.toml");
		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
	});

	it("goes on after a write that failed", async () => {
		const session = area();
		let fail = true;
		const flaky = { ...session, set: async (items: Record<string, unknown>) => (fail ? Promise.reject(new Error("quota")) : session.set(items)) };
		const { gate } = gateOf(flaky as never);

		await expect(gate.noteConfigList({ sites: [PHI_SITE], readable: true })).rejects.toThrow("quota");
		fail = false;
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });

		expect(await gate.captureRefusal(PAGE)).toContain("PHI site");
	});
});

describe("the top frame of the list is judged as well as the address of the tab", () => {
	it("refuses a tab whose address is stale and whose top frame shows a PHI page", async () => {
		const session = area();
		const allowances = createPhiAllowances({ storage: { session } });
		const gate = createPhiGate({
			siteAllow: { siteMarked: async () => false },
			allowances,
			storage: { session },
			frames: { webNavigation: { getAllFrames: async () => [{ frameId: 0, parentFrameId: -1, url: PAGE }] } },
		});
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });

		expect(await gate.tabRefusal({ id: 1, url: "https://plain.test/" })).toContain("PHI site");
	});

	it("lets a tab through when its top frame has an allowance", async () => {
		const session = area();
		const allowances = createPhiAllowances({ storage: { session } });
		const gate = createPhiGate({
			siteAllow: { siteMarked: async () => false },
			allowances,
			storage: { session },
			frames: { webNavigation: { getAllFrames: async () => [{ frameId: 0, parentFrameId: -1, url: PAGE }] } },
		});
		await gate.noteConfigList({ sites: [PHI_SITE], readable: true });
		await allowances.set(PAGE, "capture");

		expect(await gate.tabRefusal({ id: 1, url: PAGE })).toBeUndefined();
	});
});

describe("a tab with many frames", () => {
	it("reads the stored list once for each check of the tab", async () => {
		const session = area();
		let reads = 0;
		const get = session.get;
		session.get = async (keys) => {
			if (keys === null) reads++;
			return get(keys);
		};
		const allFrames = Array.from({ length: 20 }, (_, i) => ({ frameId: i, parentFrameId: i === 0 ? -1 : 0, url: `https://frame${i}.test/` }));
		const allowances = createPhiAllowances({ storage: { session } });
		const gate = createPhiGate({ siteAllow: { siteMarked: async () => false }, allowances, storage: { session }, frames: { webNavigation: { getAllFrames: async () => allFrames } } });
		await gate.noteConfigList({ sites: [], readable: true });
		reads = 0;

		expect(await gate.tabRefusal({ id: 1, url: "https://frame0.test/" })).toBeUndefined();
		expect(reads).toBe(1);
	});
});

describe("a capture that ran while the PHI list was unknown", () => {
	const TAB = { id: 1, url: "https://plain.test/" };
	const framed = (session: ReturnType<typeof area> = area(), shown = { url: TAB.url }) => {
		const allowances = createPhiAllowances({ storage: { session } });
		const frames = { webNavigation: { getAllFrames: async () => [{ frameId: 0, parentFrameId: -1, url: shown.url }] } };
		return { allowances, gate: createPhiGate({ siteAllow: { siteMarked: async () => false }, allowances, storage: { session }, frames }) };
	};
	const blink = async (gate: ReturnType<typeof framed>["gate"]) => {
		await gate.noteConfigList({ sites: [], readable: false });
		await gate.noteConfigList({ sites: [], readable: true });
	};

	it("is refused after the list is readable again", async () => {
		const { gate } = framed();
		await gate.noteConfigList({ sites: [], readable: true });
		const seen = new SeenOrigins();
		expect(await gate.tabRefusal(TAB, seen)).toBeUndefined();

		await blink(gate);

		expect(await gate.tabRefusal(TAB, seen)).toContain("config.toml");
	});

	it.each(["shows", "showed"])("is refused after the list is readable again when it %s a local file", async (when) => {
		const file = { id: 1, url: "file:///home/someone/chart.html" };
		const shown = { url: file.url };
		const { gate, allowances } = framed(area(), shown);
		await gate.noteConfigList({ sites: [], readable: true });
		const seen = new SeenOrigins();
		expect(await gate.tabRefusal(file, seen)).toBeUndefined();

		await blink(gate);
		if (when === "showed") {
			shown.url = "https://allowed.test/";
			await allowances.set(shown.url, "capture");
		}
		const refusal = await gate.tabRefusal({ id: 1, url: shown.url }, seen);

		expect(refusal).toContain("config.toml");
		expect(refusal).not.toContain("someone");
	});

	it("is kept when it began after the list was readable again", async () => {
		const { gate } = framed();
		await blink(gate);

		expect(await gate.tabRefusal(TAB, new SeenOrigins())).toBeUndefined();
	});

	it("is kept on a page with an allowance", async () => {
		const { gate, allowances } = framed();
		await gate.noteConfigList({ sites: [], readable: true });
		await allowances.set(TAB.url, "capture");
		const seen = new SeenOrigins();

		await blink(gate);

		expect(await gate.tabRefusal(TAB, seen)).toBeUndefined();
	});

	it("is refused after the storage neither read nor kept a list for a moment", async () => {
		const session = area();
		let fail = false;
		const flaky = { ...session, get: async (keys: string | string[] | null) => (fail ? Promise.reject(new Error("read")) : session.get(keys)), set: async (items: Record<string, unknown>) => (fail ? Promise.reject(new Error("write")) : session.set(items)) };
		const { gate } = framed(flaky);
		await gate.noteConfigList({ sites: [], readable: true });
		const seen = new SeenOrigins();
		fail = true;
		await gate.noteConfigList({ sites: [], readable: true }).catch(() => undefined);
		fail = false;
		await gate.noteConfigList({ sites: [], readable: true });

		expect(await gate.tabRefusal(TAB, seen)).toContain("could not be checked");
	});
});

describe("the moment that a running pw check compares", () => {
	it("moves when a list with news arrives, and not when the same list comes again", async () => {
		const session = area();
		const gate = createPhiGate({ siteAllow: { siteMarked: async () => false }, allowances: createPhiAllowances({ storage: { session } }), storage: { session } });
		const before = allowanceMoment();

		await gate.noteConfigList({ sites: ["https://phi.test"], readable: true });
		const after = allowanceMoment();
		await gate.noteConfigList({ sites: ["https://phi.test"], readable: true });

		expect(after).toBeGreaterThan(before);
		expect(allowanceMoment()).toBe(after);
	});

	it("moves when the person marks a site", () => {
		const session = area();
		const listeners: (() => void)[] = [];
		createPhiGate({ siteAllow: { siteMarked: async () => false, onMark: (listener) => void listeners.push(listener) }, allowances: createPhiAllowances({ storage: { session } }), storage: { session } });
		const before = allowanceMoment();

		for (const listener of listeners) listener();

		expect(allowanceMoment()).toBeGreaterThan(before);
	});
});
