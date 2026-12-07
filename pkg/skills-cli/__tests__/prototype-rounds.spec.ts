import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "./git-repo-fixtures";
import { collectRun, type SpecRun } from "./spec-fixtures";

const ENTRY = join(import.meta.dir, "../src/index.ts");
const SKILLS = join(import.meta.dir, "../../../plugins/dg/skills");

interface Session {
	pid: number;
	port: number;
	sentinelDir: string;
	recordDir?: string;
	round?: number;
}

let root: string;
let scratch: string;
let cwdA: string;
let cwdB: string;
const children: Array<{ kill(): void }> = [];
const priorStateDir = process.env.AI_STATE_DIR;

beforeEach(() => {
	root = makeTempDir("dg-prototype-rounds-");
	scratch = join(root, "scratch");
	cwdA = join(root, "a");
	cwdB = join(root, "b");
	for (const dir of [scratch, cwdA, cwdB]) mkdirSync(dir, { recursive: true });
	process.env.AI_STATE_DIR = join(root, "state");
});

afterEach(() => {
	for (const child of children.splice(0)) child.kill();
	const state = readState("rounds");
	if (state) {
		try {
			process.kill(state.pid, "SIGKILL");
		} catch {
			void 0;
		}
	}
	rmSync(root, { recursive: true, force: true });
	if (priorStateDir === undefined) delete process.env.AI_STATE_DIR;
	else process.env.AI_STATE_DIR = priorStateDir;
});

function cli(args: string[], cwd: string) {
	const proc = Bun.spawn([process.execPath, ENTRY, "prototype", ...args], {
		cwd,
		env: {
			...(process.env as Record<string, string>),
			AI_SCRATCH_DIR: scratch,
			DG_SKILLS_DIR: SKILLS,
			PROTOTYPE_UI_NO_OPEN: "1",
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	children.push(proc);
	return { done: collectRun(proc) as Promise<SpecRun> };
}

function readState(chain: string): Session | undefined {
	try {
		return JSON.parse(readFileSync(join(scratch, "prototype-ui", `${chain}.json`), "utf8")) as Session;
	} catch {
		return undefined;
	}
}

async function until<T>(read: () => T | undefined): Promise<T> {
	for (let i = 0; i < 100; i++) {
		const value = read();
		if (value !== undefined) return value;
		await Bun.sleep(100);
	}
	throw new Error("condition not met");
}

function manifest(file: string): string {
	const path = join(root, `${file}.md`);
	writeFileSync(path, `---\nname: shared\nchain: rounds\nlabels:\n  A: Alpha\n---\n::: A\n<h1>Alpha</h1>\n:::\n::: B\n<h1>Beta</h1>\n:::\n`);
	return path;
}

function decide(port: number, body: unknown) {
	return fetch(`http://127.0.0.1:${port}/prototype-decision`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
		body: JSON.stringify(body),
	});
}

const freePort = () => 44000 + Math.floor(Math.random() * 2000);

setDefaultTimeout(40_000);

describe("prototype rounds in one chain", () => {
	test("a newer ui run supersedes the older waiter and owns the pick, record dir and round", async () => {
		const first = cli(["ui", manifest("r1"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60"], cwdA);
		const session = await until(() => readState("rounds"));
		await Bun.sleep(300);
		const second = cli(["ui", manifest("r2"), "--light", "--no-open", "--timeout=60"], cwdB);
		await until(() => (readState("rounds")?.round === 2 ? true : undefined));

		const older = await first.done;
		expect(JSON.parse(older.stdout)).toEqual({ status: "superseded" });
		expect(older.exitCode).toBe(125);

		await decide(session.port, { action: "confirm", variant: "B", notes: "" });
		expect(JSON.parse((await second.done).stdout)).toEqual({ status: "ok", variant: "B", notes: "" });
	});

	test("the record keeps its directory and round count across rounds started from different cwds", async () => {
		const first = cli(["ui", manifest("r1"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60"], cwdA);
		const session = await until(() => readState("rounds"));
		await decide(session.port, { action: "confirm", variant: "A", notes: "tighten" });
		await first.done;
		const second = cli(["ui", manifest("r2"), "--light", "--no-open", "--timeout=60"], cwdB);
		await until(() => (readState("rounds")?.round === 2 ? true : undefined));
		expect(readState("rounds")?.recordDir).toBe(session.recordDir);
		await decide(session.port, { action: "confirm", variant: "B", notes: "" });
		await second.done;
		const record = JSON.parse(readFileSync(join(session.recordDir as string, "accepted.json"), "utf8"));
		expect(record.round).toBe(2);
		expect(record.variant).toBe("B");
	});

	test("path commands and confirm use the session sentinel dir from any cwd", async () => {
		const first = cli(["ui", manifest("r1"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60"], cwdA);
		const session = await until(() => readState("rounds"));
		const printed = await cli(["path", "rounds", "--light"], cwdB).done;
		expect(printed.stdout.trim()).toBe(join(session.sentinelDir, ".selection"));
		await cli(["confirm", "rounds", "A"], cwdB).done;
		expect(JSON.parse((await first.done).stdout)).toEqual({ status: "ok", variant: "A", notes: "" });
	});

	test("status reports the last claimed decision until a new round starts", async () => {
		const first = cli(["ui", manifest("r1"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60", "--series"], cwdA);
		const session = await until(() => readState("rounds"));
		await decide(session.port, { action: "confirm", variant: "A", notes: "" });
		await first.done;
		const status = JSON.parse((await cli(["status", "rounds", "--json"], cwdB).done).stdout);
		expect(status.status).toBe("A");
		expect(status.decision).toBe("approved");
		expect(status.claimed).toMatchObject({ status: "ok", variant: "A", notes: "", round: 1 });
		expect(typeof status.claimed.claimedAt).toBe("string");

		const second = cli(["ui", manifest("r2"), "--light", "--no-open", "--timeout=60", "--series"], cwdB);
		await until(() => (readState("rounds")?.round === 2 ? true : undefined));
		await Bun.sleep(500);
		const fresh = JSON.parse((await cli(["status", "rounds", "--json"], cwdB).done).stdout);
		expect(fresh.status).toBe("pending");
		expect(fresh.claimed).toBeUndefined();
		await decide(session.port, { action: "reject", notes: "no" });
		await second.done;
		const rejected = JSON.parse((await cli(["status", "rounds", "--json"], cwdA).done).stdout);
		expect(rejected.claimed).toMatchObject({ status: "rejected", notes: "no", round: 2 });
	});

	test("a waiter from a stopped session exits superseded and cannot claim the restarted session", async () => {
		const first = cli(["ui", manifest("r1"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60"], cwdA);
		const old = await until(() => readState("rounds"));
		await cli(["stop", "rounds"], cwdB).done;
		await until(() => (readState("rounds") === undefined ? true : undefined));
		const second = cli(["ui", manifest("r2"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60"], cwdB);
		const fresh = await until(() => {
			const state = readState("rounds");
			return state && state.pid !== old.pid ? state : undefined;
		});
		expect(fresh.round).toBe(1);

		const older = await first.done;
		expect(JSON.parse(older.stdout)).toEqual({ status: "superseded" });
		expect(older.exitCode).toBe(125);
		expect(readState("rounds")?.pid).toBe(fresh.pid);

		await decide(fresh.port, { action: "confirm", variant: "B", notes: "" });
		expect(JSON.parse((await second.done).stdout)).toEqual({ status: "ok", variant: "B", notes: "" });
	});

	test("status from another cwd still reports the pick after a no-notes approve stops the session", async () => {
		const first = cli(["ui", manifest("r1"), "--light", "--no-open", `--port=${freePort()}`, "--timeout=60"], cwdA);
		const session = await until(() => readState("rounds"));
		await decide(session.port, { action: "confirm", variant: "A", notes: "" });
		await first.done;
		expect(readState("rounds")).toBeUndefined();
		const status = JSON.parse((await cli(["status", "rounds", "--light", "--json"], cwdB).done).stdout);
		expect(status.status).toBe("A");
		expect(status.claimed).toMatchObject({ status: "ok", variant: "A", round: 1 });
	});
});
