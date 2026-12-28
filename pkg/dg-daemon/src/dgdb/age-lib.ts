import { describeError } from "@dg/common/errors";
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AGE_TEXT, AgeError, isPqIdentity, isPqRecipient, type AgeOps } from "./age";

const NO_RECIPIENT = "no age recipient; run the install step first";
const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_RECIPIENTS = 512;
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
	if (recipients.length > MAX_RECIPIENTS) throw new AgeError(`age encrypt failed: more than ${MAX_RECIPIENTS} recipients`);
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

const toWeb = (input: Readable): ReadableStream<Uint8Array> => Readable.toWeb(input) as unknown as ReadableStream<Uint8Array>;

const POST_QUANTUM_STANZA = Buffer.from("\n-> mlkem768x25519 ");

/** The length of the age header up to and with the MAC line; -1 while it has not ended. */
function headerLength(head: Buffer): number {
	const mac = head.indexOf("\n--- ");
	const end = mac < 0 ? -1 : head.indexOf("\n", mac + 1);
	return end < 0 ? -1 : end + 1;
}

/** The limits of the native reader: a header of at most 1 MiB with at most 512 post-quantum stanzas. */
function checkHeader(header: Buffer): void {
	if (header.length > MAX_HEADER_BYTES) throw new AgeError(AGE_TEXT.invalid);
	let count = 0;
	for (let at = header.indexOf(POST_QUANTUM_STANZA); at >= 0; at = header.indexOf(POST_QUANTUM_STANZA, at + 1)) {
		if (++count > MAX_RECIPIENTS) throw new AgeError(AGE_TEXT.invalid);
	}
}

/** typage buffers a header line without a limit, so the stream fails when the header does not end in time. */
async function* boundedHeader(input: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
	let head: Buffer | undefined = Buffer.alloc(0);
	for await (const chunk of input) {
		if (head) {
			head = Buffer.concat([head, chunk]);
			const length = headerLength(head);
			if (length >= 0) {
				checkHeader(head.subarray(0, length));
				head = undefined;
			} else if (head.length >= MAX_HEADER_BYTES) throw new AgeError(AGE_TEXT.invalid);
		}
		yield chunk;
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
	let made: { identity: string; recipient: string };
	try {
		const identity = await generateHybridIdentity();
		made = { identity, recipient: await identityToRecipient(identity) };
	} catch {
		throw new AgeError(AGE_TEXT.cannotMake);
	}
	if (!isPqIdentity(made.identity) || !isPqRecipient(made.recipient)) throw new AgeError(AGE_TEXT.cannotMake);
	return made;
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
		const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
		const length = headerLength(bytes.subarray(0, MAX_HEADER_BYTES + 1));
		if (length < 0) throw new AgeError(AGE_TEXT.invalid);
		checkHeader(bytes.subarray(0, length));
		return await decrypter.decrypt(data);
	} catch (error) {
		throw decryptFailure(error);
	}
}

export const encryptFile: AgeOps["encryptFile"] = async (inPath, outPath, recipients) => {
	const encrypter = encrypterFor(recipients);
	const input = createReadStream(inPath);
	try {
		await writeNew(await encrypter.encrypt(toWeb(input)), outPath);
	} catch (error) {
		throw encryptFailure(error);
	} finally {
		input.destroy();
	}
};

export const decryptFile: AgeOps["decryptFile"] = async (inPath, outPath, identity) => {
	const decrypter = decrypterFor(identity);
	const input = createReadStream(inPath);
	try {
		await writeNew(await decrypter.decrypt(toWeb(Readable.from(boundedHeader(input), { highWaterMark: 1 }))), outPath);
	} catch (error) {
		throw decryptFailure(error);
	} finally {
		input.destroy();
	}
};
