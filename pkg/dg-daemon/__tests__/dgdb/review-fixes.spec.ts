import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { generateIdentity } from "../../src/dgdb/age";
import { backupDir, backupSources, createBackups, listBackups } from "../../src/dgdb/backup";
import { openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, recipientsPath } from "../../src/dgdb/dek";
import { createIdentityStore, IDENTITY_FILE, KEYCHAIN_MARK } from "../../src/dgdb/identity";
import { fakeKeychain } from "../utils/fake-keychain";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

function host() {
	const root = makeTempDir("dg-fix-");
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	};
	return { root, paths };
}

describe("review fixes", () => {
	it("refuses a second backup of the same store in the same second and keeps the first", async () => {
		const { paths } = host();
		const run = fakeAge();
		const store = createIdentityStore(paths, { env: {}, keychain: null });
		await ensureAgeKey(run, paths, store);
		openDgDb(join(paths.stateDir, "dg.db")).close();
		const now = new Date("2026-12-12T18:00:00Z");
		const [first] = await createBackups(run, paths, now);
		await expect(createBackups(run, paths, now)).rejects.toThrow("same second");
		expect(listBackups(paths).map((b) => b.file)).toEqual([first.file]);
		expect(readdirSync(backupDir(paths)).some((name) => name.endsWith(".part"))).toBe(false);
	});

	it("backs up stat.db when it exists", async () => {
		const { paths } = host();
		const run = fakeAge();
		const store = createIdentityStore(paths, { env: {}, keychain: null });
		await ensureAgeKey(run, paths, store);
		openDgDb(join(paths.stateDir, "dg.db")).close();
		mkdirSync(join(paths.stateDir, "stat"), { recursive: true });
		const stat = openDgDb(join(paths.stateDir, "stat", "stat.db"));
		stat.close();
		expect(backupSources(paths).map((s) => s.name)).toEqual(["dg", "stat"]);
		expect((await createBackups(run, paths)).map((b) => b.name).sort()).toEqual(["dg", "stat"]);
	});

	it("refuses a recipients file that does not list the stored identity's recipient", async () => {
		const { paths } = host();
		const run = fakeAge();
		const store = createIdentityStore(paths, { env: {}, keychain: null });
		await ensureAgeKey(run, paths, store);
		const other = await generateIdentity(run);
		writeFileSync(recipientsPath(paths), other.recipient + "\n");
		await expect(ensureAgeKey(run, paths, store)).rejects.toThrow("does not match any recipient");
	});

	it("stops instead of making a new key when the keychain is unreachable and holds the identity", async () => {
		const { paths } = host();
		const run = fakeAge();
		const kc = fakeKeychain(undefined, { storeUpdates: true });
		const store = createIdentityStore(paths, { env: {}, keychain: kc.backend });
		expect((await ensureAgeKey(run, paths, store)).source).toBe("keychain");
		expect(existsSync(join(paths.stateDir, KEYCHAIN_MARK))).toBe(true);
		rmSync(recipientsPath(paths));
		const locked = fakeKeychain(kc.value, { lookupUnreachable: true, storeFails: true });
		const lockedStore = createIdentityStore(paths, { env: {}, keychain: locked.backend });
		await expect(lockedStore.read()).rejects.toThrow("cannot be reached");
		await expect(ensureAgeKey(run, paths, lockedStore)).rejects.toThrow("cannot be reached");
		expect(existsSync(join(paths.stateDir, IDENTITY_FILE))).toBe(false);
		expect(existsSync(recipientsPath(paths))).toBe(false);
	});

	it("still falls back to the file when no identity was ever stored in the keychain", async () => {
		const { paths } = host();
		const run = fakeAge();
		const locked = fakeKeychain(undefined, { lookupUnreachable: true, storeFails: true });
		const store = createIdentityStore(paths, { env: {}, keychain: locked.backend });
		expect(await ensureAgeKey(run, paths, store)).toMatchObject({ created: true, source: "file" });
		expect(await store.read()).toMatchObject({ source: "file" });
	});
});
