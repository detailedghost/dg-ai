import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import {
	credentialGrantTokenPath,
	DaemonNotRunningError,
	type DgPaths,
	resolveDgPaths,
	writeCredentialGrantToken,
} from "@dg/common/node";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { PhoneDb, UNUSED_KEY_LIMIT_SECONDS, UNUSED_KEY_SECONDS } from "../../src/phone/db";
import {
	cleanUpOrphan,
	createFileKey,
	ensureKey,
	GRANT_PREFIX,
	type KeyClient,
	type KeyDeps,
	keyName,
	loadAllKeys,
	loadKey,
	markKeyInStore,
	readFileKey,
	retireUnusedKeys,
	retryPendingCheckpoint,
} from "../../src/phone/keys";
import { addInvite } from "../../src/phone/store";

let home: string;
let paths: DgPaths;
let db: PhoneDb;
let KEY_NAME: string;
let store: Map<string, string>;
let daemonUp: boolean;
let calls: string[];

function client(overrides: Partial<KeyClient> = {}): KeyClient {
	const down = () => {
		if (!daemonUp) throw new DaemonNotRunningError();
	};
	return {
		async get(name) {
			down();
			calls.push(`get ${name}`);
			const value = store.get(name);
			return value === undefined ? undefined : { value, meta: {}, updatedAt: "" };
		},
		async set(name, value) {
			down();
			calls.push(`set ${name}`);
			store.set(name, value);
		},
		async delete(name) {
			down();
			calls.push(`delete ${name}`);
			return store.delete(name);
		},
		async grant(prefix) {
			down();
			calls.push(`grant ${prefix}`);
			writeCredentialGrantToken(paths, prefix, "t".repeat(64));
			return { prefix, path: credentialGrantTokenPath(paths, prefix) };
		},
		close() {},
		...overrides,
	};
}

function deps(options: { session?: boolean; client?: Partial<KeyClient> } = {}): KeyDeps {
	return {
		paths,
		db,
		sessionClient: async () => (options.session && daemonUp ? client(options.client) : undefined),
		grantClient: () => client(options.client),
	};
}

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dg-phone-keys-"));
	paths = resolveDgPaths({ env: { DG_HOME: home } });
	db = PhoneDb.open(paths);
	KEY_NAME = keyName("default");
	store = new Map();
	daemonUp = true;
	calls = [];
});

afterEach(() => {
	db.close();
	rmSync(home, { recursive: true, force: true });
});

describe("cleanUpOrphan", () => {
	it("deletes the credential when the store still holds this call's own value", async () => {
		store.set(KEY_NAME, "nsec1ownvalue");

		await cleanUpOrphan(client(), KEY_NAME, "nsec1ownvalue");

		expect(store.has(KEY_NAME)).toBe(false);
	});

	it("leaves another call's committed key alone when it no longer matches this call's own value", async () => {
		store.set(KEY_NAME, "nsec1winnervalue");

		await cleanUpOrphan(client(), KEY_NAME, "nsec1ownvalue");

		expect(store.get(KEY_NAME)).toBe("nsec1winnervalue");
	});

	it("does nothing when the store never received this call's value", async () => {
		await cleanUpOrphan(client(), KEY_NAME, "nsec1ownvalue");

		expect(store.has(KEY_NAME)).toBe(false);
	});
});

describe("ensureKey", () => {
	it("puts the first key in the store and makes a grant when a session exists", async () => {
		const { sk, mode } = await ensureKey(deps({ session: true }), "default");

		expect(mode).toBe("store");
		expect(store.get(KEY_NAME)).toBe(nip19.nsecEncode(sk));
		expect(existsSync(credentialGrantTokenPath(paths, GRANT_PREFIX))).toBe(true);
		expect(readFileKey(db, "default")).toBeUndefined();
	});

	it("keeps the key in the 0600 phone database when no session exists", async () => {
		const { mode } = await ensureKey(deps(), "default");

		expect(mode).toBe("file");
		expect(readFileKey(db, "default")).toBeDefined();
		expect(statSync(PhoneDb.path(paths)).mode & 0o777).toBe(0o600);
		expect(store.size).toBe(0);
	});

	it("moves a file key to the store and drops the file copy after a matching read-back", async () => {
		const original = createFileKey(db, "default") as Uint8Array;

		const { sk, mode } = await ensureKey(deps({ session: true }), "default");

		expect(mode).toBe("store");
		expect(Buffer.from(sk).equals(Buffer.from(original))).toBe(true);
		expect(store.get(KEY_NAME)).toBe(nip19.nsecEncode(original));
		expect(readFileKey(db, "default")).toBeUndefined();
		expect(calls).toEqual([`get ${KEY_NAME}`, `set ${KEY_NAME}`, `grant ${GRANT_PREFIX}`, `get ${KEY_NAME}`]);
	});

	it("keeps the file key and leaves the store secret alone when the read-back does not match this call's own write", async () => {
		const original = createFileKey(db, "default") as Uint8Array;

		const { sk, mode } = await ensureKey(
			deps({
				session: true,
				client: {
					get: async (name) => {
						const value = store.get(name);
						return value === undefined ? undefined : { value: "nsec1wrong", meta: {}, updatedAt: "" };
					},
				},
			}),
			"default",
		);

		expect(mode).toBe("file");
		expect(Buffer.from(sk).equals(Buffer.from(original))).toBe(true);
		expect(readFileKey(db, "default")).toBeDefined();
		expect(store.get(KEY_NAME)).toBe(nip19.nsecEncode(sk));
	});

	it("keeps the file key when the store refuses the write", async () => {
		createFileKey(db, "default");

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { mode } = await ensureKey(
				deps({
					session: true,
					client: {
						set: async () => {
							throw new DgCliError("refused");
						},
					},
				}),
				"default",
			);

			expect(mode).toBe("file");
			expect(String(stderr.mock.calls[0]?.[0])).toContain("did not take the key");
			expect(String(stderr.mock.calls[0]?.[0])).toContain("refused");
		} finally {
			stderr.mockRestore();
		}
		expect(readFileKey(db, "default")).toBeDefined();
	});

	it("cleans up the orphaned store secret when grant fails after set succeeds", async () => {
		const { mode } = await ensureKey(
			deps({
				session: true,
				client: {
					grant: async () => {
						throw new DgCliError("grant refused");
					},
				},
			}),
			"default",
		);

		expect(mode).toBe("file");
		expect(store.has(KEY_NAME)).toBe(false);
		expect(readFileKey(db, "default")).toBeDefined();
	});

	it("never deletes the store value of a moved file key when the read-back is refused", async () => {
		const original = createFileKey(db, "default") as Uint8Array;
		let refuse = false;

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { mode } = await ensureKey(
				deps({
					session: true,
					client: {
						set: async (name, value) => {
							store.set(name, value);
							refuse = true;
						},
						get: async (name) => {
							calls.push(`get ${name}`);
							if (refuse) {
								refuse = false;
								throw new DgCliError("the grant token was rotated");
							}
							const value = store.get(name);
							return value === undefined ? undefined : { value, meta: {}, updatedAt: "" };
						},
					},
				}),
				"default",
			);

			expect(mode).toBe("file");
		} finally {
			stderr.mockRestore();
		}
		expect(calls.some((call) => call.startsWith("delete"))).toBe(false);
		expect(store.get(KEY_NAME)).toBe(nip19.nsecEncode(original));
		expect(readFileKey(db, "default")).toBeDefined();
	});

	it("writes nothing and keeps the file key when the store already holds a different key", async () => {
		const original = createFileKey(db, "default") as Uint8Array;
		const other = nip19.nsecEncode(generateSecretKey());
		store.set(KEY_NAME, other);

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { sk, mode } = await ensureKey(deps({ session: true }), "default");

			expect(mode).toBe("file");
			expect(Buffer.from(sk).equals(Buffer.from(original))).toBe(true);
			expect(stderr.mock.calls.length).toBe(1);
			const warning = String(stderr.mock.calls[0]?.[0]);
			expect(warning).not.toContain(other);
			expect(warning).not.toContain(nip19.nsecEncode(original));
		} finally {
			stderr.mockRestore();
		}
		expect(calls.some((call) => call.startsWith("set"))).toBe(false);
		expect(store.get(KEY_NAME)).toBe(other);
		expect(readFileKey(db, "default")).toBeDefined();
	});

	function killAfterStoreWrite(): string {
		const storeFile = join(home, "store.txt");
		const child = Bun.spawnSync([process.execPath, join(import.meta.dir, "key-child.ts"), home, storeFile]);
		expect(child.exitCode).not.toBe(0);
		const stored = readFileSync(storeFile, "utf8");
		store.set(KEY_NAME, stored);
		expect(db.getKey("default")).toBeUndefined();
		return stored;
	}

	it("uses the stored key when a killed process never saved that it made it", async () => {
		const stored = killAfterStoreWrite();

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { sk, mode } = await ensureKey(deps({ session: true }), "default");

			expect(mode).toBe("store");
			expect(stored).toBe(nip19.nsecEncode(sk));
			expect(stderr.mock.calls).toEqual([]);
		} finally {
			stderr.mockRestore();
		}
		expect(store.get(KEY_NAME)).toBe(stored);
		expect(calls.some((call) => call.startsWith("set"))).toBe(false);
		expect(db.get("key_store_pending:default")).toBeUndefined();
	});

	it("leaves the stored key of a killed process and uses a file key when the store read fails once", async () => {
		const stored = killAfterStoreWrite();
		let reads = 0;
		const get: KeyClient["get"] = async (name) => {
			reads += 1;
			if (reads === 1) throw new Error("timed out");
			const value = store.get(name);
			return value === undefined ? undefined : { value, meta: {}, updatedAt: "" };
		};
		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			expect((await ensureKey(deps({ session: true, client: { get } }), "default")).mode).toBe("file");
			expect(stderr.mock.calls).toHaveLength(1);
		} finally {
			stderr.mockRestore();
		}
		expect(store.get(KEY_NAME)).toBe(stored);
		expect(calls.filter((call) => /^(set|delete)/.test(call))).toEqual([]);
	});

	it("never removes the stored key of a killed process when a file key was made after it", async () => {
		const stored = killAfterStoreWrite();
		const file = await ensureKey(deps(), "default");
		expect(file.mode).toBe("file");

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const kept = await ensureKey(deps({ session: true }), "default");

			expect(kept.mode).toBe("file");
			expect(Buffer.from(kept.sk).equals(Buffer.from(file.sk))).toBe(true);
			expect(stderr.mock.calls).toHaveLength(1);
		} finally {
			stderr.mockRestore();
		}
		expect(store.get(KEY_NAME)).toBe(stored);
		expect(calls.filter((call) => /^(set|delete)/.test(call))).toEqual([]);
	});

	it("keeps a stored key readable when its unfinished mark cannot be cleared", async () => {
		(db as unknown as { db: Database }).db.run(
			"CREATE TRIGGER keep_mark BEFORE DELETE ON settings WHEN OLD.key LIKE 'key_store_pending:%' BEGIN SELECT RAISE(ABORT, 'busy'); END",
		);
		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const made = await ensureKey(deps({ session: true }), "default");

			expect((await loadKey(deps(), "default"))?.sk).toEqual(made.sk);
		} finally {
			stderr.mockRestore();
		}
	});

	it("prints the key conflict line once for each home across two calls", async () => {
		createFileKey(db, "default");
		store.set(KEY_NAME, nip19.nsecEncode(generateSecretKey()));

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			await ensureKey(deps({ session: true }), "default");
			await ensureKey(deps({ session: true }), "default");
			expect(stderr.mock.calls.length).toBe(1);
		} finally {
			stderr.mockRestore();
		}
		expect(db.get("key_conflict_warned")).toBe("default");
	});

	it("prints nothing when the native listener already wrote the warned row", async () => {
		createFileKey(db, "default");
		store.set(KEY_NAME, nip19.nsecEncode(generateSecretKey()));
		db.set("key_conflict_warned", "default");

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { mode } = await ensureKey(deps({ session: true }), "default");
			expect(mode).toBe("file");
			expect(stderr.mock.calls.length).toBe(0);
		} finally {
			stderr.mockRestore();
		}
	});

	it("saves a pending mark when the checkpoint is blocked and a later call finishes it", () => {
		const sk = generateSecretKey();
		createFileKey(db, "default", sk);
		(db as unknown as { db: Database }).db.run("PRAGMA busy_timeout = 50");
		const reader = new Database(join(paths.phoneRoot, "phone.db"), { readonly: true });
		reader.run("BEGIN");
		reader.query("SELECT COUNT(*) FROM keys").get();
		try {
			expect(markKeyInStore(db, "default", sk)).toBe(true);
			expect(typeof db.get("key_checkpoint_pending")).toBe("string");
			expect(retryPendingCheckpoint(db)).toBe(false);
			expect(typeof db.get("key_checkpoint_pending")).toBe("string");
		} finally {
			reader.run("COMMIT");
			reader.close();
		}
		expect(retryPendingCheckpoint(db)).toBe(true);
		expect(db.get("key_checkpoint_pending")).toBeUndefined();
	});

	it("returns at once when another process writes between the checkpoint and the end of the retry", () => {
		db.set("key_checkpoint_pending", "first");
		const writer = new Database(join(paths.phoneRoot, "phone.db"));
		const checkpoint = db.checkpointTruncate.bind(db);
		const blocked = spyOn(db, "checkpointTruncate").mockImplementation(() => {
			const done = checkpoint();
			writer.run("BEGIN IMMEDIATE");
			return done;
		});
		const started = performance.now();
		try {
			expect(retryPendingCheckpoint(db)).toBe(false);
			expect(performance.now() - started).toBeLessThan(1_000);
			expect(db.get<string>("key_checkpoint_pending")).toBe("first");
		} finally {
			writer.close();
			blocked.mockRestore();
		}
		expect(retryPendingCheckpoint(db)).toBe(true);
		expect((db as unknown as { db: Database }).db.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 5_000 });
	});

	it("keeps a newer pending generation when an older retry finishes", () => {
		db.set("key_checkpoint_pending", "first");
		db.unset("key_checkpoint_pending", "other");
		expect(db.get("key_checkpoint_pending")).toBe("first");
		db.unset("key_checkpoint_pending", "first");
		expect(db.get("key_checkpoint_pending")).toBeUndefined();
	});

	it("clears a file key that is stored in upper case bech32", () => {
		const sk = generateSecretKey();
		db.putKey({ id: "default", nsec: nip19.nsecEncode(sk).toUpperCase(), in_store: 0 });
		expect(markKeyInStore(db, "default", sk)).toBe(true);
		expect(db.getKey("default")?.nsec).toBeNull();
	});

	it("only marks the row when the store already holds the same key", async () => {
		const original = createFileKey(db, "default") as Uint8Array;
		store.set(KEY_NAME, nip19.nsecEncode(original));

		const { mode } = await ensureKey(deps({ session: true }), "default");

		expect(mode).toBe("store");
		expect(calls.some((call) => call.startsWith("set"))).toBe(false);
		expect(readFileKey(db, "default")).toBeUndefined();
	});

	it("writes nothing when the store cannot be read first", async () => {
		createFileKey(db, "default");

		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { mode } = await ensureKey(
				deps({
					session: true,
					client: {
						get: async () => {
							throw new DgCliError("store down");
						},
					},
				}),
				"default",
			);

			expect(mode).toBe("file");
		} finally {
			stderr.mockRestore();
		}
		expect(store.size).toBe(0);
		expect(readFileKey(db, "default")).toBeDefined();
	});

	it("removes its own new key when the write reaches the store but its reply fails", async () => {
		const stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const { mode } = await ensureKey(
				deps({
					session: true,
					client: {
						set: async (name, value) => {
							store.set(name, value);
							throw new DgCliError("timed out");
						},
					},
				}),
				"default",
			);

			expect(mode).toBe("file");
		} finally {
			stderr.mockRestore();
		}
		expect(store.has(KEY_NAME)).toBe(false);
	});

	it("adopts the key of a run that won the race to the store instead of making a file key", async () => {
		const winner = generateSecretKey();

		const { sk, mode } = await ensureKey(
			deps({
				session: true,
				client: {
					set: async (name) => {
						calls.push(`set ${name}`);
						store.set(name, nip19.nsecEncode(winner));
						markKeyInStore(db, "default", winner);
					},
				},
			}),
			"default",
		);

		expect(mode).toBe("store");
		expect(Buffer.from(sk).equals(Buffer.from(winner))).toBe(true);
		expect(readFileKey(db, "default")).toBeUndefined();
	});

	it("reuses the store key and never makes a second one", async () => {
		const first = await ensureKey(deps({ session: true }), "default");
		const second = await ensureKey(deps({ session: true }), "default");

		expect(Buffer.from(second.sk).equals(Buffer.from(first.sk))).toBe(true);
		expect(calls.filter((call) => call.startsWith("set"))).toHaveLength(1);
	});

	it("gives two first-use calls at the same moment one key, and writes it once", async () => {
		const other = PhoneDb.open(paths);
		const slow: Partial<KeyClient> = {
			async set(name, value) {
				calls.push(`set ${name}`);
				await Bun.sleep(20);
				store.set(name, value);
			},
		};
		try {
			const [first, second] = await Promise.all([
				ensureKey(deps({ session: true, client: slow }), "default"),
				ensureKey({ ...deps({ session: true, client: slow }), db: other }, "default"),
			]);

			expect(Buffer.from(second.sk).equals(Buffer.from(first.sk))).toBe(true);
			expect(store.get(KEY_NAME)).toBe(nip19.nsecEncode(first.sk));
			expect(calls.filter((call) => call.startsWith("set"))).toHaveLength(1);
		} finally {
			other.close();
		}
	});

	it("keeps the same new key when the store write lost its reply and cleanup fails, so a later run can move it", async () => {
		const errors = spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			const first = await ensureKey(
				deps({
					session: true,
					client: {
						async set(name, value) {
							store.set(name, value);
							daemonUp = false;
							throw new Error("connection lost");
						},
					},
				}),
				"default",
			);
			daemonUp = true;
			const second = await ensureKey(deps({ session: true }), "default");

			expect(first.mode).toBe("file");
			expect(store.get(KEY_NAME)).toBe(nip19.nsecEncode(first.sk));
			expect(second.mode).toBe("store");
			expect(Buffer.from(second.sk).equals(Buffer.from(first.sk))).toBe(true);
		} finally {
			errors.mockRestore();
		}
	});

	it("fails in store mode with the daemon down, and makes no new key", async () => {
		await ensureKey(deps({ session: true }), "default");
		daemonUp = false;

		await expect(ensureKey(deps({ session: true }), "default")).rejects.toThrow("not reachable");

		expect(readFileKey(db, "default")).toBeUndefined();
	});
});

describe("loadKey", () => {
	it("returns undefined before any key exists", async () => {
		expect(await loadKey(deps(), "default")).toBeUndefined();
	});

	it("reads a store key through the grant client", async () => {
		const made = await ensureKey(deps({ session: true }), "default");
		calls = [];

		const loaded = await loadKey(deps(), "default");

		expect(loaded?.mode).toBe("store");
		expect(Buffer.from(loaded?.sk ?? []).equals(Buffer.from(made.sk))).toBe(true);
		expect(calls).toEqual([`get ${KEY_NAME}`]);
	});

	it("fails when the key is in store mode but the store has no key", async () => {
		markKeyInStore(db, "default", generateSecretKey());

		await expect(loadKey(deps(), "default")).rejects.toBeInstanceOf(DgCliError);
	});

	it("never puts the stored value in an error", async () => {
		markKeyInStore(db, "default", generateSecretKey());
		store.set(KEY_NAME, "nsec1notarealkeybutsecret");

		const failure = loadKey(deps(), "default");

		await expect(failure).rejects.toBeInstanceOf(DgCliError);
		await expect(failure).rejects.not.toThrow("nsec1notarealkeybutsecret");
	});

	it("reads a file key without a daemon", async () => {
		daemonUp = false;
		createFileKey(db, "default");

		expect((await loadKey(deps(), "default"))?.mode).toBe("file");
	});
});

describe("multiple keys", () => {
	it("gives each key id its own identity and its own store name", async () => {
		const number = await ensureKey(deps({ session: true }), "default");
		const legacy = await ensureKey(deps({ session: true }), "work");

		expect(Buffer.from(number.sk).equals(Buffer.from(legacy.sk))).toBe(false);
		expect(store.get(keyName("work"))).toBe(nip19.nsecEncode(legacy.sk));
		expect(keyName("work")).toBe("phone-friend/work/nostr-key");
	});
});

describe("loadAllKeys", () => {
	it("loads every key row the database knows, keyed by id and public key", async () => {
		const number = await ensureKey(deps({ session: true }), "default");
		const legacy = await ensureKey(deps({ session: true }), "work");

		const loaded = await loadAllKeys(deps({ session: true }));

		expect(loaded.unreadable).toEqual([]);
		expect(loaded.keys.map((key) => key.id).sort()).toEqual(["default", "work"]);
		const byId = new Map(loaded.keys.map((key) => [key.id, key]));
		expect(byId.get("default")?.pub).toBe(getPublicKey(number.sk));
		expect(byId.get("work")?.pub).toBe(getPublicKey(legacy.sk));
	});

	it("is empty when no key has ever been created", async () => {
		expect(await loadAllKeys(deps())).toEqual({ keys: [], unreadable: [] });
	});

	it("reports a key row whose store is unreachable instead of dropping it", async () => {
		await ensureKey(deps({ session: true }), "default");
		markKeyInStore(db, "work", generateSecretKey());
		store.delete(keyName("work"));

		const loaded = await loadAllKeys(deps());

		expect(loaded.keys.map((key) => key.id)).toEqual(["default"]);
		expect(loaded.unreadable).toEqual(["work"]);
	});
});

describe("retireUnusedKeys", () => {
	const ID = "agent-ada";
	let now: number;

	beforeEach(() => {
		now = 1_800_000_000;
		db.close();
		db = PhoneDb.open(paths, () => now);
	});

	const retire = (options: Parameters<typeof deps>[0] = { session: true }, applied = Number.POSITIVE_INFINITY) =>
		retireUnusedKeys(deps(options), () => now, async () => applied);

	async function retireAfter(seconds: number, options: Parameters<typeof deps>[0] = { session: true }): Promise<void> {
		await retire(options);
		now += seconds;
		await retire(options);
	}

	it("deletes the row and the credential of a key that was unused for nine days, and not before", async () => {
		await ensureKey(deps({ session: true }), ID);

		await retireAfter(9 * 24 * 60 * 60 - 1);
		expect(db.getKey(ID)).toBeDefined();
		now += 1;
		await retire({ session: true }, now - UNUSED_KEY_SECONDS - 1);
		expect(db.getKey(ID)).toBeDefined();
		await retire();

		expect(db.getKey(ID)).toBeUndefined();
		expect(store.size).toBe(0);
		expect(db.get(`key_store_pending:${ID}`)).toBeUndefined();
	});

	it("keeps the key of an agent, a contact, an invite, the number, and a key that is not of an agent", async () => {
		const ids = [ID, "agent-bob", "agent-cara", "agent-dora", "work"];
		for (const id of ids) createFileKey(db, id);
		db.putIdentity("ada", ID, "claude");
		db.putContact({ npub: "npub1x", handle: "bob", relays: "[]", key_id: "agent-bob", added_at: now, via: "accept" });
		db.set("number_key", "agent-cara");
		addInvite(db, { secret: "s", expiresAt: now, asName: "dg", keyId: "agent-dora", relays: [] });

		await retireAfter(UNUSED_KEY_LIMIT_SECONDS * 2);

		expect(db.listKeyIds()).toEqual([...ids].sort());
	});

	it("deletes a key after thirty days when a machine never answers, and not before", async () => {
		createFileKey(db, ID);
		await retire({ session: true }, 0);
		now += 30 * 24 * 60 * 60 - 1;
		await retire({ session: true }, 0);
		expect(db.getKey(ID)).toBeDefined();
		now += 1;
		await retire({ session: true }, 0);

		expect(db.getKey(ID)).toBeUndefined();
	});

	it("starts the time again when the agent comes back", async () => {
		createFileKey(db, ID);
		await retireAfter(UNUSED_KEY_SECONDS - 60);
		db.putIdentity("ada", ID, "claude");
		db.removeIdentity("ada");

		await retireAfter(120);
		expect(db.getKey(ID)).toBeDefined();
		await retireAfter(UNUSED_KEY_SECONDS);
		expect(db.getKey(ID)).toBeUndefined();
	});

	it("keeps a stored key that it cannot delete from the store, and tries again", async () => {
		const made = await ensureKey(deps({ session: true }), ID);
		await retireAfter(UNUSED_KEY_SECONDS, { session: false });
		expect(db.getKey(ID)).toBeDefined();
		const failing = {
			delete: async () => {
				throw new Error("daemon gone");
			},
		};
		await retire({ session: true, client: failing });
		expect(Buffer.from((await loadKey(deps(), ID))?.sk ?? []).equals(Buffer.from(made.sk))).toBe(true);

		await retire();
		expect(db.getKey(ID)).toBeUndefined();
	});

	async function stopAfterTheRowDelete(): Promise<string> {
		const made = await ensureKey(deps({ session: true }), ID);
		expect(db.removeUnusedKey(ID, "default", getPublicKey(made.sk))).toBe(true);
		return store.get(keyName(ID))!;
	}

	it("deletes the credential on the next run after a stop between the two deletes", async () => {
		await stopAfterTheRowDelete();

		await retire();

		expect(store.size).toBe(0);
		expect(db.get(`key_store_pending:${ID}`)).toBeUndefined();
		expect(db.get(`key_retiring:${ID}`)).toBeUndefined();
	});

	it("keeps the pending delete without a session and finishes it with a later one", async () => {
		await stopAfterTheRowDelete();

		await retire({ session: false });
		expect(store.size).toBe(1);
		await retire();

		expect(store.size).toBe(0);
	});

	it("keeps the credential of an agent that came back after a stop", async () => {
		const held = await stopAfterTheRowDelete();
		await ensureKey(deps({ session: true }), ID);

		await retire();

		expect(store.get(keyName(ID)) === held).toBe(true);
		expect(db.get(`key_retiring:${ID}`)).toBeUndefined();
	});

	it("deletes the old credential when the agent came back with a new file key", async () => {
		await stopAfterTheRowDelete();
		createFileKey(db, ID);

		await retire();

		expect(store.size).toBe(0);
		expect(db.getKey(ID)).toBeDefined();
	});

	it("keeps a credential that holds another key after a stop", async () => {
		await stopAfterTheRowDelete();
		const other = nip19.nsecEncode(generateSecretKey());
		store.set(keyName(ID), other);

		await retire();

		expect(store.get(keyName(ID)) === other).toBe(true);
		expect(db.get(`key_retiring:${ID}`)).toBeUndefined();
	});

	const databaseFilesHold = (text: string): boolean =>
		["phone.db", "phone.db-wal"]
			.map((name) => join(paths.phoneRoot, name))
			.some((path) => existsSync(path) && readFileSync(path).includes(text));

	it("leaves no secret of a deleted file key in the database or its log", async () => {
		const sk = generateSecretKey();
		createFileKey(db, ID, sk);
		expect(databaseFilesHold(nip19.nsecEncode(sk))).toBe(true);

		await retireAfter(UNUSED_KEY_SECONDS, { session: false });

		expect(databaseFilesHold(nip19.nsecEncode(sk))).toBe(false);
	});

	it("does not wait for a reader of the log, and a later retry removes the secret", async () => {
		const sk = generateSecretKey();
		createFileKey(db, ID, sk);
		await retire({ session: false });
		now += UNUSED_KEY_SECONDS;
		const reader = new Database(join(paths.phoneRoot, "phone.db"), { readonly: true });
		reader.run("BEGIN");
		reader.query("SELECT COUNT(*) FROM keys").get();
		try {
			await retire({ session: false });
			expect(db.getKey(ID)).toBeUndefined();
			expect(typeof db.get("key_checkpoint_pending")).toBe("string");
		} finally {
			reader.run("COMMIT");
			reader.close();
		}
		expect(retryPendingCheckpoint(db)).toBe(true);
		expect(databaseFilesHold(nip19.nsecEncode(sk))).toBe(false);
	});
});
