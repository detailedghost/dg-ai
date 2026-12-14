import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { copyFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { Database } from "bun:sqlite";
import { buildAad, type CipherBox } from "../../src/crypto/envelope";
import { ChatStore } from "../../src/store";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const TEST_PROJECT = join(ROOT, "native", "tests", "Dg.Daemon.Tests");
const INTEROP_VARIABLE = "DG_DAEMON_INTEROP_DIR";

const preset = process.env[INTEROP_VARIABLE];
const presetUsable = Boolean(preset && existsSync(join(preset, "overwatch")));
const dotnetPath = Bun.which("dotnet");
const available = presetUsable || dotnetPath !== null;

let interopRoot = "";
let ownsInterop = false;
const homes: string[] = [];

beforeAll(async () => {
	if (presetUsable) {
		interopRoot = preset as string;
		return;
	}
	if (!dotnetPath) return;
	interopRoot = mkdtempSync(join(tmpdir(), "dg-overwatch-interop-"));
	ownsInterop = true;
	const child = Bun.spawn([dotnetPath, "run", "-c", "Release", "--", "-class", "Dg.Daemon.Tests.Overwatch.OverwatchInteropWriterTests"], {
		cwd: TEST_PROJECT,
		env: { ...process.env, [INTEROP_VARIABLE]: interopRoot },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	if (code !== 0) throw new Error(`the C# overwatch interop writer failed with ${code}\n${out}\n${err}`);
}, 600_000);

afterAll(() => {
	for (const home of homes) rmSync(home, { recursive: true, force: true });
	if (ownsInterop) rmSync(interopRoot, { recursive: true, force: true });
});

describe.skipIf(!available)("an overwatch board that the C# store wrote", () => {
	it("is read by the Bun ChatStore with the lane, the merge of today and the launch time", async () => {
		const dgHome = mkdtempSync(join(tmpdir(), "dg-csharp-overwatch-"));
		homes.push(dgHome);
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
		mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
		mkdirSync(dirname(paths.keyPath), { recursive: true });
		copyFileSync(join(interopRoot, "overwatch", "daemon.db"), paths.dbPath);
		copyFileSync(join(interopRoot, "overwatch", "key"), paths.keyPath);
		chmodSync(paths.keyPath, 0o600);

		const store = await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file" } });
		try {
			const board = store.getBoard();
			expect(board.lanes).toMatchObject([{ chat: "print", task: "Prepare launch collateral", stage: "review", kind: "chat", next: "Approve copy", publisher: "print-agent" }]);
			expect(board.merges).toMatchObject([{ mr: "!298", title: "Launch checklist" }]);
			expect(board.goLive).toBe("2026-10-24T14:00:00.000Z");
			expect(board.goNoGo).toBeUndefined();
		} finally {
			store.close();
		}
	});

	it("accepts a further Bun write to the C# lane and keeps one row for it", async () => {
		const dgHome = mkdtempSync(join(tmpdir(), "dg-csharp-overwatch-"));
		homes.push(dgHome);
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
		mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
		mkdirSync(dirname(paths.keyPath), { recursive: true });
		copyFileSync(join(interopRoot, "overwatch", "daemon.db"), paths.dbPath);
		copyFileSync(join(interopRoot, "overwatch", "key"), paths.keyPath);
		chmodSync(paths.keyPath, 0o600);

		const store = await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file" } });
		try {
			store.upsertLane({ chat: "print", stage: "merge", publisher: "print-agent" });

			expect(store.getBoard().lanes).toMatchObject([{ chat: "print", stage: "merge", task: "Prepare launch collateral" }]);
		} finally {
			store.close();
		}
	});

	it("holds a command_invocations row whose argv, stdout and stderr the Bun cipher box opens under the Bun AAD", async () => {
		const dgHome = mkdtempSync(join(tmpdir(), "dg-csharp-overwatch-"));
		homes.push(dgHome);
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
		mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
		mkdirSync(dirname(paths.keyPath), { recursive: true });
		copyFileSync(join(interopRoot, "overwatch", "daemon.db"), paths.dbPath);
		copyFileSync(join(interopRoot, "overwatch", "key"), paths.keyPath);
		chmodSync(paths.keyPath, 0o600);

		const store = await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file" } });
		try {
			const box = (store as unknown as { cipherBox: CipherBox }).cipherBox;
			const formatVersion = store.cryptoMeta().formatVersion;
			const db = new Database(paths.dbPath, { readonly: true });
			try {
				const row = db.query("SELECT * FROM command_invocations WHERE id = 'invocation-interop'").get() as Record<string, Uint8Array | string | number>;
				const open = (column: string, domain: string): string =>
					box
						.decryptRecord(
							Buffer.from(row[`${column}_ciphertext`] as Uint8Array),
							Buffer.from(row[`${column}_iv`] as Uint8Array),
							Buffer.from(row[`${column}_tag`] as Uint8Array),
							buildAad({ domain, sessionId: row.session_id as string, rowId: row.id as string, formatVersion }),
						)
						.toString("utf8");

				expect(JSON.parse(open("argv", "command-argv"))).toEqual(["tool", "--", "hello"]);
				expect(open("stdout", "command-stdout")).toBe("out:hello\n");
				expect(open("stderr", "command-stderr")).toBe("warn\n");
				expect(row.truncated).toBe(0);
				expect(row.label).toBe("Tool");
			} finally {
				db.close();
			}
		} finally {
			store.close();
		}
	});
});
