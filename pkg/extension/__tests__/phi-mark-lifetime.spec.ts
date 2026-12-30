import { describe, expect, it, spyOn } from "bun:test";
import { MSG } from "@/lib/demo-messages";
import { watchRecordingForPhi } from "@/lib/features/demo-recorder";
import { createGrantStore, createSharedGrants } from "@/lib/background/grant-store";
import { createPhiAllowances, createPhiGate } from "@/lib/background/phi-allowance";
import { createSessionControl } from "@/lib/background/session-control";
import { createSiteAllow, type SiteAllowRequest } from "@/lib/background/site-allow-prompt";

const PHI = "https://chart.phi.test";
const SITE_KEY = "https://phi.test";
const GROUP = "folder|claude";
const OTHER_GROUP = "other|codex";

function area() {
	const held = new Map<string, unknown>();
	return {
		held,
		get: async (keys: string | string[] | null) =>
			keys === null ? Object.fromEntries(held) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)])),
		set: async (items: Record<string, unknown>) => {
			for (const [key, value] of Object.entries(items)) held.set(key, value);
		},
		remove: async (keys: string | string[]) => {
			for (const key of Array.isArray(keys) ? keys : [keys]) held.delete(key);
		},
	};
}

const clock = { now: 1_000_000 };
const hooks: { onAllow?: () => void; verify?: () => Promise<boolean> } = {};
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function browser(groupOf: Record<string, string | undefined> = { s1: GROUP, s2: OTHER_GROUP }) {
	const session = area();
	const local = area();
	const storage = { session, local } as never;
	const nonces = new Set<string>();
	const remembered = createGrantStore({
		storage,
		storageKey: "siteRemembered",
		kind: "site",
		signer: { sign: async () => "mac", verify: async () => (hooks.verify ? hooks.verify() : true) } as never,
		nonces: { add: async (nonce: string) => void nonces.add(nonce), has: async (nonce: string) => nonces.has(nonce), removeGrant: async () => undefined, clear: async () => nonces.clear() } as never,
	});
	const shared = createSharedGrants({ storage });
	const allowed = new Set<string>();
	const ids: string[] = [];
	const frames: Record<number, { frameId: number; parentFrameId: number; url: string }[]> = {};
	const allowances = createPhiAllowances({ storage });
	const make = () =>
		createSiteAllow({
			allowances,
			control: {
				allowed: async (sessionId: string, siteKey: string) => allowed.has(`${sessionId}${siteKey}`),
				allow: async (sessionId: string, siteKey: string) => {
					allowed.add(`${sessionId}${siteKey}`);
					hooks.onAllow?.();
				},
				removeSite: async () => undefined,
				phiGroupKey: async (sessionId: string) => groupOf[sessionId],
				groupHeld: async () => false,
				revokeMark: () => () => false,
			} as never,
			storage,
			windows: { open: async () => 1, close: async () => undefined, onRemoved() {} },
			pageUrl: (path) => path,
			now: () => clock.now,
			grants: { shared, remembered, groupKeyOf: async (sessionId: string) => groupOf[sessionId] },
			newId: () => {
				ids.push(`id${ids.length + 1}`);
				return ids.at(-1) as string;
			},
		});
	const siteAllow = make();
	const gateOf = (allow: ReturnType<typeof make>) =>
		createPhiGate({
			siteAllow: allow,
			allowances,
			storage,
			frames: { webNavigation: { getAllFrames: async (details: { tabId: number }) => frames[details.tabId] ?? [] } } as never,
		});
	const gate = gateOf(siteAllow);
	return { session, local, remembered, shared, siteAllow, allowances, gate, ids, frames, make, gateOf };
}

type World = ReturnType<typeof browser>;

async function flagAs(world: World, sessionId: string, remember: "session" | "30d", scope: "session" | "all" = "session", site = SITE_KEY) {
	const asked = world.siteAllow.requestSiteAllow({ sessionId, siteKey: site });
	await settle();
	world.siteAllow.answer(world.ids.at(-1) as string, { choice: "phi", scope, remember });
	await asked;
	await settle();
}

async function endSession(world: World, sessionId: string, groupKey?: string) {
	await Promise.all([world.siteAllow.forget(sessionId), world.allowances.clearAll()]);
	await world.shared.forget(sessionId);
	if (groupKey) await world.siteAllow.dropGroup(groupKey);
}

const KNOWN_EMPTY = { sites: [], readable: true };

describe("the site question names the addresses that agents can read now", () => {
	it.each([
		["the address with Everything", "all", PHI, SITE_KEY, [PHI]],
		["the address of a site key with a final dot", "all", PHI, `${SITE_KEY}.`, [PHI]],
		["none with recording only", "capture", PHI, SITE_KEY, undefined],
		["none for another site", "all", "https://plain.test", SITE_KEY, undefined],
	] as const)("%s", async (_, level, origin, siteKey, readable) => {
		const world = browser();
		await world.allowances.set(origin, level);

		void world.siteAllow.requestSiteAllow({ sessionId: "s2", siteKey });
		await settle();

		expect((world.siteAllow.show(world.ids.at(-1) as string) as SiteAllowRequest | undefined)?.readable).toEqual(readable as never);
	});

	it("asks again when Everything came on while the question was open, and keeps the answer to the new question", async () => {
		const world = browser();
		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s2", siteKey: SITE_KEY });
		await settle();
		await world.allowances.set(PHI, "all");

		world.siteAllow.answer("id1", { choice: "phi", scope: "session", remember: "session" });
		await settle();

		expect(world.ids).toEqual(["id1", "id2"]);
		expect((world.siteAllow.show("id2") as SiteAllowRequest | undefined)?.readable).toEqual([PHI]);
		world.siteAllow.answer("id2", { choice: "phi", scope: "session", remember: "session" });
		expect(await asked).toEqual({ answer: "allow" });
	});

	it("asks once when Everything ended while the question was open", async () => {
		const world = browser();
		await world.allowances.set(PHI, "all");
		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s2", siteKey: SITE_KEY });
		await settle();
		await world.allowances.set(PHI, "off");

		world.siteAllow.answer("id1", { choice: "phi", scope: "session", remember: "session" });

		expect(await asked).toEqual({ answer: "allow" });
		expect(world.ids).toEqual(["id1"]);
	});

	it.each(["before the question", "before the answer"])("makes no promise and gives no grant when the allowances cannot be read %s", async (when) => {
		const world = browser();
		const get = world.session.get;
		const fail = () => {
			world.session.get = async (keys) => (keys === "phiAllowances" ? Promise.reject(new Error("the storage is busy")) : get(keys));
		};
		if (when === "before the question") fail();
		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s2", siteKey: SITE_KEY });
		asked.catch(() => undefined);
		await settle();
		fail();
		world.siteAllow.answer("id1", { choice: "phi", scope: "session", remember: "session" });

		await expect(asked).rejects.toThrow("busy");
		expect(world.ids).toHaveLength(when === "before the question" ? 0 : 1);
	});
});

describe("a PHI mark that the person set blocks capture until the browser restarts", () => {
	it("holds after the session that set it ends", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		expect(await world.gate.captureRefusal(`${PHI}/patient/42`)).toContain("PHI site");

		await endSession(world, "s1", GROUP);

		expect(await world.gate.captureRefusal(`${PHI}/patient/42`)).toContain("PHI site");
	});

	it("holds for a new session and another agent after the first session ends", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		await endSession(world, "s1", GROUP);

		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s2", siteKey: SITE_KEY });
		await settle();
		world.siteAllow.answer(world.ids.at(-1) as string, { choice: "allow", scope: "session", remember: "session" });
		await asked;

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("holds after a remembered 30-day grant of a group, when the session ends and another group asks", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "30d");
		expect((await world.remembered.list()).some((grant) => grant.scope === "group" && grant.groupKey === GROUP && grant.phi === true)).toBe(true);
		await endSession(world, "s1", GROUP);

		expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("sees a remembered PHI grant of a group that this browser run never admitted", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await world.remembered.add({ scope: "group", groupKey: OTHER_GROUP, site: SITE_KEY, phi: true });

		expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("sees a remembered PHI grant for all sessions", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await world.remembered.add({ scope: "all", site: SITE_KEY, phi: true });

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("does not mark a site by a remembered grant that is not PHI", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await world.remembered.add({ scope: "group", groupKey: OTHER_GROUP, site: SITE_KEY });

		expect(await world.gate.captureRefusal(PHI)).toBeUndefined();
	});

	it("tells the capture watchers of a mark even when the lasting flag cannot be written", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		let told = 0;
		world.gate.onChange(() => void told++);
		world.local.set = async () => Promise.reject(new Error("the disk is full"));

		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s1", siteKey: SITE_KEY }).catch(() => undefined);
		await settle();
		world.siteAllow.answer(world.ids.at(-1) as string, { choice: "phi", scope: "session", remember: "session" });
		await asked;

		expect(told).toBeGreaterThan(0);
	});

	it("counts a 30-day PHI grant of another group that cannot be verified", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "30d");
		world.session.held.clear();
		for (const key of [...world.local.held.keys()]) if (key !== "siteRemembered") world.local.held.delete(key);
		await world.gate.noteConfigList(KNOWN_EMPTY);
		hooks.verify = async () => Promise.reject(new Error("the key is not ready"));
		try {
			expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
			expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
		} finally {
			hooks.verify = undefined;
		}
	});

	it("reads the flags and the grants once for the sites of one pass", async () => {
		const world = browser();
		let reads = 0;
		const get = world.local.get;
		world.local.get = async (keys) => {
			if (keys === null || keys === "siteRemembered") reads++;
			return get(keys);
		};
		const pass = {};

		for (const site of ["https://a.test", "https://b.test", "https://c.test"]) expect(await world.siteAllow.siteMarked(site, pass)).toBe(false);

		expect(reads).toBe(2);
	});

	it("holds after Revoke all removes the grants and the session flags", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "30d", "all");
		world.siteAllow.revokeAll();
		await Promise.all([world.remembered.forgetAll(), world.shared.clear(), world.allowances.clearAll()]);
		await world.siteAllow.forget("s1");
		await world.siteAllow.dropGroup(GROUP);

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("holds after the flags of a session that the daemon no longer lists are released", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		clock.now += 25 * 60 * 60 * 1000;
		await world.siteAllow.releaseGone(new Set(), new Set());
		clock.now -= 25 * 60 * 60 * 1000;

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("holds after the service worker restarts, with a new store on the same storage", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		await endSession(world, "s1", GROUP);

		const restarted = world.gateOf(world.make());

		expect(await restarted.captureRefusal(PHI)).toContain("PHI site");
	});

	it("is not written to storage.local, so a browser restart ends it", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");

		expect([...world.local.held.keys()].filter((key) => key.includes("Capture"))).toEqual([]);
		expect([...world.session.held.keys()].some((key) => key.includes("Capture"))).toBe(true);
	});

	it("keeps an allowance by the person working: the mark and the allowance stay apart", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		await endSession(world, "s1", GROUP);
		await world.allowances.set(PHI, "capture");

		expect(await world.gate.captureRefusal(PHI)).toBeUndefined();
		await world.allowances.clearAll();
		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("keeps the capture mark that the person ticked when the Allow then fails, and drops the session flag", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		const failing = createSiteAllow({
			control: { allowed: async () => false, allow: async () => undefined, removeSite: async () => undefined, phiGroupKey: async () => GROUP, revokeMark: () => () => false } as never,
			storage: { session: world.session, local: world.local } as never,
			windows: { open: async () => 1, close: async () => undefined, onRemoved() {} },
			pageUrl: (path) => path,
			newId: () => "failing",
		});
		const asked = failing.requestSiteAllow({ sessionId: "s1", siteKey: SITE_KEY });
		await settle();
		failing.answer("failing", { choice: "phi", scope: "session", remember: "session" });
		expect((await asked).answer).toBe("deny");

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
		expect([...world.session.held.keys()].filter((key) => key.startsWith("agentWindowPhi:"))).toEqual([]);
	});

	it("keeps the mark when the agent ends its session while the Allow is applied", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		hooks.onAllow = () => void world.siteAllow.forget("s1");
		try {
			const asked = world.siteAllow.requestSiteAllow({ sessionId: "s1", siteKey: SITE_KEY });
			await settle();
			world.siteAllow.answer(world.ids.at(-1) as string, { choice: "phi", scope: "session", remember: "session" });
			expect((await asked).answer).toBe("closed");
		} finally {
			hooks.onAllow = undefined;
		}

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});

	it("keeps an earlier mark when a later Allow with the box ticked fails", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		await endSession(world, "s1", GROUP);
		const failing = createSiteAllow({
			control: { allowed: async () => false, allow: async () => undefined, removeSite: async () => undefined, phiGroupKey: async () => undefined, revokeMark: () => () => false } as never,
			storage: { session: world.session, local: world.local } as never,
			windows: { open: async () => 1, close: async () => undefined, onRemoved() {} },
			pageUrl: (path) => path,
			newId: () => "failing",
		});
		const asked = failing.requestSiteAllow({ sessionId: "s3", siteKey: SITE_KEY });
		await settle();
		failing.answer("failing", { choice: "phi", scope: "session", remember: "session" });
		await asked;

		expect(await world.gate.captureRefusal(PHI)).toContain("PHI site");
	});
});

describe("the end of a session while a capture runs under an allowance", () => {
	it("refuses the running take once the allowance and the session end together", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		await world.allowances.set(PHI, "capture");
		world.frames[1] = [{ frameId: 0, parentFrameId: -1, url: PHI }];
		const seen: (string | undefined)[] = [];
		world.gate.onChange(() => void world.gate.tabRefusal({ id: 1, url: PHI }).then((refusal) => seen.push(refusal)));

		await Promise.all([world.siteAllow.forget("s1"), world.allowances.clearAll(), world.siteAllow.dropGroup(GROUP)]);
		await settle();

		expect(seen.length).toBeGreaterThan(0);
		expect(await world.gate.tabRefusal({ id: 1, url: PHI })).toContain("PHI site");
	});
});

describe("the take of a session that ends under an allowance", () => {
	it("is dropped: the recorder sends the abort once the allowance and the session end", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");
		await world.allowances.set(PHI, "capture");
		world.frames[1] = [{ frameId: 0, parentFrameId: -1, url: PHI }];
		const sent: { type?: string }[] = [];
		const before = (globalThis as { chrome?: unknown }).chrome;
		Object.assign(globalThis, {
			chrome: {
				tabs: { get: async () => ({ id: 1, url: PHI }), sendMessage: () => undefined, onUpdated: { addListener: () => undefined } },
				webNavigation: { onCommitted: { addListener: () => undefined } },
				storage: { local: { get: async (key: string) => ({ [key]: { tabId: 1, hideBody: false, takeId: "take" } }), remove: async () => undefined, set: async () => undefined } },
				runtime: { sendMessage: async (message: { type?: string }) => void sent.push(message) },
				offscreen: { closeDocument: async () => undefined },
			},
		});
		try {
			watchRecordingForPhi(world.gate);
			await world.siteAllow.forget("s1");
			await world.siteAllow.dropGroup(GROUP);
			await world.allowances.clearAll();
			await settle();
		} finally {
			Object.assign(globalThis, { chrome: before });
		}

		expect(sent.filter((message) => message.type === MSG.abortRecording)).toHaveLength(1);
	});
});

it("reads the flags once for all the addresses of one pass", async () => {
	const world = browser();
	const read = spyOn(world.local, "get");
	const pass = {};

	for (const page of ["https://a.test/", "https://b.test/", "https://c.test/"]) {
		await world.siteAllow.assertCaptureAllowed("s1", page, pass);
		await world.siteAllow.siteMarked(new URL(page).origin, pass);
	}

	expect(read.mock.calls.filter(([keys]) => keys === null)).toHaveLength(1);
});

describe("a host with a final dot", () => {
	it("is the same site as the host without one for the flag", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");

		expect(await world.gate.captureRefusal("https://chart.phi.test./x")).toContain("PHI site");
		expect(await world.gate.captureRefusal("https://chart.phi.test../x")).toContain("PHI site");
	});

	it.each(["agentWindowPhi:s1:", `agentGroupPhi:${GROUP}:`])("counts a flag that an older version kept with the dot (%s)", async (prefix) => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await world.local.set({ [`${prefix}https://chart.phi.test.`]: { at: Date.now() } });

		expect(await world.gate.captureRefusal(`${PHI}/x`)).toContain("PHI site");
		expect(await world.gate.captureRefusal("https://chart.phi.test./x")).toContain("PHI site");
		await expect(world.siteAllow.assertCaptureAllowed("s1", "https://chart.phi.test./x")).rejects.toThrow("PHI");
		expect(await world.siteAllow.phiSites("s1")).toEqual([SITE_KEY]);
	});

	it("is the same site for the daemon list", async () => {
		const world = browser();
		await world.gate.noteConfigList({ sites: [SITE_KEY], readable: true });

		expect(await world.gate.captureRefusal("https://chart.phi.test./x")).toContain("PHI site");
		expect(await world.gate.captureRefusal("https://chart.phi.test../x")).toContain("PHI site");
	});

	it("shares the allowance with the host without a dot, in both directions", async () => {
		const world = browser();
		await world.allowances.set(PHI, "capture");
		expect(await world.allowances.levelOf("https://chart.phi.test./x")).toBe("capture");
		await world.allowances.clearAll();
		await world.allowances.set("https://chart.phi.test./x", "all");
		expect(await world.allowances.levelOf(`${PHI}/x`)).toBe("all");
	});

	it("shows the same view as the host without a dot", async () => {
		const world = browser();
		await world.gate.noteConfigList({ sites: [SITE_KEY], readable: true });

		expect(await world.gate.viewOf("https://chart.phi.test./x")).toEqual({ origin: PHI, phi: true, level: undefined });
	});

	it("is flagged under the host without a dot when the person flags the site on a dotted address", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session", "session", "https://chart.phi.test.");
		await endSession(world, "s1", GROUP);

		expect(await world.gate.captureRefusal(`${PHI}/x`)).toContain("PHI site");
		expect(await world.gate.captureRefusal("https://chart.phi.test./x")).toContain("PHI site");
	});

	it("refuses a pw read of the dotted host in the session that flagged the host without a dot", async () => {
		const world = browser();
		await flagAs(world, "s4", "session");

		await expect(world.siteAllow.assertCaptureAllowed("s4", "https://chart.phi.test./x")).rejects.toThrow("PHI");
		await expect(world.siteAllow.assertCaptureAllowed("s4", "https://chart.phi.test../x")).rejects.toThrow("PHI");
	});

	it("refuses a pw read of the host without a dot in the session that flagged the dotted host", async () => {
		const world = browser();
		await flagAs(world, "s4", "session", "session", "https://chart.phi.test.");

		await expect(world.siteAllow.assertCaptureAllowed("s4", `${PHI}/x`)).rejects.toThrow("PHI");
	});

	it("refuses a pw read of the dotted host for a session with no flag when a remembered grant flagged the host", async () => {
		const world = browser();
		await world.remembered.add({ scope: "all", site: SITE_KEY, phi: true });

		await expect(world.siteAllow.assertCaptureAllowed("s5", "https://chart.phi.test./x")).rejects.toThrow("PHI");
	});

	it("does not mark a different site by the final dot", async () => {
		const world = browser();
		await world.gate.noteConfigList(KNOWN_EMPTY);
		await flagAs(world, "s1", "session");

		expect(await world.gate.captureRefusal("https://other.test./x")).toBeUndefined();
	});
});

describe("a PHI site is not kept for the next session of the group, whatever the dots", () => {
	it("drops a dotted allowed site that the host without a dot flagged", async () => {
		const session = area();
		const local = area();
		const control = createSessionControl({ storage: { session, local } as never });
		await control.allow("s1", "https://chart.phi.test.");
		await control.allow("s1", "https://plain.test");

		await control.parkSites("s1", GROUP, [SITE_KEY]);

		expect(await local.get(null)).toEqual(
			expect.objectContaining({ [`pwExtGroupSites:${GROUP}`]: expect.objectContaining({ sites: ["https://plain.test"] }) }),
		);
	});
});

describe("a mark of the person while the storage fails", () => {
	const full = async () => Promise.reject(new Error("the quota is reached"));
	const refuse = async (world: World) => {
		const { set } = world.session;
		world.session.set = full;
		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s1", siteKey: SITE_KEY });
		await settle();
		world.siteAllow.answer("id1", { choice: "phi", scope: "session", remember: "session" });
		await expect(asked).rejects.toThrow("the quota is reached");
		world.session.set = set;
	};

	it("counts at once and tells the captures", async () => {
		const world = browser();
		let told = 0;
		world.siteAllow.onMark(() => void told++);

		await refuse(world);

		expect(told).toBe(1);
		expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
		expect(await world.siteAllow.siteMarked("https://plain.test")).toBe(false);
	});

	it("counts in the next worker, and holds only until the browser restarts once the storage works again", async () => {
		const world = browser();
		await refuse(world);

		expect(await world.make().siteMarked(SITE_KEY)).toBe(true);
		expect([...world.local.held.keys()].filter((key) => key.startsWith("phiCaptureMark:"))).toEqual([]);
		expect(await world.make().siteMarked(SITE_KEY)).toBe(true);
		world.session.held.clear();
		expect(await world.make().siteMarked(SITE_KEY)).toBe(false);
	});

	it("counts when neither storage takes it", async () => {
		const world = browser();
		world.local.set = full;

		await refuse(world);

		expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
	});

	it.each(["the allowances", "the flags"])("is not needed first: the mark holds when %s cannot be read after the answer", async (part) => {
		const world = browser();
		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s1", siteKey: SITE_KEY });
		await settle();
		const { get } = world.session;
		world.session.get = async (keys) => {
			if (part === "the allowances" ? keys === "phiAllowances" : keys === null) throw new Error("the storage is busy");
			return get(keys);
		};

		world.siteAllow.answer("id1", { choice: "phi", scope: "session", remember: "session" });
		await expect(asked).rejects.toThrow("the storage is busy");
		world.session.get = get;

		expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
		expect(await world.make().siteMarked(SITE_KEY)).toBe(true);
	});

	it("holds when the session ends while the question is answered", async () => {
		const world = browser();
		const asked = world.siteAllow.requestSiteAllow({ sessionId: "s1", siteKey: SITE_KEY });
		await settle();

		world.siteAllow.answer("id1", { choice: "phi", scope: "session", remember: "session" });
		world.siteAllow.revokeAll();

		expect(await asked).toEqual({ answer: "closed" });
		expect(await world.siteAllow.siteMarked(SITE_KEY)).toBe(true);
	});
});
