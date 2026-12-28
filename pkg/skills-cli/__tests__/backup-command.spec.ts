import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DgPaths } from "@dg/common/node";
import { createIdentityStore, openDgDb } from "@dg/dg-daemon/dgdb";
import { fakeAge } from "../../dg-daemon/__tests__/dgdb/fake-age";
import { runBackup } from "../src/backup/run";
import { main } from "../src/main";
import { makeTempDir, removeTempDirs } from "../../common/__tests__/utils/temp-dirs";

afterEach(removeTempDirs);

function setup() {
	const root = makeTempDir("dg-backup-cmd-");
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	} as unknown as DgPaths;
	const lines: string[] = [];
	const errors: string[] = [];
	const deps = {
		paths,
		ops: fakeAge(),
		store: createIdentityStore(paths, { env: {}, keychain: null }),
		out: (line: string) => void lines.push(line),
		err: (line: string) => void errors.push(line),
		now: () => new Date("2026-12-12T18:00:00Z"),
	};
	return { paths, deps, lines, errors, root };
}

describe("dg backup", () => {
	it("is listed under the root command with its six verbs", async () => {
		const out: string[] = [];
		const write = process.stdout.write;
		process.stdout.write = ((chunk: string | Uint8Array) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
		try {
			expect(await main(["backup", "--help"])).toBe(0);
		} finally {
			process.stdout.write = write;
		}
		const text = out.join("");
		for (const verb of ["init", "create", "list", "verify", "prune", "restore"]) expect(text).toContain(verb);
	});

	it("init makes the key once and says where the identity went", async () => {
		const { deps, lines } = setup();
		expect(await runBackup("init", [], {}, deps)).toBe(0);
		expect(lines[0]).toContain("created an age post-quantum key; identity in the file");
		expect(await runBackup("init", [], {}, deps)).toBe(0);
		expect(lines[2]).toContain("already set up");
	});

	it("create, list, verify, prune and restore work in order", async () => {
		const { deps, paths, lines, errors, root } = setup();
		await runBackup("init", [], {}, deps);
		const db = openDgDb(join(paths.stateDir, "dg.db"));
		db.run("CREATE TABLE note (t TEXT) STRICT");
		db.close();
		lines.length = 0;
		expect(await runBackup("create", [], {}, deps)).toBe(0);
		const file = lines[0];
		expect(file.endsWith("dg-20261212T180000Z.db.age")).toBe(true);
		lines.length = 0;
		expect(await runBackup("list", [], { json: true }, deps)).toBe(0);
		expect(JSON.parse(lines[0])).toHaveLength(1);
		lines.length = 0;
		expect(await runBackup("list", [], {}, deps)).toBe(0);
		expect(lines[0]).toContain("20261212T180000Z  dg  ");
		expect(await runBackup("verify", [], { full: true }, deps)).toBe(0);
		expect(await runBackup("verify", [file], {}, deps)).toBe(0);
		expect(await runBackup("prune", [], { keep: "1" }, deps)).toBe(0);
		const out = join(root, "restored.db");
		expect(await runBackup("restore", [file], { out }, deps)).toBe(0);
		expect(existsSync(out)).toBe(true);
		expect(await runBackup("restore", [file], { out }, deps)).toBe(1);
		expect(errors.at(-1)).toContain("never overwrites");
	});

	it("explains itself in one line when something is missing", async () => {
		const { deps, errors, paths } = setup();
		expect(await runBackup("create", [], {}, deps)).toBe(1);
		expect(errors.at(-1)).toContain("dg backup: no age recipient");
		expect(await runBackup("verify", [], {}, deps)).toBe(1);
		expect(errors.at(-1)).toContain("no backup to verify");
		mkdirSync(paths.configDir, { recursive: true });
		writeFileSync(join(paths.configDir, "age-recipients.txt"), "# none\n");
		expect(await runBackup("verify", ["x"], { full: true }, deps)).toBe(1);
		expect(errors.at(-1)).toContain("no age identity");
		expect(await runBackup("restore", ["x"], { out: "y" }, deps)).toBe(1);
		expect(await runBackup("prune", [], { keep: "0" }, deps)).toBe(1);
		expect(await runBackup("nope", [], {}, deps)).toBe(1);
		expect(errors.at(-1)).toContain("unknown backup verb nope");
	});

	it("says there is nothing to back up when no store exists", async () => {
		const { deps, errors } = setup();
		await runBackup("init", [], {}, deps);
		expect(await runBackup("create", [], {}, deps)).toBe(1);
		expect(errors.at(-1)).toBe("nothing to back up");
	});
});
