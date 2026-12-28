export const REMOTE_APPROVAL_HOST = "passkey.thundermane.io";
export const REMOTE_APPROVAL_ORIGIN = "https://" + REMOTE_APPROVAL_HOST;

export const REMOTE_REQUEST_PREFIX = "dg-remote-approval:v1\n";
export const REMOTE_ANSWER_PREFIX = "dg-remote-answer:v1\n";
export const REMOTE_ENROLL_PREFIX = "dg-remote-enroll:v1\n";

export const REMOTE_REQUEST_TTL_MS = 600000;
export const REMOTE_GRANT_SECONDS = 900;
export const REMOTE_REASON_MAX_CHARS = 200;
export const REMOTE_AGENT_MAX_CHARS = 64;
export const REMOTE_TOKEN_MAX_CHARS = 2048;
export const REMOTE_LINK_MAX_CHARS = 4096;

export const REMOTE_READ_VERBS = [
	"open",
	"new",
	"current",
	"snapshot",
	"screenshot",
	"selection",
	"console",
	"count",
	"network",
	"storage",
] as const;

export type RemoteRequest = {
	rid: string;
	site: string;
	named: string;
	access: "read";
	verbs: string[];
	grantSeconds: 900;
	session: string;
	agent: string;
	reason: string;
	issuedAt: number;
	expiresAt: number;
};

export type RemoteEnroll = { rid: string; issuedAt: number; expiresAt: number };

export type AnswerFields = {
	authenticatorData: Uint8Array;
	clientDataJSON: Uint8Array;
	signature: Uint8Array;
};

export type RemoteAnswerToken = AnswerFields & { rid: string };
export type RemotePinToken = RemoteAnswerToken & { spki: Uint8Array };
export type RemoteAnswerResult = { ok: true } | { ok: false };
export type RemoteLink = { kind: "request" | "enroll"; bytes: Uint8Array };

const ANSWER_TOKEN_PREFIX = "dga1.";
const DEVICE_CARD_PREFIX = "dgdev1.";
const PIN_TOKEN_PREFIX = "dgp1.";
const REQUEST_ITEM_COUNT = 11;
const MAX_VERBS = 32;
const SITE_MAX_CHARS = 270;
const NAMED_MAX_CHARS = 300;
const MAX_REQUEST_BYTES = 16384;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const P256_SPKI_HEADER = Uint8Array.from([
	0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
	0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
	0x04,
]);
const P256_SPKI_BYTES = 91;
const AUTH_DATA_MIN_BYTES = 37;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

const RID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const BASE32_PATTERN = /^[A-Za-z2-7]*$/;
const SITE_PATTERN = /^https?:\/\/[a-z0-9._[\]:-]+$/;
const ASCII_PATTERN = /^[\x20-\x7e]*$/;
const SESSION_PATTERN = /^[\x20-\x7e]{8}$/;
const LINK_PATTERN = /^#?([ve])1\.(.+)$/i;

const READ_VERBS: ReadonlySet<unknown> = new Set(REMOTE_READ_VERBS);

const encoder = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function utf8(text: string): Uint8Array {
	return encoder.encode(text);
}

function utf8Text(bytes: Uint8Array): string | undefined {
	try {
		return strictDecoder.decode(bytes);
	} catch {
		return undefined;
	}
}

function copy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	return new Uint8Array(bytes);
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));
}

export function base64urlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (let start = 0; start < bytes.length; start += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64urlDecode(text: string): Uint8Array | undefined {
	if (
		typeof text !== "string" ||
		!BASE64URL_PATTERN.test(text) ||
		text.length % 4 === 1
	) {
		return undefined;
	}
	try {
		const padded = text.replace(/-/g, "+").replace(/_/g, "/");
		const binary = atob(padded + "=".repeat((4 - (text.length % 4)) % 4));
		const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
		return base64urlEncode(bytes) === text ? bytes : undefined;
	} catch {
		return undefined;
	}
}

export function base32Encode(bytes: Uint8Array): string {
	let out = "";
	let value = 0;
	let bits = 0;
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
		value &= (1 << bits) - 1;
	}
	if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
	return out;
}

export function base32Decode(text: string): Uint8Array | undefined {
	if (typeof text !== "string" || !BASE32_PATTERN.test(text)) return undefined;
	const out: number[] = [];
	let value = 0;
	let bits = 0;
	for (const char of text.toUpperCase()) {
		value = (value << 5) | BASE32_ALPHABET.indexOf(char);
		bits += 5;
		if (bits >= 8) {
			out.push((value >>> (bits - 8)) & 255);
			bits -= 8;
		}
		value &= (1 << bits) - 1;
	}
	if (bits >= 5 || value !== 0) return undefined;
	return Uint8Array.from(out);
}

function validRid(value: unknown): value is string {
	return (
		typeof value === "string" &&
		RID_PATTERN.test(value) &&
		base64urlDecode(value)?.length === 16
	);
}

function validSafeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value);
}

function isCanonicalOrigin(site: string): boolean {
	try {
		return new URL(site).origin === site;
	} catch {
		return false;
	}
}

function parseRequestItems(items: unknown): RemoteRequest | undefined {
	if (!Array.isArray(items) || items.length !== REQUEST_ITEM_COUNT) {
		return undefined;
	}
	const [
		rid,
		site,
		named,
		access,
		verbs,
		grantSeconds,
		session,
		agent,
		reason,
		issuedAt,
		expiresAt,
	]: unknown[] = items;
	if (
		!validRid(rid) ||
		typeof site !== "string" ||
		site.length > SITE_MAX_CHARS ||
		!SITE_PATTERN.test(site) ||
		!isCanonicalOrigin(site) ||
		typeof named !== "string" ||
		named.length > NAMED_MAX_CHARS ||
		!ASCII_PATTERN.test(named) ||
		access !== "read" ||
		!Array.isArray(verbs) ||
		verbs.length > MAX_VERBS ||
		!verbs.every((verb) => READ_VERBS.has(verb)) ||
		new Set(verbs).size !== verbs.length ||
		grantSeconds !== REMOTE_GRANT_SECONDS ||
		typeof session !== "string" ||
		!SESSION_PATTERN.test(session) ||
		typeof agent !== "string" ||
		agent.length > REMOTE_AGENT_MAX_CHARS ||
		typeof reason !== "string" ||
		reason.length > REMOTE_REASON_MAX_CHARS ||
		!validSafeInteger(issuedAt) ||
		!validSafeInteger(expiresAt) ||
		expiresAt - issuedAt !== REMOTE_REQUEST_TTL_MS
	) {
		return undefined;
	}
	return {
		rid,
		site,
		named,
		access,
		verbs: [...verbs],
		grantSeconds: REMOTE_GRANT_SECONDS,
		session,
		agent,
		reason,
		issuedAt,
		expiresAt,
	};
}

function requestItems(request: RemoteRequest): unknown[] {
	return [
		request.rid,
		request.site,
		request.named,
		request.access,
		request.verbs,
		request.grantSeconds,
		request.session,
		request.agent,
		request.reason,
		request.issuedAt,
		request.expiresAt,
	];
}

function cutChars(text: string, max: number): string {
	if (text.length <= max) return text;
	const cut = text.slice(0, max);
	const last = cut.charCodeAt(cut.length - 1);
	return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

function dropLastChar(text: string): string {
	return cutChars(text, text.length - 1);
}

export function requestLink(bytes: Uint8Array): string {
	return `${REMOTE_APPROVAL_ORIGIN}/#v1.${base32Encode(bytes)}`;
}

export function enrollLink(bytes: Uint8Array): string {
	return `${REMOTE_APPROVAL_ORIGIN}/#e1.${base32Encode(bytes)}`;
}

export function encodeRequest(request: RemoteRequest): Uint8Array | undefined {
	let reason =
		typeof request.reason === "string"
			? cutChars(request.reason, REMOTE_REASON_MAX_CHARS)
			: "";
	for (;;) {
		const items = requestItems({ ...request, reason });
		if (!parseRequestItems(items)) return undefined;
		const bytes = utf8(REMOTE_REQUEST_PREFIX + JSON.stringify(items));
		if (requestLink(bytes).length <= REMOTE_LINK_MAX_CHARS) return bytes;
		if (reason === "") return undefined;
		reason = dropLastChar(reason);
	}
}

export function decodeRequest(bytes: Uint8Array): RemoteRequest | undefined {
	if (!(bytes instanceof Uint8Array) || bytes.length > MAX_REQUEST_BYTES) {
		return undefined;
	}
	const text = utf8Text(bytes);
	if (text === undefined || !text.startsWith(REMOTE_REQUEST_PREFIX)) {
		return undefined;
	}
	const body = text.slice(REMOTE_REQUEST_PREFIX.length);
	try {
		const parsed: unknown = JSON.parse(body);
		return JSON.stringify(parsed) === body ? parseRequestItems(parsed) : undefined;
	} catch {
		return undefined;
	}
}

function parseEnrollItems(items: unknown): RemoteEnroll | undefined {
	if (!Array.isArray(items) || items.length !== 3) return undefined;
	const [rid, issuedAt, expiresAt]: unknown[] = items;
	if (!validRid(rid) || !validSafeInteger(issuedAt) || !validSafeInteger(expiresAt)) {
		return undefined;
	}
	const window = expiresAt - issuedAt;
	if (window <= 0 || window > REMOTE_REQUEST_TTL_MS) return undefined;
	return { rid, issuedAt, expiresAt };
}

export function encodeEnroll(enroll: RemoteEnroll): Uint8Array | undefined {
	const items = [enroll.rid, enroll.issuedAt, enroll.expiresAt];
	if (!parseEnrollItems(items)) return undefined;
	return utf8(REMOTE_ENROLL_PREFIX + JSON.stringify(items));
}

export function decodeEnroll(bytes: Uint8Array): RemoteEnroll | undefined {
	if (!(bytes instanceof Uint8Array) || bytes.length > MAX_REQUEST_BYTES) {
		return undefined;
	}
	const text = utf8Text(bytes);
	if (text === undefined || !text.startsWith(REMOTE_ENROLL_PREFIX)) {
		return undefined;
	}
	const body = text.slice(REMOTE_ENROLL_PREFIX.length);
	try {
		const parsed: unknown = JSON.parse(body);
		return JSON.stringify(parsed) === body ? parseEnrollItems(parsed) : undefined;
	} catch {
		return undefined;
	}
}

export function decodeLink(hash: string): RemoteLink | undefined {
	if (typeof hash !== "string" || hash.length > REMOTE_LINK_MAX_CHARS) {
		return undefined;
	}
	const match = LINK_PATTERN.exec(hash);
	const bytes = match ? base32Decode(match[2] ?? "") : undefined;
	if (!match || !bytes || bytes.length === 0) return undefined;
	return { kind: match[1]?.toLowerCase() === "v" ? "request" : "enroll", bytes };
}

function packToken(prefix: string, items: string[]): string {
	return prefix + base64urlEncode(utf8(JSON.stringify(items)));
}

function unpackToken(
	prefix: string,
	text: string,
	count: number,
): string[] | undefined {
	if (typeof text !== "string") return undefined;
	const token = text.trim();
	if (token.length > REMOTE_TOKEN_MAX_CHARS || !token.startsWith(prefix)) {
		return undefined;
	}
	const bytes = base64urlDecode(token.slice(prefix.length));
	const json = bytes && utf8Text(bytes);
	if (!json) return undefined;
	try {
		const parsed: unknown = JSON.parse(json);
		if (
			!Array.isArray(parsed) ||
			parsed.length !== count ||
			!parsed.every((item) => typeof item === "string") ||
			JSON.stringify(parsed) !== json
		) {
			return undefined;
		}
		return parsed;
	} catch {
		return undefined;
	}
}

function nonEmptyBytes(text: string | undefined): Uint8Array | undefined {
	const bytes = text === undefined ? undefined : base64urlDecode(text);
	return bytes && bytes.length > 0 ? bytes : undefined;
}

function isP256Spki(bytes: Uint8Array): boolean {
	return (
		bytes.length === P256_SPKI_BYTES &&
		sameBytes(bytes.subarray(0, P256_SPKI_HEADER.length), P256_SPKI_HEADER)
	);
}

function spkiBytes(text: string | undefined): Uint8Array | undefined {
	const bytes = nonEmptyBytes(text);
	return bytes && isP256Spki(bytes) ? bytes : undefined;
}

export function encodeAnswerToken(token: RemoteAnswerToken): string {
	return packToken(ANSWER_TOKEN_PREFIX, [
		token.rid,
		base64urlEncode(token.authenticatorData),
		base64urlEncode(token.clientDataJSON),
		base64urlEncode(token.signature),
	]);
}

export function decodeAnswerToken(text: string): RemoteAnswerToken | undefined {
	const items = unpackToken(ANSWER_TOKEN_PREFIX, text, 4);
	const [rid, authenticatorData, clientDataJSON, signature] = [
		items?.[0],
		nonEmptyBytes(items?.[1]),
		nonEmptyBytes(items?.[2]),
		nonEmptyBytes(items?.[3]),
	];
	if (!validRid(rid) || !authenticatorData || !clientDataJSON || !signature) {
		return undefined;
	}
	return { rid, authenticatorData, clientDataJSON, signature };
}

export function encodeDeviceCard(spki: Uint8Array): string {
	return DEVICE_CARD_PREFIX + base64urlEncode(spki);
}

export function decodeDeviceCard(text: string): Uint8Array | undefined {
	if (typeof text !== "string") return undefined;
	const card = text.trim();
	if (card.length > REMOTE_TOKEN_MAX_CHARS || !card.startsWith(DEVICE_CARD_PREFIX)) {
		return undefined;
	}
	return spkiBytes(card.slice(DEVICE_CARD_PREFIX.length));
}

export function encodePinToken(token: RemotePinToken): string {
	return packToken(PIN_TOKEN_PREFIX, [
		token.rid,
		base64urlEncode(token.spki),
		base64urlEncode(token.authenticatorData),
		base64urlEncode(token.clientDataJSON),
		base64urlEncode(token.signature),
	]);
}

export function decodePinToken(text: string): RemotePinToken | undefined {
	const items = unpackToken(PIN_TOKEN_PREFIX, text, 5);
	const rid = items?.[0];
	const spki = spkiBytes(items?.[1]);
	const authenticatorData = nonEmptyBytes(items?.[2]);
	const clientDataJSON = nonEmptyBytes(items?.[3]);
	const signature = nonEmptyBytes(items?.[4]);
	if (!validRid(rid) || !spki || !authenticatorData || !clientDataJSON || !signature) {
		return undefined;
	}
	return { rid, spki, authenticatorData, clientDataJSON, signature };
}

export async function requestCode(bytes: Uint8Array): Promise<string> {
	const text = base32Encode((await sha256(bytes)).subarray(0, 5));
	return `${text.slice(0, 4)}-${text.slice(4)}`;
}

export async function answerChallenge(bytes: Uint8Array): Promise<Uint8Array> {
	return sha256(
		utf8(REMOTE_ANSWER_PREFIX),
		await sha256(bytes),
		utf8("\nallow"),
	);
}

export async function enrollChallenge(bytes: Uint8Array): Promise<Uint8Array> {
	return sha256(bytes);
}

export async function fingerprintOf(spki: Uint8Array): Promise<string> {
	const text = base32Encode((await sha256(spki)).subarray(0, 10));
	return text.match(/.{4}/g)?.join("-") ?? text;
}

function derInteger(
	der: Uint8Array,
	offset: number,
): { value: Uint8Array; next: number } | undefined {
	const length = der[offset + 1];
	if (der[offset] !== 0x02 || length === undefined || length < 1 || length > 33) {
		return undefined;
	}
	const start = offset + 2;
	const body = der.subarray(start, start + length);
	const first = body[0] ?? 0;
	const second = body[1] ?? 0;
	if (
		body.length !== length ||
		first & 0x80 ||
		(length > 1 && first === 0 && !(second & 0x80))
	) {
		return undefined;
	}
	const value = length > 1 && first === 0 ? body.subarray(1) : body;
	return value.length > 32 ? undefined : { value, next: start + length };
}

function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
	const length = der[1];
	if (der[0] !== 0x30 || length === undefined || length >= 0x80) return undefined;
	if (der.length !== 2 + length) return undefined;
	const r = derInteger(der, 2);
	const s = r && derInteger(der, r.next);
	if (!r || !s || s.next !== der.length) return undefined;
	const raw = new Uint8Array(64);
	raw.set(r.value, 32 - r.value.length);
	raw.set(s.value, 64 - s.value.length);
	return raw;
}

export async function verifyAssertionSignature(input: {
	spki: Uint8Array;
	authenticatorData: Uint8Array;
	clientDataJSON: Uint8Array;
	signature: Uint8Array;
}): Promise<boolean> {
	try {
		const raw = derToRaw(input.signature);
		if (!raw || !isP256Spki(input.spki)) return false;
		const key = await crypto.subtle.importKey(
			"spki",
			copy(input.spki),
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
		const signed = concat(
			input.authenticatorData,
			await sha256(input.clientDataJSON),
		);
		return await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			key,
			raw,
			signed,
		);
	} catch {
		return false;
	}
}

async function assertionIsBound(input: {
	purpose: "answer" | "enroll";
	bytes: Uint8Array;
	authenticatorData: Uint8Array;
	clientDataJSON: Uint8Array;
}): Promise<boolean> {
	const text = utf8Text(input.clientDataJSON);
	const clientData: unknown = text === undefined ? undefined : JSON.parse(text);
	if (typeof clientData !== "object" || clientData === null) return false;
	const fields = clientData as Record<string, unknown>;
	const expected = base64urlEncode(
		input.purpose === "answer"
			? await answerChallenge(input.bytes)
			: await enrollChallenge(input.bytes),
	);
	const { authenticatorData } = input;
	const flags = authenticatorData[32] ?? 0;
	return (
		fields.type === "webauthn.get" &&
		fields.challenge === expected &&
		fields.origin === REMOTE_APPROVAL_ORIGIN &&
		fields.crossOrigin !== true &&
		authenticatorData.length >= AUTH_DATA_MIN_BYTES &&
		sameBytes(
			authenticatorData.subarray(0, 32),
			await sha256(utf8(REMOTE_APPROVAL_HOST)),
		) &&
		(flags & FLAG_USER_PRESENT) !== 0 &&
		(flags & FLAG_USER_VERIFIED) !== 0
	);
}

export async function verifyRemoteAnswer(input: {
	purpose: "answer" | "enroll";
	spki: Uint8Array;
	bytes: Uint8Array;
	authenticatorData: Uint8Array;
	clientDataJSON: Uint8Array;
	signature: Uint8Array;
}): Promise<RemoteAnswerResult> {
	try {
		const bound = await assertionIsBound(input);
		const signed = bound && (await verifyAssertionSignature(input));
		return signed ? { ok: true } : { ok: false };
	} catch {
		return { ok: false };
	}
}
