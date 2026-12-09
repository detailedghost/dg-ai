import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { statePath } from "@dg/common/node";
import { CLI_ENTRY, runCli } from "./module-call";
import { sessionEnv } from "./session-env";

setDefaultTimeout(30_000);

type Env = Record<string, string>;

function baseEnv(root: string, session?: string): Env {
	return {
		...(process.env as Env),
		HOME: join(root, "home"),
		AI_SCRATCH_DIR: join(root, "scratch"),
		AI_STATE_DIR: join(root, "state"),
		...sessionEnv(session),
	};
}

async function withRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
	const root = mkdtempSync(join(tmpdir(), "dg-stat-cli-"));
	try {
		return await run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function stat(args: string[], env: Env, cwd: string) {
	return runCli(["bun", CLI_ENTRY], ["stat", ...args], { cwd, env });
}

const dbPath = (root: string) => join(root, "state", "stat", "stat.db");

async function json(root: string, env: Env) {
	const run = await stat(["checklist", "--json"], env, root);
	expect(run.exitCode).toBe(0);
	return JSON.parse(run.stdout);
}

describe("dg stat write verbs", () => {
	test("add, add, done 1, add gives open ids [2, 3] and done [1]", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			for (const args of [["add", "A"], ["add", "B"], ["done", "1"], ["add", "C"]]) {
				expect((await stat(args, env, root)).exitCode).toBe(0);
			}
			const out = await json(root, env);
			expect(out.open.map((i: { id: number }) => i.id)).toEqual([2, 3]);
			expect(out.done.map((i: { id: number }) => i.id)).toEqual([1]);
		});
	});

	test("each write verb prints one JSON line with its kind", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			const line = async (args: string[]) => JSON.parse((await stat(args, env, root)).stdout.trim());
			expect(await line(["add", "  A  "])).toEqual({ kind: "checklist-item-added", order: "1", id: 1, text: "A" });
			expect(await line(["status", "1", "running"])).toEqual({ kind: "checklist-item-status", order: "1", id: 1, status: "running" });
			expect(await line(["ask", "1", "--ask", "Reload", "--reply", "go", "--blocking"])).toEqual({ kind: "checklist-item-asked", blocking: true, id: 1 });
			expect(await line(["answer", "1"])).toEqual({ kind: "checklist-item-answered", id: 1 });
			expect(await line(["pin", "1"])).toEqual({ kind: "checklist-item-pinned", id: 1 });
			expect(await line(["unpin", "1"])).toEqual({ kind: "checklist-item-unpinned", id: 1 });
			expect(await line(["done", "#1"])).toEqual({ kind: "checklist-item-done", order: "1", id: 1 });
		});
	});

	test("an ask, its reply word, after links and pins show in --json", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "A"], env, root);
			await stat(["add", "B", "--after", "1", "--ask", "Reload the extension", "--reply", "go", "--blocking"], env, root);
			await stat(["pin", "2"], env, root);
			const item = (await json(root, env)).open[1];
			expect(item).toMatchObject({ id: 2, status: "blocked-user", owner: "user", after: [1], pinned: true, ask: { action: "Reload the extension", reply: "go", blocking: true } });
		});
	});

	test("no session variable: every write verb exits 0, prints no-session and creates no stat.db", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root);
			for (const args of [["add", "A"], ["done", "1"], ["status", "1", "running"], ["ask", "1", "--ask", "x", "--reply", "y"], ["answer", "1"], ["pin", "1"], ["unpin", "1"]]) {
				const run = await stat(args, env, root);
				expect(run.exitCode).toBe(0);
				expect(JSON.parse(run.stdout.trim())).toEqual({ kind: "no-session" });
				expect(run.stderr).toContain("stat: no session id; nothing was written");
			}
			expect(existsSync(dbPath(root))).toBe(false);
		});
	});

	test("DG_STAT_SESSION_ID wins over CODEX_THREAD_ID", async () => {
		await withRoot(async (root) => {
			const env = { ...baseEnv(root), DG_STAT_SESSION_ID: "outer", CODEX_THREAD_ID: "inner" };
			await stat(["add", "A"], env, root);
			expect((await json(root, env)).session.id).toBe("outer");
		});
	});

	test("two sessions never see each other's items", async () => {
		await withRoot(async (root) => {
			await stat(["add", "one"], baseEnv(root, "s1"), root);
			await stat(["add", "two"], baseEnv(root, "s2"), root);
			expect((await json(root, baseEnv(root, "s1"))).open.map((i: { text: string }) => i.text)).toEqual(["one"]);
			expect((await json(root, baseEnv(root, "s2"))).open.map((i: { text: string }) => i.text)).toEqual(["two"]);
		});
	});

	test("5 concurrent adds in one session land with ids 1 to 5", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			const runs = await Promise.all([1, 2, 3, 4, 5].map((n) => stat(["add", `item ${n}`], env, root)));
			expect(runs.every((r) => r.exitCode === 0)).toBe(true);
			expect((await json(root, env)).open.map((i: { id: number }) => i.id).sort()).toEqual([1, 2, 3, 4, 5]);
		});
	});

	test("answer and done with --session act on another session", async () => {
		await withRoot(async (root) => {
			const s1 = baseEnv(root, "s1");
			await stat(["add", "A", "--ask", "x", "--reply", "go", "--blocking"], s1, root);
			await stat(["add", "B"], s1, root);
			await stat(["add", "mine"], baseEnv(root, "s2"), root);
			const before = await json(root, baseEnv(root, "s2"));
			expect((await stat(["answer", "1", "--session", "s1"], baseEnv(root, "s2"), root)).exitCode).toBe(0);
			expect((await stat(["done", "2", "--session", "s1"], baseEnv(root), root)).exitCode).toBe(0);
			const after = await json(root, s1);
			expect(after.open[0].ask).toBeNull();
			expect(after.done.map((i: { id: number }) => i.id)).toEqual([2]);
			expect(await json(root, baseEnv(root, "s2"))).toEqual(before);
		});
	});

	test("--session errors: unknown session exits 1, empty value exits 2, add has no --session", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "A"], env, root);
			const unknown = await stat(["done", "1", "--session", "nope"], env, root);
			expect(unknown.exitCode).toBe(1);
			expect(unknown.stderr).toContain('done: no session "nope" in the ledger');
			const empty = await stat(["done", "1", "--session", ""], env, root);
			expect(empty.exitCode).toBe(2);
			expect(empty.stderr).toContain("--session requires a session id");
			const add = await stat(["add", "X", "--session", "s1"], env, root);
			expect(add.exitCode).not.toBe(0);
			expect((await json(root, env)).open).toHaveLength(1);
			const db = new Database(dbPath(root));
			expect((db.query("SELECT count(*) AS n FROM sessions WHERE id = 'nope'").get() as { n: number }).n).toBe(0);
			db.close();
		});
	});

	test("usage errors exit 2 and bad values exit 1", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			expect((await stat(["add", "A", "--ask", "x"], env, root)).exitCode).toBe(2);
			expect((await stat(["add", "A", "--reply", "x"], env, root)).exitCode).toBe(2);
			expect((await stat(["add", "A", "--blocking"], env, root)).exitCode).toBe(2);
			expect((await stat(["add", "A", "--ask", "x", "--reply", "y", "--status", "blocked-user"], env, root)).exitCode).toBe(2);
			const eta = await stat(["add", "A", "--eta", "~3 hr"], env, root);
			expect(eta.exitCode).toBe(1);
			expect(eta.stderr).toContain('--eta must be one of <5 min, ~15 min, ~30 min, ~1 hr, >1 hr, unknown, got "~3 hr"');
			expect((await stat(["add", "A", "--kind", "bug"], env, root)).exitCode).toBe(1);
			expect((await stat(["status", "1", "blocked"], env, root)).exitCode).toBe(1);
		});
	});

	test("a reply clash, an ambiguous match and a bad --after exit 1 and add nothing", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "fix phone", "--ask", "x", "--reply", "go"], env, root);
			await stat(["add", "fix docs"], env, root);
			const clash = await stat(["add", "X", "--ask", "Y", "--reply", "go"], env, root);
			expect(clash.exitCode).toBe(1);
			expect(clash.stderr).toContain('reply word "go" is already used by open ask 1');
			const ambiguous = await stat(["done", "fix"], env, root);
			expect(ambiguous.exitCode).toBe(1);
			expect(ambiguous.stderr).toContain("  1 fix phone");
			expect((await stat(["add", "Z", "--after", "9"], env, root)).exitCode).toBe(1);
			expect((await json(root, env)).open).toHaveLength(2);
		});
	});

	test("legacy aliases: --status blocked-user stores a blocking ask, --at and --under are ignored, archive does nothing", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "Approve the batch", "--status", "blocked-user"], env, root);
			const at = await stat(["add", "B", "--at", "1"], env, root);
			expect(at.stderr).toContain("stat add: --at is ignored");
			const under = await stat(["add", "C", "--under", "1"], env, root);
			expect(under.stderr).toContain("stat add: --under is ignored");
			const archive = await stat(["archive", "--json"], env, root);
			expect(archive.exitCode).toBe(0);
			expect(JSON.parse(archive.stdout.trim())).toEqual({ kind: "checklist-archive", moved: 0, openChildren: 0, archive: null });
			const out = await json(root, env);
			expect(out.open[0]).toMatchObject({ status: "blocked-user", owner: "user", ask: { blocking: true } });
			expect(out.open.map((i: { id: number }) => i.id)).toEqual([1, 2, 3]);
		});
	});

	test("checklist with no session prints nothing on stdout for the default view and no-session JSON", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root);
			const plain = await stat(["checklist"], env, root);
			expect(plain.exitCode).toBe(0);
			expect(plain.stdout).toBe("");
			expect(plain.stderr).toContain("stat: no session id; nothing to show");
			expect(JSON.parse((await stat(["checklist", "--json"], env, root)).stdout)).toEqual({ kind: "no-session", open: [], done: [], total: null, session: null });
		});
	});

	test("checklist --json for a session with no row", async () => {
		await withRoot(async (root) => {
			expect(await json(root, baseEnv(root, "s9"))).toEqual({ open: [], done: [], total: null, session: { id: "s9", repo: null, startedAt: null, lastSeenAt: null } });
		});
	});

	test("a newer database: every verb exits 0, prints the newer line and changes no row", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			mkdirSync(dirname(dbPath(root)), { recursive: true });
			const raw = new Database(dbPath(root), { create: true });
			raw.run("PRAGMA user_version = 99");
			raw.close();
			const add = await stat(["add", "A"], env, root);
			expect(add.exitCode).toBe(0);
			expect(JSON.parse(add.stdout.trim())).toEqual({ kind: "stat-db-newer" });
			expect(add.stderr).toContain("stat: stat.db was written by a newer dg; run dg upgrade");
			expect(JSON.parse((await stat(["checklist", "--json"], env, root)).stdout)).toEqual({ kind: "stat-db-newer", open: [], done: [], total: null, session: null });
			const prune = await stat(["prune"], env, root);
			expect(prune.exitCode).toBe(0);
			expect(prune.stdout.trim()).toBe("stat prune: skipped; stat.db was written by a newer dg");
			expect((await stat(["prune", "--dry-run"], baseEnv(root), root)).exitCode).toBe(0);
		});
	});

	test("prune --dry-run with no stat.db and no session prints zeros and creates no file", async () => {
		await withRoot(async (root) => {
			const run = await stat(["prune", "--dry-run"], baseEnv(root), root);
			expect(run.exitCode).toBe(0);
			expect(run.stdout.trim()).toBe("stat prune: would remove 0 session(s), 0 event(s), 0 item(s)");
			expect(existsSync(dbPath(root))).toBe(false);
			const asJson = await stat(["prune", "--json"], baseEnv(root), root);
			expect(JSON.parse(asJson.stdout)).toEqual({ kind: "stat-prune", dryRun: false, sessions: 0, events: 0, items: 0 });
		});
	});

	test("prune removes a session idle 31 days", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "old");
			await stat(["add", "A"], env, root);
			const db = new Database(dbPath(root));
			db.query("UPDATE sessions SET last_activity_at = ?").run(Date.now() - 31 * 24 * 60 * 60 * 1000);
			db.close();
			const run = await stat(["prune"], baseEnv(root), root);
			expect(run.stdout.trim()).toBe("stat prune: removed 1 session(s), 0 event(s), 0 item(s)");
		});
	});
});

describe("dg stat checklist.md migration", () => {
	function seedChecklist(root: string): string {
		const saved = process.env["AI_STATE_DIR"];
		process.env["AI_STATE_DIR"] = join(root, "state");
		try {
			const file = statePath("stat", "checklist.md", { cwd: root });
			writeFileSync(file, "1. ⏳ old item\n");
			writeFileSync(join(dirname(file), "checklist.bak-20261025"), "x");
			return dirname(file);
		} finally {
			if (saved === undefined) delete process.env["AI_STATE_DIR"];
			else process.env["AI_STATE_DIR"] = saved;
		}
	}

	test("the first write renames checklist.md and imports nothing; a read renames nothing", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			const dir = seedChecklist(root);
			await stat(["checklist"], env, root);
			expect(existsSync(join(dir, "checklist.md"))).toBe(true);
			await stat(["add", "new"], env, root);
			const names = readdirSync(dir);
			expect(names.some((n) => /^checklist\.migrated-\d{4}-\d{2}-\d{2}\.md$/.test(n))).toBe(true);
			expect(names).not.toContain("checklist.md");
			expect(names.some((n) => n.startsWith("checklist.bak"))).toBe(false);
			expect((await json(root, env)).open.map((i: { text: string }) => i.text)).toEqual(["new"]);
		});
	});

	test("5 concurrent first writes with a checklist.md all exit 0 and leave one migrated file", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			const dir = seedChecklist(root);
			const runs = await Promise.all([1, 2, 3, 4, 5].map((n) => stat(["add", `item ${n}`], env, root)));
			expect(runs.map((r) => r.exitCode)).toEqual([0, 0, 0, 0, 0]);
			expect(readdirSync(dir).filter((n) => n.startsWith("checklist.migrated-"))).toHaveLength(1);
		});
	});

	test("a write on a newer database leaves checklist.md in place", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			const dir = seedChecklist(root);
			const raw = new Database(dbPath(root), { create: true });
			raw.run("PRAGMA user_version = 99");
			raw.close();
			expect((await stat(["add", "A"], env, root)).exitCode).toBe(0);
			expect(existsSync(join(dir, "checklist.md"))).toBe(true);
		});
	});
});

describe("dg stat session repo", () => {
	test("a first write from a linked worktree stores the main worktree path", async () => {
		await withRoot(async (root) => {
			const main = join(root, "main");
			mkdirSync(main);
			const git = (args: string[], cwd: string) => Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
			git(["init", "-q", "-b", "main"], main);
			git(["commit", "-q", "--allow-empty", "-m", "init"], main);
			git(["worktree", "add", "-q", join(root, "wt")], main);
			const env = baseEnv(root, "s1");
			expect((await stat(["add", "A"], env, join(root, "wt"))).exitCode).toBe(0);
			const db = new Database(dbPath(root));
			const repo = (db.query("SELECT repo FROM sessions").get() as { repo: string }).repo;
			db.close();
			expect(realpathSync(repo)).toBe(realpathSync(main));
		});
	});
});

describe("dg stat views and log", () => {
	const seen = (root: string, id: string) => {
		const db = new Database(dbPath(root));
		const row = db.query("SELECT last_seen_at AS seen FROM sessions WHERE id = ?").get(id) as { seen: number | null };
		db.close();
		return row.seen;
	};

	test("the default view and --plain set last_seen_at; --long and --json leave it", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "A"], env, root);
			await stat(["checklist", "--json"], env, root);
			await stat(["checklist", "--long"], env, root);
			expect(seen(root, "s1")).toBeNull();
			await stat(["checklist"], env, root);
			const first = seen(root, "s1");
			expect(first).not.toBeNull();
			await Bun.sleep(5);
			await stat(["checklist", "--plain"], env, root);
			expect((seen(root, "s1") ?? 0) > (first ?? 0)).toBe(true);
		});
	});

	test("a second default view has no SINCE block; --json between views does not reset it", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "A"], env, root);
			const first = (await stat(["checklist"], env, root)).stdout;
			expect(first).toContain("SINCE YOU LAST LOOKED (never)");
			await stat(["checklist", "--json"], env, root);
			const second = (await stat(["checklist"], env, root)).stdout;
			expect(second).not.toContain("SINCE");
		});
	});

	test("checklist --session and log --session read another session; unknown ids exit 1", async () => {
		await withRoot(async (root) => {
			await stat(["add", "old work", "--ask", "Approve", "--reply", "ok", "--blocking"], baseEnv(root, "old"), root);
			const env = baseEnv(root, "new");
			const board = await stat(["checklist", "--session", "old"], env, root);
			expect(board.exitCode).toBe(0);
			expect(board.stdout).toContain("  1 👉 Approve");
			expect(board.stdout.trimEnd().split("\n").at(-1)).toBe('Reply: ok · full day: dg stat log --session old');
			const log = await stat(["log", "--session", "old"], env, root);
			expect(log.stdout).toMatch(/^\d\d:\d\d ➕ 1 old work\n$/);
			const missing = await stat(["checklist", "--session", "nope"], env, root);
			expect(missing.exitCode).toBe(1);
			expect(missing.stderr).toContain('checklist: no session "nope" in the ledger');
			const missingLog = await stat(["log", "--session", "nope"], env, root);
			expect(missingLog.exitCode).toBe(1);
			expect(missingLog.stderr).toContain('log: no session "nope" in the ledger');
		});
	});

	test("a new session shows the older line and loses it once the ask is answered", async () => {
		await withRoot(async (root) => {
			await stat(["add", "old work", "--ask", "Approve", "--reply", "ok", "--blocking"], baseEnv(root, "old"), root);
			await Bun.sleep(5);
			const env = baseEnv(root, "new");
			await stat(["add", "mine"], env, root);
			const before = (await stat(["checklist"], env, root)).stdout;
			expect(before.trimEnd().split("\n").at(-1)).toBe(
				"Older sessions in this repo: 1 open ask(s) you must act on · dg stat checklist --session old · close with dg stat answer <ask id> --session old",
			);
			expect((await stat(["answer", "1", "--session", "old"], env, root)).exitCode).toBe(0);
			expect((await stat(["checklist"], env, root)).stdout).not.toContain("Older sessions");
		});
	});

	test("log is read-only and prints No events yet. for a session with none", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "A"], env, root);
			await stat(["log"], env, root);
			expect(seen(root, "s1")).toBeNull();
			const none = await stat(["log"], baseEnv(root, "s2"), root);
			expect(none.stdout).toBe("No events yet.\n");
			const noSession = await stat(["log"], baseEnv(root), root);
			expect(noSession.exitCode).toBe(0);
			expect(noSession.stdout).toBe("");
			expect(noSession.stderr).toContain("stat: no session id; nothing to show");
		});
	});

	test("--long prints the id in ORDER and done rows first", async () => {
		await withRoot(async (root) => {
			const env = baseEnv(root, "s1");
			await stat(["add", "first"], env, root);
			await stat(["add", "second"], env, root);
			await stat(["done", "2"], env, root);
			const rows = (await stat(["checklist", "--long"], env, root)).stdout.trim().split("\n").slice(1);
			expect(rows.map((r) => r.split("\t").slice(0, 3).join(" "))).toEqual(["2 - done", "1 agent queued"]);
			await stat(["done", "1"], env, root);
			expect((await json(root, env)).open).toEqual([]);
		});
	});

	test("a session row with no items prints No checklist yet", async () => {
		await withRoot(async (root) => {
			expect((await stat(["checklist"], baseEnv(root, "s1"), root)).stdout).toBe('No checklist yet. Add one with: dg stat add "<text>"\n');
		});
	});
});

