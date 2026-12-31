import { describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { createGrantStore, createSharedGrants, parseGrantAnswer, REMEMBER_MS } from "@/lib/background/grant-store";
import { createIdbGrantNonces } from "@/lib/background/webmcp-grant-nonces";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";

function memoryStorage() {
	const session: Record<string, unknown> = {};
	const local: Record<string, unknown> = {};
	return {
		session: {
			data: session,
			get: async (key: string | null) => (key === null ? { ...session } : { [key]: session[key] }),
			set: async (items: Record<string, unknown>) => void Object.assign(session, items),
			remove: async (key: string) => void delete session[key],
		},
		local: {
			data: local,
			get: async (key: string) => ({ [key]: structuredClone(local[key]) }),
			set: async (items: Record<string, unknown>) => void Object.assign(local, structuredClone(items)),
			remove: async (key: string) => void delete local[key],
		},
	};
}

const START = Date.UTC(2026, 11, 7, 12, 0);
const SITE = "https://example.com";

function setup(kind: "site" | "tool" = "site") {
	const storage = memoryStorage();
	const clock = { now: START };
	const signer = createWebMcpSigner({
		loadKey: async () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
	});
	const nonces = createIdbGrantNonces(new IDBFactory());
	const store = createGrantStore({
		storage,
		storageKey: "test",
		kind,
		signer,
		nonces,
		now: () => clock.now,
	});
	return { storage, clock, signer, nonces, store };
}

const stored = (storage: ReturnType<typeof memoryStorage>) => storage.local.data.test as Record<string, unknown>[];

describe("grant store", () => {
	it("keeps PHI when a group grant without it and an all-sessions grant with it both cover the query", async () => {
		const { store } = setup();
		await store.add({ scope: "group", groupKey: "G", site: SITE });
		await store.add({ scope: "all", site: SITE, phi: true });
		expect((await store.find({ site: SITE, groupKey: "G" }))?.phi).toBe(true);
		expect((await store.find({ site: SITE, groupKey: "other" }))?.phi).toBe(true);
	});

	it("verifies only the grants for the queried site and tool", async () => {
		const { store, signer } = setup();
		for (let index = 0; index < 5; index++) await store.add({ scope: "all", site: `https://other${index}.test` });
		await store.add({ scope: "all", site: SITE });
		let verified = 0;
		const verify = signer.verify.bind(signer);
		signer.verify = (...args: Parameters<typeof signer.verify>) => {
			verified++;
			return verify(...args);
		};

		expect(await store.find({ site: SITE })).toMatchObject({ site: SITE });
		expect(verified).toBe(1);
	});

	it("finds a grant for all sessions from any group key", async () => {
		const { store } = setup();
		await store.add({ scope: "all", site: SITE });
		expect(await store.find({ site: SITE, groupKey: "g1" })).toMatchObject({ scope: "all", site: SITE });
		expect(await store.find({ site: SITE })).toMatchObject({ scope: "all" });
		expect(await store.find({ site: "https://other.test" })).toBeUndefined();
	});

	it("finds a group grant only for its own group key", async () => {
		const { store } = setup();
		await store.add({ scope: "group", groupKey: "g1", site: SITE });
		expect(await store.find({ site: SITE, groupKey: "g1" })).toMatchObject({ scope: "group", groupKey: "g1" });
		expect(await store.find({ site: SITE, groupKey: "g2" })).toBeUndefined();
		expect(await store.find({ site: SITE })).toBeUndefined();
	});

	it("prefers the group grant over the grant for all sessions", async () => {
		const { store } = setup();
		await store.add({ scope: "all", site: SITE });
		await store.add({ scope: "group", groupKey: "g1", site: SITE, phi: true });
		expect(await store.find({ site: SITE, groupKey: "g1" })).toMatchObject({ scope: "group", phi: true });
	});

	it("keeps the PHI flag of a site grant", async () => {
		const { store } = setup();
		await store.add({ scope: "all", site: SITE, phi: true });
		expect(await store.find({ site: SITE })).toMatchObject({ phi: true });
	});

	it("ends a grant after 30 days", async () => {
		const { store, clock } = setup();
		await store.add({ scope: "all", site: SITE });
		clock.now = START + REMEMBER_MS - 1;
		expect(await store.find({ site: SITE })).toBeDefined();
		clock.now = START + REMEMBER_MS;
		expect(await store.find({ site: SITE })).toBeUndefined();
	});

	it.each([
		["a widened scope", { scope: "all", groupKey: undefined }],
		["another group key", { groupKey: "g2" }],
		["a flipped PHI flag", { phi: false }],
		["a changed site", { site: "https://evil.test" }],
		["an extended expiry", { expiresAt: START + 2 * REMEMBER_MS }],
		["no mac", { mac: undefined }],
	])("refuses a record with %s", async (_label, change) => {
		const { store, storage } = setup();
		await store.add({ scope: "group", groupKey: "g1", site: SITE, phi: true });
		const [entry] = stored(storage);
		storage.local.data.test = [{ ...entry, ...change }];
		expect(await store.find({ site: SITE, groupKey: "g1" })).toBeUndefined();
		expect(await store.find({ site: "https://evil.test", groupKey: "g1" })).toBeUndefined();
		expect(await store.find({ site: SITE })).toBeUndefined();
	});

	it("refuses a record whose nonce was revoked and written back", async () => {
		const { store, storage } = setup();
		await store.add({ scope: "all", site: SITE });
		const saved = structuredClone(stored(storage));
		await store.revoke({ scope: "all", site: SITE });
		storage.local.data.test = saved;
		expect(await store.list()).toEqual([]);
	});

	it("lists and revokes one grant and leaves the others", async () => {
		const { store } = setup();
		await store.add({ scope: "all", site: SITE });
		await store.add({ scope: "group", groupKey: "g1", site: SITE });
		await store.revoke({ scope: "group", groupKey: "g1", site: SITE });
		expect(await store.list()).toEqual([expect.objectContaining({ scope: "all", site: SITE })]);
		await store.forgetAll();
		expect(await store.list()).toEqual([]);
	});

	it("replaces a grant of the same identity instead of stacking it", async () => {
		const { store, storage } = setup();
		await store.add({ scope: "all", site: SITE });
		await store.add({ scope: "all", site: SITE, phi: true });
		expect(stored(storage)).toHaveLength(1);
		expect(await store.find({ site: SITE })).toMatchObject({ phi: true });
	});

	it.each([
		["before its turn", 1],
		["right before the write", 2],
	])("keeps the grant that it was to replace when the answer turns stale %s", async (_name, at) => {
		const { store, storage, nonces } = setup();
		await store.add({ scope: "all", site: SITE, phi: true });
		const before = structuredClone(stored(storage));
		const added: string[] = [];
		const { add } = nonces;
		nonces.add = async (nonce, grant) => {
			added.push(nonce);
			await add(nonce, grant);
		};
		let asked = 0;

		await store.add({ scope: "all", site: SITE }, () => ++asked >= at);

		expect(stored(storage)).toEqual(before);
		expect(await store.find({ site: SITE })).toMatchObject({ phi: true });
		for (const nonce of added.filter((nonce) => nonce !== before[0]?.nonce)) expect(await nonces.has(nonce, { site: SITE, tool: "site|all||" })).toBe(false);
	});

	it.each([
		["the old nonce cannot be removed", "nonce"],
		["the new record cannot be written", "record"],
	])("keeps the old grant and publishes nothing when %s", async (_name, broken) => {
		const { store, storage, nonces } = setup();
		await store.add({ scope: "all", site: SITE });
		const before = structuredClone(stored(storage));
		const [old] = before as { nonce: string }[];
		const { remove } = nonces;
		if (broken === "nonce") nonces.remove = (nonce) => (nonce === old?.nonce ? Promise.reject(new Error("idb broke")) : remove(nonce));
		else storage.local.set = () => Promise.reject(new Error("quota"));

		await expect(store.add({ scope: "all", site: SITE, phi: true })).rejects.toThrow();

		expect(stored(storage)).toEqual(before);
		expect(await store.find({ site: SITE })).toMatchObject({ scope: "all" });
	});

	it("keeps the PHI answer in force at each step of its replacement, and gives no grant from it", async () => {
		const { store, storage, nonces } = setup();
		await store.add({ scope: "all", site: SITE, phi: true });
		const seen: { phi: boolean; granted: boolean }[] = [];
		const look = async () => {
			const lookup = await store.read();
			seen.push({ phi: lookup.mayBePhi({ site: SITE }), granted: lookup.find({ site: SITE }) !== undefined });
		};
		const { remove } = nonces;
		nonces.remove = async (nonce) => {
			await remove(nonce);
			await look();
		};
		const { set } = storage.local;
		storage.local.set = async (items) => {
			await look();
			await set(items);
			await look();
		};

		await store.add({ scope: "all", site: SITE, phi: true });

		expect(seen).toEqual([{ phi: true, granted: false }, { phi: true, granted: false }, { phi: true, granted: true }]);
	});

	it("does not revive a revoked record when a stale answer stops", async () => {
		const { store, storage, nonces } = setup();
		await store.add({ scope: "all", site: SITE });
		const saved = structuredClone(stored(storage));
		await store.revoke({ scope: "all", site: SITE });
		storage.local.data.test = saved;
		let asked = 0;

		const { has } = nonces;
		let checks = 0;
		nonces.has = (nonce, grant) => (++checks === 1 ? Promise.reject(new Error("idb broke")) : has(nonce, grant));
		await store.add({ scope: "all", site: SITE }, () => ++asked >= 2);

		expect(await store.list()).toEqual([]);
	});

	it("does not take a replaced record back", async () => {
		const { store, storage } = setup();
		await store.add({ scope: "all", site: SITE });
		const saved = structuredClone(stored(storage));
		await store.add({ scope: "all", site: SITE, phi: true });
		storage.local.data.test = saved;

		expect(await store.list()).toEqual([]);
	});

	it("keeps site and tool grants apart by kind", async () => {
		const { store, storage } = setup("tool");
		await store.add({ scope: "all", site: SITE, tool: "dg_x" });
		const [entry] = stored(storage);
		const siteStore = setup("site");
		siteStore.storage.local.data.test = [entry];
		expect(await siteStore.store.list()).toEqual([]);
	});

	it("still honors a signed v1 Web MCP entry as a tool grant for all sessions", async () => {
		const { storage, signer, nonces, store, clock } = setup("tool");
		const entry = { site: SITE, tool: "dg_x", approvedAt: START, expiresAt: START + REMEMBER_MS, nonce: "01".repeat(16) };
		const mac = await signer.sign(
			new TextEncoder().encode(
				`webmcp-grant:v1\n${JSON.stringify([entry.site, entry.tool, entry.approvedAt, entry.expiresAt, entry.nonce])}`,
			),
		);
		await nonces.add(entry.nonce, { site: SITE, tool: "dg_x" });
		storage.local.data.test = [{ ...entry, mac }];
		clock.now = START + 1;
		expect(await store.find({ site: SITE, tool: "dg_x", groupKey: "g1" })).toMatchObject({ kind: "tool", scope: "all" });
		storage.local.data.test = [{ ...entry, mac, tool: "dg_y" }];
		expect(await store.find({ site: SITE, tool: "dg_y" })).toBeUndefined();
	});

	it.each([
		["a new grant for another tool is added", "add"],
		["another tool's grant is revoked", "revoke"],
	] as const)("keeps a signed v1 entry valid after %s", async (_label, action) => {
		const { storage, signer, nonces, store, clock } = setup("tool");
		const entry = { site: SITE, tool: "dg_x", approvedAt: START, expiresAt: START + REMEMBER_MS, nonce: "03".repeat(16) };
		const mac = await signer.sign(
			new TextEncoder().encode(
				`webmcp-grant:v1\n${JSON.stringify([entry.site, entry.tool, entry.approvedAt, entry.expiresAt, entry.nonce])}`,
			),
		);
		await nonces.add(entry.nonce, { site: SITE, tool: "dg_x" });
		storage.local.data.test = [{ ...entry, mac }];
		clock.now = START + 1;
		if (action === "add") await store.add({ scope: "all", site: SITE, tool: "dg_y" });
		else await store.revoke({ scope: "all", site: SITE, tool: "dg_y" });
		expect(await store.find({ site: SITE, tool: "dg_x" })).toMatchObject({ kind: "tool", scope: "all", tool: "dg_x" });
		expect(stored(storage).find((held) => held.tool === "dg_x")).toEqual({ ...entry, mac });
	});

	it("refuses a v1 entry in a site store", async () => {
		const { storage, signer, nonces, store } = setup("site");
		const entry = { site: SITE, tool: "dg_x", approvedAt: START, expiresAt: START + REMEMBER_MS, nonce: "02".repeat(16) };
		const mac = await signer.sign(
			new TextEncoder().encode(
				`webmcp-grant:v1\n${JSON.stringify([entry.site, entry.tool, entry.approvedAt, entry.expiresAt, entry.nonce])}`,
			),
		);
		await nonces.add(entry.nonce, { site: SITE, tool: "dg_x" });
		storage.local.data.test = [{ ...entry, mac }];
		expect(await store.list()).toEqual([]);
	});
});

describe("shared grants", () => {
	it("removes a grant whose write is still open", async () => {
		const shared = createSharedGrants({ storage: memoryStorage() });
		const grant = { kind: "tool", site: SITE, tool: "send" } as const;
		const adding = shared.add("A", grant);

		await shared.remove(grant, "A");
		await adding;
		expect(await shared.list()).toEqual([]);
	});

	it("keeps PHI when any session shared the same site with it", async () => {
		const shared = createSharedGrants({ storage: memoryStorage() });
		await shared.add("A", { kind: "site", site: SITE });
		await shared.add("C", { kind: "site", site: SITE, phi: true });
		expect((await shared.find({ kind: "site", site: SITE }))?.phi).toBe(true);
	});

	it("lists, removes and clears grants across sessions", async () => {
		const shared = createSharedGrants({ storage: memoryStorage() });
		await shared.add("A", { kind: "site", site: SITE });
		await shared.add("B", { kind: "tool", site: SITE, tool: "send" });
		await shared.add("B", { kind: "site", site: SITE });
		expect(await shared.list()).toHaveLength(3);
		await shared.remove({ kind: "site", site: SITE });
		expect(await shared.list()).toEqual([{ sessionId: "B", grant: { kind: "tool", site: SITE, tool: "send" } }]);
		await shared.clear();
		expect(await shared.list()).toEqual([]);
	});

	it("is seen by any session until the granting session forgets it", async () => {
		const storage = memoryStorage();
		const shared = createSharedGrants({ storage });
		await shared.add("granting", { kind: "site", site: SITE, phi: true });
		expect(await shared.find({ kind: "site", site: SITE })).toEqual({ kind: "site", site: SITE, phi: true });
		expect(await shared.find({ kind: "tool", site: SITE })).toBeUndefined();
		expect(storage.session.data["sharedGrants:granting"]).toBeDefined();
		await shared.forget("granting");
		expect(await shared.find({ kind: "site", site: SITE })).toBeUndefined();
	});

	it("keeps another session's grants when one session forgets", async () => {
		const shared = createSharedGrants({ storage: memoryStorage() });
		await shared.add("a", { kind: "tool", site: SITE, tool: "dg_x" });
		await shared.add("b", { kind: "site", site: SITE });
		await shared.forget("a");
		expect(await shared.find({ kind: "tool", site: SITE, tool: "dg_x" })).toBeUndefined();
		expect(await shared.find({ kind: "site", site: SITE })).toBeDefined();
	});
});

describe("parseGrantAnswer", () => {
	it("reads a full answer", () => {
		expect(parseGrantAnswer({ choice: "phi", scope: "all", remember: "30d", reason: "x" })).toEqual({
			choice: "phi",
			scope: "all",
			remember: "30d",
			reason: "x",
		});
	});

	it("reads an unknown choice as deny and unknown values as the narrowest", () => {
		expect(parseGrantAnswer({ choice: "yes", scope: "everyone", remember: "forever" })).toEqual({
			choice: "deny",
			scope: "session",
			remember: "session",
		});
		expect(parseGrantAnswer({})).toMatchObject({ choice: "deny" });
	});

	it("drops a blank or non-string reason", () => {
		expect(parseGrantAnswer({ choice: "deny", reason: "  " })).not.toHaveProperty("reason");
		expect(parseGrantAnswer({ choice: "deny", reason: 4 })).not.toHaveProperty("reason");
	});
});
