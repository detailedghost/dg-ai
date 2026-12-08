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
		512, 513, 1000, 1024, 1025, 4096, 65535, 65536, 65537, 100000,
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
	].map((row) => ({ conversationKey: bytesToHex(conversationKey), ...row }));
	for (const row of invalid) {
		let message = "";
		try {
			nip44.v2.decrypt(row.payload, conversationKey);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		if (!message.startsWith(UPSTREAM_ERRORS[row.reason])) {
			throw new Error(`nostr-tools gave "${message}" for ${row.note}, expected "${row.reason}"`);
		}
	}

	return {
		source:
			"generated by nostr-tools 2.26.1 with fixed keys and nonces; the first conversation key is the upstream NIP-44 vector (sec1=1, sec2=2)",
		conversationKeys,
		paddedLengths,
		encryptDecrypt,
		invalid,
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

const UPSTREAM_ERRORS: Record<string, string> = {
	"invalid MAC": "invalid MAC",
	"unknown version": "unknown encryption version",
	"invalid padding": "invalid padding",
	"invalid payload length": "invalid payload length",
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

function bip340Vectors() {
	const official0 = {
		name: "bip340-0",
		secretKey: `${"00".repeat(31)}03`,
		publicKey: "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
		aux: "00".repeat(32),
		message: "00".repeat(32),
		signature:
			"e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0",
	};
	const computed = bytesToHex(
		schnorr.sign(hexToBytes(official0.message), hexToBytes(official0.secretKey), hexToBytes(official0.aux)),
	);
	if (computed !== official0.signature) throw new Error("BIP-340 vector 0 mismatch");
	if (bytesToHex(schnorr.getPublicKey(hexToBytes(official0.secretKey))) !== official0.publicKey) {
		throw new Error("BIP-340 vector 0 public key mismatch");
	}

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
	const sign = [official0, ...signed];
	for (const row of sign) {
		if (!schnorr.verify(hexToBytes(row.signature), hexToBytes(row.message), hexToBytes(row.publicKey))) {
			throw new Error(`BIP-340 self-check failed: ${row.name}`);
		}
	}
	const verifyOnly = [
		{
			name: "bip340-4",
			publicKey: "d69c3509bb99e412e68b0fe8544e72837dfa30746d8be2aa65975f29d22dc7b9",
			message: "4df3c3f68fcc83b27e9d42c90431a72499f17875c81a599b566c9889b9696703",
			signature:
				"00000000000000000000003b78ce563f89a0ed9414f5aa28ad0d96d6795f9c6376afb1548af603b3eb45c9f8207dee1060cb71c04e80f593060b07d28308d7f4",
			valid: true,
		},
	];
	for (const row of verifyOnly) {
		if (!schnorr.verify(hexToBytes(row.signature), hexToBytes(row.message), hexToBytes(row.publicKey))) {
			throw new Error(`BIP-340 official vector failed in noble: ${row.name}`);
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
		source: "bip340-0 and bip340-4 are official BIP-340 vectors; the rest are generated with @noble/curves and fixed aux",
		sign,
		verify: [...verifyOnly, ...rejected],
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
