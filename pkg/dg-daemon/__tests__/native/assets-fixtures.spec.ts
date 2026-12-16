import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAad, createCipherBox } from "../../src/crypto/envelope";
import { AES_GCM_IV_BYTES, AES_GCM_TAG_BYTES } from "../../src/crypto/constants";

const FIXTURE = join(import.meta.dir, "..", "..", "..", "common", "fixtures", "daemon", "assets", "stored-asset.json");

type Stored = {
	dataKey: string;
	sessionId: string;
	assetId: string;
	filename: string;
	plaintext: string;
	aadBytes: string;
	aadFilename: string;
	file: string;
	filenameCiphertext: string;
	filenameIv: string;
	filenameTag: string;
};

describe("the stored-asset fixture of the Bun daemon", () => {
	it("exists with the fields the native tests read", () => {
		expect(existsSync(FIXTURE)).toBe(true);
	});

	it("holds a staged file of iv, tag and ciphertext that opens under the two recorded AADs", () => {
		const row = JSON.parse(readFileSync(FIXTURE, "utf8")) as Stored;
		const box = createCipherBox(Buffer.from(row.dataKey, "base64"));
		const file = Buffer.from(row.file, "base64");
		const iv = file.subarray(0, AES_GCM_IV_BYTES);
		const tag = file.subarray(AES_GCM_IV_BYTES, AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES);
		const ciphertext = file.subarray(AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES);

		const bytes = box.decryptRecord(ciphertext, iv, tag, Buffer.from(row.aadBytes, "utf8"));
		const name = box.decryptRecord(
			Buffer.from(row.filenameCiphertext, "base64"),
			Buffer.from(row.filenameIv, "base64"),
			Buffer.from(row.filenameTag, "base64"),
			Buffer.from(row.aadFilename, "utf8"),
		);

		expect(bytes.toString("base64")).toBe(row.plaintext);
		expect(name.toString("utf8")).toBe(row.filename);
		expect(row.aadBytes).toBe(buildAad({ domain: "asset-bytes", sessionId: row.sessionId, rowId: row.assetId, formatVersion: 2 }).toString("utf8"));
		expect(row.aadFilename).toBe(buildAad({ domain: "asset-filename", sessionId: row.sessionId, rowId: row.assetId, formatVersion: 1 }).toString("utf8"));
	});
});
