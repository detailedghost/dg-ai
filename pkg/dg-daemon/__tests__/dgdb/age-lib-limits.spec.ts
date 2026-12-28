import { afterEach, describe, expect, it } from "bun:test";
import { Encrypter, Stanza, type Recipient } from "age-encryption";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { AGE_TEXT, ageOps } from "../../src/dgdb/age";

afterEach(removeTempDirs);

const plain = Uint8Array.from({ length: 32 }, (_, index) => index);

async function typageFile(recipients: (string | Recipient)[]): Promise<Uint8Array> {
	const encrypter = new Encrypter();
	for (const recipient of recipients) encrypter.addRecipient(recipient);
	return encrypter.encrypt(plain);
}

const unknown = (bytes: number): Recipient => ({ wrapFileKey: () => [new Stanza(["dg-test-unknown"], new Uint8Array(bytes))] });

const MIB = 1024 * 1024;

function headerBytes(file: Uint8Array): number {
	const bytes = Buffer.from(file);
	return bytes.indexOf("\n", bytes.indexOf("\n--- ") + 1) + 1;
}

async function bothWays(file: Uint8Array, identity: string): Promise<[string, string]> {
	const dir = makeTempDir("age-limits-");
	writeFileSync(join(dir, "sealed"), file);
	const text = (call: Promise<unknown>) => call.then(() => "opened", (error: Error) => error.message);
	return [await text(ageOps.unwrap(file, identity)), await text(ageOps.decryptFile(join(dir, "sealed"), join(dir, "opened"), identity))];
}

describe("age header limits, the same as the native reader", () => {
	it("opens a file with 512 post-quantum stanzas and refuses one with 513", async () => {
		const { identity, recipient } = await ageOps.generateIdentity();
		expect(await bothWays(await typageFile(Array(512).fill(recipient)), identity)).toEqual(["opened", "opened"]);
		expect(await bothWays(await typageFile(Array(513).fill(recipient)), identity)).toEqual([AGE_TEXT.invalid, AGE_TEXT.invalid]);
	}, 60_000);

	it("refuses a valid file whose header is over 1 MiB", async () => {
		const { identity, recipient } = await ageOps.generateIdentity();
		const file = await typageFile([...Array.from({ length: 80 }, () => unknown(10_000)), recipient]);
		expect(headerBytes(file)).toBeGreaterThan(MIB);
		expect(await bothWays(file, identity)).toEqual([AGE_TEXT.invalid, AGE_TEXT.invalid]);
	}, 60_000);

	it("opens a valid file whose header is just under 1 MiB", async () => {
		const { identity, recipient } = await ageOps.generateIdentity();
		const file = await typageFile([...Array.from({ length: 76 }, () => unknown(10_000)), recipient]);
		expect(headerBytes(file)).toBeLessThanOrEqual(MIB);
		expect(headerBytes(file)).toBeGreaterThan(MIB - 32 * 1024);
		expect(await bothWays(file, identity)).toEqual(["opened", "opened"]);
	}, 60_000);
});
