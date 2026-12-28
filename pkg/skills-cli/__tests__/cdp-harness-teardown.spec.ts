import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DEVTOOLS_URL_TIMEOUT_MS, DemoVerifyHarness } from "../src/utils/cdp-harness";
import { isLive, killQuietly } from "./bg-fixtures";

const HARNESS = join(import.meta.dir, "..", "src", "utils", "cdp-harness.ts");

const WINDOWS = process.platform === "win32";
const posixTest = test.skipIf(WINDOWS);

const START_BUDGET_MS = DEVTOOLS_URL_TIMEOUT_MS + 60_000;

setDefaultTimeout(WINDOWS ? START_BUDGET_MS : 20_000);

let root = "";
const spawned: Array<{ kill(signal?: NodeJS.Signals): void }> = [];
let wsServer: ReturnType<typeof Bun.serve>;

type FakeRecord = { main: number; child: number; profile: string };

function track<T extends { kill(signal?: NodeJS.Signals): void }>(proc: T): T {
	spawned.push(proc);
	return proc;
}

function recordPath(tag: string): string {
	return join(root, `${tag}.record`);
}

function linkTools(names: string[]): string {
	const bin = mkdtempSync(join(root, "bin-"));
	for (const name of names) symlinkSync(Bun.which(name) as string, join(bin, name));
	return bin;
}

function fakeEnv(
	tag: string,
	mode: "serve" | "silent" | "refuse" | "stubborn" | "zombie",
): Record<string, string> {
	const url =
		mode === "refuse"
			? "ws://127.0.0.1:1/devtools/browser/x"
			: `ws://127.0.0.1:${wsServer.port}/devtools/browser/x`;
	if (WINDOWS) return windowsFakeEnv(tag, mode === "silent" ? "" : url);
	const script = join(root, `${tag}.sh`);
	writeFileSync(
		script,
		`#!/bin/sh
for arg in "$@"; do
	case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac
done
${mode === "stubborn" ? "trap '' TERM" : ""}
sleep 300 &
child=$!
${mode === "zombie" ? `/bin/sh -c '"$0" 300 & exec setsid "$0" 30' '${linkTools(["sleep"])}/sleep' >/dev/null 2>&1 &
sleep 0.3` : ""}
printf '%s\\n%s\\n%s\\n' "$$" "$child" "$profile" > '${recordPath(tag)}'
${mode === "silent" ? "" : `echo "DevTools listening on ${url}" >&2`}
wait
`,
	);
	chmodSync(script, 0o755);
	return { DG_BROWSER: script, DG_VERIFY_BROWSER: script };
}

function windowsFakeEnv(tag: string, url: string): Record<string, string> {
	const source = join(root, `${tag}.ts`);
	const script = join(root, `${tag}.cmd`);
	writeFileSync(
		source,
		`import { openSync, writeFileSync } from "node:fs";
const flag = "--user-data-dir=";
const profile = process.argv.find((arg) => arg.startsWith(flag)).slice(flag.length);
openSync(profile + "/locked", "w");
const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)", import.meta.path, profile], {
	detached: true,
	stdio: ["ignore", "ignore", "ignore"],
});
writeFileSync(${JSON.stringify(recordPath(tag))}, [process.pid, child.pid, profile].join("\\n"));
if (${JSON.stringify(url)}) console.error("DevTools listening on ${url}");
setInterval(() => {}, 1000);
`,
	);
	writeFileSync(script, `@"${process.execPath}" "${source}" %*\r\n`);
	return { DG_BROWSER: script, DG_VERIFY_BROWSER: script };
}

async function readRecord(tag: string): Promise<FakeRecord> {
	const path = recordPath(tag);
	const deadline = Date.now() + (WINDOWS ? DEVTOOLS_URL_TIMEOUT_MS : 10_000);
	while (Date.now() < deadline) {
		if (existsSync(path)) {
			const [main, child, profile] = readFileSync(path, "utf8")
				.trim()
				.split("\n");
			if (profile) return { main: Number(main), child: Number(child), profile };
		}
		await Bun.sleep(20);
	}
	throw new Error(`fake browser ${tag} never recorded itself`);
}

function processes(): Array<{ pid: number; group: number; args: string }> {
	const list = WINDOWS
		? [
				"powershell.exe",
				"-NoProfile",
				"-Command",
				'$ErrorActionPreference = "Stop"; Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) 0 $($_.CommandLine)" }',
			]
		: ["ps", "-axww", "-o", "pid=", "-o", "pgid=", "-o", "args="];
	const result = Bun.spawnSync(list, {
		env: { ...process.env, PSModulePath: undefined },
	});
	if (result.exitCode !== 0)
		throw new Error(`cannot list processes: ${result.stderr.toString()}`);
	return result.stdout.toString()
		.split(/\r?\n/)
		.flatMap((line) => {
			const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
			return match
				? [{ pid: Number(match[1]), group: Number(match[2]), args: match[3] ?? "" }]
				: [];
		});
}

function argsMentioning(text: string): string[] {
	return processes()
		.map(({ args }) => args)
		.filter((args) => args.includes(text));
}

function survivors(record: FakeRecord): string[] {
	return [
		...(isLive(record.main) ? ["browser"] : []),
		...(isLive(record.child) ? ["browser child"] : []),
		...(existsSync(record.profile) ? ["profile"] : []),
		...argsMentioning(basename(record.profile)),
	];
}

async function expectTornDown(record: FakeRecord): Promise<void> {
	const deadline = Date.now() + (WINDOWS ? DEVTOOLS_URL_TIMEOUT_MS : 10_000);
	while (Date.now() < deadline && survivors(record).length > 0) {
		await Bun.sleep(50);
	}
	expect(survivors(record)).toEqual([]);
}

function withEnv<T>(env: Record<string, string>, run: () => Promise<T>) {
	const saved = new Map(Object.keys(env).map((k) => [k, process.env[k]]));
	Object.assign(process.env, env);
	return run().finally(() => {
		for (const [k, v] of saved) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	});
}

describe(
	"a verify browser and its profile are gone afterwards",
	() => {
	beforeAll(() => {
		wsServer = Bun.serve({
			port: 0,
			fetch(req, server) {
				if (server.upgrade(req, { data: undefined })) return undefined;
				return new Response("no", { status: 400 });
			},
			websocket: { message() {} },
		});
		root = mkdtempSync(join(tmpdir(), "dg-teardown-spec-"));
	});

	afterAll(() => {
		if (!root) return;
		for (const proc of spawned) proc.kill("SIGKILL");
		const records = readdirSync(root)
			.filter((name) => name.endsWith(".record"))
			.map((name) => readFileSync(join(root, name), "utf8").trim().split("\n"));
		const groups = new Set(records.map(([main]) => Number(main)));
		for (const { pid, group, args } of processes()) {
			if (args.includes(root) || (groups.has(group) && args === "sleep 300"))
				killQuietly(pid);
		}
		for (const [, , profile] of records) {
			if (profile) rmSync(profile, { recursive: true, force: true });
		}
		wsServer.stop(true);
		rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	});

	test.each([
		["after a clean close, including the browser's own child process", "serve"],
		...(WINDOWS
			? []
			: [["after a clean close of a browser that ignores SIGTERM", "stubborn"] as const]),
	] as const)("%s", async (_label, mode) => {
		const tag = `close-${mode}`;
		await withEnv(fakeEnv(tag, mode), async () => {
			const harness = await DemoVerifyHarness.launch();
			const record = await readRecord(tag);
			expect(isLive(record.child)).toBe(true);
			await harness.close();
			expect(survivors(record)).toEqual([]);
		});
	});

	test.skipIf(!process.env.DG_TEARDOWN_BROWSER)(
		"after a clean close of a real browser",
		async () => {
			const tmp = mkdtempSync(join(root, "real-"));
			const browser = process.env.DG_TEARDOWN_BROWSER as string;
			const profiles = () =>
				readdirSync(tmp).filter((name) => name.startsWith("dg-verify-profile-"));
			const home = mkdtempSync(join(root, "home-"));
			mkdirSync(join(home, "AppData", "Local"), { recursive: true });
			const env = {
				DG_BROWSER: browser,
				USERPROFILE: home,
				TMPDIR: tmp,
				TEMP: tmp,
				TMP: tmp,
			};
			await withEnv(env, async () => {
				const harness = await DemoVerifyHarness.launch();
				expect(profiles()).toHaveLength(1);
				await harness.close();
			});
			expect([...profiles(), ...argsMentioning(basename(tmp))]).toEqual([]);
		},
		START_BUDGET_MS,
	);

	test("after a close while a second browser stays open", async () => {
		const first = await withEnv(fakeEnv("first", "serve"), () =>
			DemoVerifyHarness.launch(),
		);
		const second = await withEnv(fakeEnv("second", "serve"), () =>
			DemoVerifyHarness.launch(),
		);
		const other = await readRecord("second");
		await first.close();
		expect(survivors(await readRecord("first"))).toEqual([]);
		expect(isLive(other.main)).toBe(true);
		await second.close();
		expect(survivors(other)).toEqual([]);
	});

	test("after the browser dies while the harness is still open", async () => {
		await withEnv(fakeEnv("crash", "serve"), async () => {
			const harness = await DemoVerifyHarness.launch();
			const record = await readRecord("crash");
			process.kill(record.main, "SIGKILL");
			await expectTornDown(record);
			await harness.close();
		});
	});

	test("after the launch fails once the browser is already running", async () => {
		await withEnv(fakeEnv("fail", "refuse"), async () => {
			await expect(DemoVerifyHarness.launch()).rejects.toThrow();
			expect(survivors(await readRecord("fail"))).toEqual([]);
		});
	});

	async function closeMessage(env: Record<string, string>): Promise<string> {
		const proc = track(
			Bun.spawn(
				[
					process.execPath,
					"-e",
					`import { DemoVerifyHarness } from ${JSON.stringify(HARNESS)};
const harness = await DemoVerifyHarness.launch();
await harness.close().then(() => console.log("closed"), (error) => console.log(error.message));`,
				],
				{ env: { ...process.env, ...env }, stdout: "pipe", stderr: "ignore" },
			),
		);
		return new Response(proc.stdout).text();
	}

	posixTest("unless the profile cannot be removed, and then close reports it", async () => {
		const env = { ...fakeEnv("no-rm", "serve"), PATH: linkTools(["sleep"]) };
		expect(await closeMessage(env)).toContain("cleanup failed");
		expect(survivors(await readRecord("no-rm"))).toEqual(["profile"]);
	});

	describe.skipIf(process.platform !== "linux")(
		"when a group member stays after SIGKILL",
		() => {
			test("a zombie counts as gone", async () => {
				expect(await closeMessage(fakeEnv("zombie", "zombie"))).toBe("closed\n");
				expect(survivors(await readRecord("zombie"))).toEqual([]);
			});

			test.each([
				["a live member", "undead", 'echo "$main D"'],
				["a failed process listing", "no-ps", "exit 1"],
			])("%s makes close report a failure", async (_label, tag, answer) => {
				const env = fakeEnv(tag, "zombie");
				const bin = linkTools(["sleep", "rm", "setsid"]);
				writeFileSync(
					join(bin, "ps"),
					`#!/bin/sh\nread -r main < '${recordPath(tag)}'\n${answer}\n`,
					{ mode: 0o755 },
				);
				expect(await closeMessage({ ...env, PATH: bin })).toContain(
					"cleanup failed",
				);
			});
		},
	);

	const spawns = [
		["guard", 1],
		["browser", 2],
	] as const;
	test.each(WINDOWS ? spawns.slice(0, 1) : spawns)("after SIGKILL of the harness right after it spawns the %s", async (label, nth) => {
		const tag = `spawn-gap-${label}`;
		const marker = join(root, `${tag}.killed`);
		const tmp = mkdtempSync(join(root, "tmp-"));
		const proc = track(
			Bun.spawn(
				[
					process.execPath,
					"-e",
					`import { writeFileSync } from "node:fs";
import { DemoVerifyHarness } from ${JSON.stringify(HARNESS)};
const spawn = Bun.spawn;
let count = 0;
Bun.spawn = (command, options) => {
	const child = spawn(command, options);
	if (++count === ${nth}) {
		const [profile] = /dg-verify-profile-[0-9a-f-]+/.exec(command.join(" "));
		writeFileSync(${JSON.stringify(marker)}, profile);
		process.kill(process.pid, "SIGKILL");
	}
	return child;
};
await DemoVerifyHarness.launch();`,
				],
				{
					env: { ...process.env, ...fakeEnv(tag, "serve"), TMPDIR: tmp, TEMP: tmp, TMP: tmp },
					stdout: "ignore",
					stderr: "ignore",
				},
			),
		);
		await proc.exited;
		const profile = readFileSync(marker, "utf8");
		const deadline = Date.now() + (WINDOWS ? DEVTOOLS_URL_TIMEOUT_MS : 5_000);
		const left = () => [
			...readdirSync(tmp),
			...argsMentioning(profile),
		];
		if (WINDOWS) await Bun.sleep(3_000);
		while (Date.now() < deadline && left().length > 0) await Bun.sleep(50);
		expect(left()).toEqual([]);
		if (!WINDOWS) expect(existsSync(recordPath(tag))).toBe(false);
	});

	test("after the process exits without ever calling close", async () => {
		const tag = "exit";
		const proc = track(
			Bun.spawn(
			[
				process.execPath,
				"-e",
				`import { DemoVerifyHarness } from ${JSON.stringify(HARNESS)};
await DemoVerifyHarness.launch();
process.exit(0);`,
			],
			{ env: { ...process.env, ...fakeEnv(tag, "serve") }, stdout: "pipe", stderr: "pipe" },
			),
		);
		expect(await proc.exited).toBe(0);
		await expectTornDown(await readRecord(tag));
	}, START_BUDGET_MS);

	const signals = [
		["SIGINT", "process"],
		["SIGTERM", "process"],
		["SIGKILL", "process"],
		["SIGKILL", "process group"],
	] as const;
	describe.each(
		signals.filter(
			([signal, target]) =>
				!WINDOWS || (signal === "SIGKILL" && target === "process"),
		),
	)("on %s of the harness %s", (signal, target) => {
		test.each([
			["while the browser is still starting", "silent"],
			["while the harness is open", "serve"],
		] as const)("%s", async (_label, mode) => {
			const tag = `${signal}-${target.replace(" ", "-")}-${mode}`;
			const proc = track(
			Bun.spawn(
				[
					process.execPath,
					"-e",
					`import { DemoVerifyHarness } from ${JSON.stringify(HARNESS)};
process.stdin.resume().on("end", () => process.exit(1));
await DemoVerifyHarness.launch();
console.log("ready");`,
				],
				{ env: { ...process.env, ...fakeEnv(tag, mode) }, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true },
				),
			);
			const record = await readRecord(tag);
			if (mode === "serve") {
				const reader = proc.stdout.getReader();
				await reader.read();
				reader.releaseLock();
			}
			process.kill(target === "process group" ? -proc.pid : proc.pid, signal);
			const code = await proc.exited;
			expect(code).not.toBe(0);
			await expectTornDown(record);
		}, START_BUDGET_MS);
	});
});
