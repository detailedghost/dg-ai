import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chacha20 } from "@noble/ciphers/chacha.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { expand } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { getEventHash, getPublicKey, nip19, nip44 } from "nostr-tools";

export const FIXTURE_DIR = join(import.meta.dir, "..", "pkg", "common", "fixtures", "phone", "nip44");

const seed = (label: string): Uint8Array => sha256(utf8ToBytes(label));
const hex = (label: string): string => bytesToHex(seed(label));
const pubOf = (sec: string): string => getPublicKey(hexToBytes(sec));

const ZERO_64 = "00".repeat(64);
const COUNT_KEY = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join("");
const SUNSCREEN =
	"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
const IETF_TEXT =
	'Any submission to the IETF intended by the Contributor for publication as all or part of an IETF Internet-Draft or RFC and any statement made within the context of an IETF activity is considered an "IETF Contribution". Such statements include oral statements in IETF sessions, as well as written and electronic communications made at any time or place, which are addressed to';
const JABBERWOCKY =
	"'Twas brillig, and the slithy toves\nDid gyre and gimble in the wabe:\nAll mimsy were the borogoves,\nAnd the mome raths outgrabe.";

const chachaCase = (name: string, key: string, nonce: string, counter: number, plaintextHex: string) => ({
	name,
	key,
	nonce,
	counter,
	plaintext: plaintextHex,
	ciphertext: bytesToHex(chacha20(hexToBytes(key), hexToBytes(nonce), hexToBytes(plaintextHex), undefined, counter)),
});

const textHex = (text: string): string => bytesToHex(utf8ToBytes(text));

function chachaVectors() {
	return {
		source: "RFC 8439 section 2.4.2 and appendix A.2 inputs; ciphertext computed by @noble/ciphers",
		cases: [
			chachaCase("rfc8439-2.4.2", COUNT_KEY, "000000000000004a00000000", 1, textHex(SUNSCREEN)),
			chachaCase("rfc8439-a.2-1", "00".repeat(32), "00".repeat(12), 0, ZERO_64),
			chachaCase("rfc8439-a.2-2", `${"00".repeat(31)}01`, `${"00".repeat(11)}02`, 1, textHex(IETF_TEXT)),
			chachaCase(
				"rfc8439-a.2-3",
				"1c9240a5eb55d38af333888604f6b5f0473917c1402b80099dca5cbc207075c0",
				`${"00".repeat(11)}02`,
				42,
				textHex(JABBERWOCKY),
			),
			chachaCase("high-counter", COUNT_KEY, "00".repeat(12), 1_000_000, "ab".repeat(200)),
		],
	};
}

const PLAINTEXTS = [
	"a",
	"abc",
	"hello nostr",
	"\u{1f4a9}",
	"こんにちは",
	"x".repeat(31),
	"x".repeat(32),
	"x".repeat(33),
	"x".repeat(255),
	"x".repeat(256),
	"x".repeat(257),
	"x".repeat(1000),
	"line1\nline2\t\"quoted\"",
	"é".repeat(100),
	"y".repeat(65535),
	"z".repeat(65536),
	"z".repeat(70000),
];

function nip44Vectors() {
	const pairs = [
		["alice", "bob"],
		["carol", "dave"],
		["erin", "erin"],
	];
	const keyed = pairs.map(([a, b], i) => {
		const sec1 = hex(`phone:sec:${a}`);
		const sec2 = hex(`phone:sec:${b}`);
		return { sec1, sec2, pub1: pubOf(sec1), pub2: pubOf(sec2), pairIndex: i };
	});
	const conversationKeys = keyed.map(({ sec1, sec2, pub1, pub2 }) => {
		const key = bytesToHex(nip44.v2.utils.getConversationKey(hexToBytes(sec1), pub2));
		const reverse = bytesToHex(nip44.v2.utils.getConversationKey(hexToBytes(sec2), pub1));
		if (key !== reverse) throw new Error("conversation key is not symmetric");
		return { sec1, pub2, conversationKey: key };
	});
	const official = {
		sec1: `${"00".repeat(31)}01`,
		pub2: pubOf(`${"00".repeat(31)}02`),
		conversationKey: "c41c775356fd92eadc63ff5a0dc1da211b268cbea22316767095b2871ea1412d",
	};
	const officialKey = bytesToHex(nip44.v2.utils.getConversationKey(hexToBytes(official.sec1), official.pub2));
	if (officialKey !== official.conversationKey) throw new Error("upstream conversation key mismatch");
	conversationKeys.unshift(official);

	const paddedLengths = [
		1, 2, 16, 31, 32, 33, 37, 40, 41, 64, 65, 100, 111, 112, 113, 129, 200, 255, 256, 257, 320, 383, 384, 400, 511,
		512, 513, 1000, 1024, 1025, 4096, 65535, 65536, 65537, 100000, 2 ** 29 + 1, 2 ** 30 - 1, 2 ** 30,
	].map((length) => ({ length, padded: nip44.v2.utils.calcPaddedLen(length) }));

	const conversationKey = hexToBytes(conversationKeys[1].conversationKey);
	const encryptDecrypt = PLAINTEXTS.map((plaintext, i) => {
		const nonce = seed(`phone:nonce:${i}`);
		return {
			conversationKey: bytesToHex(conversationKey),
			nonce: bytesToHex(nonce),
			plaintext,
			payload: nip44.v2.encrypt(plaintext, conversationKey, nonce),
		};
	});

	const valid = encryptDecrypt[2];
	const raw = Buffer.from(valid.payload, "base64");
	const flip = (index: number, mask = 0x01): string => {
		const copy = Buffer.from(raw);
		copy[index] ^= mask;
		return copy.toString("base64");
	};
	const withVersion = (version: number): string => {
		const copy = Buffer.from(raw);
		copy[0] = version;
		return copy.toString("base64");
	};
	const forgedPadding = (paddedHex: string, nonceLabel: string) => {
		const nonce = seed(nonceLabel);
		const keys = hkdfKeys(conversationKey, nonce);
		const padded = hexToBytes(paddedHex);
		const ciphertext = chacha20(keys.chachaKey, keys.chachaNonce, padded);
		return forgeWithMac(keys.hmacKey, nonce, ciphertext);
	};
	const badLen = `0040${"61".repeat(5)}${"00".repeat(27)}`;
	const zeroLen = `0000${"00".repeat(32)}`;
	const longPad = `0005${"61".repeat(5)}${"00".repeat(29)}`;
	const smallExtended = `000000000064${"61".repeat(100)}${"00".repeat(12)}`;
	const hugeExtended = `0000ffffffff${"00".repeat(30)}`;
	const aboveCapExtended = `000040000001${"00".repeat(30)}`;
	const shortData = Buffer.alloc(98);
	shortData[0] = 2;
	const insertAt = (text: string, index: number, insert: string): string =>
		`${text.slice(0, index)}${insert}${text.slice(index)}`;
	const tailNonce = seed("phone:nonce:tail");
	const onePad = nip44.v2.encrypt("x".repeat(33), conversationKey, tailNonce);
	const twoPad = nip44.v2.encrypt("x".repeat(80), conversationKey, tailNonce);
	if (!onePad.endsWith("=") || onePad.endsWith("==") || !twoPad.endsWith("==")) {
		throw new Error("tail payloads do not have the expected padding");
	}
	const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	const dirtyTail = (payload: string): string => {
		const at = payload.length - (payload.endsWith("==") ? 3 : 2);
		return `${payload.slice(0, at)}${BASE64_ALPHABET[BASE64_ALPHABET.indexOf(payload[at]) | 1]}${payload.slice(at + 1)}`;
	};
	const invalid = [
		{ note: "flipped MAC bit", payload: flip(raw.length - 1), reason: "invalid MAC" },
		{ note: "flipped ciphertext bit", payload: flip(40), reason: "invalid MAC" },
		{ note: "flipped nonce bit", payload: flip(5), reason: "invalid MAC" },
		{ note: "version 1", payload: withVersion(1), reason: "unknown version" },
		{ note: "version 3", payload: withVersion(3), reason: "unknown version" },
		{ note: "hash prefix marks a non-base64 version", payload: `#${"A".repeat(140)}`, reason: "unknown version" },
		{ note: "empty payload", payload: "", reason: "invalid payload length" },
		{ note: "short payload", payload: "AgAA", reason: "invalid payload length" },
		{ note: "length declares more than available", payload: forgedPadding(badLen, "phone:forge:1"), reason: "invalid padding" },
		{ note: "zero plaintext length", payload: forgedPadding(zeroLen, "phone:forge:2"), reason: "invalid padding" },
		{ note: "padded block longer than the declared length allows", payload: forgedPadding(longPad, "phone:forge:3"), reason: "invalid padding" },
		{ note: "extended prefix declares a length below 65536", payload: forgedPadding(smallExtended, "phone:forge:4"), reason: "invalid padding" },
		{ note: "extended prefix declares 4294967295 bytes", payload: forgedPadding(hugeExtended, "phone:forge:5"), reason: "invalid padding" },
		{ note: "extended prefix declares 1073741825 bytes", payload: forgedPadding(aboveCapExtended, "phone:forge:6"), reason: "invalid padding" },
		{ note: "decodes to 98 bytes behind a 132 character payload", payload: shortData.toString("base64"), reason: "invalid payload length" },
		{ note: "space inside the payload", payload: insertAt(valid.payload, 40, " "), reason: "invalid base64" },
		{ note: "tab inside the payload", payload: insertAt(valid.payload, 40, "\t"), reason: "invalid base64" },
		{ note: "line feed inside the payload", payload: insertAt(valid.payload, 40, "\n"), reason: "invalid base64" },
		{ note: "carriage return inside the payload", payload: insertAt(valid.payload, 40, "\r"), reason: "invalid base64" },
		{ note: "trailing line feed", payload: `${valid.payload}\n`, reason: "invalid base64" },
		{ note: "padding character inside the payload", payload: `${valid.payload.slice(0, 40)}=${valid.payload.slice(41)}`, reason: "invalid base64" },
		{ note: "three padding characters", payload: `${twoPad}=`, reason: "invalid base64" },
		{ note: "non-zero spare bits behind one padding character", payload: dirtyTail(onePad), reason: "invalid base64" },
		{ note: "non-zero spare bits behind two padding characters", payload: dirtyTail(twoPad), reason: "invalid base64" },
	].map((row) => ({ conversationKey: bytesToHex(conversationKey), ...row }));
	const upstreamMessage = (payload: string): string => {
		try {
			nip44.v2.decrypt(payload, conversationKey);
			return "";
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	};
	for (const row of invalid) {
		const message = upstreamMessage(row.payload);
		if (!UPSTREAM_ERRORS[row.reason].some((prefix) => message.startsWith(prefix))) {
			throw new Error(`nostr-tools gave "${message}" for ${row.note}, expected "${row.reason}"`);
		}
	}

	const forgedUtf8 = (bytesHex: string, nonceLabel: string): string => {
		const body = hexToBytes(bytesHex);
		const padded = new Uint8Array(2 + nip44.v2.utils.calcPaddedLen(body.length));
		new DataView(padded.buffer).setUint16(0, body.length);
		padded.set(body, 2);
		return forgedPadding(bytesToHex(padded), nonceLabel);
	};
	const utf8Row = (note: string, payload: string) => ({
		note,
		conversationKey: bytesToHex(conversationKey),
		payload,
		expectedUtf8: bytesToHex(utf8ToBytes(nip44.v2.decrypt(payload, conversationKey))),
	});
	const bomPayload = (plaintext: string, label: string): string =>
		nip44.v2.encrypt(plaintext, conversationKey, seed(label));
	const utf8Decode = [
		utf8Row("leading BOM is removed", bomPayload("﻿hello", "phone:nonce:bom:1")),
		utf8Row("only the first of two BOMs is removed", bomPayload("﻿﻿x", "phone:nonce:bom:2")),
		utf8Row("a lone BOM decodes to the empty string", bomPayload("﻿", "phone:nonce:bom:3")),
		utf8Row("BOM before a JSON object", bomPayload('﻿{"kind":14}', "phone:nonce:bom:4")),
		utf8Row("BOM after the first character is kept", bomPayload("a﻿b", "phone:nonce:bom:5")),
		utf8Row("lone 0xFF byte", forgedUtf8("61ff62", "phone:forge:utf8:1")),
		utf8Row("invalid two-byte sequence", forgedUtf8("61c32862", "phone:forge:utf8:2")),
		utf8Row("truncated three-byte sequence", forgedUtf8("61e2826362", "phone:forge:utf8:3")),
		utf8Row("encoded surrogate", forgedUtf8("61eda08062", "phone:forge:utf8:4")),
		utf8Row("truncated four-byte sequence at the end", forgedUtf8("6162f09f98", "phone:forge:utf8:5")),
		utf8Row("code point above U+10FFFF", forgedUtf8("61f490808062", "phone:forge:utf8:6")),
		utf8Row("overlong encoding", forgedUtf8("61c08062", "phone:forge:utf8:7")),
		utf8Row("BOM followed by an invalid byte", forgedUtf8("efbbbfff62", "phone:forge:utf8:8")),
	];

	return {
		source:
			"generated by nostr-tools 2.26.1 with fixed keys and nonces; the first conversation key is the upstream NIP-44 vector (sec1=1, sec2=2)",
		conversationKeys,
		paddedLengths,
		encryptDecrypt,
		invalid,
		utf8Decode,
	};
}

function hkdfKeys(conversationKey: Uint8Array, nonce: Uint8Array) {
	const keys = expand(sha256, conversationKey, nonce, 76);
	return { chachaKey: keys.slice(0, 32), chachaNonce: keys.slice(32, 44), hmacKey: keys.slice(44, 76) };
}

function forgeWithMac(hmacKey: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array): string {
	const aad = new Uint8Array(nonce.length + ciphertext.length);
	aad.set(nonce);
	aad.set(ciphertext, nonce.length);
	const mac = hmac(sha256, hmacKey, aad);
	return Buffer.concat([Buffer.from([2]), nonce, ciphertext, mac]).toString("base64");
}

const UPSTREAM_ERRORS: Record<string, string[]> = {
	"invalid MAC": ["invalid MAC"],
	"unknown version": ["unknown encryption version"],
	"invalid padding": ["invalid padding"],
	"invalid payload length": ["invalid payload length", "invalid data length"],
	"invalid base64": ["invalid base64"],
};

const TRICKY_CONTENT = [
	"",
	"plain",
	'with "quotes" and \\ backslash',
	"tab\there\nnewline\rreturn\bbackspace\fformfeed",
	"control\u0000\u0001\u001f\u007f",
	"line separator paragraph",
	"<script>alert('&')</script> /slash/",
	"café こんにちは \u{1f4a9} \u{1f468}‍\u{1f469}",
	"{\"nested\":[1,2,3],\"k\":\"v\"}",
];

function eventVectors() {
	const sec = hex("phone:event:key");
	const pubkey = pubOf(sec);
	const tagSets: string[][][] = [
		[],
		[["p", pubkey]],
		[["e", "x".repeat(10), "wss://relay.example", "root"], ["t", "tag \"q\"  "]],
		[[]],
	];
	const events = TRICKY_CONTENT.map((content, i) => {
		const template = {
			pubkey,
			created_at: 1_700_000_000 + i * 7919,
			kind: i % 3 === 0 ? 1 : i % 3 === 1 ? 14 : 1059,
			tags: tagSets[i % tagSets.length],
			content,
		};
		const id = getEventHash(template as never);
		const sig = bytesToHex(schnorr.sign(hexToBytes(id), hexToBytes(sec), seed(`phone:aux:${i}`)));
		return { ...template, id, sig };
	});
	return { source: "ids from nostr-tools getEventHash; signatures from @noble/curves schnorr with fixed aux", secretKey: sec, events };
}

type OfficialBip340 = [number, string, string, string, string, string, boolean, string];

const OFFICIAL_BIP340: OfficialBip340[] = [
	[0, "0000000000000000000000000000000000000000000000000000000000000003", "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9", "0000000000000000000000000000000000000000000000000000000000000000", "0000000000000000000000000000000000000000000000000000000000000000", "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0", true, ""],
	[1, "b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "0000000000000000000000000000000000000000000000000000000000000001", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "6896bd60eeae296db48a229ff71dfe071bde413e6d43f917dc8dcf8c78de33418906d11ac976abccb20b091292bff4ea897efcb639ea871cfa95f6de339e4b0a", true, ""],
	[2, "c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9", "dd308afec5777e13121fa72b9cc1b7cc0139715309b086c960e18fd969774eb8", "c87aa53824b4d7ae2eb035a2b5bbbccc080e76cdc6d1692c4b0b62d798e6d906", "7e2d58d8b3bcdf1abadec7829054f90dda9805aab56c77333024b9d0a508b75c", "5831aaeed7b44bb74e5eab94ba9d4294c49bcf2a60728d8b4c200f50dd313c1bab745879a5ad954a72c45a91c3a51d3c7adea98d82f8481e0e1e03674a6f3fb7", true, ""],
	[3, "0b432b2677937381aef05bb02a66ecd012773062cf3fa2549e44f58ed2401710", "25d1dff95105f5253c4022f628a996ad3a0d95fbf21d468a1b33f8c160d8f517", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", "7eb0509757e246f19449885651611cb965ecc1a187dd51b64fda1edc9637d5ec97582b9cb13db3933705b32ba982af5af25fd78881ebb32771fc5922efc66ea3", true, "test fails if msg is reduced modulo p or n"],
	[4, "", "d69c3509bb99e412e68b0fe8544e72837dfa30746d8be2aa65975f29d22dc7b9", "", "4df3c3f68fcc83b27e9d42c90431a72499f17875c81a599b566c9889b9696703", "00000000000000000000003b78ce563f89a0ed9414f5aa28ad0d96d6795f9c6376afb1548af603b3eb45c9f8207dee1060cb71c04e80f593060b07d28308d7f4", true, ""],
	[5, "", "eefdea4cdb677750a420fee807eacf21eb9898ae79b9768766e4faa04a2d4a34", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "6cff5c3ba86c69ea4b7376f31a9bcb4f74c1976089b2d9963da2e5543e17776969e89b4c5564d00349106b8497785dd7d1d713a8ae82b32fa79d5f7fc407d39b", false, "public key not on the curve"],
	[6, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "fff97bd5755eeea420453a14355235d382f6472f8568a18b2f057a14602975563cc27944640ac607cd107ae10923d9ef7a73c643e166be5ebeafa34b1ac553e2", false, "has_even_y(R) is false"],
	[7, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "1fa62e331edbc21c394792d2ab1100a7b432b013df3f6ff4f99fcb33e0e1515f28890b3edb6e7189b630448b515ce4f8622a954cfe545735aaea5134fccdb2bd", false, "negated message"],
	[8, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "6cff5c3ba86c69ea4b7376f31a9bcb4f74c1976089b2d9963da2e5543e177769961764b3aa9b2ffcb6ef947b6887a226e8d7c93e00c5ed0c1834ff0d0c2e6da6", false, "negated s value"],
	[9, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "0000000000000000000000000000000000000000000000000000000000000000123dda8328af9c23a94c1feecfd123ba4fb73476f0d594dcb65c6425bd186051", false, "sG - eP is infinite. Test fails in single verification if has_even_y(inf) is defined as true and x(inf) as 0"],
	[10, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "00000000000000000000000000000000000000000000000000000000000000017615fbaf5ae28864013c099742deadb4dba87f11ac6754f93780d5a1837cf197", false, "sG - eP is infinite. Test fails in single verification if has_even_y(inf) is defined as true and x(inf) as 1"],
	[11, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "4a298dacae57395a15d0795ddbfd1dcb564da82b0f269bc70a74f8220429ba1d69e89b4c5564d00349106b8497785dd7d1d713a8ae82b32fa79d5f7fc407d39b", false, "sig[0:32] is not an X coordinate on the curve"],
	[12, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f69e89b4c5564d00349106b8497785dd7d1d713a8ae82b32fa79d5f7fc407d39b", false, "sig[0:32] is equal to field size"],
	[13, "", "dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "6cff5c3ba86c69ea4b7376f31a9bcb4f74c1976089b2d9963da2e5543e177769fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141", false, "sig[32:64] is equal to curve order"],
	[14, "", "fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc30", "", "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89", "6cff5c3ba86c69ea4b7376f31a9bcb4f74c1976089b2d9963da2e5543e17776969e89b4c5564d00349106b8497785dd7d1d713a8ae82b32fa79d5f7fc407d39b", false, "public key is not a valid X coordinate because it exceeds the field size"],
];

function nobleVerifies(signature: string, message: string, publicKey: string): boolean {
	try {
		return schnorr.verify(hexToBytes(signature), hexToBytes(message), hexToBytes(publicKey));
	} catch {
		return false;
	}
}

function bip340Vectors() {
	const official = OFFICIAL_BIP340.map(([index, secretKey, publicKey, aux, message, signature, valid, note]) => ({
		index,
		secretKey,
		publicKey,
		aux,
		message,
		signature,
		valid,
		note,
	}));
	for (const row of official) {
		if (nobleVerifies(row.signature, row.message, row.publicKey) !== row.valid) {
			throw new Error(`BIP-340 vector ${row.index} disagrees with @noble/curves`);
		}
		if (row.secretKey === "") continue;
		const computed = bytesToHex(
			schnorr.sign(hexToBytes(row.message), hexToBytes(row.secretKey), hexToBytes(row.aux)),
		);
		if (computed !== row.signature) throw new Error(`BIP-340 vector ${row.index} signature mismatch`);
		if (bytesToHex(schnorr.getPublicKey(hexToBytes(row.secretKey))) !== row.publicKey) {
			throw new Error(`BIP-340 vector ${row.index} public key mismatch`);
		}
	}
	const officialSign = official
		.filter((row) => row.secretKey !== "")
		.map(({ index, secretKey, publicKey, aux, message, signature }) => ({
			name: `bip340-${index}`,
			secretKey,
			publicKey,
			aux,
			message,
			signature,
		}));
	const officialVerify = official.map(({ index, publicKey, message, signature, valid, note }) => ({
		name: note === "" ? `bip340-${index}` : `bip340-${index} ${note}`,
		publicKey,
		message,
		signature,
		valid,
	}));

	const signed = [1, 2, 3, 4].map((i) => {
		const secretKey = hex(`phone:bip340:sk:${i}`);
		const message = hex(`phone:bip340:msg:${i}`);
		const aux = hex(`phone:bip340:aux:${i}`);
		return {
			name: `generated-${i}`,
			secretKey,
			publicKey: bytesToHex(schnorr.getPublicKey(hexToBytes(secretKey))),
			aux,
			message,
			signature: bytesToHex(schnorr.sign(hexToBytes(message), hexToBytes(secretKey), hexToBytes(aux))),
		};
	});
	for (const row of signed) {
		if (!nobleVerifies(row.signature, row.message, row.publicKey)) {
			throw new Error(`BIP-340 self-check failed: ${row.name}`);
		}
	}
	const flipHex = (value: string, index: number): string => {
		const bytes = hexToBytes(value);
		bytes[index] ^= 1;
		return bytesToHex(bytes);
	};
	const base = signed[0];
	const rejected = [
		{ name: "altered-message", ...pick(base), message: flipHex(base.message, 0), valid: false },
		{ name: "altered-signature-r", ...pick(base), signature: flipHex(base.signature, 3), valid: false },
		{ name: "altered-signature-s", ...pick(base), signature: flipHex(base.signature, 40), valid: false },
		{ name: "wrong-public-key", ...pick(base), publicKey: signed[1].publicKey, valid: false },
		{ name: "short-signature", ...pick(base), signature: base.signature.slice(0, 126), valid: false },
	];
	return {
		source:
			"bip340-0 to bip340-14 are the official BIP-340 vectors (sign rows 0-3, verify rows 0-14); the rest are generated with @noble/curves and fixed aux",
		sign: [...officialSign, ...signed],
		verify: [...officialVerify, ...rejected],
	};
}

function pick(row: { publicKey: string; message: string; signature: string }) {
	return { publicKey: row.publicKey, message: row.message, signature: row.signature };
}

function bech32Vectors() {
	return {
		source: "nostr-tools nip19",
		keys: [1, 2, 3].map((i) => {
			const sec = hex(`phone:bech32:${i}`);
			const pub = pubOf(sec);
			return { secretKey: sec, publicKey: pub, nsec: nip19.nsecEncode(hexToBytes(sec)), npub: nip19.npubEncode(pub) };
		}),
	};
}

export function fixtureFiles(): Record<string, string> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	return {
		"chacha20.json": render(chachaVectors()),
		"nip44.json": render(nip44Vectors()),
		"events.json": render(eventVectors()),
		"bip340.json": render(bip340Vectors()),
		"bech32.json": render(bech32Vectors()),
	};
}

export function staleFiles(dir: string, files: Record<string, string>): string[] {
	return Object.entries(files)
		.filter(([name, content]) => {
			const path = join(dir, name);
			return !existsSync(path) || readFileSync(path, "utf8") !== content;
		})
		.map(([name]) => name);
}

if (import.meta.main) {
	const files = fixtureFiles();
	if (process.argv.includes("--check")) {
		const stale = staleFiles(FIXTURE_DIR, files);
		if (stale.length > 0) {
			console.error(`stale phone fixtures: ${stale.join(", ")}`);
			process.exit(1);
		}
		console.log(`phone fixtures up to date (${Object.keys(files).length} files)`);
	} else {
		mkdirSync(FIXTURE_DIR, { recursive: true });
		for (const [name, content] of Object.entries(files)) writeFileSync(join(FIXTURE_DIR, name), content);
		console.log(`wrote ${Object.keys(files).length} files to ${FIXTURE_DIR}`);
	}
}
