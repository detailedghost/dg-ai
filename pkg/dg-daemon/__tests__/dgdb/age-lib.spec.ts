import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { AGE_TEXT, AgeError, ageOps, isPqIdentity, isPqRecipient } from "../../src/dgdb/age";
import { hexToBytes, pqIdentityLine } from "./pq-line";

afterEach(removeTempDirs);

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const pattern = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, index) => (index * 31 + 7) & 0xff);
const messageOf = (call: Promise<unknown>): Promise<string> => call.then(() => "no error", (error: Error) => error.message);
const NO_RECIPIENT = "no age recipient; run the install step first";

async function pair() {
	return ageOps.generateIdentity();
}

describe("ageOps contracts", () => {
	it("makes a post-quantum identity and recipient that recipientOf reads back", async () => {
		const made = await pair();
		expect(isPqIdentity(made.identity)).toBe(true);
		expect(isPqRecipient(made.recipient)).toBe(true);
		expect(await ageOps.recipientOf(made.identity)).toBe(made.recipient);
	});

	for (const size of [0, 32, 65_536, 65_537]) {
		it(`unwraps what it wraps for ${size} bytes`, async () => {
			const { identity, recipient } = await pair();
			const data = pattern(size);
			const wrapped = await ageOps.wrap(data, [recipient]);
			expect(Buffer.from(await ageOps.unwrap(wrapped, identity)).equals(Buffer.from(data))).toBe(true);
		});
	}

	for (const size of [0, 65_536, 65_537, 3_000_000]) {
		it(`gives a file with the same SHA-256 after encryptFile and decryptFile for ${size} bytes`, async () => {
			const dir = makeTempDir("age-lib-");
			const { identity, recipient } = await pair();
			const plain = pattern(size);
			writeFileSync(join(dir, "plain"), plain);
			await ageOps.encryptFile(join(dir, "plain"), join(dir, "sealed"), [recipient]);
			await ageOps.decryptFile(join(dir, "sealed"), join(dir, "opened"), identity);
			expect(sha(readFileSync(join(dir, "opened")))).toBe(sha(plain));
		});
	}

	it.skipIf(process.platform === "win32")("makes each file with mode 0600", async () => {
		const dir = makeTempDir("age-lib-");
		const { identity, recipient } = await pair();
		writeFileSync(join(dir, "plain"), pattern(10));
		await ageOps.encryptFile(join(dir, "plain"), join(dir, "sealed"), [recipient]);
		await ageOps.decryptFile(join(dir, "sealed"), join(dir, "opened"), identity);
		for (const name of ["sealed", "opened"]) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
	});
});

describe("ageOps recipient checks", () => {
	it("refuses an empty recipient list with the install-step text", async () => {
		const dir = makeTempDir("age-lib-");
		writeFileSync(join(dir, "plain"), pattern(4));
		expect(await messageOf(ageOps.wrap(pattern(4), []))).toBe(NO_RECIPIENT);
		expect(await messageOf(ageOps.encryptFile(join(dir, "plain"), join(dir, "sealed"), []))).toBe(NO_RECIPIENT);
		expect(existsSync(join(dir, "sealed"))).toBe(false);
	});

	it("refuses a recipient that is not a valid post-quantum recipient", async () => {
		const dir = makeTempDir("age-lib-");
		writeFileSync(join(dir, "plain"), pattern(4));
		const { recipient } = await pair();
		const changed = recipient.slice(0, -1) + (recipient.endsWith("q") ? "p" : "q");
		for (const bad of ["age1" + "q".repeat(58), "age1pq1short", changed, "not a recipient", ""]) {
			expect(await messageOf(ageOps.wrap(pattern(4), [bad]))).toBe(AGE_TEXT.badRecipient);
			expect(await messageOf(ageOps.encryptFile(join(dir, "plain"), join(dir, "sealed"), [bad]))).toBe(AGE_TEXT.badRecipient);
		}
		expect(await messageOf(ageOps.wrap(pattern(4), [recipient, changed]))).toBe(AGE_TEXT.badRecipient);
		expect(existsSync(join(dir, "sealed"))).toBe(false);
	});

	it("restores a file with 512 recipients and refuses to write one with 513", async () => {
		const dir = makeTempDir("age-lib-");
		writeFileSync(join(dir, "plain"), pattern(8));
		const first = await pair();
		const last = await pair();
		const most = [...Array.from({ length: 511 }, () => first.recipient), last.recipient];
		await ageOps.encryptFile(join(dir, "plain"), join(dir, "sealed"), most);
		await ageOps.decryptFile(join(dir, "sealed"), join(dir, "opened"), first.identity);
		expect(sha(readFileSync(join(dir, "opened")))).toBe(sha(pattern(8)));

		const tooMany = "age encrypt failed: more than 512 recipients";
		expect(await messageOf(ageOps.encryptFile(join(dir, "plain"), join(dir, "refused"), [...most, last.recipient]))).toBe(tooMany);
		expect(await messageOf(ageOps.wrap(pattern(8), [...most, last.recipient]))).toBe(tooMany);
		expect(existsSync(join(dir, "refused"))).toBe(false);
	}, 60_000);

	it("refuses a legacy x25519 identity", async () => {
		const legacy = "AGE-SECRET-KEY-1" + "Q".repeat(58);
		expect(await messageOf(ageOps.unwrap(new Uint8Array(), legacy))).toBe(AGE_TEXT.badIdentity);
		expect(await messageOf(ageOps.recipientOf(legacy))).toBe(AGE_TEXT.badIdentity);
	});
});

describe("ageOps edge cases", () => {
	it("leaves an existing outPath as it was when encryptFile fails", async () => {
		const dir = makeTempDir("age-lib-");
		const { recipient } = await pair();
		writeFileSync(join(dir, "plain"), pattern(8));
		writeFileSync(join(dir, "out"), "keep me");
		const message = await messageOf(ageOps.encryptFile(join(dir, "plain"), join(dir, "out"), [recipient]));
		expect(message).toStartWith("age encrypt failed: ");
		expect(readFileSync(join(dir, "out"), "utf8")).toBe("keep me");
	});

	it("leaves an existing outPath as it was when decryptFile fails", async () => {
		const dir = makeTempDir("age-lib-");
		const { identity, recipient } = await pair();
		writeFileSync(join(dir, "plain"), pattern(8));
		await ageOps.encryptFile(join(dir, "plain"), join(dir, "sealed"), [recipient]);
		writeFileSync(join(dir, "out"), "keep me");
		expect(await messageOf(ageOps.decryptFile(join(dir, "sealed"), join(dir, "out"), identity))).toStartWith("age decrypt failed: ");
		expect(readFileSync(join(dir, "out"), "utf8")).toBe("keep me");
	});

	it("leaves no file at outPath when the payload is cut short", async () => {
		const dir = makeTempDir("age-lib-");
		const { identity, recipient } = await pair();
		const sealed = await ageOps.wrap(pattern(200_000), [recipient]);
		writeFileSync(join(dir, "cut"), sealed.subarray(0, sealed.length - 1));
		expect(await messageOf(ageOps.decryptFile(join(dir, "cut"), join(dir, "out"), identity))).toBe(AGE_TEXT.invalid);
		expect(existsSync(join(dir, "out"))).toBe(false);
	});

	it("leaves no file at outPath when the identity does not match", async () => {
		const dir = makeTempDir("age-lib-");
		const { recipient } = await pair();
		const other = await pair();
		writeFileSync(join(dir, "sealed"), await ageOps.wrap(pattern(10), [recipient]));
		expect(await messageOf(ageOps.decryptFile(join(dir, "sealed"), join(dir, "out"), other.identity))).toBe(AGE_TEXT.noMatch);
		expect(readdirSync(dir)).toEqual(["sealed"]);
	});
});

describe("ageOps error texts", () => {
	it("gives only the texts of AGE_TEXT, never a library message", async () => {
		const dir = makeTempDir("age-lib-");
		const mine = await pair();
		const other = await pair();
		const sealed = await ageOps.wrap(pattern(100), [mine.recipient]);
		const changed = Uint8Array.from(sealed);
		changed[changed.length - 1] ^= 1;
		const seed = hexToBytes("11".repeat(32));
		const checked = pqIdentityLine(seed).slice(0, -1) + "Q";
		writeFileSync(join(dir, "sealed"), sealed);
		writeFileSync(join(dir, "changed"), changed);
		writeFileSync(join(dir, "plain"), pattern(10));

		const cases: [() => Promise<unknown>, string][] = [
			[() => ageOps.unwrap(sealed, other.identity), AGE_TEXT.noMatch],
			[() => ageOps.unwrap(changed, mine.identity), AGE_TEXT.invalid],
			[() => ageOps.unwrap(new Uint8Array(64), mine.identity), AGE_TEXT.invalid],
			[() => ageOps.unwrap(undefined as never, mine.identity), AGE_TEXT.invalid],
			[() => ageOps.unwrap(sealed, "not an identity"), AGE_TEXT.badIdentity],
			[() => ageOps.unwrap(sealed, checked), AGE_TEXT.badIdentity],
			[() => ageOps.recipientOf("not an identity"), AGE_TEXT.badIdentity],
			[() => ageOps.wrap(pattern(3), ["not a recipient"]), AGE_TEXT.badRecipient],
			[() => ageOps.decryptFile(join(dir, "sealed"), join(dir, "o1"), other.identity), AGE_TEXT.noMatch],
			[() => ageOps.decryptFile(join(dir, "changed"), join(dir, "o2"), mine.identity), AGE_TEXT.invalid],
			[() => ageOps.decryptFile(join(dir, "sealed"), join(dir, "o3"), "not an identity"), AGE_TEXT.badIdentity],
			[() => ageOps.encryptFile(join(dir, "plain"), join(dir, "o4"), ["not a recipient"]), AGE_TEXT.badRecipient],
		];
		for (const [call, text] of cases) expect(await messageOf(call())).toBe(text);
	});

	it("maps a file error to age encrypt failed or age decrypt failed with the system text", async () => {
		const dir = makeTempDir("age-lib-");
		const { identity, recipient } = await pair();
		const missing = join(dir, "missing");
		expect(await messageOf(ageOps.encryptFile(missing, join(dir, "o1"), [recipient]))).toMatch(/^age encrypt failed: ENOENT/);
		expect(await messageOf(ageOps.decryptFile(missing, join(dir, "o2"), identity))).toMatch(/^age decrypt failed: ENOENT/);
		expect(existsSync(join(dir, "o1"))).toBe(false);
		expect(existsSync(join(dir, "o2"))).toBe(false);
	});

	it("throws AgeError for every failure", async () => {
		const failure = await ageOps.unwrap(new Uint8Array(), "x").catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(AgeError);
	});
});

describe("module boundaries", () => {
	it("lets exactly one source file import age-encryption and none import age-lib statically", () => {
		const files = [...new Bun.Glob("pkg/*/src/**/*.{ts,tsx}").scanSync({ cwd: ROOT })];
		expect(files.length).toBeGreaterThan(100);
		const importers: string[] = [];
		const statics: string[] = [];
		for (const file of files) {
			const text = readFileSync(join(ROOT, file), "utf8");
			if (/from\s+["']age-encryption["']/.test(text)) importers.push(file);
			if (/^\s*(import|export)\b[^;]*?from\s+["'][^"']*age-lib["']/m.test(text) || /^\s*import\s+["'][^"']*age-lib["']/m.test(text)) statics.push(file);
		}
		expect(importers).toEqual(["pkg/dg-daemon/src/dgdb/age-lib.ts"]);
		expect(statics).toEqual([]);
	});
});
