import { describe, expect, it, mock } from "bun:test";

const real = await import("age-encryption");
let failing: "identity" | "recipient" | undefined;

mock.module("age-encryption", () => ({
	...real,
	generateHybridIdentity: async () => {
		if (failing === "identity") throw new Error("crypto.getRandomValues is not available");
		return real.generateHybridIdentity();
	},
	identityToRecipient: async (identity: string) => {
		if (failing === "recipient") throw new Error("internal ml-kem failure");
		return real.identityToRecipient(identity);
	},
}));

const { AGE_TEXT, AgeError } = await import("../../src/dgdb/age");
const { generateIdentity } = await import("../../src/dgdb/age-lib");

describe("generateIdentity failures", () => {
	for (const step of ["identity", "recipient"] as const) {
		it(`gives the dg text when the library fails to make the ${step}`, async () => {
			failing = step;
			try {
				const error = await generateIdentity().then(() => undefined, (caught: unknown) => caught);
				expect(error).toBeInstanceOf(AgeError);
				expect((error as Error).message).toBe(AGE_TEXT.cannotMake);
			} finally {
				failing = undefined;
			}
		});
	}
});
