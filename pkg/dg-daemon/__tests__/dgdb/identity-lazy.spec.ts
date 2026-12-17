import { afterEach, describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { RealKeychainInTestError } from "../../src/crypto/keychain-backends";
import { createIdentityStore, IDENTITY_ENV } from "../../src/dgdb/identity";

afterEach(removeTempDirs);
const ID = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);

function identityFile(): string {
	const file = join(makeTempDir("dg-id-"), "custom");
	writeFileSync(file, ID + "\n", { mode: 0o600 });
	return file;
}

describe("identity store keychain", () => {
	it("builds no OS keychain backend while DG_AGE_IDENTITY names the identity", async () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			const store = createIdentityStore({ stateDir: "/s" }, { env: { [IDENTITY_ENV]: identityFile() }, platform });
			expect(await store.read()).toEqual({ identity: ID, source: "env" });
		}
	});

	it("makes no backend when the store is created and refuses the real keychain under test at the first read", async () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			const store = createIdentityStore({ stateDir: "/s" }, { env: {}, platform });
			await expect(store.read()).rejects.toThrow(RealKeychainInTestError);
		}
	});

	it("refuses the real keychain under test at the first write", async () => {
		const store = createIdentityStore({ stateDir: makeTempDir("dg-id-") }, { env: {}, platform: "linux" });
		await expect(store.write(ID)).rejects.toThrow(RealKeychainInTestError);
	});

	it("still reads the identity file of an injected null keychain", async () => {
		const store = createIdentityStore({ stateDir: makeTempDir("dg-id-") }, { env: {}, keychain: null });
		expect(await store.read()).toBeUndefined();
	});
});
