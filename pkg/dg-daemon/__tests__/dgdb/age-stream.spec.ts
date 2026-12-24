import { afterEach, describe, expect, it } from "bun:test";
import { createWriteStream, truncateSync, writeFileSync } from "node:fs";
import { AGE_TEXT } from "../../src/dgdb/age";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";

afterEach(removeTempDirs);

const MIB = 1024 * 1024;
const AGE_MODULE = join(import.meta.dir, "..", "..", "src", "dgdb", "age.ts");

const CHILD = `
const { ageOps } = await import(process.env.AGE_MODULE);
const { createReadStream } = await import("node:fs");
const { createHash } = await import("node:crypto");
const { readFileSync } = await import("node:fs");
const peakRssBytes = () => {
	try {
		return Number(/VmHWM:\\s+(\\d+) kB/.exec(readFileSync("/proc/self/status", "utf8"))[1]) * 1024;
	} catch {
		return process.resourceUsage().maxRSS * 1024;
	}
};
const dir = process.env.AGE_DIR;
const sha = async (path) => {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
};
const { identity, recipient } = await ageOps.generateIdentity();
let start = performance.now();
await ageOps.encryptFile(dir + "/plain", dir + "/sealed", [recipient]);
const encryptSeconds = (performance.now() - start) / 1000;
start = performance.now();
await ageOps.decryptFile(dir + "/sealed", dir + "/opened", identity);
const decryptSeconds = (performance.now() - start) / 1000;
console.log(JSON.stringify({
	encryptSeconds,
	decryptSeconds,
	same: (await sha(dir + "/plain")) === (await sha(dir + "/opened")),
	peakRssBytes: peakRssBytes(),
}));
`;

const DAMAGED_CHILD = `
const { ageOps } = await import(process.env.AGE_MODULE);
const { existsSync } = await import("node:fs");
const dir = process.env.AGE_DIR;
const { identity } = await ageOps.generateIdentity();
const before = process.resourceUsage().maxRSS;
const message = await ageOps.decryptFile(dir + "/damaged", dir + "/opened", identity).then(() => "opened", (error) => error.message);
console.log(JSON.stringify({ message, grownBytes: (process.resourceUsage().maxRSS - before) * 1024, left: existsSync(dir + "/opened") }));
`;

async function writePlain(path: string, mib: number): Promise<void> {
	const chunk = Buffer.alloc(MIB, "age-stream-test-data");
	const out = createWriteStream(path, { mode: 0o600 });
	for (let index = 0; index < mib; index++) {
		if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
	}
	await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())));
}

type Run = { mibPerSecondEncrypt: number; mibPerSecondDecrypt: number; peakRssBytes: number; same: boolean };

async function measure(mib: number, jit: "on" | "off"): Promise<Run> {
	const dir = makeTempDir("age-stream-");
	await writePlain(join(dir, "plain"), mib);
	const env: Record<string, string | undefined> = { ...process.env, AGE_MODULE, AGE_DIR: dir };
	if (jit === "off") env.BUN_JSC_useJIT = "0";
	const child = Bun.spawn([process.execPath, "-e", CHILD], { env, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	if (code !== 0) throw new Error(`child exit ${code}: ${err}`);
	const result = JSON.parse(out.trim().split("\n").at(-1) as string);
	return { mibPerSecondEncrypt: mib / result.encryptSeconds, mibPerSecondDecrypt: mib / result.decryptSeconds, peakRssBytes: result.peakRssBytes, same: result.same };
}

describe("file streaming", () => {
	it("runs a 4 MiB file with the JIT off above 0.5 MiB per second and records the speeds", async () => {
		const off = await measure(4, "off");
		const on = await measure(4, "on");
		console.log(
			`age-stream 4 MiB: JIT off encrypt ${off.mibPerSecondEncrypt.toFixed(2)} decrypt ${off.mibPerSecondDecrypt.toFixed(2)} MiB/s, ` +
				`JIT on encrypt ${on.mibPerSecondEncrypt.toFixed(2)} decrypt ${on.mibPerSecondDecrypt.toFixed(2)} MiB/s`,
		);
		expect(off.same).toBe(true);
		expect(on.same).toBe(true);
		expect(Math.min(off.mibPerSecondEncrypt, off.mibPerSecondDecrypt)).toBeGreaterThan(0.5);
	}, 120_000);

	for (const [name, head] of [
		["no line break", ""],
		["an endless MAC line", "age-encryption.org/v1\n--- "],
	] as const) {
		it(`refuses a 256 MiB file with ${name} and does not read it into memory`, async () => {
			const dir = makeTempDir("age-damaged-");
			writeFileSync(join(dir, "damaged"), head);
			truncateSync(join(dir, "damaged"), 256 * MIB);
			const child = Bun.spawn([process.execPath, "-e", DAMAGED_CHILD], { env: { ...process.env, AGE_MODULE, AGE_DIR: dir }, stdout: "pipe", stderr: "pipe" });
			const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
			if (code !== 0) throw new Error(`child exit ${code}: ${err}`);
			const result = JSON.parse(out.trim());
			expect(result.message).toBe(AGE_TEXT.invalid);
			expect(result.left).toBe(false);
			expect(result.grownBytes).toBeLessThan(64 * MIB);
		}, 120_000);
	}

	it("opens the input file once, so the checked bytes are the bytes that it decrypts", async () => {
		const source = await Bun.file(join(import.meta.dir, "..", "..", "src", "dgdb", "age-lib.ts")).text();
		const body = source.slice(source.indexOf("export const decryptFile"));
		expect(body.match(/inPath/g)).toHaveLength(2);
	});

	it("keeps the peak RSS of a 32 MiB file with the JIT off under 16 MiB above a 4 MiB file", async () => {
		const small = await measure(4, "off");
		const large = await measure(32, "off");
		console.log(
			`age-stream peak RSS JIT off: 4 MiB ${(small.peakRssBytes / MIB).toFixed(1)} MiB, 32 MiB ${(large.peakRssBytes / MIB).toFixed(1)} MiB; ` +
				`32 MiB speed encrypt ${large.mibPerSecondEncrypt.toFixed(2)} decrypt ${large.mibPerSecondDecrypt.toFixed(2)} MiB/s`,
		);
		expect(large.same).toBe(true);
		expect(large.peakRssBytes - small.peakRssBytes).toBeLessThan(16 * MIB);
	}, 180_000);
});
