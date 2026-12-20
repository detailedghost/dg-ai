import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MIN_AGE = [1, 4, 0] as const;
const PQ_RECIPIENT = /^age1pq1[02-9ac-hj-np-z]{40,}$/;
const PQ_IDENTITY = /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{20,}$/;

export type AgeResult = { code: number; stdout: Uint8Array; stderr: string };
/** Runs the age or age-keygen program. Secrets go through stdin only, never argv or env. */
export type AgeRunner = (bin: "age" | "age-keygen", args: readonly string[], stdin?: Uint8Array | string) => Promise<AgeResult>;

export class AgeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AgeError";
	}
}

/** How long one age call may run before it is killed. A plugin identity that waits for a touch would otherwise hang forever. */
export const AGE_TIMEOUT_MS = 30_000;

/** The default runner: age and age-keygen from DG_AGE_DIR when set, else from PATH. DG_AGE_DIR must be an absolute folder. */
export const spawnAge: AgeRunner = async (bin, args, stdin) => {
	const dir = process.env.DG_AGE_DIR;
	if (dir) {
		if (!isAbsolute(dir)) throw new AgeError("DG_AGE_DIR must be an absolute path");
		const candidate = join(dir, bin);
		let regular = false;
		try {
			regular = statSync(candidate).isFile();
		} catch {}
		if (!regular) throw new AgeError(candidate + " is not a file; install age " + MIN_AGE.join(".") + " or later");
	}
	const cmd = dir ? join(dir, bin) : bin;
	let child: ReturnType<typeof Bun.spawn>;
	try {
		child = Bun.spawn([cmd, ...args], { stdin: stdin === undefined ? "ignore" : new Blob([stdin as BlobPart]), stdout: "pipe", stderr: "pipe" });
	} catch {
		throw new AgeError("could not run " + bin + "; install age " + MIN_AGE.join(".") + " or later");
	}
	let timedOut = false;
	// DG_AGE_TIMEOUT_MS shortens the limit for tests; anything invalid falls back to 30 seconds.
	const override = Number(process.env.DG_AGE_TIMEOUT_MS);
	const timeoutMs = Number.isFinite(override) && override > 0 ? override : AGE_TIMEOUT_MS;
	const timer = setTimeout(() => {
		timedOut = true;
		child.kill();
	}, timeoutMs);
	try {
		const [out, err, code] = await Promise.all([
			new Response(child.stdout as ReadableStream).arrayBuffer(),
			new Response(child.stderr as ReadableStream).text(),
			child.exited,
		]);
		if (timedOut) throw new AgeError(bin + " did not finish within " + timeoutMs / 1000 + " seconds and was stopped");
		return { code, stdout: new Uint8Array(out), stderr: err };
	} finally {
		clearTimeout(timer);
	}
};

function must(result: AgeResult, what: string): Uint8Array {
	if (result.code !== 0) throw new AgeError(what + " failed: " + result.stderr.trim().split("\n")[0]);
	return result.stdout;
}

export const isPqRecipient = (value: string): boolean => PQ_RECIPIENT.test(value);
export const isPqIdentity = (value: string): boolean => PQ_IDENTITY.test(value);

export function parseAgeVersion(text: string): [number, number, number] | undefined {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function atLeastMin(version: readonly number[]): boolean {
	for (let i = 0; i < 3; i++) {
		if (version[i] !== MIN_AGE[i]) return version[i] > MIN_AGE[i];
	}
	return true;
}

/** Throws unless age is 1.4.0 or later, the first release whose keys default to post-quantum. */
export async function assertAge(run: AgeRunner): Promise<void> {
	const text = new TextDecoder().decode(must(await run("age", ["--version"]), "age --version"));
	const version = parseAgeVersion(text);
	if (!version || !atLeastMin(version)) throw new AgeError("age " + MIN_AGE.join(".") + " or later is required, found " + text.trim());
}

/** age-keygen -pq: a post-quantum recipient (age1pq1...) and its identity (AGE-SECRET-KEY-PQ-1...). */
export async function generateIdentity(run: AgeRunner): Promise<{ recipient: string; identity: string }> {
	const text = new TextDecoder().decode(must(await run("age-keygen", ["-pq"]), "age-keygen -pq"));
	const identity = text.split("\n").find((line) => line.startsWith("AGE-SECRET-KEY-"))?.trim() ?? "";
	if (!isPqIdentity(identity)) throw new AgeError("age-keygen -pq did not return a post-quantum identity");
	return { identity, recipient: await recipientOf(run, identity) };
}

export async function recipientOf(run: AgeRunner, identity: string): Promise<string> {
	const recipient = new TextDecoder().decode(must(await run("age-keygen", ["-y"], identity + "\n"), "age-keygen -y")).trim();
	if (!isPqRecipient(recipient)) throw new AgeError("the identity is not a post-quantum key");
	return recipient;
}

/** Parses an age -R recipients file; refuses any recipient that is not age1pq1. */
export function parseRecipients(text: string): string[] {
	const found: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		if (!isPqRecipient(line)) throw new AgeError("recipients file: only age1pq1 post-quantum recipients are allowed");
		if (!found.includes(line)) found.push(line);
	}
	return found;
}

export async function encryptBytes(run: AgeRunner, data: Uint8Array, recipientsFile: string): Promise<Uint8Array> {
	return must(await run("age", ["-e", "-R", recipientsFile], data), "age encrypt");
}

export async function encryptFile(run: AgeRunner, inPath: string, outPath: string, recipientsFile: string): Promise<void> {
	must(await run("age", ["-e", "-R", recipientsFile, "-o", outPath, inPath]), "age encrypt");
}

/** The identity goes in on stdin; the ciphertext is a file argument, so the secret never touches a disk or argv. */
export async function decryptFile(run: AgeRunner, inPath: string, outPath: string, identity: string): Promise<void> {
	must(await run("age", ["-d", "-i", "-", "-o", outPath, inPath], identity + "\n"), "age decrypt");
}

export async function decryptBytes(run: AgeRunner, data: Uint8Array, identity: string): Promise<Uint8Array> {
	const dir = mkdtempSync(join(tmpdir(), "dg-age-" + randomBytes(4).toString("hex") + "-"), { encoding: "utf8" });
	try {
		const file = join(dir, "in.age");
		writeFileSync(file, data, { mode: 0o600 });
		return must(await run("age", ["-d", "-i", "-", file], identity + "\n"), "age decrypt");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export type AgeOps = {
	generateIdentity(): Promise<{ identity: string; recipient: string }>;
	recipientOf(identity: string): Promise<string>;
	wrap(data: Uint8Array, recipients: readonly string[]): Promise<Uint8Array>;
	unwrap(data: Uint8Array, identity: string): Promise<Uint8Array>;
	encryptFile(inPath: string, outPath: string, recipients: readonly string[]): Promise<void>;
	decryptFile(inPath: string, outPath: string, identity: string): Promise<void>;
};

export const AGE_TEXT = {
	invalid: "age decrypt failed: the age data is not valid",
	noMatch: "age decrypt failed: the age identity does not match any recipient",
	badIdentity: "age decrypt failed: the age identity is not valid",
	badRecipient: "age encrypt failed: a recipient is not valid",
	cannotMake: "could not make a post-quantum age identity",
} as const;

export const ageOps: AgeOps = {
	generateIdentity: async () => (await import("./age-lib")).generateIdentity(),
	recipientOf: async (identity) => (await import("./age-lib")).recipientOf(identity),
	wrap: async (data, recipients) => (await import("./age-lib")).wrap(data, recipients),
	unwrap: async (data, identity) => (await import("./age-lib")).unwrap(data, identity),
	encryptFile: async (inPath, outPath, recipients) => (await import("./age-lib")).encryptFile(inPath, outPath, recipients),
	decryptFile: async (inPath, outPath, identity) => (await import("./age-lib")).decryptFile(inPath, outPath, identity),
};
