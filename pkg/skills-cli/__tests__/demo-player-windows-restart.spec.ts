import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SETUP_NEEDS_PERSON } from "../src/demo/player-job";

const src = (file: string) => join(import.meta.dir, "..", "src", file);

const PRELUDE = `
import { mock } from "bun:test";
const events = [];
let gate;
let startError;
let survive = 0;
const real = await import(${JSON.stringify(src("pw/core/windows.ts"))});
mock.module(${JSON.stringify(src("pw/core/windows.ts"))}, () => ({
  ...real,
  windowsProfileDir: async () => "/p",
  startWindowsBrowser: async (o) => {
    events.push(o.headless ? "start:headless" : "start:headed");
    if (startError) throw startError;
    return { cdpUrl: "http://127.0.0.1:1" };
  },
  closeWindowsBrowser: async () => {
    events.push("closeWindowsBrowser");
    if (gate) await gate;
    return { forced: 0, remaining: survive-- > 0 ? 1 : 0 };
  },
}));
mock.module("playwright-core", () => ({
  chromium: {
    connectOverCDP: async () => ({
      newContext: async () => ({ close: async () => {} }),
      newBrowserCDPSession: async () => ({ send: async (m) => { events.push("cdp:" + m); } }),
      close: async () => { events.push("disconnect"); },
    }),
  },
}));
const { openSession, DEFAULT_LAUNCHERS } = await import(${JSON.stringify(src("demo/player-process.ts"))});
const needsPerson = { includeInTour: false, steps: [{ title: "Sign in", body: "b", selector: "#p", action: { do: "fill", value: "$DG_DEMO_RESTART_UNSET" } }] };
const job = { slug: "s", planPath: "/tmp/none", dir: "/tmp/none", startUrl: "https://example.test/", script: { title: "t", startUrl: "https://example.test/", steps: [], setup: needsPerson }, plan: { mode: "windows" }, phiSites: [] };
const report = (extra = {}) => console.log(JSON.stringify({ events, ...extra }));
`;

async function run(body: string): Promise<{ events: string[]; [key: string]: unknown }> {
	const child = Bun.spawn([process.execPath, "-e", `${PRELUDE}\n${body}`], {
		stdout: "pipe",
		stderr: "pipe",
		stdin: "ignore",
		env: { ...process.env, DG_DEMO_RESTART_UNSET: "" },
	});
	const [out, err] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	const line = out.trim().split("\n").at(-1) ?? "";
	expect(() => JSON.parse(line), `${out}\n${err}`).not.toThrow();
	return JSON.parse(line);
}

describe("Windows browser restart lifecycle", () => {
	test("restarts headed for the sign-in setup, then headless for the recording", async () => {
		const { events } = await run(`
const session = await openSession(job);
await session.open(false);
await session.open(true);
await session.close();
report();
`);
		expect(events).toEqual([
			"start:headless",
			"cdp:Browser.close",
			"disconnect",
			"closeWindowsBrowser",
			"start:headed",
			"cdp:Browser.close",
			"disconnect",
			"closeWindowsBrowser",
			"start:headless",
			"cdp:Browser.close",
			"disconnect",
			"closeWindowsBrowser",
		]);
	});

	test("reuses the browser when the next step needs the same mode", async () => {
		const { events } = await run(`
const session = await openSession(job);
await session.open(true);
await session.close();
report();
`);
		expect(events.filter((e) => e.startsWith("start:"))).toEqual(["start:headless"]);
	});

	test("does not start a browser when a stop arrives during a pending restart", async () => {
		const { events, error, closedBeforeCleanup } = await run(`
const session = await openSession(job);
events.length = 0;
let release;
gate = new Promise((resolve) => { release = resolve; });
const pending = session.open(false).catch((e) => e.message);
await Bun.sleep(20);
let closed = false;
const closing = session.close().then(() => { closed = true; });
await Bun.sleep(20);
const closedBeforeCleanup = closed;
release();
await closing;
report({ error: await pending, closedBeforeCleanup });
`);
		expect(error).toBe("the run was stopped");
		expect(closedBeforeCleanup).toBe(false);
		expect(events.filter((e) => e.startsWith("start:"))).toEqual([]);
		expect(events).toContain("closeWindowsBrowser");
	});

	test("refuses the run and closes nothing when the profile is already in use", async () => {
		const { events, error } = await run(`
startError = new Error("A Windows browser already uses /p.");
let error = "";
try {
  await openSession(job);
} catch (e) { error = e.message; }
report({ error });
`);
		expect(error).toBe(SETUP_NEEDS_PERSON);
		expect(events).toEqual(["start:headless"]);
	});

	test("starts no Windows browser while the list holds a site, because its profile can hold a stored page of it", async () => {
		const { events, error, used } = await run(`
job.phiSites = ["https://ehr.example.test"];
job.script.setup = undefined;
const used = [];
await openSession(job, { pick: () => ({ executablePath: "/x" }), windows: DEFAULT_LAUNCHERS.windows, local: async (_job, plan) => { used.push(plan); return { open: async () => {}, close: async () => {} }; } });
job.script.setup = needsPerson;
let error = "";
try { await openSession(job); } catch (e) { error = e.message; }
report({ used, error });
`);
		expect(events).toEqual([]);
		expect(used).toEqual([{ mode: "local", headless: true, pick: { executablePath: "/x" }, label: "chromium" }]);
		expect(error).toBe(SETUP_NEEDS_PERSON);
	});

	test("keeps ownership and retries the close when the browser survives it", async () => {
		const { events } = await run(`
const session = await openSession(job);
survive = 1;
await session.close();
await session.close();
report();
`);
		expect(events.filter((e) => e === "closeWindowsBrowser")).toHaveLength(2);
	});
});
