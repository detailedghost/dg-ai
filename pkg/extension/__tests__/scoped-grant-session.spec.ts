import { describe, expect, it } from "bun:test";
import { createSessionControl, MAX_SESSION_SITES, type ScopedGrant } from "@/lib/background/session-control";

function memoryStorage() {
	const data: Record<string, unknown> = {};
	const kept: Record<string, unknown> = {};
	const writes: string[] = [];
	const area = (store: Record<string, unknown>, track = false) => ({
		get: async (key: string | null) => (key === null ? { ...store } : { [key]: store[key] }),
		set: async (items: Record<string, unknown>) => {
			if (track) writes.push(...Object.keys(items));
			Object.assign(store, items);
		},
		remove: async (key: string) => {
			if (track) writes.push(key);
			delete store[key];
		},
	});
	return { data, kept, writes, session: area(data, true), local: area(kept) };
}

const SITE = "https://example.test";
const OTHER = "https://other.test";
const grant = (over: Partial<ScopedGrant> = {}): ScopedGrant => ({ site: SITE, access: "read", source: "prompt", ...over });

describe("scoped read grant record", () => {
	it("is stored as a list under pwExtScoped:<sessionId> in session storage only", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });

		expect(await control.grantScoped("s1", grant())).toBe(true);

		expect(storage.data["pwExtScoped:s1"]).toEqual([grant()]);
		expect(Object.keys(storage.kept)).toEqual([]);
		expect(Object.keys(storage.data).filter((key) => key.startsWith("pwExtSites:"))).toEqual([]);
	});

	it("leaves allowed() false: a read grant is not full access", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.grantScoped("s1", grant());

		expect(await control.allowed("s1", SITE)).toBe(false);
		expect(await control.readAllowed("s1", SITE, 0)).toBe(true);
	});

	it("records no read grant for a site that already has full access, and keeps the full grant", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s1", SITE);

		expect(await control.grantScoped("s1", grant())).toBe(true);

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
		expect(await control.listScoped()).toEqual([]);
		expect(await control.allowed("s1", SITE)).toBe(true);
	});

	it("covers only the site that was granted", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.grantScoped("s1", grant());

		expect(await control.readAllowed("s1", OTHER, 0)).toBe(false);
		expect(await control.readAllowed("s2", SITE, 0)).toBe(false);
	});

	it("keeps at most MAX_SESSION_SITES entries and drops the oldest", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		for (let n = 0; n <= MAX_SESSION_SITES; n++) await control.grantScoped("s1", grant({ site: `https://site${n}.test` }));

		expect((storage.data["pwExtScoped:s1"] as ScopedGrant[]).length).toBe(MAX_SESSION_SITES);
		expect(await control.readAllowed("s1", "https://site0.test", 0)).toBe(false);
		expect(await control.readAllowed("s1", `https://site${MAX_SESSION_SITES}.test`, 0)).toBe(true);
	});

	it("lets the latest grant for a site win, whichever ends later", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });

		await control.grantScoped("s1", grant());
		await control.grantScoped("s1", grant({ source: "passkey", expiresAt: 5000, rid: "r1" }));
		expect(storage.data["pwExtScoped:s1"]).toEqual([grant({ source: "passkey", expiresAt: 5000, rid: "r1" })]);

		await control.grantScoped("s1", grant());
		expect(storage.data["pwExtScoped:s1"]).toEqual([grant()]);
	});

	it("does not move expiresAt when a verb reads the grant, and writes nothing for a live entry", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant({ expiresAt: 5000 }));
		storage.writes.length = 0;

		expect(await control.readAllowed("s1", SITE, 4999)).toBe(true);

		expect(storage.writes).toEqual([]);
		expect(storage.data["pwExtScoped:s1"]).toEqual([grant({ expiresAt: 5000 })]);
	});

	it("refuses and removes an entry whose expiresAt has passed", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant({ expiresAt: 5000 }));

		expect(await control.readAllowed("s1", SITE, 5000)).toBe(false);

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
	});

	it("keeps a live entry when it removes an expired one of another site", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant({ expiresAt: 100 }));
		await control.grantScoped("s1", grant({ site: OTHER }));

		expect(await control.readAllowed("s1", SITE, 200)).toBe(false);

		expect(await control.readAllowed("s1", OTHER, 200)).toBe(true);
	});

	it("ignores a damaged stored value", async () => {
		const storage = memoryStorage();
		storage.data["pwExtScoped:s1"] = [{ site: SITE, access: "full", source: "prompt" }, "x", null, { site: 5 }];
		const control = createSessionControl({ storage });

		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await control.listScoped()).toEqual([]);
	});
});

describe("scoped read grant and Stop", () => {
	it("writes nothing and returns false for a stopped session", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1");

		expect(await control.grantScoped("s1", grant())).toBe(false);

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
	});

	it("writes nothing and returns false for a session ended by its last tab", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.stop("s1", "last-tab");

		expect(await control.grantScoped("s1", grant())).toBe(false);
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
	});

	it("refuses a last-tab end that only the browser storage still remembers", async () => {
		const storage = memoryStorage();
		await createSessionControl({ storage }).stop("s1", "last-tab");
		for (const key of Object.keys(storage.data)) delete storage.data[key];

		expect(await createSessionControl({ storage }).grantScoped("s1", grant())).toBe(false);
	});

	it("removes the scoped entries on stop", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());

		await control.stop("s1");

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
	});

	it("removes the scoped entries on a last-tab end", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());

		await control.stop("s1", "last-tab");

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
	});

	it("leaves no entry when a Stop and a grant start together", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });

		const [, granted] = await Promise.all([control.stop("s1"), control.grantScoped("s1", grant())]);

		expect(granted).toBe(false);
		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
	});

	it("leaves no entry when a grant starts first and the Stop follows at once", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });

		await Promise.all([control.grantScoped("s1", grant()), control.stop("s1")]);

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
	});

	it("does not let a read wait behind a queued write", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const slow = { ...storage.session, set: async (items: Record<string, unknown>) => (await gate, storage.session.set(items)) };
		const blocked = createSessionControl({ storage: { ...storage, session: slow } });
		const writing = blocked.allow("s2", SITE);

		expect(await blocked.readAllowed("s1", SITE, 0)).toBe(true);

		release();
		await writing;
	});
});

describe("scoped read grant life cycle", () => {
	it("is removed by forget", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());

		await control.forget("s1");

		expect(storage.data["pwExtScoped:s1"]).toBeUndefined();
	});

	it("is removed from every session by dropAllSites", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());
		await control.grantScoped("s2", grant({ site: OTHER }));

		await control.dropAllSites();

		expect(Object.keys(storage.data).filter((key) => key.startsWith("pwExtScoped:"))).toEqual([]);
	});

	it("is not carried to the next session of the same group key", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.adoptSites("s1", "key-1");
		await control.grantScoped("s1", grant());

		await control.parkSites("s1", "key-1");
		await control.forget("s1");
		await control.adoptSites("s2", "key-1");

		expect(await control.readAllowed("s2", SITE, 0)).toBe(false);
		expect(await control.listScoped()).toEqual([]);
	});

	it("is removed from a session by revokeScoped, for that site only", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());
		await control.grantScoped("s1", grant({ site: OTHER }));

		await control.revokeScoped("s1", SITE);

		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await control.readAllowed("s1", OTHER, 0)).toBe(true);
	});

	it("is cleared by a full allow of its site, in the same step", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());
		await control.grantScoped("s1", grant({ site: OTHER }));

		await control.allow("s1", SITE);

		expect(await control.allowed("s1", SITE)).toBe(true);
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await control.readAllowed("s1", OTHER, 0)).toBe(true);
		expect(storage.data["pwExtSites:s1"]).toEqual([SITE]);
	});

	it("is cleared when adoptSites brings in the same site as a full grant", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.allow("s0", SITE);
		await control.parkSites("s0", "key-1");
		await control.grantScoped("s1", grant());

		await control.adoptSites("s1", "key-1");

		expect(await control.allowed("s1", SITE)).toBe(true);
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
	});
});

describe("dropSite and scoped grants", () => {
	it("removes the read entry of that site from every session, also one that has no site list", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());
		await control.grantScoped("s1", grant({ site: OTHER }));
		await control.allow("s2", SITE);
		await control.grantScoped("s3", grant());

		await control.dropSite(SITE);

		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await control.readAllowed("s1", OTHER, 0)).toBe(true);
		expect(await control.readAllowed("s3", SITE, 0)).toBe(false);
		expect(await control.allowed("s2", SITE)).toBe(false);
	});

	it("limits the removal to the sessions of the given group key", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.adoptSites("s1", "key-1");
		await control.adoptSites("s2", "key-2");
		await control.grantScoped("s1", grant());
		await control.grantScoped("s2", grant());
		await control.grantScoped("s3", grant());

		await control.dropSite(SITE, "key-1");

		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await control.readAllowed("s2", SITE, 0)).toBe(true);
		expect(await control.readAllowed("s3", SITE, 0)).toBe(true);
	});
});

describe("listing scoped grants", () => {
	it("returns each live entry with its sessionId", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.grantScoped("s1", grant());
		await control.grantScoped("s2", grant({ site: OTHER, source: "passkey", expiresAt: Date.now() + 60_000, rid: "r" }));

		const listed = await control.listScoped();

		expect(listed).toHaveLength(2);
		expect(listed).toContainEqual({ sessionId: "s1", ...grant() });
		expect(listed.find((entry) => entry.sessionId === "s2")?.source).toBe("passkey");
	});

	it("leaves out an expired entry", async () => {
		const control = createSessionControl({ storage: memoryStorage() });
		await control.grantScoped("s1", grant({ expiresAt: Date.now() - 1 }));

		expect(await control.listScoped()).toEqual([]);
	});

	it("leaves out each entry of a session that has a Stop record", async () => {
		const storage = memoryStorage();
		const control = createSessionControl({ storage });
		await control.grantScoped("s1", grant());
		await control.grantScoped("s2", grant());
		storage.data["pwExtStopped:s1"] = Date.now();

		expect((await control.listScoped()).map(({ sessionId }) => sessionId)).toEqual(["s2"]);
	});
});
