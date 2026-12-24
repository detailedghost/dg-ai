import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { ageOps } from "../../src/dgdb/age";
import { findRealAge, text } from "./real-age-bin";

afterEach(removeTempDirs);

const SIZES = [0, 32, 65_536, 65_537];
const pattern = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, index) => (index * 17 + 3) & 0xff);
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));
const real = findRealAge();
const suite = real ? describe : describe.skip;

suite("typage against the real age 1.4.0", () => {
	const age = real as NonNullable<typeof real>;

	const realKey = () => {
		const out = text(age.run("age-keygen", ["-pq"]));
		const identity = out.split("\n").find((line) => line.startsWith("AGE-SECRET-KEY-PQ-1")) as string;
		return { identity, recipient: text(age.run("age-keygen", ["-y"], identity + "\n")).trim() };
	};
	const recipientsFile = (dir: string, recipients: string[]): string => {
		const file = join(dir, "recipients.txt");
		writeFileSync(file, recipients.join("\n") + "\n");
		return file;
	};

	it("gives the same recipient for a typage identity as age-keygen -y", async () => {
		const { identity, recipient } = await ageOps.generateIdentity();
		expect(text(age.run("age-keygen", ["-y"], identity + "\n")).trim()).toBe(recipient);
		expect(await ageOps.recipientOf(identity)).toBe(recipient);
	});

	it("gives typage the same recipient for an age identity as age-keygen -y", async () => {
		const made = realKey();
		expect(await ageOps.recipientOf(made.identity)).toBe(made.recipient);
	});

	for (const size of SIZES) {
		it(`opens a file that real age wrote for ${size} bytes, by bytes and by file`, async () => {
			const dir = makeTempDir("age-interop-");
			const { identity, recipient } = realKey();
			const plain = pattern(size);
			writeFileSync(join(dir, "plain"), plain);
			age.run("age", ["-e", "-R", recipientsFile(dir, [recipient]), "-o", join(dir, "sealed"), join(dir, "plain")]);
			expect(same(await ageOps.unwrap(new Uint8Array(readFileSync(join(dir, "sealed"))), identity), plain)).toBe(true);
			await ageOps.decryptFile(join(dir, "sealed"), join(dir, "opened"), identity);
			expect(same(readFileSync(join(dir, "opened")), plain)).toBe(true);
		});

		it(`makes a file that real age opens for ${size} bytes, by bytes and by file`, async () => {
			const dir = makeTempDir("age-interop-");
			const { identity, recipient } = await ageOps.generateIdentity();
			const plain = pattern(size);
			writeFileSync(join(dir, "byBytes"), await ageOps.wrap(plain, [recipient]));
			writeFileSync(join(dir, "plain"), plain);
			await ageOps.encryptFile(join(dir, "plain"), join(dir, "byFile"), [recipient]);
			for (const name of ["byBytes", "byFile"]) {
				expect(same(age.run("age", ["-d", "-i", "-", join(dir, name)], identity + "\n"), plain)).toBe(true);
			}
		});
	}

	it("opens a file with two recipients by each identity, in both directions", async () => {
		const dir = makeTempDir("age-interop-");
		const real1 = realKey();
		const typage1 = await ageOps.generateIdentity();
		const plain = pattern(32);
		writeFileSync(join(dir, "plain"), plain);

		age.run("age", ["-e", "-R", recipientsFile(dir, [real1.recipient, typage1.recipient]), "-o", join(dir, "byAge"), join(dir, "plain")]);
		const byAge = new Uint8Array(readFileSync(join(dir, "byAge")));
		expect(same(await ageOps.unwrap(byAge, real1.identity), plain)).toBe(true);
		expect(same(await ageOps.unwrap(byAge, typage1.identity), plain)).toBe(true);

		writeFileSync(join(dir, "byTypage"), await ageOps.wrap(plain, [real1.recipient, typage1.recipient]));
		for (const identity of [real1.identity, typage1.identity]) {
			expect(same(age.run("age", ["-d", "-i", "-", join(dir, "byTypage")], identity + "\n"), plain)).toBe(true);
		}
	});

	it("refuses a wrong identity and a changed byte in both directions", async () => {
		const dir = makeTempDir("age-interop-");
		const mine = realKey();
		const other = await ageOps.generateIdentity();
		const plain = pattern(100);
		writeFileSync(join(dir, "plain"), plain);
		age.run("age", ["-e", "-R", recipientsFile(dir, [mine.recipient]), "-o", join(dir, "byAge"), join(dir, "plain")]);
		const byAge = new Uint8Array(readFileSync(join(dir, "byAge")));
		await expect(ageOps.unwrap(byAge, other.identity)).rejects.toThrow();
		const changedAge = Uint8Array.from(byAge);
		changedAge[changedAge.length - 1] ^= 1;
		await expect(ageOps.unwrap(changedAge, mine.identity)).rejects.toThrow();

		const typage = await ageOps.generateIdentity();
		const byTypage = await ageOps.wrap(plain, [typage.recipient]);
		writeFileSync(join(dir, "byTypage"), byTypage);
		expect(() => age.run("age", ["-d", "-i", "-", join(dir, "byTypage")], mine.identity + "\n")).toThrow();
		const changed = Uint8Array.from(byTypage);
		changed[changed.length - 1] ^= 1;
		writeFileSync(join(dir, "changed"), changed);
		expect(() => age.run("age", ["-d", "-i", "-", join(dir, "changed")], typage.identity + "\n")).toThrow();
	});
});
