import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import fixture from "../../../common/fixtures/dgdb/identity.json";
import type { AgeOps } from "../../src/dgdb/age";
import { getMeta, openDgDb, putMeta } from "../../src/dgdb/db";
import { ensureDek, readDek } from "../../src/dgdb/dek";
import type { IdentityStore } from "../../src/dgdb/identity";
import { unwrapOnly } from "./cred-home";

afterEach(removeTempDirs);

const identity: IdentityStore = { read: async () => ({ identity: "unused", source: "file" }), write: async () => "file" };
const noIdentity: IdentityStore = { read: async () => undefined, write: async () => "file" };
const returning = (size: number): AgeOps => unwrapOnly(async () => new Uint8Array(size).fill(7));
const openHome = () => openDgDb(join(makeTempDir("dg-readdek-"), "dg.db"));
const paths = { configDir: "/unused" };

describe("readDek", () => {
	it("throws the shared text when dg.db holds no wrapped data key and never creates one", async () => {
		const db = openHome();
		await expect(readDek(db, returning(32), identity)).rejects.toThrow(fixture.age.noWrappedKey);
		expect(getMeta(db, "dek_wrapped")).toBeNull();
		expect(getMeta(db, "dek_id")).toBeNull();
		db.close();
	});

	it("unwraps a stored key", async () => {
		const db = openHome();
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		expect([...(await readDek(db, returning(32), identity))]).toEqual(Array<number>(32).fill(7));
		db.close();
	});

	it("reports a missing identity with the shared text", async () => {
		const db = openHome();
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		await expect(readDek(db, returning(32), noIdentity)).rejects.toThrow(fixture.age.noIdentity);
		db.close();
	});

	it("rejects a key of the wrong length with the shared text", async () => {
		const db = openHome();
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		await expect(readDek(db, returning(31), identity)).rejects.toThrow(fixture.age.wrongLength);
		db.close();
	});

	it("keeps ensureDek on the same wrong-length text", async () => {
		const db = openHome();
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		await expect(ensureDek(db, returning(33), paths, identity)).rejects.toThrow(fixture.age.wrongLength);
		db.close();
	});
});
