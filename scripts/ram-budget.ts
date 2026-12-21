#!/usr/bin/env bun
/** Peak RSS of a compiled dg per command and per long-running process, checked against budgets. */
import { Database } from "bun:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { evictFromPageCache } from "@dg/common/node/page-cache";
import { readSmapsRollup } from "@dg/common/node/proc-memory";
import { type Budgets, budgetMismatch, type CaseBudget, gateExit, judge, MB, parseBudgets, type Sample, summarize, summarizeIdle } from "./ram-budget/judge";

const ROOT = resolve(import.meta.dir, "..");

type Ctx = { dg: string; home: string; work: string; env: Record<string, string>; phone?: Phone };
type Phone = { relay: string; a: Record<string, string>; b: Record<string, string>; others: Record<string, string>[] };
type Case = {
	name: string;
	long?: boolean;
	phone?: boolean;
	ungated?: boolean;
	measure(ctx: Ctx): Promise<Sample>;
};

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		dg: { type: "string" },
		layout: { type: "string" },
		gate: { type: "boolean", default: false },
		only: { type: "string" },
		idle: { type: "string", default: "5" },
		runs: { type: "string", default: "3" },
		"latency-runs": { type: "string", default: "50" },
		backlog: { type: "string", default: "100" },
		"fresh-binary": { type: "boolean", default: false },
		json: { type: "string" },
		budgets: { type: "string", default: join(ROOT, "scripts", "ram-budgets.json") },
		env: { type: "string", multiple: true, default: [] },
	},
});
const USAGE = [
	"usage: bun scripts/ram-budget.ts --dg <compiled dg>",
	"  [--gate] [--only a,b] [--idle s] [--runs n] [--latency-runs n] [--backlog n] [--fresh-binary] [--layout dir] [--env K=V] [--budgets file] [--json file]",
	"  a native dg needs --layout <dir with dg-core> for cases that run CLI verbs, such as daemon with 15 jobs",
].join("\n");

function usageError(detail: string): never {
	console.error(`${detail}\n${USAGE}`);
	process.exit(2);
}

function wholeNumber(raw: string | undefined, flag: string, min: number): number {
	const value = Number(raw);
	if (!Number.isInteger(value) || value < min) {
		usageError(`${flag} must be a whole number of ${min} or more, got "${raw}"`);
	}
	return value;
}

function envPair(pair: string): [string, string] {
	const split = pair.indexOf("=");
	if (split < 1) usageError(`--env must be KEY=VALUE, got "${pair}"`);
	return [pair.slice(0, split), pair.slice(split + 1)];
}

if (process.platform === "win32") usageError("ram-budget runs on Linux and macOS only");
if (!values.dg) usageError("--dg is required");
const DG = resolve(values.dg);
const IDLE_MS = wholeNumber(values.idle, "--idle", 0) * 1000;
const RUNS = wholeNumber(values.runs, "--runs", 1);
const LATENCY_RUNS = wholeNumber(values["latency-runs"], "--latency-runs", 1);
const BACKLOG = wholeNumber(values.backlog, "--backlog", 1);
const EXTRA_ENV = Object.fromEntries((values.env ?? []).map(envPair));
const SEEDS_HOME = new Set(["daemon idle on a live home", "backup create"]);
const BUDGETS: Budgets = loadBudgets(resolve(values.budgets as string));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function loadBudgets(file: string): Budgets {
	try {
		return parseBudgets(readFileSync(file, "utf8"), file);
	} catch (error) {
		return usageError(error instanceof Error ? error.message : String(error));
	}
}

function fencedEnv(root: string, port: number): Record<string, string> {
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const keep = ["PATH", "LANG", "TERM", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"];
	const base = Object.fromEntries(keep.flatMap((name) => (process.env[name] ? [[name, process.env[name] as string]] : [])));
	return {
		...base,
		HOME: home,
		USERPROFILE: home,
		DG_HOME: join(root, "dg"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		XDG_RUNTIME_DIR: join(root, "run"),
		AI_SCRATCH_DIR: join(root, "scratch"),
		AI_STATE_DIR: join(root, "state"),
		DG_PATH_FENCE: root,
		DG_KEY_SOURCE: "file",
		DG_DB_MIGRATE: "0",
		DG_PORT: String(port),
		DG_SKILLS_DIR: join(ROOT, "plugins", "dg", "skills"),
		NO_COLOR: "1",
		...EXTRA_ENV,
	};
}

function memory(pid: number): { hwm: number; rss: number; anon: number; pss: number } | undefined {
	try {
		const kb = (text: string, name: string) => Number(text.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1] ?? 0) * 1024;
		const status = readFileSync(`/proc/${pid}/status`, "utf8");
		const rollup = readSmapsRollup(pid);
		if (!rollup) return undefined;
		return { hwm: kb(status, "VmHWM"), rss: kb(status, "VmRSS"), anon: rollup.anonKb * 1024, pss: rollup.pssKb * 1024 };
	} catch {
		return undefined;
	}
}

async function idle(pid: number, label: string): Promise<number> {
	let peak = 0;
	const every = Math.min(IDLE_MS, 30_000);
	for (let waited = 0; waited < IDLE_MS; waited += every) {
		await sleep(every);
		const now = memory(pid);
		if (now) peak = Math.max(peak, now.hwm, now.rss);
		if (IDLE_MS > 30_000 && now) console.error(`  ${label} +${(waited + every) / 1000}s rss ${fmt(now.rss)} anon ${fmt(now.anon)} pss ${fmt(now.pss)} hwm ${fmt(now.hwm)}`);
	}
	return peak;
}

const PEAK_PY = [
	"import os, sys, time",
	"null = os.open(os.devnull, os.O_WRONLY)",
	"started = time.monotonic()",
	"pid = os.posix_spawn(sys.argv[1], sys.argv[1:], os.environ, file_actions=[(os.POSIX_SPAWN_DUP2, null, 1), (os.POSIX_SPAWN_DUP2, null, 2)])",
	"_, status, usage = os.wait4(pid, 0)",
	"print(usage.ru_maxrss * (1 if sys.platform == 'darwin' else 1024), (time.monotonic() - started) * 1000)",
].join("\n");

async function once(bin: string, args: string[], ctx: Ctx, opts: { cwd?: string; stdin?: string; env?: Record<string, string> } = {}): Promise<Sample> {
	const child = Bun.spawn(["python3", "-I", "-c", PEAK_PY, bin, ...args], {
		cwd: opts.cwd ?? ctx.work,
		env: opts.env ?? ctx.env,
		stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
		stdout: "pipe",
		stderr: "inherit",
	});
	const output = (await new Response(child.stdout).text()).trim();
	const [peak = Number.NaN, rawMs = 0] = output.split(" ").map(Number);
	const code = await child.exited;
	if (code !== 0 || !Number.isFinite(peak) || peak <= 0) {
		throw new Error(`could not measure dg ${args.join(" ")}: python exited ${code}, printed "${output}"`);
	}
	return { peak, ms: Number.isFinite(rawMs) ? rawMs : 0 };
}

async function median(run: () => Promise<Sample>, runs: number): Promise<Sample> {
	const samples: Sample[] = [];
	for (let i = 0; i < runs; i++) samples.push(await run());
	return summarize(samples);
}

type CommandOpts<T = unknown> = {
	cwd?: (ctx: Ctx) => string;
	stdin?: string;
	env?: Record<string, string>;
	setup?: (ctx: Ctx) => T | Promise<T>;
	teardown?: (ctx: Ctx, state: T) => void | Promise<void>;
};

function command<T = unknown>(name: string, args: string[], opts: CommandOpts<T> = {}): Case {
	const runs = BUDGETS.cases[name]?.msBudget === undefined ? RUNS : Math.max(RUNS, LATENCY_RUNS);
	return {
		name,
		measure: async (base) => {
			const ctx = opts.env ? { ...base, env: { ...base.env, ...opts.env } } : base;
			const state = (await opts.setup?.(ctx)) as T;
			try {
				return await median(() => once(ctx.dg, args, ctx, { cwd: opts.cwd?.(ctx), stdin: opts.stdin }), runs);
			} finally {
				await opts.teardown?.(ctx, state);
			}
		},
	};
}

function runDg(ctx: Ctx, args: string[]): string {
	const result = spawnSync(ctx.dg, args, { cwd: ctx.work, env: ctx.env, encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`seed command dg ${args.join(" ")} exited ${result.status}: ${(result.stderr ?? "").trim()}`);
	}
	return result.stdout ?? "";
}

const STAT_SEED: string[][] = [
	["stat", "add", "running one", "--status", "running"],
	["stat", "add", "running two", "--status", "running"],
	["stat", "add", "queued one"],
	["stat", "add", "queued two"],
	["stat", "add", "blocking ask", "--ask", "Reload the extension", "--reply", "go", "--blocking"],
	["stat", "add", "optional ask", "--ask", "Pick a design", "--reply", "ok"],
];

function seedStatLedger(ctx: Ctx): { jobId: string } {
	for (const args of STAT_SEED) runDg(ctx, args);
	const job = JSON.parse(runDg(ctx, ["bg", "run", "sleep 120"]) || "{}") as { id?: string };
	if (!job.id) throw new Error("seed command dg bg run printed no job id");
	try {
		runDg(ctx, ["stat", "checklist"]);
	} catch (error) {
		stopSeedJob(ctx, { jobId: job.id });
		throw error;
	}
	return { jobId: job.id };
}

function stopSeedJob(ctx: Ctx, state: { jobId: string } | undefined): void {
	if (!state?.jobId) return;
	spawnSync(ctx.dg, ["bg", "cancel", state.jobId], { cwd: ctx.work, env: ctx.env });
	const status = spawnSync(ctx.dg, ["bg", "status", state.jobId], { cwd: ctx.work, env: ctx.env, encoding: "utf8" });
	const job = JSON.parse(status.stdout || "{}") as { state?: string };
	if (job.state === "running") throw new Error(`seed bg job ${state.jobId} is still running after cancel`);
}

function assertNativeExe(pid: number, dg: string): void {
	const actual = readlinkSync(`/proc/${pid}/exe`);
	const expected = realpathSync(dg);
	if (actual !== expected) throw new Error(`exe check failed: /proc/${pid}/exe is ${actual}, not the native dg at ${expected}`);
}

async function serve(
	ctx: Ctx,
	args: string[],
	opts: { env?: Record<string, string>; ready?: (ctx: Ctx) => Promise<void>; drive?: (ctx: Ctx) => Promise<void>; exe?: boolean; readyMs?: boolean } = {},
): Promise<Sample & { growth: number }> {
	const started = performance.now();
	const child = spawn(ctx.dg, args, { cwd: ctx.work, env: opts.env ?? ctx.env, stdio: "ignore" });
	const pid = child.pid as number;
	const exited = () => child.exitCode !== null || child.signalCode !== null;
	try {
		await (opts.ready?.(ctx) ?? sleep(3000));
		const readyMs = performance.now() - started;
		if (opts.exe) assertNativeExe(pid, ctx.dg);
		await opts.drive?.(ctx);
		const before = memory(pid);
		if (!before) throw new Error(`cannot measure dg ${args.join(" ")} before idle`);
		const observed = await idle(pid, args.join(" "));
		const end = memory(pid);
		if (!end || exited()) throw new Error(`dg ${args.join(" ")} exited early with ${child.exitCode ?? child.signalCode}`);
		// Linux can report a lower VmHWM after reclaim. Keep peaks we already observed.
		const peak = Math.max(before.hwm, before.rss, observed, end.hwm, end.rss);
		return { peak, idle: end.rss, anon: end.anon, pss: end.pss, growth: end.rss - before.rss, ms: opts.readyMs ? readyMs : performance.now() - started };
	} finally {
		child.kill("SIGTERM");
		await new Promise((done) => (exited() ? done(undefined) : child.once("exit", done)));
	}
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await check()) return;
		await sleep(100);
	}
	throw new Error("timed out waiting for a dg process to be ready");
}

function run(ctx: Ctx, args: string[], env = ctx.env): string {
	const result = spawnSync(ctx.dg, args, { cwd: ctx.work, env, encoding: "utf8", timeout: 60_000 });
	if (result.status !== 0) throw new Error(`dg ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
	return result.stdout;
}

const OTHER_NAMES = ["carol", "dave", "erin"];

async function setupPhone(ctx: Ctx, root: string): Promise<{ phone: Phone; stop: () => void } | undefined> {
	const certDir = join(root, "tls");
	mkdirSync(certDir, { recursive: true });
	const cert = join(certDir, "cert.pem");
	const key = join(certDir, "key.pem");
	const made = spawnSync("openssl", [
		"req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert,
		"-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
	]);
	if (made.status !== 0) return undefined;
	const relayProcess = spawn(process.execPath, [join(import.meta.dir, "ram-budget", "relay.ts"), cert, key], { stdio: ["ignore", "pipe", "inherit"] });
	const relay = await new Promise<string>((done, fail) => {
		relayProcess.stdout.once("data", (chunk: Buffer) => done(chunk.toString().trim()));
		relayProcess.once("exit", () => fail(new Error("the test relay exited")));
	});
	const side = (name: string, port: number) => ({ ...fencedEnv(join(root, name), port), NODE_EXTRA_CA_CERTS: cert });
	const others = OTHER_NAMES.map((name, index) => side(`phone-${name}`, 47_413 + index));
	const phone: Phone = { relay, a: side("phone-a", 47_411), b: side("phone-b", 47_412), others };
	const contacts = [["bob", phone.b] as const, ...OTHER_NAMES.map((name, index) => [name, others[index] ?? phone.b] as const)];
	try {
		run(ctx, ["phone", "number", "--as", "alice", "--relay", relay], phone.a);
		for (const [name, env] of contacts) {
			run(ctx, ["phone", "number", "--as", name, "--relay", relay], env);
			const invite = run(ctx, ["phone", "invite", "--name", name], phone.a).trim().split("\n").at(-1) as string;
			const { card } = JSON.parse(invite) as { card: string };
			run(ctx, ["phone", "accept", "--name", "alice", card, "hello"], env);
		}
		const admitting = spawn(ctx.dg, ["phone", "listen"], { cwd: ctx.work, env: phone.a, stdio: "ignore" });
		try {
			await waitFor(() => contacts.every(([name]) => run(ctx, ["phone", "contacts"], phone.a).includes(`"+${name}"`)), 60_000);
		} finally {
			admitting.kill("SIGTERM");
			await new Promise((done) => (admitting.exitCode !== null || admitting.signalCode !== null ? done(undefined) : admitting.once("exit", done)));
		}
		run(ctx, ["phone", "group", "new", "#team", "+bob", "+carol", "+dave", "+erin"], phone.a);
	} catch (error) {
		relayProcess.kill();
		throw error;
	}
	return { phone, stop: () => relayProcess.kill() };
}

const BURST = 20;

async function burst(ctx: Ctx): Promise<void> {
	const phone = ctx.phone as Phone;
	for (let i = 0; i < BURST; i++) run(ctx, ["phone", "text", "+alice", `burst message ${i} with a little text in it`], phone.b);
	await sleep(2000);
}

const pending = (ctx: Ctx): number =>
	(JSON.parse(run(ctx, ["phone", "status"], ctx.phone?.a)) as { pending_voicemail: number }).pending_voicemail;

function listener(name: string, drive?: (ctx: Ctx) => Promise<void>): Case {
	return {
		name,
		long: true,
		phone: true,
		measure: (ctx) =>
			serve(ctx, ["phone", "listen"], {
				env: ctx.phone?.a,
				ready: () => waitFor(() => run(ctx, ["phone", "status"], ctx.phone?.a).includes('"listener":{')),
				drive,
			}),
	};
}

function catchUp(name: string): Case {
	return {
		name,
		long: true,
		phone: true,
		measure: (ctx) => {
			const phone = ctx.phone as Phone;
			const senders = [phone.b, ...phone.others];
			const before = pending(ctx);
			for (let i = 0; i < BACKLOG; i++) {
				const text = `backlog message ${i}: ${"a realistic line of chat text. ".repeat(1 + (i % 6))}`;
				run(ctx, ["phone", "text", "+alice", text], senders[i % senders.length]);
			}
			return serve(ctx, ["phone", "listen"], {
				env: phone.a,
				ready: () => waitFor(() => pending(ctx) >= before + BACKLOG, 180_000),
			});
		},
	};
}

function freePort(): number {
	const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
	const port = probe.port as number;
	probe.stop(true);
	return port;
}

const onDaemonPort = (ctx: Ctx): Ctx => ({ ...ctx, env: { ...ctx.env, DG_PORT: EXTRA_ENV.DG_PORT ?? String(freePort()) } });

function healthzReady(ctx: Ctx): Promise<void> {
	const authority = `127.0.0.1:${ctx.env.DG_PORT}`;
	return waitFor(async () => {
		try {
			const response = await fetch(`http://${authority}/healthz`, { headers: { Host: authority }, signal: AbortSignal.timeout(2000) });
			return response.status === 200;
		} catch {
			return false;
		}
	});
}

async function measureIdleDaemon(ctx: Ctx, label = "daemon idle", extraEnv: Record<string, string> = {}): Promise<Sample> {
	const samples = [];
	for (let i = 1; i <= RUNS; i++) {
		// Start each daemon with the same seed. Leave the original home for the last
		// run so the following jobs case still sees an initialized daemon database.
		let run = ctx;
		if (i < RUNS) {
			const root = join(ctx.home, `idle-${i}`);
			cpSync(join(ctx.home, "main"), root, { recursive: true });
			run = { ...ctx, env: { ...fencedEnv(root, 47_401), ...extraEnv } };
		}
		const sample = await serve(onDaemonPort(run), ["daemon", "serve"], { ready: healthzReady, exe: true, readyMs: true });
		console.error(`  ${label} ${i}/${RUNS} peak ${fmt(sample.peak)} growth ${fmt(sample.growth)}`);
		samples.push(sample);
	}
	return summarizeIdle(samples);
}

async function ageIdentityFile(root: string): Promise<{ file: string; recipient: string }> {
	const { generateIdentity } = await import("../pkg/dg-daemon/src/dgdb/age-lib");
	const made = await generateIdentity();
	const file = join(root, "age-identity.key");
	writeFileSync(file, `${made.identity}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
	return { file, recipient: made.recipient };
}

function assertLiveHome(dgHome: string): void {
	const file = join(dgHome, "state", "dg.db");
	let live = "missing";
	if (existsSync(file)) {
		const db = new Database(file, { readonly: true });
		try {
			const row = db.query("SELECT typeof(value) AS kind, value FROM core_meta WHERE key = 'cred_live'").get() as { kind: string; value: unknown } | null;
			if (row) live = row.kind === "integer" ? String(row.value) : `${row.kind} ${String(row.value)}`;
		} finally {
			db.close();
		}
	}
	if (live !== "1") throw new Error(`the home is not live: cred_live is ${live}`);
}

async function measureLiveDaemon(ctx: Ctx): Promise<Sample> {
	const root = join(ctx.home, "live");
	mkdirSync(root, { recursive: true });
	const { file } = await ageIdentityFile(root);
	const env: Record<string, string> = { ...fencedEnv(join(root, "main"), 47_401), DG_AGE_IDENTITY: file };
	const oneShot = spawnSync(ctx.dg, ["daemon", "__prestart"], { cwd: ctx.work, env: { ...env, DG_DB_MIGRATE: "1" }, encoding: "utf8", timeout: 120_000 });
	if (oneShot.status !== 0) throw new Error(`the one-shot exited ${oneShot.status}: ${(oneShot.stderr ?? "").trim().slice(0, 300)}`);
	assertLiveHome(env.DG_HOME);
	return measureIdleDaemon({ ...ctx, home: root, env }, "daemon idle on a live home", { DG_AGE_IDENTITY: file });
}

const BACKUP_STORE_BYTES = 32 * 1024 * 1024;

async function measureBackupCreate(ctx: Ctx): Promise<Sample> {
	const root = join(ctx.home, "backup");
	mkdirSync(root, { recursive: true });
	const { file, recipient } = await ageIdentityFile(root);
	const env: Record<string, string> = { ...fencedEnv(join(root, "main"), 47_401), DG_AGE_IDENTITY: file };
	const state = join(env.DG_HOME, "state");
	mkdirSync(state, { recursive: true });
	mkdirSync(join(env.DG_HOME, "config"), { recursive: true });
	writeFileSync(join(env.DG_HOME, "config", "age-recipients.txt"), `${recipient}\n`);
	const db = new Database(join(state, "dg.db"));
	db.run("CREATE TABLE ballast (data BLOB)");
	for (let written = 0; written < BACKUP_STORE_BYTES; written += 1024 * 1024) db.query("INSERT INTO ballast (data) VALUES (?)").run(randomBytes(1024 * 1024));
	db.close();
	const folder = join(state, "backup");
	let taken = 0;
	return median(async () => {
		rmSync(folder, { recursive: true, force: true });
		const sample = await once(ctx.dg, ["backup", "create"], { ...ctx, env });
		const made = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".db.age")) : [];
		if (made.length !== 1 || statSync(join(folder, made[0] as string)).size < BACKUP_STORE_BYTES) throw new Error(`dg backup create did not write one backup of the ${BACKUP_STORE_BYTES / 1024 / 1024} MiB store`);
		console.error(`  backup create ${++taken}/${RUNS} peak ${fmt(sample.peak)}`);
		return sample;
	}, RUNS);
}

const JOBS = 15;

const HOOK_EDIT = JSON.stringify({
	hook_event_name: "PostToolUse",
	tool_name: "Edit",
	tool_input: { file_path: "notes.md", old_string: "a", new_string: "the color of the center" },
	tool_response: { success: true },
	cwd: ".",
});
const HOOK_BASH = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git status" }, cwd: "." });
const HOOK_PR = JSON.stringify({
	hook_event_name: "PreToolUse",
	tool_name: "Bash",
	tool_input: { command: 'gh pr create --title "fix(x): y" --body "This change fixes the bug. It adds a test."' },
	cwd: ".",
});
const HOOK_SESSION = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: "." });

const CASES: Case[] = [
	command("version", ["--version"]),
	command("help", ["--help"]),
	command("completion zsh", ["completion", "zsh"]),
	command("config path", ["config", "path"]),
	command("stat checklist", ["stat", "checklist"], {
		env: { CLAUDE_CODE_SESSION_ID: "ram-budget" },
		setup: seedStatLedger,
		teardown: stopSeedJob,
	}),
	command("job --help", ["job", "--help"]),
	command("pw --help", ["pw", "--help"]),
	command("db --help", ["db", "--help"]),
	command("thrash --help", ["thrash", "--help"]),
	command("prototype --help", ["prototype", "--help"]),
	command("phone status", ["phone", "status"]),
	command("agent phone status", ["agent", "phone", "status"]),
	command("phone contacts", ["phone", "contacts"]),
	command("phone messages", ["phone", "messages"]),
	command("phone unread", ["phone", "unread"]),
	command("hooks list", ["hooks", "list"]),
	command("hooks run spelling", ["hooks", "run", "spelling"], { stdin: HOOK_EDIT }),
	command("hooks run format", ["hooks", "run", "format"], { stdin: HOOK_EDIT }),
	command("hooks run pr-prose", ["hooks", "run", "pr-prose"], { stdin: HOOK_PR }),
	command("hooks run pr-confirm", ["hooks", "run", "pr-confirm"], { stdin: HOOK_BASH }),
	command("hooks run spec-plan-lint", ["hooks", "run", "spec-plan-lint"], { stdin: HOOK_EDIT }),
	command("hooks run daily-prune", ["hooks", "run", "daily-prune"], { stdin: HOOK_SESSION }),
	command("hooks run strip-ai-coauthors", ["hooks", "run", "strip-ai-coauthors"], { stdin: "" }),
	command("adr lint --all (repo)", ["adr", "lint", "--all"], { cwd: () => ROOT }),
	command("spec validate", ["spec", "validate", "spec.md"]),
	{ ...command("update --check", ["update", "--check"]), ungated: true },
	command("doctor", ["doctor"]),
	{ name: "backup create", measure: measureBackupCreate },
	{
		name: "daemon idle",
		long: true,
		measure: measureIdleDaemon,
	},
	{
		name: "daemon idle on a live home",
		long: true,
		measure: measureLiveDaemon,
	},
	{
		name: "daemon with 15 jobs",
		long: true,
		measure: (ctx) =>
			serve(onDaemonPort(ctx), ["daemon", "serve"], {
				ready: healthzReady,
				exe: true,
				drive: async (ctx) => {
					for (let i = 0; i < JOBS; i++) {
						run(ctx, ["job", "add", "--name", `tick-${i}`, "--cwd", ctx.work, "--every", "1m", "--", "echo", "tick"]);
					}
					run(ctx, ["job", "start", "tick-0"]);
					for (let i = 0; i < 10; i++) run(ctx, ["job", "list"]);
				},
			}),
	},
	{
		name: "prototype serve",
		long: true,
		measure: (ctx) => {
			const page = join(ctx.work, "page.html");
			writeFileSync(page, "<!doctype html><title>p</title><main>prototype</main>");
			const port = 47_431;
			return serve(ctx, ["prototype", "serve", page, "ram", `--port=${port}`, "--idle=600"], {
				ready: () => waitFor(async () => (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined))?.ok === true),
				drive: async () => {
					for (let i = 0; i < 20; i++) await (await fetch(`http://127.0.0.1:${port}/`)).text();
				},
			});
		},
	},
	listener("phone listener idle"),
	listener("phone listener burst", burst),
	catchUp("phone listener catch-up"),
];

async function floor(root: string): Promise<number> {
	const source = join(root, "floor.ts");
	const out = join(root, "floor");
	writeFileSync(source, 'console.log("0");\n');
	const built = spawnSync(process.execPath, ["build", "--compile", "--minify", source, "--outfile", out], { encoding: "utf8" });
	if (built.status !== 0) throw new Error(built.stderr);
	evictFromPageCache(out);
	const ctx = { dg: out, home: root, work: root, env: { PATH: process.env.PATH ?? "" } };
	return (await median(() => once(out, [], ctx), RUNS)).peak;
}

function seedWork(work: string): void {
	mkdirSync(work, { recursive: true });
	writeFileSync(join(work, "notes.md"), "the color of the center\n");
	writeFileSync(join(work, "spec.md"), "---\nstatus: draft\n---\n# Spec\n");
	spawnSync("git", ["init", "-q", work]);
}

function copyLayout(layout: string, root: string): void {
	for (const name of readdirSync(layout)) {
		if (name === "dg-core" || name.startsWith("libe_sqlite3")) copyFileSync(join(layout, name), join(root, name));
	}
}

const fmt = (bytes: number) => (bytes / MB).toFixed(1);

async function main(): Promise<number> {
	const only = values.only?.split(",");
	const unknown = only?.filter((name) => !CASES.some((c) => c.name === name)) ?? [];
	if (unknown.length > 0) usageError(`--only names no case: ${unknown.join(", ")}`);
	const cases = CASES.filter((c) => !only || only.includes(c.name));
	const seeded = cases.filter((c) => SEEDS_HOME.has(c.name)).map((c) => c.name);
	if ("DG_HOME" in EXTRA_ENV && seeded.length > 0) usageError(`${seeded.join(", ")} writes into DG_HOME. Remove --env DG_HOME.`);
	if (process.platform === "linux" && RUNS > 1 && "DG_HOME" in EXTRA_ENV && cases.some((c) => c.name.startsWith("daemon idle")))
		usageError("daemon idle needs independent homes. Remove --env DG_HOME or use --runs 1.");
	const mismatch = budgetMismatch(CASES.map((c) => c.name), BUDGETS, cases.map((c) => c.name));
	if (mismatch.length > 0) usageError(mismatch.join("\n"));
	const root = mkdtempSync(join(tmpdir(), "dg-ram-"));
	const stops: (() => void)[] = [];
	try {
		const bin = join(root, "dg");
		if (values["fresh-binary"]) writeFileSync(bin, readFileSync(DG), { mode: 0o755 });
		else {
			cpSync(DG, bin);
			evictFromPageCache(bin);
		}
		if (values.layout) copyLayout(resolve(values.layout), root);
		const work = join(root, "work");
		seedWork(work);
		const ctx: Ctx = { dg: bin, home: root, work, env: fencedEnv(join(root, "main"), 47_401) };
		if (cases.some((c) => c.phone)) {
			const phone = await setupPhone(ctx, root);
			if (phone) {
				ctx.phone = phone.phone;
				stops.push(phone.stop);
			}
		}
		const floorBytes = await floor(root);
		console.log(`floor (compiled console.log): ${fmt(floorBytes)} MB`);
		const header = ["case", "peak MB", "over floor", "idle MB", "anon MB", "pss MB", "ms p50", "ms p90", "ms p95", "growth MB", "budget MB", "budget ms", "budget growth MB"];
		console.log(header.join("\t"));
		const results: Record<string, Sample & { budget: number; msBudget?: number; growthBudget?: number }> = {};
		let failed = 0;
		for (const c of cases) {
			if ((c.long && process.platform !== "linux") || (c.ungated && values.gate)) continue;
			if (c.phone && !ctx.phone) {
				console.log(`${c.name}\tskipped: openssl is missing`);
				if (values.gate) failed++;
				continue;
			}
			let sample: Sample;
			try {
				sample = await c.measure(ctx);
			} catch (error) {
				failed++;
				console.log(`${c.name}\tFAILED: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
			const budget = BUDGETS.cases[c.name] as CaseBudget;
			results[c.name] = { ...sample, budget: budget.peakMB, msBudget: budget.msBudget, growthBudget: budget.growthMB };
			const { over, slow, leaking } = judge(sample, budget, c.ungated === true);
			if (over || slow || leaking) failed++;
			console.log(
				[
					c.name,
					fmt(sample.peak),
					fmt(sample.peak - floorBytes),
					sample.idle ? fmt(sample.idle) : "",
					sample.anon ? fmt(sample.anon) : "",
					sample.pss ? fmt(sample.pss) : "",
					sample.ms.toFixed(0),
					sample.p90 === undefined ? "" : sample.p90.toFixed(0),
					sample.p95 === undefined ? "" : sample.p95.toFixed(0),
					sample.growth === undefined ? "" : fmt(sample.growth),
					`${c.ungated ? "report only" : budget.peakMB}${over ? " OVER" : ""}`,
					budget.msBudget === undefined ? "" : `${budget.msBudget}${slow ? " SLOW" : ""}`,
					budget.growthMB === undefined ? "" : `${budget.growthMB}${leaking ? " LEAK" : ""}`,
				].join("\t"),
			);
		}
		if (values.json) writeFileSync(values.json, `${JSON.stringify({ floor: floorBytes, results }, null, 2)}\n`);
		if (values.gate && process.platform !== "linux") console.log(`report only: ${process.platform} does not gate (${failed} over budget)`);
		return gateExit(process.platform, values.gate === true, failed);
	} finally {
		for (const stop of stops) stop();
		rmSync(root, { recursive: true, force: true });
	}
}

process.exit(await main());
