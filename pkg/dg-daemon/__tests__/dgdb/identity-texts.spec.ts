import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { createIdentityStore, IDENTITY_ENV, IdentityError, readIdentityFile } from "../../src/dgdb/identity";
import fixture from "../../../common/fixtures/dgdb/identity.json";

afterEach(removeTempDirs);

const place = (text: string, file: string): string => text.split(file).join("{file}");
const rejection = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(IdentityError);
		return (error as Error).message;
	}
	throw new Error("expected the call to throw");
};
const asyncRejection = async (run: () => Promise<unknown>): Promise<string> => {
	try {
		await run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected the call to reject");
};

describe("identity.json after the age program is gone", () => {
	it("holds only the data key texts, and none of the six runner keys", () => {
		expect(Object.keys(fixture.age).sort()).toEqual(["noIdentity", "noWrappedKey", "wrongLength"]);
	});
});

describe("identity read texts shared with C#", () => {
	it("names a missing DG_AGE_IDENTITY file instead of showing raw ENOENT text", async () => {
		const stateDir = makeTempDir("dg-idtext-");
		const missing = join(stateDir, "gone.agekey");
		const store = createIdentityStore({ stateDir }, { env: { [IDENTITY_ENV]: missing }, keychain: null });
		expect(place(await asyncRejection(() => store.read()), missing)).toBe(fixture.identity.envMissing);
	});

	it("refuses a folder as an identity file", () => {
		const folder = makeTempDir("dg-idtext-");
		expect(place(rejection(() => readIdentityFile(folder, "linux")), folder)).toBe(fixture.identity.notRegular);
	});

	it("refuses a FIFO without blocking", () => {
		const root = makeTempDir("dg-idtext-");
		const fifo = join(root, "pipe");
		const made = Bun.spawnSync(["mkfifo", fifo]);
		expect(made.exitCode).toBe(0);
		expect(place(rejection(() => readIdentityFile(fifo, "linux")), fifo)).toBe(fixture.identity.notRegular);
	});

	it.skipIf(process.getuid?.() === 0)("says an unreadable file cannot be read", () => {
		const root = makeTempDir("dg-idtext-");
		const file = join(root, "identity.agekey");
		writeFileSync(file, "filler\n");
		chmodSync(file, 0o000);
		expect(place(rejection(() => readIdentityFile(file, "linux")), file)).toBe(fixture.identity.cannotRead);
	});

	it("treats a file over 64 KiB as not a post-quantum identity, like the C# reader", () => {
		const root = makeTempDir("dg-idtext-");
		mkdirSync(root, { recursive: true });
		const file = join(root, "big.agekey");
		writeFileSync(file, "x".repeat((1 << 16) + 1), { mode: 0o600 });
		chmodSync(file, 0o600);
		expect(place(rejection(() => readIdentityFile(file, "linux")), file)).toBe(fixture.identity.notPostQuantum);
	});

	it("still reports a missing state identity file as no identity", async () => {
		const stateDir = makeTempDir("dg-idtext-");
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: null });
		expect(await store.read()).toBeUndefined();
	});
});
