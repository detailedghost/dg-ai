import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { AGE_TEXT, AgeError, type AgeOps } from "../../src/dgdb/age";

const ALPHABET = "02345678acdefghjklmnpqrstuvwxyz";
const pick = (n: number): string => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
const MAGIC = "age-encryption.org/v1\n";

export type FakeAge = AgeOps & { calls: string[][] };

/** An in-memory AgeOps: a made-up container that only the matching identity opens. `calls` never holds an identity. */
export function fakeAge(): FakeAge {
	const owner = new Map<string, string>();
	const calls: string[][] = [];
	const seal = (data: Uint8Array, recipients: readonly string[]): Uint8Array => {
		if (recipients.length === 0) throw new AgeError("no age recipient; run the install step first");
		const container = MAGIC + JSON.stringify({ r: recipients, d: Buffer.from(data).toString("base64") }) + " ".repeat(200);
		return Buffer.from(container, "latin1");
	};
	const open = (data: Uint8Array, identity: string): Uint8Array => {
		const recipient = owner.get(identity);
		const raw = Buffer.from(data).toString("latin1");
		if (!raw.startsWith(MAGIC)) throw new AgeError(AGE_TEXT.invalid);
		const parsed = JSON.parse(raw.slice(MAGIC.length).trimEnd()) as { r: string[]; d: string };
		if (!recipient || !parsed.r.includes(recipient)) throw new AgeError(AGE_TEXT.noMatch);
		return Buffer.from(parsed.d, "base64");
	};
	const ops: AgeOps = {
		generateIdentity: async () => {
			calls.push(["generateIdentity"]);
			const identity = "AGE-SECRET-KEY-PQ-1" + pick(40).toUpperCase();
			const recipient = "age1pq1" + pick(60);
			owner.set(identity, recipient);
			return { identity, recipient };
		},
		recipientOf: async (identity) => {
			calls.push(["recipientOf"]);
			const recipient = owner.get(identity);
			if (!recipient) throw new AgeError(AGE_TEXT.badIdentity);
			return recipient;
		},
		wrap: async (data, recipients) => {
			calls.push(["wrap", ...recipients]);
			return seal(data, recipients);
		},
		unwrap: async (data, identity) => {
			calls.push(["unwrap"]);
			return open(data, identity);
		},
		encryptFile: async (inPath, outPath, recipients) => {
			calls.push(["encryptFile", inPath, outPath, ...recipients]);
			writeFileSync(outPath, seal(readFileSync(inPath), recipients), { flag: "wx", mode: 0o600 });
		},
		decryptFile: async (inPath, outPath, identity) => {
			calls.push(["decryptFile", inPath, outPath]);
			writeFileSync(outPath, open(readFileSync(inPath), identity), { flag: "wx", mode: 0o600 });
		},
	};
	return Object.assign(ops, { calls });
}
