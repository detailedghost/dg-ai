import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fullChromium } from "./phi-sites-fixture";

const chrome = fullChromium();
const EXTENSION = path.resolve(import.meta.dir, "../../../../extension");
const NAMESPACE = ["unshare", "--user", "--map-root-user", "--net", "--pid", "--fork", "--kill-child", "--mount-proc", "sh", "-c", 'ip link set lo up && "$@"; exit $?', "sh"];

const skipReason = (): string | undefined => {
	if (process.env["PW_E2E"] !== "1") return "PW_E2E=1 is not set";
	if (process.platform !== "linux") return "it needs Linux network namespaces";
	if (chrome === undefined) return "the Playwright Chromium is not installed";
	const probe = Bun.which("unshare") && Bun.which("ip") ? Bun.spawnSync([...NAMESPACE, "true"]).exitCode : 1;
	return probe === 0 ? undefined : "unshare cannot make an unprivileged network namespace here";
};
const reason = skipReason();

/** Bun's fetch keeps a proxy that an earlier spec set in the environment, so the control opens the socket itself. */
const reached = (port: number): Promise<boolean> =>
	new Promise((resolve) => {
		const socket = connect(port, "127.0.0.1", () => (socket.destroy(), resolve(true)));
		socket.on("error", () => resolve(false));
	});

/** The real extension build, a temporary dg daemon, the real pw daemon and real clicks, in a network of their own, so no run can reach the dg daemon of the person. */
describe.skipIf(reason !== undefined)(`the full chain of dg's browser access${reason === undefined ? "" : ` (skipped: ${reason})`}`, () => {
	let root = "";

	beforeAll(() => {
		root = mkdtempSync(path.join(process.env["TMPDIR"] ?? tmpdir(), "pc-"));
		const build = Bun.spawnSync(["bun", "run", "build"], { cwd: EXTENSION, stdout: "ignore", stderr: "pipe" });
		if (build.exitCode !== 0) throw new Error(build.stderr.toString().slice(-2_000));
	}, 180_000);
	afterAll(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});

	async function run(scenario: string): Promise<Record<string, unknown>> {
		const home = path.join(root, scenario);
		mkdirSync(home, { recursive: true });
		using listener = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("host") });
		expect(await reached(listener.port as number)).toBe(true);
		const { DBUS_SESSION_BUS_ADDRESS: _bus, XDG_RUNTIME_DIR: _runtime, DG_SESSION_ID: _session, DG_DAEMON_TEST_BIN: _bin, ...inherited } = process.env;
		const child = Bun.spawn([...NAMESPACE, process.execPath, path.join(import.meta.dir, "phi-chain-scenario.ts"), scenario, chrome as string, path.join(EXTENSION, ".output/chrome-mv3"), String(listener.port)], {
			env: {
				...inherited,
				PLAYWRIGHT_BROWSERS_PATH: process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? path.join(homedir(), ".cache/ms-playwright"),
				HOME: home,
				XDG_CONFIG_HOME: path.join(home, ".config"),
				XDG_CACHE_HOME: path.join(home, ".cache"),
				XDG_STATE_HOME: path.join(home, ".state"),
				XDG_DATA_HOME: path.join(home, ".data"),
				TMPDIR: root,
				AI_SCRATCH_DIR: path.join(home, "scratch"),
				AI_STATE_DIR: path.join(home, "state"),
				DG_KEY_SOURCE: "file",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [text, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
		await child.exited;
		if (!text.includes('"done"')) throw new Error(`${text.slice(-1_500)}\n${errors.slice(-1_500)}`);
		const results = Object.fromEntries(text.split("\n").flatMap((line) => (line.startsWith("RESULT ") ? [Object.values(JSON.parse(line.slice(7)) as { name: string; value: unknown }) as [string, unknown]] : [])));
		expect(results["error"]).toBeUndefined();
		expect(results).toMatchObject({ isolated: true, done: true });
		return results;
	}

	test("the extension build is there", () => expect(existsSync(path.join(EXTENSION, ".output/chrome-mv3/manifest.json"))).toBe(true));

	test("Allow, read, and a Stop during a verb that writes a file", async () => {
		const seen = await run("stop");
		expect(seen).toMatchObject({ read: true, "read later": true, "file left": false });
		expect(seen["running reply"]).toContain("ended the access");
		expect(seen["running reply"]).not.toContain("EHR-SECRET");
		expect(seen["ended in ms"]).toBeLessThan(10_000);
		expect(seen["next goto"]).not.toContain("EHR-SECRET");
	}, 180_000);

	test("Revoke all closes an open question, refuses a new one for 20 seconds, and a new Allow then works", async () => {
		const seen = await run("revoke");
		expect(seen).toMatchObject({ read: true, "question closed": true, "questions after": 0, "read after a new Allow": true, "lab hits": 0 });
		expect(seen["lab"]).not.toContain("LAB-SECRET");
		expect(seen["ask at once"]).toContain("ended the access");
		expect(seen["ask at once"]).not.toContain("EHR-SECRET");
	}, 180_000);

	test("two sessions with a login each: a Stop of one leaves the other", async () => {
		const seen = await run("two");
		expect(seen["a cookie"]).toContain("SHARED-TOKEN");
		expect(seen["b cookie"]).toContain("SHARED-TOKEN");
		expect(JSON.stringify(seen["portal after the Stop of a"])).not.toContain("SHARED-TOKEN");
		expect(seen["b cookie after the Stop of a"]).toContain("SHARED-TOKEN");
		expect({ cookies: seen["third after both"], reply: seen["last goto"] }).toMatchObject({ cookies: [""] });
	}, 180_000);

	test("a hard kill after the flush gives the next start no login", async () => {
		const seen = await run("kill");
		expect(seen["cookie"]).toContain("SHARED-TOKEN");
		expect(seen["killed"]).toBeGreaterThan(1);
		expect(seen["cookie-list"]).not.toContain("SHARED-TOKEN");
		expect(seen["cookie after"]).toEqual([""]);
	}, 180_000);
});
