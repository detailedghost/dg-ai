import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { createIdentityStore, IDENTITY_DPAPI, IDENTITY_ENV, IDENTITY_FILE, IdentityError, KEYCHAIN_MARK, readIdentityFile } from "../../src/dgdb/identity";
import { fakeKeychain } from "../utils/fake-keychain";

afterEach(removeTempDirs);
const ID = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
const OTHER = "AGE-SECRET-KEY-PQ-1" + "Z".repeat(40);
const stateOf = (): string => join(makeTempDir("dg-id-"), "state");

describe("identity file", () => {
	it("is read only at mode 0600", () => {
		const file = join(makeTempDir("dg-id-"), "k");
		writeFileSync(file, "# c\n" + ID + "\n", { mode: 0o600 });
		expect(readIdentityFile(file)).toBe(ID);
		chmodSync(file, 0o640);
		expect(() => readIdentityFile(file)).toThrow("expected 600");
	});

	it("refuses a classical identity and a plugin identity line", () => {
		const file = join(makeTempDir("dg-id-"), "k");
		writeFileSync(file, "AGE-SECRET-KEY-1" + "Q".repeat(40) + "\n", { mode: 0o600 });
		expect(() => readIdentityFile(file)).toThrow(IdentityError);
		writeFileSync(file, "AGE-PLUGIN-TPM-1ABCDEF\n", { mode: 0o600 });
		expect(() => readIdentityFile(file)).toThrow("plugin identity");
		writeFileSync(file, "nothing here\n", { mode: 0o600 });
		expect(() => readIdentityFile(file)).toThrow("not a post-quantum identity");
	});

	it("skips the mode check on Windows", () => {
		const file = join(makeTempDir("dg-id-"), "k");
		writeFileSync(file, ID + "\n", { mode: 0o644 });
		expect(readIdentityFile(file, "win32")).toBe(ID);
	});
});

describe("identity store order", () => {
	it("reads DG_AGE_IDENTITY first, then the keychain, then the file", async () => {
		const stateDir = stateOf();
		const custom = join(makeTempDir("dg-id-"), "custom");
		writeFileSync(custom, OTHER + "\n", { mode: 0o600 });
		const kc = fakeKeychain(Buffer.from(ID).toString("base64"));
		const withEnv = createIdentityStore({ stateDir }, { env: { [IDENTITY_ENV]: custom }, keychain: kc.backend });
		expect(await withEnv.read()).toEqual({ identity: OTHER, source: "env" });
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: kc.backend });
		expect(await store.read()).toEqual({ identity: ID, source: "keychain" });
		const noKc = createIdentityStore({ stateDir }, { env: {}, keychain: null });
		expect(await noKc.read()).toBeUndefined();
	});

	it("writes to the keychain when it takes the key", async () => {
		const stateDir = stateOf();
		const kc = fakeKeychain(undefined, { storeUpdates: true });
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: kc.backend });
		expect(await store.write(ID)).toBe("keychain");
		expect(existsSync(join(stateDir, IDENTITY_FILE))).toBe(false);
		expect(kc.value).toBe(Buffer.from(ID).toString("base64"));
	});

	it("falls back to a 0600 file in a 0700 folder when there is no keychain or it refuses", async () => {
		for (const keychain of [null, fakeKeychain(undefined, { storeFails: true }).backend]) {
			const stateDir = stateOf();
			const store = createIdentityStore({ stateDir }, { env: {}, keychain });
			expect(await store.write(ID)).toBe("file");
			expect(statSync(join(stateDir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
			expect(statSync(stateDir).mode & 0o777).toBe(0o700);
			expect(await store.read()).toEqual({ identity: ID, source: "file" });
		}
	});

	it("never overwrites an existing identity file and never stores a classical key", async () => {
		const stateDir = stateOf();
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: null });
		await store.write(ID);
		await expect(store.write(OTHER)).rejects.toThrow();
		expect(await store.read()).toEqual({ identity: ID, source: "file" });
		await expect(store.write("AGE-SECRET-KEY-1" + "Q".repeat(40))).rejects.toThrow("post-quantum");
	});
});

describe("identity store with DG_KEY_SOURCE=file", () => {
	const fileEnv = { DG_KEY_SOURCE: "file" };

	it("builds no keychain backend and writes the 0600 file when there is no mark", async () => {
		const stateDir = stateOf();
		const kc = fakeKeychain(Buffer.from(OTHER).toString("base64"), { storeUpdates: true });
		const store = createIdentityStore({ stateDir }, { env: fileEnv, keychain: kc.backend });
		expect(await store.read()).toBeUndefined();
		expect(await store.write(ID)).toBe("file");
		expect(await store.read()).toEqual({ identity: ID, source: "file" });
		expect(statSync(join(stateDir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
		expect(kc.calls).toEqual([]);
	});

	it("still lets DG_AGE_IDENTITY win and never touches the keychain", async () => {
		const custom = join(makeTempDir("dg-id-"), "custom");
		writeFileSync(custom, OTHER + "\n", { mode: 0o600 });
		const kc = fakeKeychain(undefined);
		const store = createIdentityStore({ stateDir: stateOf() }, { env: { ...fileEnv, [IDENTITY_ENV]: custom }, keychain: kc.backend });
		expect(await store.read()).toEqual({ identity: OTHER, source: "env" });
		expect(kc.calls).toEqual([]);
	});

	it("still reads the keychain in a home with the mark", async () => {
		const stateDir = stateOf();
		ensureMarked(stateDir);
		const kc = fakeKeychain(Buffer.from(ID).toString("base64"));
		const store = createIdentityStore({ stateDir }, { env: fileEnv, keychain: kc.backend });
		expect(await store.read()).toEqual({ identity: ID, source: "keychain" });
		expect(kc.count("lookup")).toBe(1);
	});

	it("writes a new identity to the file and not the keychain when the mark is stale", async () => {
		const stateDir = stateOf();
		ensureMarked(stateDir);
		const kc = fakeKeychain(undefined, { storeUpdates: true });
		const store = createIdentityStore({ stateDir }, { env: fileEnv, keychain: kc.backend });
		expect(await store.read()).toBeUndefined();
		expect(await store.write(ID)).toBe("file");
		expect(kc.count("store")).toBe(0);
		expect(statSync(join(stateDir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
		expect(await store.read()).toEqual({ identity: ID, source: "file" });
		expect(existsSync(join(stateDir, KEYCHAIN_MARK))).toBe(false);
		const later = createIdentityStore({ stateDir }, { env: {}, keychain: fakeKeychain(undefined, { lookupUnreachable: true }).backend });
		expect(await later.read()).toEqual({ identity: ID, source: "file" });
	});

	it("keeps the file identity after the key source changes back, even when the keychain holds an old identity", async () => {
		const stateDir = stateOf();
		const old = fakeKeychain(Buffer.from(OTHER).toString("base64"));
		expect(await createIdentityStore({ stateDir }, { env: fileEnv, keychain: old.backend }).write(ID)).toBe("file");
		const later = createIdentityStore({ stateDir }, { env: {}, keychain: old.backend });
		expect(await later.read()).toEqual({ identity: ID, source: "file" });
		expect(old.calls).toEqual([]);
	});

	it("still reads an existing identity.dpapi on Windows, and writes a new identity to the file", async () => {
		const stateDir = stateOf();
		mkdirSync(stateDir, { recursive: true });
		writeFileSync(join(stateDir, IDENTITY_DPAPI), "blob");
		const kc = fakeKeychain(Buffer.from(ID).toString("base64"), { storeUpdates: true });
		const store = createIdentityStore({ stateDir }, { env: fileEnv, platform: "win32", keychain: kc.backend });
		expect(await store.read()).toEqual({ identity: ID, source: "keychain" });
		expect(kc.calls).toEqual(["lookup"]);
		const fresh = stateOf();
		const none = fakeKeychain(undefined);
		const created = createIdentityStore({ stateDir: fresh }, { env: fileEnv, platform: "win32", keychain: none.backend });
		expect(await created.write(ID)).toBe("file");
		expect(none.calls).toEqual([]);
	});

	it("reads an existing identity.dpapi before an identity file on Windows when there is no mark, and not elsewhere", async () => {
		const stateDir = stateOf();
		mkdirSync(stateDir, { recursive: true });
		writeFileSync(join(stateDir, IDENTITY_DPAPI), "blob");
		writeFileSync(join(stateDir, IDENTITY_FILE), OTHER + "\n", { mode: 0o600 });
		const kc = fakeKeychain(Buffer.from(ID).toString("base64"));

		for (const env of [{}, fileEnv]) {
			const store = createIdentityStore({ stateDir }, { env, platform: "win32", keychain: kc.backend });
			expect(await store.read()).toEqual({ identity: ID, source: "keychain" });
		}
		const elsewhere = createIdentityStore({ stateDir }, { env: {}, platform: "linux", keychain: kc.backend });
		expect(await elsewhere.read()).toEqual({ identity: OTHER, source: "file" });
	});

	it("stops when an existing identity.dpapi cannot be reached, so no second identity is made, and only on Windows", async () => {
		const stateDir = stateOf();
		mkdirSync(stateDir, { recursive: true });
		writeFileSync(join(stateDir, IDENTITY_DPAPI), "blob");
		const kc = fakeKeychain(undefined, { lookupUnreachable: true });

		for (const env of [{}, fileEnv]) {
			const store = createIdentityStore({ stateDir }, { env, platform: "win32", keychain: kc.backend });
			await expect(store.read()).rejects.toThrow("cannot be reached now");
		}
		const elsewhere = createIdentityStore({ stateDir }, { env: {}, platform: "linux", keychain: kc.backend });
		expect(await elsewhere.read()).toBeUndefined();
	});
});

function ensureMarked(stateDir: string): void {
	mkdirSync(stateDir, { recursive: true });
	writeFileSync(join(stateDir, KEYCHAIN_MARK), "x\n");
}
