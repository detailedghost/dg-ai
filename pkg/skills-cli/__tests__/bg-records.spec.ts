import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listJobs, matchesSession, type JobMeta } from "../src/bg/records";
import { sessionEnv } from "./session-env";
import { bgWorld, until } from "./bg-fixtures";
import { CLI_ENTRY, runCli } from "./module-call";
import { shellCommand } from "@dg/common/node";

setDefaultTimeout(60_000);

let root: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "bg-records-"));
	saved = { AI_STATE_DIR: process.env["AI_STATE_DIR"], AI_SCRATCH_DIR: process.env["AI_SCRATCH_DIR"] };
	process.env["AI_STATE_DIR"] = join(root, "state");
	process.env["AI_SCRATCH_DIR"] = join(root, "scratch");
	mkdirSync(join(root, "state", "bg"), { recursive: true });
});
afterEach(() => {
	for (const [k, v] of Object.entries(saved)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	rmSync(root, { recursive: true, force: true });
});

function writeMeta(id: string, startedAt: string, extra: Record<string, unknown> = {}): void {
	const meta = { id, command: "true", cwd: root, startedAt, logFile: "", statusFile: "", pidFile: "", launcherPid: 2, kind: "shell", ...extra };
	writeFileSync(join(root, "state", "bg", `${id}.meta.json`), JSON.stringify(meta));
	writeFileSync(join(root, "state", "bg", `${id}.status`), "0");
}

describe("bg records", () => {
	test("listJobs filters on the meta session and returns newest first", () => {
		writeMeta("a", "2026-12-08T10:00:00.000Z", { session: "s1" });
		writeMeta("b", "2026-12-08T11:00:00.000Z", { session: "s1" });
		writeMeta("c", "2026-12-08T12:00:00.000Z", { session: "s2" });
		writeMeta("d", "2026-12-08T13:00:00.000Z");
		expect(listJobs({ session: "s1" }).map((j) => j.id)).toEqual(["b", "a"]);
		expect(listJobs().map((j) => j.id)).toEqual(["d", "c", "b", "a"]);
	});

	test("a session of 5 or null matches no filter and does not fail the list", () => {
		writeMeta("n", "2026-12-08T10:00:00.000Z", { session: 5 });
		writeMeta("z", "2026-12-08T11:00:00.000Z", { session: null });
		expect(listJobs({ session: "5" })).toEqual([]);
		expect(listJobs().map((j) => j.id)).toEqual(["z", "n"]);
	});

	test("a job with no session key never matches a session filter", () => {
		const meta = { id: "x", session: undefined } as unknown as JobMeta;
		expect(matchesSession(meta, "s1")).toBe(false);
		expect(matchesSession(meta, undefined)).toBe(true);
	});

	test("a filtered-out job is not read past its meta file", () => {
		writeMeta("other", "2026-12-08T10:00:00.000Z", { session: "s2" });
		rmSync(join(root, "state", "bg", "other.status"));
		writeFileSync(join(root, "state", "bg", "other.pending"), "x");
		expect(listJobs({ session: "s1" })).toEqual([]);
	});

	test("the static import closure of records.ts holds no proxy module and not jobs.ts", async () => {
		const seen = new Set<string>();
		const queue = [join(import.meta.dir, "../src/bg/records.ts")];
		const transpiler = new Bun.Transpiler({ loader: "ts" });
		while (queue.length) {
			const file = queue.pop() as string;
			if (seen.has(file)) continue;
			seen.add(file);
			if (!file.includes("/pkg/skills-cli/src/")) continue;
			for (const imp of transpiler.scanImports(readFileSync(file, "utf8"))) {
				if (!imp.path.startsWith(".")) continue;
				const base = join(file, "..", imp.path);
				const resolved = [base, `${base}.ts`, join(base, "index.ts")].find((p) => existsSync(p) && p.endsWith(".ts"));
				if (resolved) queue.push(resolved);
			}
		}
		const files = [...seen];
		expect(files.some((f) => f.includes("/src/proxy/"))).toBe(false);
		expect(files.some((f) => f.endsWith("/src/bg/jobs.ts"))).toBe(false);
	});
});

describe("dg bg session stamp", () => {
	const world = bgWorld();
	afterEach(() => world.cleanup());
	afterAll(() => world.destroy());

	test("a run under CLAUDE_CODE_SESSION_ID=s1 is stamped and the job sees DG_STAT_SESSION_ID=s1", async () => {
		const cwd = world.dir();
		const job = await world.launch('printf "%s" "$DG_STAT_SESSION_ID"', cwd, [], sessionEnv("s1"));
		expect(job.session).toBe("s1");
		const done = await world.settled(job.id, cwd);
		expect(readFileSync(done.logFile, "utf8")).toBe("s1");
		const listed = await world.json<{ jobs: { id: string }[] }>(["list", "--session", "s1"], cwd);
		expect(listed.jobs.map((j) => j.id)).toContain(job.id);
		const other = await world.json<{ jobs: { id: string }[] }>(["list", "--session", "s2"], cwd);
		expect(other.jobs.map((j) => j.id)).not.toContain(job.id);
	});

	test("DG_STAT_SESSION_ID=outer wins over CODEX_THREAD_ID=inner", async () => {
		const cwd = world.dir();
		const job = await world.launch("true", cwd, [], { ...sessionEnv(), DG_STAT_SESSION_ID: "outer", CODEX_THREAD_ID: "inner" });
		expect(job.session).toBe("outer");
	});

	test("with no session variable the meta has no session key and the job sees none", async () => {
		const cwd = world.dir();
		const job = await world.launch('printf "[%s]" "${DG_STAT_SESSION_ID:-unset}"', cwd, [], sessionEnv());
		expect("session" in job).toBe(false);
		const done = await world.settled(job.id, cwd);
		expect(readFileSync(done.logFile, "utf8")).toBe("[unset]");
	});

	test("--cwd and --session combine, and prune --session never removes an unstamped job", async () => {
		const a = world.dir();
		const b = world.dir();
		const inA = await world.launch("true", a, [], sessionEnv("s1"));
		const inB = await world.launch("true", b, [], sessionEnv("s1"));
		const bare = await world.launch("true", a, [], sessionEnv());
		await until(() => Promise.all([inA, inB, bare].map((j) => world.json(["status", j.id], a))), (js) => js.every((j) => j.state === "done"));
		const both = await world.json<{ jobs: { id: string }[] }>(["list", "--cwd", a, "--session", "s1"], a);
		expect(both.jobs.map((j) => j.id)).toEqual([inA.id]);
		const pruned = await world.json<{ removed: string[] }>(["prune", "--cwd", a, "--session", "s1"], a);
		expect(pruned.removed).toEqual([inA.id]);
		expect(existsSync(join(world.state, "bg", `${bare.id}.meta.json`))).toBe(true);
	});

	test("--session with no value exits 2, and prune without --cwd keeps its usage line", async () => {
		const cwd = world.dir();
		expect((await world.bg(["list", "--session"], cwd)).exitCode).toBe(2);
		expect((await world.bg(["list", "--session", "--cwd"], cwd)).exitCode).toBe(2);
		const prune = await world.bg(["prune", "--session", "s1"], cwd);
		expect(prune.exitCode).toBe(2);
		expect(prune.stderr).toContain("usage: prune --cwd <dir>");
	});

	test("bg update of a job stamped s1 starts a job stamped s1 from another session or none", async () => {
		const cwd = world.dir();
		for (const env of [sessionEnv("s2"), sessionEnv()]) {
			const id = `${Date.now()}-upd${env.CLAUDE_CODE_SESSION_ID || "none"}`;
			const dir = join(world.state, "bg");
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, `${id}.log`), '{"sessionId":"backend-1"}\n');
			writeFileSync(join(dir, `${id}.status`), "0");
			writeFileSync(join(dir, `${id}.meta.json`), JSON.stringify({ id, command: `bun x.ts proxy codex --prompt hi`, cwd, startedAt: new Date().toISOString(), logFile: join(dir, `${id}.log`), statusFile: join(dir, `${id}.status`), pidFile: "", launcherPid: 2, kind: "proxy", proxyBackend: "codex", session: "s1" }));
			const out = await world.json<{ result: string; newJobId: string }>(["update", id, "more"], cwd, env);
			expect(out.result).toBe("resumed");
			const meta = JSON.parse(readFileSync(join(dir, `${out.newJobId}.meta.json`), "utf8"));
			expect(meta.session).toBe("s1");
		}
	});

	test("a job started in s1 that runs dg stat add puts the item in s1 and shows as a bg row while it runs", async () => {
		const cwd = world.dir();
		const add = shellCommand([process.execPath, "run", CLI_ENTRY, "stat", "add", "from the job"]);
		const job = await world.launch(`${add} && sleep 20`, cwd, [], sessionEnv("s1"));
		const view = () => runCli([process.execPath, "run", CLI_ENTRY], ["stat", "checklist"], { cwd, env: world.env(sessionEnv("s1")) });
		const out = await until(async () => (await view()).stdout, (text) => text.includes("from the job"), 20_000);
		expect(out).toContain("  1 ⏳ 1 from the job");
		expect(out).toMatch(/\n  bg 🔄    bg        \S.{0,59} · \d+ m\n/);
		const other = await runCli([process.execPath, "run", CLI_ENTRY], ["stat", "checklist"], { cwd, env: world.env(sessionEnv("s2")) });
		expect(other.stdout).not.toContain("bg 🔄");
		await world.bg(["cancel", job.id], cwd);
	});
});

