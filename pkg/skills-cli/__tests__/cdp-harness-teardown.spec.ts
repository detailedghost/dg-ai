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
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DemoVerifyHarness } from "../src/utils/cdp-harness";
import { isLive } from "./bg-fixtures";

const HARNESS = join(import.meta.dir, "..", "src", "utils", "cdp-harness.ts");

setDefaultTimeout(20_000);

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

function fakeEnv(
	tag: string,
	mode: "serve" | "silent" | "refuse",
): Record<string, string> {
	const url =
		mode === "refuse"
			? "ws://127.0.0.1:1/devtools/browser/x"
			: `ws://127.0.0.1:${wsServer.port}/devtools/browser/x`;
	const script = join(root, `${tag}.sh`);
	writeFileSync(
		script,
		`#!/bin/sh
for arg in "$@"; do
	case "$arg" in --user-data-dir=*) profile="\${arg#--user-data-dir=}";; esac
done
sleep 300 &
child=$!
printf '%s\\n%s\\n%s\\n' "$$" "$child" "$profile" > '${recordPath(tag)}'
${mode === "silent" ? "" : `echo "DevTools listening on ${url}" >&2`}
wait
`,
	);
	chmodSync(script, 0o755);
	return { DG_BROWSER: script, DG_VERIFY_BROWSER: script };
}

async function readRecord(tag: string): Promise<FakeRecord> {
	const path = recordPath(tag);
	const deadline = Date.now() + 10_000;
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

async function expectTornDown(record: FakeRecord): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (Date.now() < deadline && (isLive(record.main) || isLive(record.child))) {
		await Bun.sleep(20);
	}
	expect(isLive(record.main)).toBe(false);
	expect(isLive(record.child)).toBe(false);
	expect(existsSync(record.profile)).toBe(false);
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

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "dg-teardown-spec-"));
	wsServer = Bun.serve({
		port: 0,
		fetch(req, server) {
			if (server.upgrade(req, { data: undefined })) return undefined;
			return new Response("no", { status: 400 });
		},
		websocket: { message() {} },
	});
});

afterAll(() => {
	for (const proc of spawned) proc.kill("SIGKILL");
	for (const name of readdirSync(root).filter((f) => f.endsWith(".record"))) {
		const [main, child, profile] = readFileSync(join(root, name), "utf8")
			.trim()
			.split("\n");
		for (const pid of [main, child]) {
			try {
				process.kill(Number(pid), "SIGKILL");
			} catch {}
		}
		if (profile) rmSync(profile, { recursive: true, force: true });
	}
	wsServer.stop(true);
	rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")(
	"a verify browser and its profile are gone afterwards",
	() => {
	test("after a clean close, including the browser's own child process", async () => {
		await withEnv(fakeEnv("close", "serve"), async () => {
			const harness = await DemoVerifyHarness.launch();
			const record = await readRecord("close");
			expect(isLive(record.child)).toBe(true);
			await harness.close();
			await expectTornDown(record);
		});
	});

	test("and the process gets its default signal handling back", async () => {
		const count = () =>
			(["SIGINT", "SIGTERM", "SIGHUP", "exit"] as const).map((event) =>
				process.listenerCount(event),
			);
		const before = count();
		await withEnv(fakeEnv("handlers", "serve"), async () => {
			const harness = await DemoVerifyHarness.launch();
			expect(count()).not.toEqual(before);
			await harness.close();
		});
		expect(count()).toEqual(before);
	});

	test("after the launch fails once the browser is already running", async () => {
		await withEnv(fakeEnv("fail", "refuse"), async () => {
			await expect(DemoVerifyHarness.launch()).rejects.toThrow();
			await expectTornDown(await readRecord("fail"));
		});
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
	}, 30_000);

	describe.each(["SIGINT", "SIGTERM"] as const)("on %s", (signal) => {
		test.each([
			["while the browser is still starting", "silent"],
			["while the harness is open", "serve"],
		] as const)("%s", async (_label, mode) => {
			const tag = `${signal}-${mode}`;
			const proc = track(
			Bun.spawn(
				[
					process.execPath,
					"-e",
					`import { DemoVerifyHarness } from ${JSON.stringify(HARNESS)};
setInterval(() => {}, 1000);
await DemoVerifyHarness.launch();
console.log("ready");`,
				],
				{ env: { ...process.env, ...fakeEnv(tag, mode) }, stdout: "pipe", stderr: "pipe" },
				),
			);
			const record = await readRecord(tag);
			if (mode === "serve") {
				const reader = proc.stdout.getReader();
				await reader.read();
				reader.releaseLock();
			}
			proc.kill(signal);
			const code = await proc.exited;
			expect(code).not.toBe(0);
			await expectTornDown(record);
		}, 30_000);
	});
});
