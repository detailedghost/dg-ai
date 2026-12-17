import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { backupSources, createBackups, listBackups, restoreBackup } from "../../src/dgdb/backup";
import { openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey } from "../../src/dgdb/dek";
import { createIdentityStore } from "../../src/dgdb/identity";
import { fakeAge } from "./fake-age";

const savedAiState = process.env["AI_STATE_DIR"];

beforeEach(() => {
	delete process.env["AI_STATE_DIR"];
});

afterEach(() => {
	if (savedAiState === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = savedAiState;
	removeTempDirs();
});

async function host(withStat: boolean) {
	const root = makeTempDir("dg-src-");
	const aiState = join(root, "ai-state");
	process.env["AI_STATE_DIR"] = aiState;
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	};
	const run = fakeAge();
	const store = createIdentityStore(paths, { env: {}, keychain: null });
	await ensureAgeKey(run, paths, store);
	openDgDb(join(paths.stateDir, "dg.db")).close();
	const statPath = join(aiState, "stat", "stat.db");
	if (withStat) {
		mkdirSync(join(aiState, "stat"), { recursive: true });
		openDgDb(statPath).close();
	}
	return { paths, run, store, statPath };
}

describe("backup source paths", () => {
	it("backs up the stat ledger found under AI_STATE_DIR", async () => {
		const { paths, run, statPath } = await host(true);
		expect(backupSources(paths)).toContainEqual({ name: "stat", path: statPath });
		const made = await createBackups(run, paths, new Date("2026-12-16T10:00:00Z"));
		expect(made.map((b) => b.name).sort()).toEqual(["dg", "stat"]);
		expect(listBackups(paths).map((b) => b.file.split("/").pop())).toContain("stat-20261216T100000Z.db.age");
	});

	it("ignores a stat ledger under the dg state folder", async () => {
		const { paths } = await host(false);
		mkdirSync(join(paths.stateDir, "stat"), { recursive: true });
		openDgDb(join(paths.stateDir, "stat", "stat.db")).close();
		expect(backupSources(paths).map((s) => s.name)).toEqual(["dg"]);
	});

	it("gives no stat backup and no error when the host has no stat ledger", async () => {
		const { paths, run } = await host(false);
		expect(backupSources(paths).map((s) => s.name)).toEqual(["dg"]);
		const made = await createBackups(run, paths);
		expect(made.map((b) => b.name)).toEqual(["dg"]);
	});

	it("backs up only the named sets and reads no other store", async () => {
		const { paths, run, statPath } = await host(true);
		mkdirSync(join(paths.stateDir, "daemon"), { recursive: true });
		openDgDb(paths.credentialsDbPath).close();
		expect(backupSources(paths, ["credentials"])).toEqual([{ name: "credentials", path: paths.credentialsDbPath }]);
		expect(backupSources(paths, [])).toEqual([]);
		expect(backupSources(paths, ["stat"])).toEqual([{ name: "stat", path: statPath }]);
		const made = await createBackups(run, paths, new Date("2026-12-16T11:00:00Z"), ["credentials"]);
		expect(made.map((b) => b.name)).toEqual(["credentials"]);
		expect(listBackups(paths).map((b) => b.name)).toEqual(["credentials"]);
	});

	it("refuses a restore over the live stat ledger", async () => {
		const { paths, run, store, statPath } = await host(true);
		const stat = (await createBackups(run, paths)).find((b) => b.name === "stat")!;
		const identity = (await store.read())!.identity;
		for (const target of [statPath, statPath + "-wal", statPath + "-shm"]) {
			await expect(restoreBackup(run, paths, stat.file, target, identity)).rejects.toThrow(
				"is a live store file; restore to a new path",
			);
		}
	});

	it("leaves pw state files out of the backup set", async () => {
		const { paths } = await host(true);
		mkdirSync(join(process.env["AI_STATE_DIR"]!, "pw"), { recursive: true });
		await Bun.write(join(process.env["AI_STATE_DIR"]!, "pw", "login.json"), "{}");
		expect(backupSources(paths).map((s) => s.name)).toEqual(["dg", "stat"]);
	});
});
