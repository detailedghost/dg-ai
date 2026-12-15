import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { getMeta, openDgDb, putMeta } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek, readRecipients, RECIPIENTS_FILE, recipientsPath } from "../../src/dgdb/dek";
import { createIdentityStore, IDENTITY_FILE } from "../../src/dgdb/identity";
import { generateIdentity, isPqRecipient } from "../../src/dgdb/age";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

function host() {
	const root = makeTempDir("dg-dek-");
	const paths = { configDir: join(root, "config"), stateDir: join(root, "state") };
	const store = createIdentityStore(paths, { env: {}, keychain: null });
	return { paths, store, db: () => openDgDb(join(paths.stateDir, "dg.db")) };
}

describe("ensureAgeKey", () => {
	it("makes a post-quantum key: public recipient in the config root, identity in a 0600 file", async () => {
		const { paths, store } = host();
		const run = fakeAge();
		const result = await ensureAgeKey(run, paths, store);
		expect(result).toMatchObject({ created: true, source: "file" });
		const recipients = readRecipients(recipientsPath(paths));
		expect(recipients).toEqual(result.recipients);
		expect(isPqRecipient(recipients[0])).toBe(true);
		expect(readFileSync(recipientsPath(paths), "utf8")).not.toContain("AGE-SECRET-KEY");
		expect(recipientsPath(paths).endsWith(RECIPIENTS_FILE)).toBe(true);
		expect(statSync(join(paths.stateDir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
	});

	it("does nothing on a second run", async () => {
		const { paths, store } = host();
		const run = fakeAge();
		const first = await ensureAgeKey(run, paths, store);
		const calls = run.calls.length;
		const second = await ensureAgeKey(run, paths, store);
		expect(second).toEqual({ created: false, recipients: first.recipients, source: "file" });
		// The second run derives the recipient once to check it matches, and never generates a new key.
		expect(run.calls.slice(calls).filter((call) => call[0] === "age-keygen")).toEqual([["age-keygen", "-y"]]);
	});

	it("refuses to invent a new identity when a recipient exists without its identity", async () => {
		const { paths, store } = host();
		const run = fakeAge();
		await ensureAgeKey(run, paths, store);
		const { stateDir } = host().paths;
		const orphan = createIdentityStore({ stateDir }, { env: {}, keychain: null });
		await expect(ensureAgeKey(run, { configDir: paths.configDir, stateDir }, orphan)).rejects.toThrow("identity is missing");
	});

	it("rebuilds the recipients file from an identity that is already stored", async () => {
		const { paths, store } = host();
		const run = fakeAge();
		const made = await generateIdentity(run);
		await store.write(made.identity);
		const result = await ensureAgeKey(run, paths, store);
		expect(result).toMatchObject({ created: false, recipients: [made.recipient] });
		expect(existsSync(recipientsPath(paths))).toBe(true);
	});

	it("stops on an age older than 1.4.0 before creating anything", async () => {
		const { paths, store } = host();
		await expect(ensureAgeKey(fakeAge("v1.2.0"), paths, store)).rejects.toThrow("1.4.0 or later");
		expect(existsSync(recipientsPath(paths))).toBe(false);
		expect(existsSync(join(paths.stateDir, IDENTITY_FILE))).toBe(false);
	});

	it("refuses a recipients file that holds a legacy recipient", async () => {
		const { paths, store } = host();
		const run = fakeAge();
		await ensureAgeKey(run, paths, store);
		writeFileSync(recipientsPath(paths), "age1" + "q".repeat(58) + "\n");
		await expect(ensureAgeKey(run, paths, store)).rejects.toThrow("age1pq1");
	});
});

describe("ensureDek", () => {
	it("wraps a random 32-byte key once and returns the same key every time", async () => {
		const { paths, store, db } = host();
		const run = fakeAge();
		await ensureAgeKey(run, paths, store);
		const conn = db();
		try {
			const first = await ensureDek(conn, run, paths, store);
			expect(first.length).toBe(32);
			const wrapped = getMeta(conn, "dek_wrapped") as Uint8Array;
			expect(Buffer.from(wrapped).includes(first)).toBe(false);
			expect(getMeta(conn, "dek_id")).toMatch(/^[0-9a-f]{16}$/);
			const again = await ensureDek(conn, run, paths, store);
			expect(again.equals(first)).toBe(true);
			expect(Buffer.from(getMeta(conn, "dek_wrapped") as Uint8Array).equals(Buffer.from(wrapped))).toBe(true);
		} finally {
			conn.close();
		}
	});

	it("wraps to every recipient, so a recovery identity opens it too", async () => {
		const { paths, store, db } = host();
		const run = fakeAge();
		await ensureAgeKey(run, paths, store);
		const recovery = await generateIdentity(run);
		writeFileSync(recipientsPath(paths), readFileSync(recipientsPath(paths), "utf8") + recovery.recipient + "\n");
		const conn = db();
		try {
			const dek = await ensureDek(conn, run, paths, store);
			const other = createIdentityStore({ stateDir: makeTempDir("dg-rec-") }, { env: {}, keychain: null });
			await other.write(recovery.identity);
			expect((await ensureDek(conn, run, paths, other)).equals(dek)).toBe(true);
		} finally {
			conn.close();
		}
	});

	it("fails without an identity, and when the stored key has the wrong length", async () => {
		const { paths, store, db } = host();
		const run = fakeAge();
		const conn = db();
		try {
			await expect(ensureDek(conn, run, paths, store)).rejects.toThrow("no age identity");
			await ensureAgeKey(run, paths, store);
			const { encryptBytes } = await import("../../src/dgdb/age");
			putMeta(conn, "dek_wrapped", await encryptBytes(run, new Uint8Array(5), recipientsPath(paths)));
			await expect(ensureDek(conn, run, paths, store)).rejects.toThrow("wrong length");
		} finally {
			conn.close();
		}
	});

	it("two racing first runs end with one key", async () => {
		const { paths, store, db } = host();
		const run = fakeAge();
		await ensureAgeKey(run, paths, store);
		const a = db();
		const b = db();
		try {
			const [x, y] = await Promise.all([ensureDek(a, run, paths, store), ensureDek(b, run, paths, store)]);
			expect(x.equals(y)).toBe(true);
		} finally {
			a.close();
			b.close();
		}
	});
});
