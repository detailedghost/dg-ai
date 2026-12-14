import { createHash } from "node:crypto";
import { AES_GCM_IV_BYTES } from "../pkg/dg-daemon/src/crypto/constants";
import { buildAad, createCipherBox } from "../pkg/dg-daemon/src/crypto/envelope";
import type { FixtureArea } from "./daemon-fixtures";

const SESSION_ID = "6b0f1e2d-3c4a-4b5c-8d6e-7f8091a2b3c4";
const ASSET_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const FILENAME = "fixture picture é.png";
const PLAINTEXT = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f, 0x80, 1, 2, 3]);
const FILENAME_FORMAT_VERSION = 1;
const ASSET_BYTES_FORMAT_VERSION = 2;

const seeded = (label: string, bytes: number): Buffer => createHash("sha256").update(label).digest().subarray(0, bytes);

function storedAsset(): Record<string, string> {
	const dataKey = seeded("dg-assets-fixture-data-key", 32);
	const ivs = [seeded("dg-assets-fixture-iv-bytes", AES_GCM_IV_BYTES), seeded("dg-assets-fixture-iv-filename", AES_GCM_IV_BYTES)];
	let next = 0;
	const box = createCipherBox(dataKey, { randomIv: () => Buffer.from(ivs[next++] as Buffer) });
	const aadBytes = buildAad({ domain: "asset-bytes", sessionId: SESSION_ID, rowId: ASSET_ID, formatVersion: ASSET_BYTES_FORMAT_VERSION });
	const aadFilename = buildAad({ domain: "asset-filename", sessionId: SESSION_ID, rowId: ASSET_ID, formatVersion: FILENAME_FORMAT_VERSION });
	const bytes = box.encryptBytes(PLAINTEXT, aadBytes);
	const name = box.encryptRecord(FILENAME, aadFilename);
	return {
		dataKey: dataKey.toString("base64"),
		sessionId: SESSION_ID,
		assetId: ASSET_ID,
		filename: FILENAME,
		plaintext: PLAINTEXT.toString("base64"),
		aadBytes: aadBytes.toString("utf8"),
		aadFilename: aadFilename.toString("utf8"),
		file: Buffer.concat([bytes.iv, bytes.tag, bytes.ciphertext]).toString("base64"),
		filenameCiphertext: name.ciphertext.toString("base64"),
		filenameIv: name.iv.toString("base64"),
		filenameTag: name.tag.toString("base64"),
	};
}

export const assetsArea: FixtureArea = {
	name: "assets",
	dirs: ["assets"],
	files: () => ({ "assets/stored-asset.json": `${JSON.stringify(storedAsset(), null, "\t")}\n` }),
};
