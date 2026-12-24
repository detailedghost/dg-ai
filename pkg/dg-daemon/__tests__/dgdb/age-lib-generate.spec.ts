import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { AGE_TEXT } from "../../src/dgdb/age";

const AGE_LIB = join(import.meta.dir, "..", "..", "src", "dgdb", "age-lib.ts");

const CHILD = `
const { mock } = await import("bun:test");
const real = await import("age-encryption");
const original = { identity: real.generateHybridIdentity, recipient: real.identityToRecipient };
const failing = process.env.FAILING;
mock.module("age-encryption", () => ({
	...real,
	generateHybridIdentity: async () => {
		if (failing === "identity") throw new Error("crypto.getRandomValues is not available");
		return original.identity();
	},
	identityToRecipient: async (identity) => {
		if (failing === "recipient") throw new Error("internal ml-kem failure");
		return original.recipient(identity);
	},
}));
const { generateIdentity } = await import(process.env.AGE_LIB);
const outcome = await generateIdentity().then(
	(made) => ({ made: made.recipient.startsWith("age1pq1") }),
	(error) => ({ name: error.constructor.name, message: error.message }),
);
console.log(JSON.stringify(outcome));
`;

async function run(failing: string): Promise<Record<string, unknown>> {
	const child = Bun.spawn([process.execPath, "-e", CHILD], { env: { ...process.env, AGE_LIB, FAILING: failing }, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	if (code !== 0) throw new Error(`child exit ${code}: ${err}`);
	return JSON.parse(out.trim().split("\n").at(-1) as string);
}

describe("generateIdentity failures", () => {
	it("makes a key through the mock when nothing fails, so the mock calls the real library", async () => {
		expect(await run("none")).toEqual({ made: true });
	});

	for (const step of ["identity", "recipient"]) {
		it(`gives the dg text when the library fails to make the ${step}`, async () => {
			expect(await run(step)).toEqual({ name: "AgeError", message: AGE_TEXT.cannotMake });
		});
	}
});
