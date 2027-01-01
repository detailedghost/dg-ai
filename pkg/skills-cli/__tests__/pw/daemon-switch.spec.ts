import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import { BLOOD_RUNNING_ERROR } from "../../src/pw/core/blood";
import { LIST_CHANGED_LINE, staleRefLine } from "../../src/pw/core/blood-fallback";
import type { LaunchSpec } from "../../src/pw/core/browser";
import { forward, notOpenMessage } from "../../src/pw/core/client";
import { read, resolve, sessionKey, socketPathFor, stopSession } from "../../src/pw/core/registry";
import { restoreState } from "../../src/pw/core/state-restore";
import type { ParsedArgs } from "../../src/pw/core/spec";
import { save } from "../../src/pw/core/states";
import { clientEnv, useTempEnv, useTempScratch } from "../../src/pw/test-support";
import type { SwitchPlan } from "./daemon-switch-fixture";

useTempScratch();
useTempEnv("AI_STATE_DIR");
useTempEnv("DG_HOME");

const KEY = sessionKey({ name: "main", scratch: true });
const GONE = notOpenMessage("main");
const REFUSED = "http://127.0.0.1:1/refused";
const LATER = "http://127.0.0.1:1/later";
const NOTICE = (reason: string, verb: string, address = "") =>
	`- Browser: chromium. dg left Blood Browser (${reason}) and ran pw ${verb} one time in Chromium${address}. Element refs from before are stale.`;

let dir: string;
let child: ReturnType<typeof Bun.spawn> | undefined;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "pw-switch-"));
});
afterEach(async () => {
	child?.kill("SIGKILL");
	await child?.exited;
	child = undefined;
	rmSync(dir, { recursive: true, force: true });
});

const log = (): string[] => (existsSync(path.join(dir, "log")) ? readFileSync(path.join(dir, "log"), "utf8").trim().split("\n") : []);
const out = (): string => path.join(dir, "out");
const hold = (gate: string): void => writeFileSync(path.join(dir, gate), "");
const release = (gate: string): void => rmSync(path.join(dir, gate));

async function until(check: () => boolean): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out; log: ${log().join(" | ")}`);
		await Bun.sleep(5);
	}
}

async function open(plan: SwitchPlan = {}, extra: Partial<LaunchSpec> = { fallback: true }): Promise<void> {
	const source = path.join(dir, "skills-cli", "src");
	mkdirSync(out());
	mkdirSync(source, { recursive: true });
	const script = path.join(source, "index.ts");
	writeFileSync(script, `await import(${JSON.stringify(path.join(import.meta.dir, "daemon-switch-fixture.ts"))});\n`);
	const spec: LaunchSpec = {
		name: "main",
		key: KEY,
		socketPath: socketPathFor(KEY),
		cwd: dir,
		outputDir: out(),
		mode: "local",
		browser: "blood",
		headless: true,
		scratch: true,
		codegen: false,
		profileDir: null,
		...extra,
	};
	child = Bun.spawn([process.execPath, script, "pw", "daemon", JSON.stringify(spec)], {
		env: { ...process.env, SWITCH_DIR: dir, SWITCH_PLAN: JSON.stringify(plan) },
		stdout: "ignore",
		stderr: "inherit",
	});
	await until(() => read(KEY) !== null);
}

async function pw(...argv: string[]) {
	const env = clientEnv(dir);
	const parsed: ParsedArgs = { session: "main", command: argv[0] as string, positionals: [], flags: {}, raw: false, codegen: false };
	const code = await forward(parsed, "run", argv, env);
	return { code, out: env.stdout.join("\n"), err: env.stderr };
}

const settled = (): Promise<unknown> => Bun.sleep(150);

describe("the switch inside the session daemon", () => {
	test("a refused goto runs one time in Chromium in the same process, with the same key, socket and record", async () => {
		await open();
		const before = read(KEY);
		const moved = await pw("goto", REFUSED);
		expect(moved.code).toBe(0);
		expect(moved.err).toEqual([NOTICE("the site answered 403", "goto")]);
		expect(moved.out).toContain(`Page URL: ${REFUSED}`);
		expect(log()).toEqual([
			"open blood",
			`blood goto ${REFUSED}`,
			"blood snapshot",
			"pick",
			"blood close",
			"open chromium",
			`chromium goto ${REFUSED}`,
			"chromium snapshot",
		]);
		const { fallback: _fallback, ...kept } = before as NonNullable<typeof before>;
		expect(read(KEY)).toEqual({ ...kept, browser: "chromium", executablePath: "/dl/chromium/chrome" } as typeof before);
		expect(kept.config).toBe(resolveDgPaths({ env: process.env }).configTomlPath);
		expect(resolve("main")?.pid).toBe(child?.pid as number);
		expect((await pw("goto", REFUSED)).err).toEqual([]);
		expect(log().filter((line) => line.startsWith("open"))).toHaveLength(2);
	});

	test("a failed read verb runs after Chromium loaded the last address", async () => {
		await open();
		expect((await pw("goto", LATER)).err).toEqual([]);
		const moved = await pw("snapshot");
		expect(moved.err).toEqual([NOTICE("the page script failed", "snapshot", `, after it loaded the last address again`)]);
		expect(log().slice(-3)).toEqual([`chromium goto ${LATER}`, "chromium snapshot", "chromium snapshot"]);
	});

	test("a dialog that opens after Chromium loaded the address keeps the read verb from its second run", async () => {
		await open({ lateDialog: true });
		await pw("goto", LATER);
		const moved = await pw("snapshot");
		expect(moved.code).toBe(1);
		expect(moved.err.at(-1)).toEndWith(
			`dg left Blood Browser (the page script failed) and loaded the last address again in Chromium, but a dialog is open there, so dg did not run pw snapshot. Next: run pw dialog-accept or pw dialog-dismiss, then run pw snapshot again.`,
		);
		expect(log().slice(-2)).toEqual([`chromium goto ${LATER}`, "chromium snapshot"]);
	});

	test("state load goes to Chromium and prints the Loaded line and the notice", async () => {
		await open();
		save("login", { cookies: [], origins: [] });
		const env = clientEnv(dir);
		const record = resolve("main") as NonNullable<ReturnType<typeof resolve>>;
		expect(await restoreState(record, "login", env)).toBe(0);
		expect(env.stdout).toEqual(["Loaded 0 cookies, 0 origins into session 'main'."]);
		expect(env.stderr).toEqual([NOTICE("state-load does not run in Blood Browser", "state-load")]);
		expect(read(KEY)?.browser).toBe("chromium");
	});

	test("verbs that wait during the switch run after it in Chromium, and one with a ref of Blood Browser is refused", async () => {
		await open();
		hold("open-chromium");
		const moving = pw("goto", REFUSED);
		await until(() => log().includes("open chromium"));
		const ref = pw("click", "e5");
		const read = pw("snapshot");
		await settled();
		expect(log().at(-1)).toBe("open chromium");
		hold("goto-chromium");
		release("open-chromium");
		await until(() => log().at(-1) === `chromium goto ${REFUSED}`);
		const late = pw("hover", "aria-ref=e7");
		await settled();
		release("goto-chromium");
		expect((await moving).code).toBe(0);
		expect(await ref).toEqual({ code: 1, out: "", err: [staleRefLine("the site answered 403", "click", "e5")] });
		expect(await late).toEqual({ code: 1, out: "", err: [staleRefLine("the site answered 403", "hover", "aria-ref=e7")] });
		expect((await read).code).toBe(0);
		expect(log().slice(-2)).toEqual(["chromium snapshot", "chromium snapshot"]);
		expect((await pw("click", "e1")).err).toEqual([]);
	});

	test("close while Chromium starts closes both browsers, runs nothing again and ends the process", async () => {
		await open();
		hold("open-chromium");
		const moving = pw("goto", REFUSED);
		await until(() => log().includes("open chromium"));
		const waiting = pw("snapshot");
		const closing = stopSession(resolve("main") as NonNullable<ReturnType<typeof resolve>>);
		await settled();
		release("open-chromium");
		expect(await closing).toBe(true);
		expect(await moving).toEqual({ code: 1, out: "", err: [GONE] });
		expect((await waiting).err).toEqual([GONE]);
		expect(log()).toEqual(["open blood", `blood goto ${REFUSED}`, "blood snapshot", "pick", "blood close", "open chromium", "chromium close"]);
		expect(read(KEY)).toBeNull();
		expect(await child?.exited).toBe(0);
	});

	test.each(["goto", "snapshot"])("a verb that a close interrupts in Chromium gets the not-open text: %s", async (verb) => {
		await open();
		if (verb === "snapshot") await pw("goto", LATER);
		hold("goto-chromium");
		const moving = pw(...(verb === "goto" ? ["goto", REFUSED] : ["snapshot"]));
		await until(() => log().some((line) => line.startsWith("chromium goto")));
		const closing = stopSession(read(KEY) as NonNullable<ReturnType<typeof read>>);
		await until(() => log().includes("chromium close"));
		release("goto-chromium");
		expect(await moving).toEqual({ code: 1, out: "", err: [GONE] });
		expect(await closing).toBe(true);
		expect(read(KEY)).toBeNull();
	});

	test("close does not wait for the whole time limit of a slow Chromium start, and still closes that Chromium", async () => {
		await open({ closeWaitMs: 50 });
		hold("open-chromium");
		const moving = pw("goto", REFUSED);
		await until(() => log().includes("open chromium"));
		const closing = stopSession(read(KEY) as NonNullable<ReturnType<typeof read>>);
		await until(() => log().filter((line) => line === "blood close").length === 2);
		release("open-chromium");
		expect(await closing).toBe(true);
		expect(await moving).toEqual({ code: 1, out: "", err: [GONE] });
		expect(log()).toContain("chromium close");
		expect(log().some((line) => line.startsWith("chromium goto"))).toBe(false);
		expect(read(KEY)).toBeNull();
	});

	test("close while Blood Browser closes starts no Chromium", async () => {
		await open();
		hold("close-blood");
		const moving = pw("goto", REFUSED);
		await until(() => log().includes("blood close"));
		const closing = stopSession(resolve("main") as NonNullable<ReturnType<typeof resolve>>);
		await settled();
		release("close-blood");
		expect(await closing).toBe(true);
		expect((await moving).err).toEqual([GONE]);
		expect(log()).not.toContain("open chromium");
		expect(read(KEY)).toBeNull();
	});

	test("with no Chromium the session stays in Blood Browser and keeps its reply", async () => {
		await open({ chromium: "missing" });
		const stayed = await pw("goto", REFUSED);
		expect(stayed.code).toBe(0);
		expect(stayed.err).toEqual([
			"dg stayed in Blood Browser (the site answered 403): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.",
		]);
		expect(read(KEY)).toMatchObject({ browser: "blood", fallback: true });
		expect(log()).not.toContain("blood close");
		expect((await pw("goto", "http://127.0.0.1:1/ok")).code).toBe(0);
	});

	test("a Chromium that does not start ends the session, and a waiting verb gets the not-open text", async () => {
		await open({ chromium: "fails" });
		hold("open-chromium");
		const moving = pw("goto", REFUSED);
		await until(() => log().includes("open chromium"));
		const waiting = pw("state-load", "x.json");
		await settled();
		release("open-chromium");
		expect((await moving).err).toEqual([
			"dg left Blood Browser (the site answered 403), but Chromium did not start. No session is open.\nspawn failed",
		]);
		expect((await waiting).err).toEqual([GONE]);
		expect(await child?.exited).toBe(1);
		expect(read(KEY)).toBeNull();
		expect(log().filter((line) => line.startsWith("open"))).toHaveLength(2);
	});

	test("a Blood Browser that fails to close starts no Chromium, and the session closes it again before it ends", async () => {
		await open({ firstClose: "fails" });
		expect((await pw("goto", REFUSED)).err).toEqual([
			"dg left Blood Browser (the site answered 403), but Chromium did not start. No session is open.\nclose failed",
		]);
		expect(await child?.exited).toBe(1);
		expect(log().slice(-2)).toEqual(["blood close", "blood close"]);
		expect(log()).not.toContain("open chromium");
		expect(read(KEY)).toBeNull();
	});

	test("a daemon that is killed during the switch leaves no session", async () => {
		await open();
		hold("open-chromium");
		const moving = pw("goto", REFUSED).catch((error: Error) => error.message);
		await until(() => log().includes("open chromium"));
		child?.kill("SIGKILL");
		expect(await moving).toBe("Daemon closed the connection before replying");
		await child?.exited;
		expect((await pw("snapshot")).err).toEqual([GONE]);
		expect(read(KEY)).toBeNull();
	});

	test("a Chromium that ends during the second run ends the session and starts no browser", async () => {
		await open();
		const ended = await pw("goto", `${REFUSED}?dies`).catch((error: Error) => ({ code: 1, err: [error.message] }));
		expect(ended.code).toBe(1);
		expect(await child?.exited).toBe(0);
		expect(read(KEY)).toBeNull();
		expect(log().filter((line) => line.startsWith("open"))).toHaveLength(2);
	});

	const LISTED = '[pw]\nphi_sites = ["https://ehr.example.org"]\n';
	const STEPS: [string, SwitchPlan][] = [
		["the search for Chromium", { config: { at: "pick", text: LISTED } }],
		["a search that finds no Chromium", { chromium: "missing", config: { at: "pick", text: LISTED } }],
		["the close of Blood Browser", { config: { at: "blood close", text: LISTED } }],
		["the close of Blood Browser, and is empty again later,", { config: { at: "blood close", text: LISTED, undo: "blood close" } }],
		["the start of Chromium, and is empty again later,", { config: { at: "open chromium", text: LISTED, undo: "read" } }],
		["a close of Blood Browser that fails", { firstClose: "fails", config: { at: "blood close", text: LISTED } }],
		["the close after a failed switch", { firstClose: "fails", config: { at: "blood close", count: 2, text: LISTED } }],
		["the start of Chromium", { config: { at: "open chromium", text: LISTED } }],
		["a start of Chromium that fails", { chromium: "fails", config: { at: "open chromium", text: LISTED } }],
		["the address load", { config: { at: "chromium goto", text: LISTED } }],
		["the snapshot of the address load", { config: { at: "chromium snapshot", text: LISTED } }],
		["the second run", { config: { at: "chromium snapshot", count: 2, text: LISTED } }],
		["a dialog before the second run", { lateDialog: true, config: { at: "chromium snapshot", text: LISTED } }],
		["the close of Blood Browser to a config that cannot be read", { config: { at: "blood close", text: "[pw\n" } }],
		["the start of Chromium to a config that cannot be read", { config: { at: "open chromium", text: "[pw\n" } }],
		["a config that cannot be read", { config: { at: "chromium snapshot", count: 2, text: "[pw\n" } }],
	];

	test.each(STEPS)("a list that changes at %s ends the session with one fixed reply", async (_step, plan) => {
		const address = "https://ehr.example.org/later";
		await open(plan);
		await pw("goto", address);
		const before = new Set(readdirSync(out()));
		const moved = await pw("snapshot");
		const saved = readdirSync(out()).filter((name) => name.endsWith(".yml") && !before.has(name));
		expect([moved.code, moved.out, moved.err.length]).toEqual([1, "", 1]);
		const [text, ...rest] = (moved.err[0] ?? "").split(" This verb saved ");
		expect(text).toBe(LIST_CHANGED_LINE);
		expect(rest.length).toBe(saved.length > 0 ? 1 : 0);
		for (const name of saved) expect(rest[0]).toContain(name);
		expect(read(KEY)).toBeNull();
		expect((await pw("snapshot")).err).toEqual([GONE]);
		expect(await child?.exited).toBe(1);
		const opened = log().filter((line) => line.startsWith("open")).map((line) => line.split(" ")[1]);
		expect(opened).toEqual(["pick", "blood close"].includes(plan.config?.at ?? "") ? ["blood"] : ["blood", "chromium"]);
		if (!plan.config?.at.startsWith("chromium")) expect(log().some((line) => line.startsWith("chromium goto"))).toBe(false);
		expect(log().filter((line) => line === "chromium snapshot").length).toBeLessThanOrEqual(plan.config?.at === "chromium snapshot" ? (plan.config.count ?? 1) : 1);
		for (const browser of opened) if (browser === "blood" || plan.chromium !== "fails") expect(log()).toContain(`${browser} close`);
	});

	test("a site that is on the list only while Chromium starts takes the downloads of Blood Browser with it", async () => {
		await open({ download: true, config: { at: "open chromium", text: LISTED, undo: "read" } });
		const moved = await pw("goto", "https://ehr.example.org/refused");
		expect(moved.err.join("\n")).toStartWith(LIST_CHANGED_LINE);
		expect(readdirSync(out()).filter((name) => name.endsWith("-download.pdf"))).toEqual([]);
	});

	test("the fixed reply names only the file that the failed goto saved in Blood Browser, and a waiting verb gets the not-open text", async () => {
		await open({ config: { at: "blood close", text: LISTED } });
		hold("close-blood");
		const moving = pw("goto", "https://ehr.example.org/refused");
		await until(() => log().includes("blood close"));
		const waiting = pw("snapshot");
		await settled();
		writeFileSync(path.join(out(), "other.yml"), "from another session");
		release("close-blood");
		const saved = readdirSync(out()).filter((name) => name.endsWith(".yml") && name !== "other.yml");
		expect(saved).toHaveLength(1);
		expect(await moving).toEqual({ code: 1, out: "", err: [`${LIST_CHANGED_LINE} This verb saved ${path.join(out(), saved[0] ?? "")}. A saved file can hold a listed page, so delete it.`] });
		expect((await waiting).err).toEqual([GONE]);
	});

	test.each(["nested/page.yml", "absolute"])("a list that changes after the second run deletes the file of --filename=%s", async (name) => {
		const file = name === "absolute" ? path.join(dir, "elsewhere.yml") : path.join(out(), name);
		await open({ config: { at: "chromium modal", count: 2, text: LISTED } });
		await pw("goto", LATER);
		const moved = await pw("snapshot", `--filename=${name === "absolute" ? file : name}`);
		expect(existsSync(file)).toBe(false);
		expect(moved.err.join("\n")).toStartWith(LIST_CHANGED_LINE);
		expect(moved.err.join("\n")).not.toContain(file);
	});

	test("a list that changes while the second run reads the page keeps the file of --filename from being written", async () => {
		const file = path.join(out(), "page.yml");
		await open({ config: { at: "chromium snapshot", count: 2, text: LISTED } });
		await pw("goto", LATER);
		const moved = await pw("snapshot", "--filename=page.yml");
		expect(existsSync(file)).toBe(false);
		expect(moved.err.join("\n")).toStartWith(LIST_CHANGED_LINE);
		expect(moved.err.join("\n")).not.toContain("page.yml");
	});

	test("a 429 answer that arrives while Blood Browser closes ends the session and starts no Chromium", async () => {
		await open({ limitAtClose: true });
		expect((await pw("goto", REFUSED)).err).toEqual([
			"dg left Blood Browser (the site answered 403), but Chromium did not start. No session is open.\na page answered 429 while Blood Browser closed. Next: give the site time, then start fresh with pw open.",
		]);
		expect(await child?.exited).toBe(1);
		expect(log()).not.toContain("open chromium");
		expect(read(KEY)).toBeNull();
	});

	test("a browser that never closes after a failed switch keeps the session record", async () => {
		await open({ eachClose: "fails" });
		expect((await pw("goto", REFUSED)).err[0]).toContain("No session is open.\nclose failed");
		expect(await child?.exited).toBe(1);
		expect(read(KEY)).not.toBeNull();
	});

	test("a Chromium that starts after the time limit is closed before the session ends", async () => {
		await open({ openMs: 50 });
		hold("open-chromium");
		const moving = pw("goto", REFUSED);
		await until(() => log().includes("open chromium"));
		await settled();
		release("open-chromium");
		expect((await moving).err[0]).toContain("but Chromium did not start. No session is open.");
		expect(await child?.exited).toBe(1);
		expect(log()).toContain("chromium close");
	});

	test("a Chromium program that is still starting ends when the process of the daemon ends", async () => {
		const [program, pidFile, script] = ["slow-chrome", "pid", "run.ts"].map((name) => path.join(dir, name)) as [string, string, string];
		writeFileSync(program, `#!/bin/sh\ntrap "" TERM\necho $$ > ${pidFile}\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
		const spec = { mode: "local", browser: "chromium", executablePath: program, headless: true, scratch: true, profileDir: null };
		const source = (file: string) => JSON.stringify(path.resolve(import.meta.dir, file));
		writeFileSync(
			script,
			`import { existsSync } from "node:fs";
import { start } from ${source("../../src/pw/core/browser.ts")};
import { exitAfterDrain } from ${source("../../../common/src/exit.ts")};
void start(${JSON.stringify(spec)} as never, []).catch(() => undefined);
while (!existsSync(${JSON.stringify(pidFile)})) await Bun.sleep(10);
await Bun.sleep(50);
await exitAfterDrain(1);
`,
		);
		child = Bun.spawn([process.execPath, script], { stdout: "ignore", stderr: "ignore" });
		expect(await child.exited).toBe(1);
		const pid = Number(readFileSync(pidFile, "utf8"));
		const alive = (): boolean => {
			try {
				return process.kill(pid, 0);
			} catch {
				return false;
			}
		};
		await until(() => !alive());
		expect(alive()).toBe(false);
	});

	test.each([
		["in Blood Browser", LATER, ["blood-download.pdf"]],
		["in each browser of a session that switched", REFUSED, ["blood-download.pdf", "chromium-download.pdf"]],
	])("a close directly after a site joined the list deletes the downloads of that site %s", async (_where, address, files) => {
		await open({ download: true });
		await pw("goto", address);
		const downloads = () => readdirSync(out()).filter((name) => name.endsWith("-download.pdf")).sort();
		expect(downloads()).toEqual(files);
		const config = resolveDgPaths({ env: process.env }).configTomlPath;
		mkdirSync(path.dirname(config), { recursive: true });
		writeFileSync(config, LISTED);
		expect(await stopSession(resolve("main") as NonNullable<ReturnType<typeof resolve>>)).toBe(true);
		await child?.exited;
		expect(downloads()).toEqual([]);
	});

	describe("with the allowance of a person", () => {
		const SITE = "https://ehr.example.org";
		const config = (text: string): void => {
			const file = resolveDgPaths({ env: process.env }).configTomlPath;
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(file, text);
		};
		const started = (): string[] => log().filter((line) => /^(open|ask) /.test(line));
		beforeEach(() => void (process.env["DG_SESSION_ID"] = "agent-1"));
		afterEach(() => void delete process.env["DG_SESSION_ID"]);

		test("Blood Browser asks nobody about a listed site and refuses it", async () => {
			await open();
			await pw("goto", LATER);
			config(LISTED);
			await pw("snapshot");
			const moved = await pw("goto", `${SITE}/chart`);
			expect([moved.code, moved.err.join("\n")]).toEqual([1, expect.stringContaining(BLOOD_RUNNING_ERROR)]);
			expect(started()).toEqual(["open blood"]);
			expect(log()).not.toContain(`blood goto ${SITE}/chart`);
		});

		test("after a switch, Allow, a Stop and a change of the list each open Chromium again and never Blood Browser", async () => {
			await open({ stuck: true });
			await pw("goto", REFUSED);
			config(LISTED);
			expect((await pw("snapshot")).err.join("\n")).toContain("new since this browser started");
			expect((await pw("goto", `${SITE}/chart`)).code).toBe(0);
			expect(started()).toEqual(["open blood", "open chromium", `ask ${SITE}`, "open chromium"]);
			const shown = await pw("snapshot");
			expect([shown.code, shown.out.includes("/out/blood.pdf")]).toEqual([0, true]);
			hold("stopped");
			await until(() => started().length === 5);
			expect(started().at(-1)).toBe(`open chromium with ${SITE}`);
			expect(read(KEY)?.browser).toBe("chromium");
			config("");
			expect((await pw("goto", LATER)).code).toBe(0);
			expect((await pw("click", "e1")).err.join("\n")).not.toContain("Blood Browser");
			expect(started().filter((line) => line === "open blood")).toHaveLength(1);
		}, 30_000);

		const openAllowed = async (): Promise<void> => {
			config(LISTED);
			await open({}, { browser: "chromium" });
			expect((await pw("goto", `${SITE}/chart`)).code).toBe(0);
		};
		const checks = (): number => log().filter((line) => line === "alive").length;
		const NEXT = `chromium goto ${SITE}/next`;

		test.each([
			["late with yes", true],
			["late with no", false],
			["never", false],
		] as const)("a command that arrives while the check of the agent session is open waits for it: the check ends %s", async (end, runs) => {
			await openAllowed();
			hold(end === "never" ? "never" : "alive");
			const before = checks();
			await until(() => checks() > before);
			const going = pw("goto", `${SITE}/next`);
			await Bun.sleep(1_000);
			expect(log()).not.toContain(NEXT);
			if (end === "late with no") hold("stopped");
			if (end !== "never") release("alive");
			expect((await going).code).toBe(runs ? 0 : 1);
			expect(log().includes(NEXT)).toBe(runs);
			expect(started().at(-1)).toBe(runs ? "open chromium" : `open chromium with ${SITE}`);
		}, 40_000);

		test("a caller that leaves while the browser opens again for its Yes leaves no access, and the next command asks again", async () => {
			config(LISTED);
			await open({}, { browser: "chromium" });
			hold("open-chromium");
			const caller = connect(socketPathFor(KEY));
			caller.write(`${JSON.stringify({ id: "1", method: "run", params: { argv: ["goto", `${SITE}/chart`], cwd: dir, raw: false, agentSession: "agent-1" } })}\n`);
			await until(() => started().at(-1) === "open chromium");
			caller.destroy();
			await settled();
			release("open-chromium");
			await until(() => started().at(-1) === `open chromium with ${SITE}`);
			expect(log()).not.toContain(`chromium goto ${SITE}/chart`);
			expect((await pw("goto", `${SITE}/chart`)).code).toBe(0);
			expect(started().filter((line) => line === `ask ${SITE}`)).toHaveLength(2);
		}, 30_000);

		test("the timers open no other browser while Chromium starts in place of Blood Browser", async () => {
			await open();
			hold("open-chromium");
			const moving = pw("goto", REFUSED);
			await until(() => log().includes("open chromium"));
			await Bun.sleep(2_500);
			release("open-chromium");
			expect((await moving).code).toBe(0);
			expect(started()).toEqual(["open blood", "open chromium"]);
		}, 30_000);

		test.each([
			["stays once", false],
			["stays", true],
		] as const)("a Chromium that fails its start in a switch and %s is closed again, and only an open one keeps the record", async (chromium, kept) => {
			await open({ chromium });
			expect((await pw("goto", REFUSED)).code).toBe(1);
			expect(await child?.exited).toBe(1);
			expect(log()).toContain("chromium close again");
			expect(read(KEY) !== null).toBe(kept);
		});
	});

	test("a session of --browser=blood never switches", async () => {
		await open({}, {});
		const stayed = await pw("goto", REFUSED);
		expect([stayed.code, stayed.err]).toEqual([0, []]);
		expect(log()).not.toContain("open chromium");
	});
});
