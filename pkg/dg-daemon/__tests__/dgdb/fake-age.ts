import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { AgeRunner } from "../../src/dgdb/age";

const ALPHABET = "02345678acdefghjklmnpqrstuvwxyz";
const pick = (n: number): string => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
const MAGIC = "age-encryption.org/v1\n";
const text = (value?: Uint8Array | string): string => (value === undefined ? "" : typeof value === "string" ? value : new TextDecoder().decode(value));

/** An in-memory stand-in for age 1.4: same flags, same files, a made-up container that only the matching identity opens. */
export function fakeAge(version = "v1.4.0"): AgeRunner & { calls: string[][] } {
	const owner = new Map<string, string>();
	const calls: string[][] = [];
	const run: AgeRunner = async (bin, args, stdin) => {
		calls.push([bin, ...args]);
		const ok = (out: string | Uint8Array = ""): { code: number; stdout: Uint8Array; stderr: string } => ({
			code: 0,
			stdout: typeof out === "string" ? new TextEncoder().encode(out) : out,
			stderr: "",
		});
		const fail = (message: string) => ({ code: 1, stdout: new Uint8Array(), stderr: message + "\n" });
		if (bin === "age-keygen" && args[0] === "-pq") {
			const identity = "AGE-SECRET-KEY-PQ-1" + pick(40).toUpperCase();
			const recipient = "age1pq1" + pick(60);
			owner.set(identity, recipient);
			return ok("# created: now\n# public key: " + recipient + "\n" + identity + "\n");
		}
		if (bin === "age-keygen" && args[0] === "-y") {
			const recipient = owner.get(text(stdin).trim());
			return recipient ? ok(recipient + "\n") : fail("unknown identity");
		}
		if (args[0] === "--version") return ok(version + "\n");
		const value = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
		const out = value("-o");
		const file = args.filter((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-R" && args[index - 1] !== "-o" && args[index - 1] !== "-i")[0];
		const emit = (data: Uint8Array): { code: number; stdout: Uint8Array; stderr: string } => {
			if (out) {
				writeFileSync(out, data);
				return ok();
			}
			return ok(data);
		};
		if (args[0] === "-e") {
			const recipients = readFileSync(value("-R") as string, "utf8").split("\n").filter((line) => line.startsWith("age1"));
			const body = file ? readFileSync(file) : (stdin as Uint8Array);
			const container = MAGIC + JSON.stringify({ r: recipients, d: Buffer.from(body).toString("base64") }) + " ".repeat(200);
			return emit(Buffer.from(container, "latin1"));
		}
		if (args[0] === "-d") {
			const recipient = owner.get(text(stdin).trim());
			const raw = readFileSync(file as string, "latin1");
			if (!raw.startsWith(MAGIC)) return fail("not an age file");
			const parsed = JSON.parse(raw.slice(MAGIC.length).trimEnd()) as { r: string[]; d: string };
			if (!recipient || !parsed.r.includes(recipient)) return fail("no identity matched any of the recipients");
			return emit(Buffer.from(parsed.d, "base64"));
		}
		return fail("unsupported fake age call");
	};
	return Object.assign(run, { calls });
}
