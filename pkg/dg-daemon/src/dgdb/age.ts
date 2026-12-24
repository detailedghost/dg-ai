const PQ_RECIPIENT = /^age1pq1[02-9ac-hj-np-z]{40,}$/;
const PQ_IDENTITY = /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{20,}$/;

export class AgeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AgeError";
	}
}

export const isPqRecipient = (value: string): boolean => PQ_RECIPIENT.test(value);
export const isPqIdentity = (value: string): boolean => PQ_IDENTITY.test(value);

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
