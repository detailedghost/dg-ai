import { createCipheriv, createHash } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { type ImageOffer, imagePixels, MAX_IMAGE_PIXELS, openImage, sniffImage } from "../pkg/dg-agent/src/phone/image";
import { formatWormholeBytes, WORMHOLE_CODE_PATTERN, WORMHOLE_PINS, WORMHOLE_VERSION, wormholeAsset } from "../pkg/dg-agent/src/phone/wormhole";
import { keyPeriod, keyPeriodEnd } from "../pkg/dg-agent/src/phone/vault";

const seedBytes = (label: string): Buffer => Buffer.from(sha256(utf8ToBytes(label)));
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const be32 = (value: number): Buffer => {
	const out = Buffer.alloc(4);
	out.writeUInt32BE(value);
	return out;
};
const le24 = (value: number): Buffer => Buffer.from([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff]);
const chunk = (type: string, data: Buffer): Buffer => Buffer.concat([be32(data.length), Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);

function png(width: number, height: number): Buffer {
	const header = Buffer.concat([be32(width), be32(height), Buffer.from([8, 2, 0, 0, 0])]);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", Buffer.from("pixels")),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function jpeg(width: number, height: number): Buffer {
	const sof = Buffer.concat([Buffer.from([8]), Buffer.from([height >> 8, height & 0xff, width >> 8, width & 0xff]), Buffer.from([1, 1, 0x11, 0])]);
	const jfif = Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1");
	const segment = (marker: number, data: Buffer): Buffer => Buffer.concat([Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff]), data]);
	return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, jfif), segment(0xc0, sof), Buffer.from([0xff, 0xda, 0, 2]), Buffer.from("scan"), Buffer.from([0xff, 0xd9])]);
}

function webpChunk(fourcc: string, data: Buffer): Buffer {
	const head = Buffer.alloc(8);
	head.write(fourcc, 0, "latin1");
	head.writeUInt32LE(data.length, 4);
	return Buffer.concat([head, data, data.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

function webpFile(chunks: Buffer[]): Buffer {
	const body = Buffer.concat([Buffer.from("WEBP", "latin1"), ...chunks]);
	const head = Buffer.alloc(8);
	head.write("RIFF", 0, "latin1");
	head.writeUInt32LE(body.length, 4);
	return Buffer.concat([head, body]);
}

const webpExtended = (width: number, height: number): Buffer =>
	webpFile([webpChunk("VP8X", Buffer.concat([Buffer.from([0, 0, 0, 0]), le24(width - 1), le24(height - 1)]))]);

function webpLossless(width: number, height: number): Buffer {
	const bits = Buffer.alloc(4);
	bits.writeUInt32LE(((height - 1) << 14) | (width - 1));
	return webpFile([webpChunk("VP8L", Buffer.concat([Buffer.from([0x2f]), bits, Buffer.alloc(4)]))]);
}

function webpLossy(width: number, height: number): Buffer {
	const dims = Buffer.alloc(4);
	dims.writeUInt16LE(width, 0);
	dims.writeUInt16LE(height, 2);
	return webpFile([webpChunk("VP8 ", Buffer.concat([Buffer.alloc(3), Buffer.from([0x9d, 0x01, 0x2a]), dims, Buffer.alloc(4)]))]);
}

type Tamper = "none" | "flip-tag" | "wrong-x" | "wrong-ox" | "wrong-size" | "short-cipher";

function seal(plain: Buffer, key: Buffer, nonce: Buffer): Buffer {
	const cipher = createCipheriv("aes-256-gcm", key, nonce);
	return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function openCase(name: string, plain: Buffer, nonceBytes: 12 | 16, tamper: Tamper = "none") {
	const key = seedBytes(`phone:files:key:${name}`);
	const nonce = seedBytes(`phone:files:nonce:${name}`).subarray(0, nonceBytes);
	let cipher = seal(plain, key, nonce);
	const offer: ImageOffer = { x: sha(cipher), ox: sha(plain), size: cipher.length, key: key.toString("hex"), nonce: nonce.toString("hex") };
	if (tamper === "flip-tag") {
		cipher = Buffer.from(cipher);
		cipher[cipher.length - 1] = (cipher[cipher.length - 1] as number) ^ 1;
		offer.x = sha(cipher);
	}
	if (tamper === "wrong-x") offer.x = "00".repeat(32);
	if (tamper === "wrong-ox") offer.ox = "00".repeat(32);
	if (tamper === "wrong-size") offer.size += 1;
	if (tamper === "short-cipher") {
		cipher = cipher.subarray(0, 8);
		offer.x = sha(cipher);
		offer.size = cipher.length;
	}
	const opened = openImage(cipher, offer);
	return {
		name,
		plain: plain.toString("hex"),
		cipher: cipher.toString("hex"),
		offer,
		expect: opened.ok ? { ok: true, type: opened.type, plain: opened.plain.toString("hex") } : { ok: false, reason: opened.reason },
	};
}

const BIG_PNG_SIDE = Math.floor(Math.sqrt(MAX_IMAGE_PIXELS)) + 1;

function openVectors() {
	return {
		source: "openImage from pkg/dg-agent/src/phone/image.ts over AES-256-GCM sealed synthetic images; keys and nonces are seeded",
		maxImagePixels: MAX_IMAGE_PIXELS,
		rows: [
			openCase("png-12", png(2, 3), 12),
			openCase("png-16-byte-nonce", png(5, 7), 16),
			openCase("jpeg", jpeg(30, 20), 12),
			openCase("webp-extended", webpExtended(64, 32), 12),
			openCase("webp-lossless", webpLossless(10, 11), 12),
			openCase("webp-lossy", webpLossy(40, 41), 12),
			openCase("png-at-pixel-cap", png(8000, 5000), 12),
			openCase("png-over-pixel-cap", png(BIG_PNG_SIDE, BIG_PNG_SIDE), 12),
			openCase("not-an-image", Buffer.from("hello world, not an image at all"), 12),
			openCase("png-truncated-header", png(2, 2).subarray(0, 20), 12),
			openCase("jpeg-without-frame", Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0]), 12),
			openCase("flipped-tag", png(2, 2), 12, "flip-tag"),
			openCase("flipped-tag-16", png(2, 2), 16, "flip-tag"),
			openCase("wrong-x", png(2, 2), 12, "wrong-x"),
			openCase("wrong-ox", png(2, 2), 12, "wrong-ox"),
			openCase("wrong-size", png(2, 2), 12, "wrong-size"),
			openCase("short-cipher", png(2, 2), 12, "short-cipher"),
		],
	};
}

function sniffVectors() {
	const samples: [string, Buffer][] = [
		["png", png(1, 1)],
		["jpeg", jpeg(1, 1)],
		["webp", webpExtended(1, 1)],
		["empty", Buffer.alloc(0)],
		["png-signature-only", png(1, 1).subarray(0, 8)],
		["png-short-of-ihdr", png(1, 1).subarray(0, 23)],
		["jpeg-three-bytes", Buffer.from([0xff, 0xd8, 0xff])],
		["riff-not-webp", Buffer.from("RIFF\0\0\0\0WAVE\0\0\0\0", "latin1")],
		["gif", Buffer.from("GIF89a\x01\0\x01\0", "latin1")],
		["webp-lossy-short", webpLossy(3, 4).subarray(0, 28)],
		["webp-extended-short", webpExtended(3, 4).subarray(0, 29)],
		["webp-lossless-bad-signature", Buffer.concat([webpLossless(3, 4).subarray(0, 20), Buffer.from([0x2e]), Buffer.alloc(8)])],
		["jpeg-frame-sof2", Buffer.from([0xff, 0xd8, 0xff, 0xc2, 0, 11, 8, 0, 9, 0, 7, 1, 1, 0x11, 0])],
		["jpeg-frame-dht-skipped", Buffer.from([0xff, 0xd8, 0xff, 0xc4, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 7, 1, 1, 0x11, 0])],
		["jpeg-scan-before-frame", Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2])],
	];
	return {
		source: "sniffImage and imagePixels from pkg/dg-agent/src/phone/image.ts",
		rows: samples.map(([name, bytes]) => {
			const type = sniffImage(bytes) ?? null;
			return { name, bytes: bytes.toString("hex"), type, pixels: type === null ? null : (imagePixels(bytes, type) ?? null) };
		}),
	};
}

const BYTE_SIZES = [0, 1, 999, 1000, 1049, 1050, 1051, 1099, 1100, 1250, 1500, 1750, 2000, 12_345, 999_949, 999_950, 1_000_000, 1_250_000, 5_242_880, 20_971_520, 123_456_789, 1_500_000_000, 2 ** 40 + 1, 2 ** 50];

const CODES = [
	"1-abcdefghijklmnopqrst",
	"12345678-abcdefghijklmnopqrstuvwxyz234567abcd",
	"1234567890123456-abcdefghijklmnopqrstuvwxyz234567",
	"12345678-abcdefghijklmnopqrs",
	"12345678-ABCDEFGHIJKLMNOPQRST",
	"12345678-abcdefghijklmnopqrst1",
	"12345678abcdefghijklmnopqrst",
	"-abcdefghijklmnopqrst",
	"12345678-abcdefghijklmnopqrstuvwxyz234567abcdefghi",
	"12345678-abcdefghijklmnopqrst\n",
	"12345678-abcdefghijklmnopqrst ",
	"12345678-abcdefghijklmnopqrst-x",
	"",
];

const PLATFORMS: [string, string][] = [
	["linux", "x64"],
	["linux", "arm64"],
	["darwin", "x64"],
	["darwin", "arm64"],
	["win32", "x64"],
	["win32", "arm64"],
	["linux", "arm"],
	["freebsd", "x64"],
	["win32", "ia32"],
];

function assetFor(platform: string, arch: string): string | null {
	try {
		return wormholeAsset(platform, arch);
	} catch {
		return null;
	}
}

function wormholeVectors() {
	return {
		source: "wormholeAsset, WORMHOLE_PINS, WORMHOLE_CODE_PATTERN and formatWormholeBytes from pkg/dg-agent/src/phone/wormhole.ts",
		version: WORMHOLE_VERSION,
		pins: WORMHOLE_PINS,
		assets: PLATFORMS.map(([platform, arch]) => ({ platform, arch, asset: assetFor(platform, arch) })),
		codes: CODES.map((code) => ({ code, valid: WORMHOLE_CODE_PATTERN.test(code) })),
		sizes: BYTE_SIZES.map((bytes) => ({ bytes, text: formatWormholeBytes(bytes) })),
	};
}

const TIMES = [
	1_800_000_000, // 2027-01-15
	1_735_689_600, // 2025-01-01 00:00 UTC
	1_735_603_200, // 2024-12-31
	1_767_225_600, // 2025-12-31 16:00 UTC
	1_735_776_000,
	1_704_067_200, // 2024-01-01
	1_711_846_800, // around a DST change
	1_730_000_000,
	1_743_292_800,
	1_609_459_199, // 2020-12-31 23:59:59 UTC
	1_609_459_200,
	1_893_456_000, // 2030-01-01
];
const ZONES = ["UTC", "America/New_York", "Pacific/Auckland", "Asia/Kolkata"];
const EXTRA_PERIODS = ["2026-W07", "2026-w00", "2026-w53", "2026-w54", "2026-w99"];

function periodsIn(zone: string): { period: string[][]; end: (number | null)[] } {
	const code = `
		import { keyPeriod, keyPeriodEnd, receivedName } from "${import.meta.dir}/../pkg/dg-agent/src/phone/vault";
		const times = ${JSON.stringify(TIMES)};
		const periods = times.map((at) => [0, 1, -1].map((offset) => keyPeriod(at, offset)));
		const ends = [...new Set([...periods.flat(), ...${JSON.stringify(EXTRA_PERIODS)}])].sort().map((period) => [period, keyPeriodEnd(period) ?? null]);
		const names = times.map((at) => receivedName("alice", at, () => false).replace(/-[0-9a-f]{4}$/, "-xxxx"));
		console.log(JSON.stringify({ periods, ends, names }));
	`;
	const run = Bun.spawnSync([process.execPath, "-e", code], { env: { ...process.env, TZ: zone } });
	if (run.exitCode !== 0) throw new Error(`period fixture for ${zone} failed: ${run.stderr.toString()}`);
	return JSON.parse(run.stdout.toString());
}

function periodVectors() {
	return {
		source: "keyPeriod, keyPeriodEnd and receivedName from pkg/dg-agent/src/phone/vault.ts run under TZ=<zone>",
		times: TIMES,
		zones: ZONES.map((zone) => {
			const { periods, ends, names } = periodsIn(zone) as unknown as { periods: string[][]; ends: [string, number | null][]; names: string[] };
			return { zone, periods, ends, names };
		}),
		malformedEnds: ["", "2026-w5", "x-w01", "2026-w", "2026w05", "2026-w123", " 2026-w05"].map((period) => ({ period, end: keyPeriodEnd(period) ?? null })),
	};
}

const SEALED = [
	["text", Buffer.from("lab result: potassium 4.1 é\u{1f4a9}")],
	["empty", Buffer.alloc(0)],
	["png", png(2, 2)],
	["binary", Buffer.from([0xff, 0xfe, 0x00, 0x80])],
	["jpeg", jpeg(2, 2)],
] as const;

function sealedVectors() {
	return {
		source: "the AES-256-GCM steps of storeVaultItem in pkg/dg-agent/src/phone/vault.ts replayed with a fixed key, nonce and row; aad is id, sender and expires_at joined by newlines",
		rows: SEALED.map(([name, plain]) => {
			const key = seedBytes(`phone:vault:key:${name}`);
			const nonce = seedBytes(`phone:vault:nonce:${name}`).subarray(0, 12);
			const row = { id: seedBytes(`phone:vault:id:${name}`).subarray(0, 16).toString("hex"), sender: "npub1vaultsender", expires_at: 1_800_086_400 };
			const cipher = createCipheriv("aes-256-gcm", key, nonce);
			cipher.setAAD(Buffer.from(`${row.id}\n${row.sender}\n${row.expires_at}`, "utf8"));
			const sealed = Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
			const type = sniffImage(plain) ?? (isUtf8(plain) ? "text/plain" : "application/octet-stream");
			return { name, key: key.toString("hex"), nonce: nonce.toString("hex"), row, plain: plain.toString("hex"), type, sealed: sealed.toString("hex") };
		}),
	};
}

function isUtf8(bytes: Buffer): boolean {
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		return true;
	} catch {
		return false;
	}
}

export async function filesFixtureFiles(): Promise<Record<string, string>> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	return {
		"files/image-open.json": render(openVectors()),
		"files/image-sniff.json": render(sniffVectors()),
		"files/wormhole.json": render(wormholeVectors()),
		"vault/periods.json": render(periodVectors()),
		"vault/sealed.json": render(sealedVectors()),
	};
}
