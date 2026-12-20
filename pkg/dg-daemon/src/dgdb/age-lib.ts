import { describeError } from "@dg/common/errors";
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AGE_TEXT, AgeError, isPqIdentity, isPqRecipient, type AgeOps } from "./age";

const NO_RECIPIENT = "no age recipient; run the install step first";
const MAX_HEADER_BYTES = 1024 * 1024;
const NO_MATCH = "no identity matched any of the file's recipients";

const hasCode = (error: unknown): boolean => typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string";

function decryptFailure(error: unknown): AgeError {
	if (error instanceof AgeError) return error;
	if (hasCode(error)) return new AgeError(`age decrypt failed: ${describeError(error)}`);
	if (error instanceof Error && error.message === NO_MATCH) return new AgeError(AGE_TEXT.noMatch);
	return new AgeError(AGE_TEXT.invalid);
}

function encryptFailure(error: unknown): AgeError {
	if (error instanceof AgeError) return error;
	if (hasCode(error)) return new AgeError(`age encrypt failed: ${describeError(error)}`);
	return new AgeError(AGE_TEXT.badRecipient);
}

function decrypterFor(identity: string): Decrypter {
	const decrypter = new Decrypter();
	try {
		if (!isPqIdentity(identity)) throw new Error("not a post-quantum identity");
		decrypter.addIdentity(identity);
	} catch {
		throw new AgeError(AGE_TEXT.badIdentity);
	}
	return decrypter;
}

function encrypterFor(recipients: readonly string[]): Encrypter {
	if (recipients.length === 0) throw new AgeError(NO_RECIPIENT);
	const encrypter = new Encrypter();
	try {
		for (const recipient of recipients) {
			if (!isPqRecipient(recipient)) throw new Error("not a post-quantum recipient");
			encrypter.addRecipient(recipient);
		}
	} catch {
		throw new AgeError(AGE_TEXT.badRecipient);
	}
	return encrypter;
}

const readSource = (path: string) => {
	const input = createReadStream(path);
	return { input, web: Readable.toWeb(input) as unknown as ReadableStream<Uint8Array> };
};

/** typage buffers a header line without a limit, so a damaged file must fail before it gets the stream. */
async function requireBoundedHeader(path: string): Promise<void> {
	const file = await open(path);
	try {
		const head = Buffer.alloc(Math.min((await file.stat()).size, MAX_HEADER_BYTES));
		const { bytesRead } = await file.read(head, 0, head.length, 0);
		const found = head.subarray(0, bytesRead);
		const mac = found.indexOf("\n--- ");
		if (mac < 0 || found.indexOf("\n", mac + 1) < 0) throw new AgeError(AGE_TEXT.invalid);
	} finally {
		await file.close();
	}
}

async function writeNew(source: ReadableStream<Uint8Array>, outPath: string): Promise<void> {
	const out = createWriteStream(outPath, { flags: "wx", mode: 0o600 });
	await once(out, "open");
	try {
		await pipeline(Readable.fromWeb(source as never), out);
	} catch (error) {
		await rm(outPath, { force: true });
		throw error;
	}
}

export async function generateIdentity(): Promise<{ identity: string; recipient: string }> {
	const identity = await generateHybridIdentity();
	const recipient = await identityToRecipient(identity);
	if (!isPqIdentity(identity) || !isPqRecipient(recipient)) throw new AgeError(AGE_TEXT.cannotMake);
	return { identity, recipient };
}

export async function recipientOf(identity: string): Promise<string> {
	if (!isPqIdentity(identity)) throw new AgeError(AGE_TEXT.badIdentity);
	try {
		return await identityToRecipient(identity);
	} catch {
		throw new AgeError(AGE_TEXT.badIdentity);
	}
}

export async function wrap(data: Uint8Array, recipients: readonly string[]): Promise<Uint8Array> {
	const encrypter = encrypterFor(recipients);
	try {
		return await encrypter.encrypt(data);
	} catch (error) {
		throw encryptFailure(error);
	}
}

export async function unwrap(data: Uint8Array, identity: string): Promise<Uint8Array> {
	const decrypter = decrypterFor(identity);
	try {
		return await decrypter.decrypt(data);
	} catch (error) {
		throw decryptFailure(error);
	}
}

export const encryptFile: AgeOps["encryptFile"] = async (inPath, outPath, recipients) => {
	const encrypter = encrypterFor(recipients);
	const { input, web } = readSource(inPath);
	try {
		await writeNew(await encrypter.encrypt(web), outPath);
	} catch (error) {
		throw encryptFailure(error);
	} finally {
		input.destroy();
	}
};

export const decryptFile: AgeOps["decryptFile"] = async (inPath, outPath, identity) => {
	const decrypter = decrypterFor(identity);
	try {
		await requireBoundedHeader(inPath);
	} catch (error) {
		throw decryptFailure(error);
	}
	const { input, web } = readSource(inPath);
	try {
		await writeNew(await decrypter.decrypt(web), outPath);
	} catch (error) {
		throw decryptFailure(error);
	} finally {
		input.destroy();
	}
};
