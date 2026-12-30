import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { createUnmaskGrants, type UnmaskGrant } from "@/lib/background/unmask-grants";
import { createSessionControl, MAX_SESSION_SITES, STOP_TTL_MS } from "@/lib/background/session-control";

function memoryStorage() {
	const data: Record<string, unknown> = {};
	const kept: Record<string, unknown> = {};
	const area = (store: Record<string, unknown>) => ({
		get: async (key: string | null) => (key === null ? { ...store } : { [key]: store[key] }),
		set: async (items: Record<string, unknown>) => void Object.assign(store, items),
		remove: async (key: string) => void delete store[key],
	});
	return { data, kept, session: area(data), local: area(kept) };
}

describe("session control", () => {
	it("refuses new site grants for a session whose last-tab end survived a browser restart", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		for (const key of Object.keys(storage.data)) delete storage.data[key];
		const restarted = createSessionControl({ storage });

		await restarted.allow("s1", "https://app.example.test");

		expect(await restarted.allowed("s1", "https://app.example.test")).toBe(false);
	});

	it("reports a group key that was not kept, and binds nothing", async () => {
		const storage = memoryStorage();
		storage.local.set = async () => Promise.reject(new Error("fake quota"));
		const control = createSessionControl({ storage });

		await expect(control.adoptSites("s1", "g1")).rejects.toThrow("fake quota");
		expect(await control.groupKey("s1")).toBeUndefined();
	});

	it("changes the capture epoch of each session that a revoke covers, and of no other", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.adoptSites("s1", "g1");
		await control.adoptSites("s2", "g2");
		const epochs = () => Promise.all([["s1", "https://a.test"], ["s2", "https://a.test"], ["s1", "https://b.test"]].map(([id, site]) => control.captureEpoch(id as string, site as string)));
		const changed = async (revoke: () => Promise<void>) => {
			const before = await epochs();
			await revoke();
			const after = await epochs();
			return after.map((epoch, index) => epoch !== before[index]);
		};

		expect(await changed(async () => undefined)).toEqual([false, false, false]);
		expect(await changed(() => control.dropSite("https://a.test", "g1"))).toEqual([true, false, false]);
		expect(await changed(() => control.dropSite("https://a.test"))).toEqual([true, true, false]);
		expect(await changed(() => control.dropAllSites())).toEqual([true, true, true]);
	});

	it("gives a session that takes over a tab no epoch of the session before it, and names no session in it", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.adoptSites("s1", "g1");
		const first = await control.captureEpoch("s1", "https://a.test");
		await control.revokeScoped("s1", "https://a.test");
		await control.adoptSites("s2", "g1");

		const next = await control.captureEpoch("s2", "https://a.test");

		expect(next).not.toBe(first);
		expect(next).toBe(await control.captureEpoch("s2", "https://a.test"));
		expect(`${first} ${next}`).not.toMatch(/s1|s2|g1|a\.test/);
	});

	it("gives a capture epoch that no earlier extension run used", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		const first = await control.captureEpoch("s1", "https://a.test");
		for (const key of Object.keys(storage.data)) delete storage.data[key];

		const [second, again] = await Promise.all([1, 2].map(() => control.captureEpoch("s1", "https://a.test")));

		expect(second).not.toBe(first);
		expect(again).toBe(second);
	});

	it("reports a site that could not be taken back", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s1", "https://app.example.test");
		storage.session.set = async () => Promise.reject(new Error("fake quota"));

		await expect(control.removeSite("s1", "https://app.example.test")).rejects.toThrow("fake quota");
	});

	it("refuses every grant of a session whose last-tab end survived a browser restart", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		await createSessionControl({ storage }).parkSites("s2", "key-1");
		for (const key of Object.keys(storage.data)) delete storage.data[key];
		const restarted = createSessionControl({ storage });

		await restarted.allowValues("s1", "https://app.example.test");
		await restarted.adoptSites("s1", "key-1");

		expect(await restarted.valuesAllowed("s1", "https://app.example.test")).toBe(false);
		expect(await restarted.allowed("s1", "https://app.example.test")).toBe(false);
	});

	it("keeps a last-tab end when the background worker restarts and its memory goes", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		const restarted = createSessionControl({ storage });

		await restarted.allow("s1", "https://app.example.test");

		expect(await restarted.stopped("s1")).toBe(true);
		expect(await restarted.allowed("s1", "https://app.example.test")).toBe(false);
	});

	it("lets an explicit Stop win over a last-tab restore that runs at the same moment", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		for (const key of Object.keys(storage.data)) delete storage.data[key];
		const control = createSessionControl({ storage });

		await Promise.all([control.stopped("s1"), control.stop("s1")]);

		expect(await control.endedBy("s1")).toBe("stop");
		expect(await control.stoppedIds()).toEqual(["s1"]);
	});

	it("lets a Stop win over a restore that a second control instance starts on the same storage", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		for (const key of Object.keys(storage.data)) delete storage.data[key];
		const popup = createSessionControl({ storage });
		const link = createSessionControl({ storage });

		await Promise.all([popup.stopped("s1"), link.stop("s1")]);

		expect(await link.endedBy("s1")).toBe("stop");
	});

	it("frees a stored last-tab end after the time to live once the daemon no longer lists the session", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		const key = "pwExtEnded:s1";
		storage.kept[key] = Date.now() - 2 * STOP_TTL_MS;

		await createSessionControl({ storage }).releaseGone(new Set());

		expect(storage.kept[key]).toBeUndefined();
	});

	it("keeps the Stop reason across a browser restart when a Stop follows a last-tab end", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1", "last-tab");
		await control.stop("s1");
		for (const key of Object.keys(storage.data)) delete storage.data[key];
		const restarted = createSessionControl({ storage });

		expect(await restarted.stopped("s1")).toBe(false);
	});

	it("keeps a last-tab end across a browser restart that clears the session storage", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		for (const key of Object.keys(storage.data)) delete storage.data[key];
		const restarted = createSessionControl({ storage });

		expect(await restarted.stopped("s1")).toBe(true);
		expect(await restarted.endedBy("s1")).toBe("last-tab");
		expect(await restarted.stoppedIds()).toEqual([]);
	});

	it("keeps an explicit Stop when a last-tab end comes after it", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.stop("s1");

		await control.stop("s1", "last-tab");

		expect(await control.endedBy("s1")).toBe("stop");
		expect(await control.stoppedIds()).toEqual(["s1"]);
	});

	it("allows an origin for one session only, and forgets it with the session", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s1", "https://app.example.test");
		expect(await control.allowed("s1", "https://app.example.test")).toBe(true);
		expect(await control.allowed("s1", "https://other.example.test")).toBe(false);
		expect(await control.allowed("s2", "https://app.example.test")).toBe(false);
		await control.forget("s1");
		expect(await control.allowed("s1", "https://app.example.test")).toBe(false);
		expect(storage.data).toEqual({});
	});

	it("keeps both origins when two are allowed at the same time", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await Promise.all([control.allow("s1", "https://a.test"), control.allow("s1", "https://b.test")]);
		expect(await control.allowed("s1", "https://a.test")).toBe(true);
		expect(await control.allowed("s1", "https://b.test")).toBe(true);
	});

	it("keeps at most the newest origins", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		for (let i = 0; i <= MAX_SESSION_SITES; i++) await control.allow("s1", `https://site${i}.test`);
		expect(await control.allowed("s1", "https://site0.test")).toBe(false);
		expect(await control.allowed("s1", `https://site${MAX_SESSION_SITES}.test`)).toBe(true);
	});

	it("stops a session, drops its sites, and keeps it stopped even after the session is forgotten", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s1", "https://a.test");
		await control.stop("s1");
		expect(await control.stopped("s1")).toBe(true);
		expect(await control.stopped("s2")).toBe(false);
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
		await control.allow("s1", "https://a.test");
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
		await control.forget("s1");
		expect(await control.stopped("s1")).toBe(true);
	});

	it("ends a session for its last closed tab without reporting it as a Stop", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s1", "https://a.test");
		await control.stop("s1");
		await control.stop("s2", "last-tab");
		expect(await control.stopped("s2")).toBe(true);
		expect(await control.endedBy("s2")).toBe("last-tab");
		expect(await control.endedBy("s1")).toBe("stop");
		expect(await control.stoppedIds()).toEqual(["s1"]);
		await control.allow("s2", "https://a.test");
		expect(await control.allowed("s2", "https://a.test")).toBe(false);
	});

	it("keeps a network values grant for the session until it is forgotten", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allowValues("s1", "https://a.test");
		expect(await control.valuesAllowed("s1", "https://a.test")).toBe(true);
		expect(await control.valuesAllowed("s1", "https://b.test")).toBe(false);
		expect(await control.valuesAllowed("s2", "https://a.test")).toBe(false);
		await control.forget("s1");
		expect(await control.valuesAllowed("s1", "https://a.test")).toBe(false);
		expect(storage.data).toEqual({});
	});

	it("drops values grants on Stop and gives none after it", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.allowValues("s1", "https://a.test");
		await control.stop("s1");
		expect(await control.valuesAllowed("s1", "https://a.test")).toBe(false);
		await control.allowValues("s1", "https://a.test");
		expect(await control.valuesAllowed("s1", "https://a.test")).toBe(false);
	});

	it("ignores a malformed stored value", async () => {
		const storage = memoryStorage();
		storage.data["pwExtSites:s1"] = "bad";
		expect(await createSessionControl({ storage }).allowed("s1", "https://a.test")).toBe(false);
	});
});

describe("session control stop expiry", () => {
	const START = Date.UTC(2026, 0, 1);
	const stoppedKeys = (data: Record<string, unknown>) => Object.keys(data).filter((key) => key.startsWith("pwExtStopped:"));

	afterEach(() => setSystemTime());

	it("records the stop time and still refuses the session at 24 hours", async () => {
		setSystemTime(new Date(START));
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1");
		expect(storage.data["pwExtStopped:s1"]).toBe(START);
		setSystemTime(new Date(START + STOP_TTL_MS));
		expect(await control.stopped("s1")).toBe(true);
	});

	it("keeps a tombstone past 24 hours while the daemon still lists the session", async () => {
		setSystemTime(new Date(START));
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1");
		setSystemTime(new Date(START + STOP_TTL_MS + 1));
		await control.releaseGone(new Set(["s1"]));
		expect(await control.stopped("s1")).toBe(true);
		expect(await control.stoppedIds()).toEqual(["s1"]);
	});

	it("prunes ended sessions without reading every stored value", async () => {
		setSystemTime(new Date(START));
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1", "last-tab");
		storage.kept["webmcpScriptCode:big"] = "x".repeat(1000);
		const reads: unknown[] = [];
		const local = {
			...storage.local,
			get: async (keys: string | string[] | null) => {
				reads.push(keys);
				const names = keys === null ? Object.keys(storage.kept) : Array.isArray(keys) ? keys : [keys];
				return Object.fromEntries(names.filter((key) => key in storage.kept).map((key) => [key, storage.kept[key]]));
			},
			getKeys: async () => Object.keys(storage.kept),
		};
		setSystemTime(new Date(START + STOP_TTL_MS + 1));

		await createSessionControl({ storage: { ...storage, local } }).releaseGone(new Set());

		expect(reads).not.toContain(null);
		expect(Object.keys(storage.kept)).toEqual(["webmcpScriptCode:big"]);
	});

	it("keeps a tombstone past 24 hours when nothing reports the session gone", async () => {
		setSystemTime(new Date(START));
		const control = createSessionControl({ storage: memoryStorage() });
		await control.stop("s1");
		setSystemTime(new Date(START + STOP_TTL_MS + 1));
		expect(await control.stopped("s1")).toBe(true);
	});

	it("frees a tombstone once it is older than 24 hours and the daemon no longer lists the session", async () => {
		setSystemTime(new Date(START));
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("old");
		setSystemTime(new Date(START + STOP_TTL_MS));
		await control.stop("fresh");
		await control.releaseGone(new Set());
		expect(await control.stoppedIds()).toEqual(["old", "fresh"]);
		setSystemTime(new Date(START + STOP_TTL_MS + 1));
		await control.releaseGone(new Set());
		expect(stoppedKeys(storage.data)).toEqual(["pwExtStopped:fresh"]);
		expect(await control.stopped("old")).toBe(false);
	});

	it("reads a tombstone from before timestamps as a stop that starts now", async () => {
		setSystemTime(new Date(START));
		const storage = memoryStorage();
		storage.data["pwExtStopped:s1"] = true;
		const control = createSessionControl({ storage });
		expect(await control.stopped("s1")).toBe(true);
		expect(storage.data["pwExtStopped:s1"]).toBe(START);
	});

	it("keeps a Stop that lands while an expired tombstone is being released", async () => {
		setSystemTime(new Date(START));
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1");
		setSystemTime(new Date(START + STOP_TTL_MS + 1));
		let open: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const slow = {
			...storage,
			session: {
				...storage.session,
				get: async (key: string | null) => {
					const snapshot = await storage.session.get(key);
					await gate;
					return snapshot;
				},
			},
		};
		const racing = createSessionControl({ storage: slow });
		const releasing = racing.releaseGone(new Set());
		const stopping = racing.stop("s1");
		open();
		await Promise.all([releasing, stopping]);
		expect(await control.stopped("s1")).toBe(true);
	});

	it("drops a revoked site from the group's kept list so the next session in the group is not given it", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.allow("s1", "https://a.test");
		await control.allow("s1", "https://b.test");
		await control.parkSites("s1", "g", []);
		await control.dropSite("https://a.test", "g");
		await control.adoptSites("s2", "g");
		expect(await control.allowed("s2", "https://a.test")).toBe(false);
		expect(await control.allowed("s2", "https://b.test")).toBe(true);
	});

	it("drops a revoked site from every group's list and from live sessions, or only the group's sessions for a group revoke", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.adoptSites("s1", "g1");
		await control.adoptSites("s2", "g2");
		for (const id of ["s1", "s2"]) await control.allow(id, "https://a.test");
		await control.parkSites("s1", "g1", []);
		await control.parkSites("s2", "g2", []);
		await control.dropSite("https://a.test", "g1");
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
		expect(await control.allowed("s2", "https://a.test")).toBe(true);
		await control.dropSite("https://a.test");
		expect(await control.allowed("s2", "https://a.test")).toBe(false);
		await control.adoptSites("s3", "g2");
		expect(await control.allowed("s3", "https://a.test")).toBe(false);
	});

	it.each([
		["one site", (control: ReturnType<typeof createSessionControl>, forget: () => Promise<void>) => control.dropSite("https://a.test", undefined, forget)],
		["all sites", (control: ReturnType<typeof createSessionControl>, forget: () => Promise<void>) => control.dropAllSites(forget)],
	])("marks a revoke of %s from its start until the last grant is gone", async (_name, revoke) => {
		const control = createSessionControl({ storage: memoryStorage() });
		const before = control.revokeMark();
		let during: ReturnType<typeof control.revokeMark> | undefined;

		await revoke(control, async () => {
			expect(before("https://a.test", "s1")).toBe(true);
			await Bun.sleep(1);
			during = control.revokeMark();
			expect(during("https://a.test", "s1")).toBe(true);
			await control.allow("s1", "https://a.test");
			await control.allowValues("s1", "https://a.test");
		});

		expect(during?.("https://a.test", "s1")).toBe(true);
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
		expect(await control.valuesAllowed("s1", "https://a.test")).toBe(false);
		expect(control.revokeMark()("https://a.test", "s1")).toBe(false);
	});

	it.each([
		["one site", (control: ReturnType<typeof createSessionControl>, forget?: () => Promise<void>) => control.dropSite("https://a.test", undefined, forget)],
		["all sites", (control: ReturnType<typeof createSessionControl>, forget?: () => Promise<void>) => control.dropAllSites(forget)],
	])("says that a revoke of %s failed when the storage does not let the approvals go", async (_name, revoke) => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s1", "https://a.test");
		const { set, remove } = storage.session;
		const fail = async () => Promise.reject(new Error("session broke"));
		Object.assign(storage.session, { set: fail, remove: fail });

		await expect(revoke(control)).rejects.toThrow("session broke");
		await expect(revoke(control, async () => undefined)).rejects.toThrow("session broke");
		Object.assign(storage.session, { set, remove });
		await revoke(control);
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
	});

	it("still drops the sites when the removal of a grant fails, and says that it failed", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.allow("s1", "https://a.test");

		await expect(control.dropSite("https://a.test", undefined, () => Promise.reject(new Error("idb broke")))).rejects.toThrow("idb broke");
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
	});

	it("writes no approval that is stale when its turn comes", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		const revoked = control.revokeMark();
		const stale = () => revoked("https://a.test", "s1");
		const dropping = control.dropSite("https://a.test");

		await Promise.all([dropping, control.allow("s1", "https://a.test", stale), control.allowValues("s1", "https://a.test", stale)]);

		expect(await control.allowed("s1", "https://a.test")).toBe(false);
		expect(await control.valuesAllowed("s1", "https://a.test")).toBe(false);
	});

	it("drops every kept group list and every live allowlist, so the next session in a group asks again", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.adoptSites("s1", "g1");
		await control.adoptSites("s2", "g2");
		for (const id of ["s1", "s2"]) await control.allow(id, "https://a.test");
		await control.parkSites("s1", "g1", []);
		await control.parkSites("s2", "g2", []);
		await control.dropAllSites();
		expect(await control.allowed("s2", "https://a.test")).toBe(false);
		await control.adoptSites("s3", "g1");
		await control.adoptSites("s4", "g2");
		expect(await control.allowed("s3", "https://a.test")).toBe(false);
		expect(await control.allowed("s4", "https://a.test")).toBe(false);
		expect(Object.keys(storage.kept).filter((key) => key.startsWith("pwExtGroupSites:"))).toEqual([]);
	});

	it("keeps stops, session keys, PHI flags and remembered grants, and drops values approvals, when it drops every site", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		const survivors = {
			"pwExtStopped:s1": 1,
			"pwExtSessionKey:s1": "g1",
			"agentWindowPhi:s1:https://a.test": true,
		};
		const remembered = { siteRemembered: [{ site: "https://a.test" }], webmcpRemembered: [{ site: "https://a.test", tool: "t" }] };
		Object.assign(storage.data, survivors, { "pwExtValues:s1": ["https://a.test"] });
		Object.assign(storage.kept, remembered);
		await control.allow("s1", "https://a.test");
		await control.parkSites("s1", "g1", []);
		await control.dropAllSites();
		expect(storage.data).toEqual({ ...survivors, pwExtCaptureEpochs: expect.anything() });
		expect(storage.kept).toEqual(remembered);
	});

	it("removes one site from one session's allowlist only", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		for (const id of ["s1", "s2"]) await control.allow(id, "https://a.test");
		await control.allow("s1", "https://b.test");
		await control.removeSite("s1", "https://a.test");
		expect(await control.allowed("s1", "https://a.test")).toBe(false);
		expect(await control.allowed("s1", "https://b.test")).toBe(true);
		expect(await control.allowed("s2", "https://a.test")).toBe(true);
	});

	it("drops every values approval when all sites are dropped", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allowValues("s1", "https://example.test");
		await control.allowValues("s2", "https://other.test");

		await control.dropAllSites();

		expect(await control.valuesAllowed("s1", "https://example.test")).toBe(false);
		expect(await control.valuesAllowed("s2", "https://other.test")).toBe(false);
	});

	it("drops the values approval of one site and keeps the others", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allowValues("s1", "https://example.test");
		await control.allowValues("s1", "https://other.test");
		await control.allowValues("s2", "https://example.test");

		await control.dropSite("https://example.test");

		expect(await control.valuesAllowed("s1", "https://example.test")).toBe(false);
		expect(await control.valuesAllowed("s2", "https://example.test")).toBe(false);
		expect(await control.valuesAllowed("s1", "https://other.test")).toBe(true);
	});

	it("limits a values drop to the sessions of the given group key", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.adoptSites("s1", "key-1");
		await control.adoptSites("s2", "key-2");
		await control.allowValues("s1", "https://example.test");
		await control.allowValues("s2", "https://example.test");

		await control.dropSite("https://example.test", "key-1");

		expect(await control.valuesAllowed("s1", "https://example.test")).toBe(false);
		expect(await control.valuesAllowed("s2", "https://example.test")).toBe(true);
	});
});

describe("a site revoke and the unmask, iframe and real input approvals", () => {
	const until = Date.now() + 60 * 60_000;
	const approvalsOf = (origin: string): UnmaskGrant[] => [
		{ origin, groupId: 1, until },
		{ origin, groupId: 1, until, frame: true },
		{ origin, groupId: 1, until, trusted: "mouse" },
		{ origin, groupId: 1, until, trusted: "keyboard", frame: true },
	];
	const approved = async (...sessions: string[]) => {
		const storage = memoryStorage();
		const grants = createUnmaskGrants({ storage });
		for (const sessionId of sessions)
			for (const grant of ["https://app.example.test", "https://other.test"].flatMap(approvalsOf)) await grants.grant(sessionId, grant);
		return { storage, grants, control: createSessionControl({ storage }), held: (sessionId: string) => storage.data[`pwExtUnmask:${sessionId}`] };
	};

	it("drops those of one site and its subdomains in every session", async () => {
		const { control, held } = await approved("s1", "s2");

		await control.dropSite("https://example.test");

		for (const sessionId of ["s1", "s2"]) expect(held(sessionId)).toEqual(approvalsOf("https://other.test"));
	});

	it("limits the drop to the sessions of the given group key", async () => {
		const { control, held } = await approved("s1", "s2", "s3");
		await control.adoptSites("s1", "key-1");
		await control.adoptSites("s2", "key-2");

		await control.dropSite("https://example.test", "key-1");

		expect(held("s1")).toEqual(approvalsOf("https://other.test"));
		for (const sessionId of ["s2", "s3"]) expect(held(sessionId)).toHaveLength(8);
	});

	it("drops each one with all sites and keeps the values to mask", async () => {
		const { control, grants, held } = await approved("s1", "s2");
		await grants.reserve("s1", "orchid-maple");

		await control.dropAllSites();

		for (const sessionId of ["s1", "s2"]) expect(held(sessionId)).toBeUndefined();
		expect(await grants.secrets("s1")).toEqual(["orchid-maple"]);
	});

	it("does not bring a revoked unmask back when an approval for another site is written at the same time", async () => {
		const { control, grants, held } = await approved("s1");

		await Promise.all([control.dropSite("https://example.test"), ...approvalsOf("https://third.test").map((grant) => grants.grant("s1", grant))]);

		expect(held("s1")).toEqual(["https://other.test", "https://third.test"].flatMap(approvalsOf));
	});

	it("reports a revoke that left an unmask approval behind", async () => {
		const { control, storage } = await approved("s1");
		const { set } = storage.session;
		storage.session.set = async (items) => {
			if ("pwExtUnmask:s1" in items) throw new Error("storage broke");
			return set(items);
		};

		await expect(control.dropSite("https://example.test")).rejects.toThrow("storage broke");
	});
});
