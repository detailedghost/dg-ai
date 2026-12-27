/**
 * `demo --verify <plan.md>` — the AI's own real-browser check before handing a
 * plan to the user. Exercised end-to-end (real subprocess, real Chromium, real
 * dg-ai-extension) rather than mocked: the whole point is that findings can't
 * drift from the extension's actual behaviour (see slice 6 brief).
 *
 * Exit-code semantics aren't pinned by the spec; these tests assume 0 (no
 * `process.exit` in the sibling `--print` path either) and focus primarily on
 * "stdout is parseable JSON with the right shape" as the load-bearing check.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TourScript, TourStep } from "@dg/common";
import { toPlanMarkdown } from "@dg/common";
import {
	browserArgs,
	cdpCommandTimeoutMs,
	DEVTOOLS_URL_TIMEOUT_MS,
	killAndWait,
	sandboxDisabled,
} from "../src/utils/cdp-harness";
import { daemonRangeIsClear } from "./daemon-range";
import { callInSubprocess, mergeEnv } from "./module-call";

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const EXTENSION_DIR = join(import.meta.dir, "..", "..", "extension");
const EXTENSION_MANIFEST = join(
	EXTENSION_DIR,
	".output",
	"chrome-mv3",
	"manifest.json",
);
const DEMO_VERIFY = join(
	import.meta.dir,
	"..",
	"src",
	"utils",
	"demo-verify.ts",
);

type VerifyResult = { ok: boolean; findings: Array<Record<string, unknown>> };

/**
 * Budget for a test that drives a real browser end to end. A single run is allowed
 * DEVTOOLS_URL_TIMEOUT_MS just to reach the DevTools URL, and then still has to load
 * the extension, walk the tour and tear down; the first run of a file pays a cold
 * browser on top. Derived from that constant so raising the launch budget raises this
 * one, rather than leaving a literal to go stale.
 *
 * This is a budget, not a fit-to-observed-time value — a runner's cold
 * browser/extension load still costs more than a warm local one. It no longer
 * pads for `clickThroughTour` clicking a disabled last-step "Next" arrow as a
 * no-op (see the single-step regression test above); that's fixed, not budgeted around.
 */
const VERIFY_RUN_TIMEOUT_MS = DEVTOOLS_URL_TIMEOUT_MS * 2;

/** A finished run exits at once; a hang here cannot hide inside a browser budget. */
const CLI_EXIT_TIMEOUT_MS = 20000;

async function runVerify(
	planPath: string,
	env?: Record<string, string | undefined>,
): Promise<{ code: number; out: string; err: string }> {
	const proc = Bun.spawn(["bun", ENTRY, "demo", "--ext", "--verify", planPath], {
		stdout: "pipe",
		stderr: "pipe",
		...(env ? { env: mergeEnv(env) } : {}),
	});
	const [out, err, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, out, err };
}

function writePlan(dir: string, name: string, script: TourScript): string {
	const path = join(dir, name);
	writeFileSync(path, toPlanMarkdown(script));
	return path;
}

/** Parse the CLI's stdout the way a caller must — throws if it isn't valid JSON. */
function parseVerify(out: string): VerifyResult {
	return JSON.parse(out);
}

/** A clean run, or a failure that names what the harness actually reported. */
function expectClean(result: VerifyResult): void {
	if (result.ok) return;
	throw new Error(`expected a clean plan; verify reported ${describeFindings(result)}`);
}

/** The finding of `kind`, or a failure carrying every finding verify did report. */
function requireFinding(
	result: VerifyResult,
	kind: string,
): Record<string, unknown> {
	const found = result.findings.find((f) => f.kind === kind);
	if (!found) throw new Error(`no ${kind} finding in ${describeFindings(result)}`);
	return found;
}

function describeFindings(result: VerifyResult): string {
	return JSON.stringify(result.findings, null, 1);
}

const daemonClear = await daemonRangeIsClear();

describe.skipIf(process.env.PW_E2E !== "1" || !daemonClear)("demo --verify", () => {
	let server: ReturnType<typeof Bun.serve>;
	let base: string;
	let dir: string;

	/** Shared fixture script: base URL + title, per-test steps only. */
	function scriptWithSteps(steps: TourStep[]): TourScript {
		return { title: "verify fixture", startUrl: `${base}/entry.html`, steps };
	}

	beforeAll(() => {
		server = Bun.serve({
			port: 0,
			fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/entry.html") {
					return new Response(
						"<!doctype html><html><body>" +
							'<div id="ok-target">Ready</div>' +
							'<a id="next-link" href="/landed.html">Next</a>' +
							"</body></html>",
						{ headers: { "content-type": "text/html" } },
					);
				}
				if (path === "/landed.html") {
					return new Response(
						'<!doctype html><html><body><h1 id="landed">Landed</h1></body></html>',
						{ headers: { "content-type": "text/html" } },
					);
				}
				return new Response("not found", { status: 404 });
			},
		});
		base = `http://127.0.0.1:${server.port}`;
		dir = mkdtempSync(join(tmpdir(), "dg-verify-fixtures-"));

		// The harness needs a real built extension to load; build once for a fresh
		// checkout that has never run `bun run build` under pkg/extension.
		if (!existsSync(EXTENSION_MANIFEST)) {
			Bun.spawnSync(["bun", "run", "build"], { cwd: EXTENSION_DIR });
		}
	});

	afterAll(() => {
		server?.stop(true);
	});

	test("a wrong selector is reported as selector-unresolved, naming the step and selector", async () => {
		const script = scriptWithSteps([
			{
				title: "Missing target",
				selector: "#totally-bogus-selector-xyz",
				body: "This selector should not resolve.",
				advance: 500,
			},
			{ title: "Done", body: "End of tour.", advance: 500 },
		]);
		const plan = writePlan(dir, "wrong-selector.md", script);
		const { code, out } = await runVerify(plan);
		expect(code).toBe(0);
		const result = parseVerify(out);
		expect(result.ok).toBe(false);
		const finding = requireFinding(result, "selector-unresolved");
		expect(finding.selector).toBe("#totally-bogus-selector-xyz");
		// Ambiguous whether `step` is 0- or 1-indexed; the plan's own authored
		// numbering (`toPlanMarkdown`'s `i + 1`) is 1-indexed and is what an
		// agent re-reading the plan.md to fix it would expect, so that's assumed.
		expect(finding.step).toBe(1);
	}, VERIFY_RUN_TIMEOUT_MS);

	test("a click that navigates with no authored `navigate` is reported as unrecorded-navigation with the landed URL", async () => {
		const script = scriptWithSteps([
			{
				title: "Follow the link",
				selector: "#next-link",
				body: "Clicking this leaves the page.",
				action: { do: "click" },
				advance: 500,
			},
			{
				title: "Arrived",
				body: "You should now be on the next page.",
				advance: 500,
			},
		]);
		const plan = writePlan(dir, "unrecorded-nav.md", script);
		const { code, out } = await runVerify(plan);
		expect(code).toBe(0);
		const result = parseVerify(out);
		expect(result.ok).toBe(false);
		const finding = requireFinding(result, "unrecorded-navigation");
		expect(finding.url).toBe(`${base}/landed.html`);
		expect(typeof finding.step).toBe("number");
	}, VERIFY_RUN_TIMEOUT_MS);

	test("a clean plan yields ok:true and no findings", async () => {
		const script = scriptWithSteps([
			{
				title: "Look here",
				selector: "#ok-target",
				body: "This selector resolves fine.",
				advance: 500,
			},
			{ title: "Done", body: "End of the clean tour.", advance: 500 },
		]);
		const plan = writePlan(dir, "clean.md", script);
		const { code, out } = await runVerify(plan);
		expect(code).toBe(0);
		const result = parseVerify(out);
		expectClean(result);
		expect(result.findings).toEqual([]);
	}, VERIFY_RUN_TIMEOUT_MS);

	/**
	 * The last step's "Next step" arrow stays in the DOM, disabled, with its
	 * aria-label intact. `clickThroughTour` used to match it ahead of "Done" and
	 * click it — a no-op that looked like progress — so the walk spun out its
	 * whole iteration budget and never reached "done".
	 */
	test("a single-step tour reaches done rather than spinning on its disabled last-step Next arrow", async () => {
		const script = scriptWithSteps([
			{
				title: "Only step",
				selector: "#ok-target",
				body: "The only, and therefore last, step.",
				advance: 500,
			},
		]);
		const plan = writePlan(dir, "single-step-last.md", script);
		const { code, out } = await runVerify(plan);

		expect(code).toBe(0);
		expectClean(parseVerify(out));
	}, VERIFY_RUN_TIMEOUT_MS);


	test("a malformed plan is reported as a finding, never an unhandled throw", async () => {
		// No `startUrl`, no `## Steps`, no ```json fallback block — the real
		// parser (extractScriptFromMarkdown) throws; --verify must catch that,
		// not let it crash the process or print a bare stack trace.
		const path = join(dir, "malformed.md");
		writeFileSync(path, "---\ntitle: Broken\n---\n\nnothing parseable here\n");
		const { out } = await runVerify(path);
		expect(() => JSON.parse(out)).not.toThrow();
		const result = parseVerify(out);
		expect(result.ok).toBe(false);
		expect(result.findings.length).toBeGreaterThan(0);
		expect(typeof result.findings[0].kind).toBe("string");
	}, 15000);

	test("findings JSON is written to the process's real stdout, not just captured in-memory", async () => {
		const script = scriptWithSteps([
			{
				title: "Look here",
				selector: "#ok-target",
				body: "Fine.",
				advance: 500,
			},
		]);
		const plan = writePlan(dir, "stdout-sink.md", script);
		const proc = Bun.spawn(["bun", ENTRY, "demo", "--ext", "--verify", plan], {
			stdout: "pipe",
			stderr: "pipe",
		});
		// Stream straight off the child's OS pipe, not through a console.log stub.
		const chunks: Uint8Array[] = [];
		for await (const chunk of proc.stdout) chunks.push(chunk as Uint8Array);
		await proc.exited;
		const out = Buffer.concat(chunks).toString("utf8");
		expect(() => JSON.parse(out)).not.toThrow();
		expectClean(parseVerify(out));
	}, VERIFY_RUN_TIMEOUT_MS);

	test("two concurrent verify runs both succeed — a throwaway profile per run, not the user's browser", async () => {
		const planA = writePlan(
			dir,
			"concurrent-a.md",
			scriptWithSteps([
				{ title: "A", selector: "#ok-target", body: "A.", advance: 300 },
			]),
		);
		const planB = writePlan(
			dir,
			"concurrent-b.md",
			scriptWithSteps([
				{ title: "B", selector: "#ok-target", body: "B.", advance: 300 },
			]),
		);
		const [a, b] = await Promise.all([runVerify(planA), runVerify(planB)]);
		expect(a.code).toBe(0);
		expect(b.code).toBe(0);
		expectClean(parseVerify(a.out));
		expectClean(parseVerify(b.out));
	}, 60000);

	test("a plan path that does not exist is reported as plan-unreadable, not thrown", async () => {
		const missing = join(dir, "does-not-exist.md");
		const { code, out } = await runVerify(missing);
		expect(code).toBe(0);
		const result = parseVerify(out);
		expect(result.ok).toBe(false);
		expect(result.findings).toEqual([
			{
				step: 0,
				kind: "plan-unreadable",
				message: expect.stringMatching(/ENOENT|No such file or directory/),
			},
		]);
	}, 15000);

	test("a schema-invalid JSON script (non-.md path) is reported as plan-unreadable, not thrown", async () => {
		const path = join(dir, "invalid-schema.json");
		writeFileSync(path, JSON.stringify({ startUrl: "not-a-url", steps: [] }));
		const { code, out } = await runVerify(path);
		expect(code).toBe(0);
		const result = parseVerify(out);
		expect(result.ok).toBe(false);
		expect(result.findings).toEqual([
			{
				step: 0,
				kind: "plan-unreadable",
				message: expect.stringContaining("startUrl"),
			},
		]);
	}, 15000);

	/**
	 * Nothing rejected an in-flight CDP command when the socket went away, so a
	 * browser that died mid-run left every pending reply unsettled. That has no
	 * upper bound of its own and surfaces as whatever budget the caller set.
	 */
	function fakeBrowser(name: string, host: string): string {
		const path = join(dir, name);
		writeFileSync(
			path,
			`#!/bin/sh\necho "DevTools listening on ws://${host}/devtools/browser/fake" >&2\nwhile :; do sleep 0.5; done\n`,
			{ mode: 0o755 },
		);
		return path;
	}

	/**
	 * The browser's crash-handler children inherit its piped stderr and outlive it,
	 * so killing the browser does not bring that pipe to EOF. The runtime then holds
	 * the process open with no work left, which the caller can only see as its own
	 * budget running out.
	 */
	test("a browser that leaves a child holding its stderr does not keep the CLI alive", async () => {
		const path = join(dir, "grandchild-browser.sh");
		writeFileSync(
			path,
			'#!/bin/sh\necho "DevTools listening on ws://127.0.0.1:1/nope" >&2\nsleep 120 &\nexec sleep 120\n',
			{ mode: 0o755 },
		);
		const plan = writePlan(
			dir,
			"grandchild.md",
			scriptWithSteps([{ title: "Any", body: "Any." }]),
		);
		const { code, out } = await runVerify(plan, { DG_VERIFY_BROWSER: path });
		expect(code).toBe(0);
		requireFinding(parseVerify(out), "harness-error");
	}, CLI_EXIT_TIMEOUT_MS);

	test("a CDP connection that drops mid-command is reported, not waited out", async () => {
		const cdp = Bun.serve({
			port: 0,
			fetch(req, server) {
				if (server.upgrade(req)) return;
				return new Response("no upgrade", { status: 400 });
			},
			websocket: {
				message(sock) {
					sock.close();
				},
			},
		});
		try {
			const plan = writePlan(
				dir,
				"cdp-drop.md",
				scriptWithSteps([{ title: "Any", body: "Any." }]),
			);
			const { out } = await runVerify(plan, {
				DG_VERIFY_BROWSER: fakeBrowser("drop-browser.sh", cdp.url.host),
			});
			const finding = requireFinding(parseVerify(out), "harness-error");
			expect(String(finding.message)).toContain("CDP connection closed");
		} finally {
			cdp.stop(true);
		}
	}, VERIFY_RUN_TIMEOUT_MS);

	test("a CDP command that never gets a reply names the method it was waiting on", async () => {
		const timeoutMs = 200;
		const started = Date.now();
		const cdp = Bun.serve({
			port: 0,
			fetch(req, server) {
				if (server.upgrade(req)) return;
				return new Response("no upgrade", { status: 400 });
			},
			websocket: {
				message() {
					return;
				},
			},
		});
		try {
			const plan = writePlan(
				dir,
				"cdp-silent.md",
				scriptWithSteps([{ title: "Any", body: "Any." }]),
			);
			const { out } = await runVerify(plan, {
				DG_VERIFY_BROWSER: fakeBrowser("silent-browser.sh", cdp.url.host),
				DG_CDP_COMMAND_TIMEOUT_MS: String(timeoutMs),
			});
			const finding = requireFinding(parseVerify(out), "harness-error");
			expect(String(finding.message)).toContain("got no CDP reply");
			expect(String(finding.message)).toContain("Target.getTargets");
			expect(String(finding.message)).toContain(`within ${timeoutMs}ms`);
			expect(Date.now() - started).toBeLessThan(10_000);
		} finally {
			cdp.stop(true);
		}
	}, 15_000);

	test("a broken DG_VERIFY_BROWSER override is reported as a harness-error finding, not a crash", async () => {
		const plan = writePlan(
			dir,
			"harness-error.md",
			scriptWithSteps([
				{
					title: "Look here",
					selector: "#ok-target",
					body: "Fine.",
					advance: 500,
				},
			]),
		);
		const { code, out } = await runVerify(plan, {
			DG_VERIFY_BROWSER: "/nonexistent/binary-does-not-exist-xyz",
		});
		expect(code).toBe(0);
		const result = parseVerify(out);
		expect(result.ok).toBe(false);
		expect(result.findings).toEqual([
			{
				step: 0,
				kind: "harness-error",
				message: expect.stringContaining(
					"nonexistent/binary-does-not-exist-xyz",
				),
			},
		]);
	}, 15000);
});

describe("resolveExtensionDir", () => {
	test("a dev checkout's own build takes priority over any staged install", async () => {
		const fakeRepoRoot = mkdtempSync(join(tmpdir(), "dg-verify-fake-repo-"));
		const devDir = join(
			fakeRepoRoot,
			"pkg",
			"extension",
			".output",
			"chrome-mv3",
		);
		mkdirSync(devDir, { recursive: true });
		writeFileSync(
			join(devDir, "manifest.json"),
			JSON.stringify({ name: "dev-sentinel" }),
		);
		try {
			const result = await callInSubprocess(
				DEMO_VERIFY,
				"resolveExtensionDir",
				{
					CLAUDE_PLUGIN_ROOT: fakeRepoRoot,
				},
			);
			expect(result).toEqual({ ok: true, value: devDir });
		} finally {
			rmSync(fakeRepoRoot, { recursive: true, force: true });
		}
	});
});

describe("CDP command timeout", () => {
	test("a real browser keeps 20s, and only a positive integer override shortens it", () => {
		expect(cdpCommandTimeoutMs({})).toBe(20_000);
		expect(cdpCommandTimeoutMs({ DG_CDP_COMMAND_TIMEOUT_MS: "200" })).toBe(200);
		expect(cdpCommandTimeoutMs({ DG_CDP_COMMAND_TIMEOUT_MS: "0" })).toBe(20_000);
		expect(cdpCommandTimeoutMs({ DG_CDP_COMMAND_TIMEOUT_MS: "nope" })).toBe(
			20_000,
		);
	});
});

describe("browser sandbox flag", () => {
	test("an environment that asks for nothing keeps the sandbox", () => {
		expect(sandboxDisabled({})).toBe(false);
		expect(browserArgs("/p", "/e", false)).not.toContain("--no-sandbox");
		expect(browserArgs("/p", undefined, false)).toContain("--headless=new");
		expect(browserArgs("/p", undefined, false, false)).not.toContain("--headless=new");
	});

	test("DG_VERIFY_NO_SANDBOX turns it off, for a kernel that gives Chrome no usable one", () => {
		expect(sandboxDisabled({ DG_VERIFY_NO_SANDBOX: "1" })).toBe(true);
		expect(browserArgs("/p", "/e", true)).toContain("--no-sandbox");
	});

	test("the launch args always carry the throwaway profile and the extension under test", () => {
		const args = browserArgs("/tmp/profile", "/tmp/ext", false);

		expect(args).toContain("--user-data-dir=/tmp/profile");
		expect(args).toContain("--load-extension=/tmp/ext");
		expect(args).toContain("--disable-extensions-except=/tmp/ext");
		expect(args).toContain("--remote-debugging-port=0");
	});

	test("a fixture-page launch carries no extension flags", () => {
		const args = browserArgs("/tmp/profile", undefined, false);

		expect(args.some((arg) => arg.startsWith("--load-extension="))).toBe(false);
		expect(
			args.some((arg) => arg.startsWith("--disable-extensions-except=")),
		).toBe(false);
	});
});

describe("browser teardown always terminates", () => {
	const HARNESS_PATH = join(
		import.meta.dir,
		"..",
		"src",
		"utils",
		"cdp-harness.ts",
	);

	/**
	 * The runner's job log ends with `Terminate orphan process: pid (chrome)`, so a
	 * browser does sometimes outlive SIGTERM. Waiting on that with no bound gave the
	 * wait no way to fail except by exhausting whatever budget the caller had set.
	 */
	test("a process that ignores SIGTERM is still gone when the wait returns", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-teardown-"));
		const ready = join(dir, "trapped");
		const proc = Bun.spawn(
			[
				"sh",
				"-c",
				`trap '' TERM; : > ${ready}; while :; do sleep 0.2; done`,
			],
			{ stdout: "ignore", stderr: "ignore" },
		);
		while (!existsSync(ready)) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		await killAndWait(proc, 500);
		expect(await proc.exited).not.toBe(0);
		rmSync(dir, { recursive: true, force: true });
	}, 15000);

	/**
	 * The grace is a ceiling, not a delay: an uncleared timer keeps the event loop
	 * alive, which is what once left `demo --verify` idling after it had already
	 * printed its findings. A 30s grace against a browser that exits at once is
	 * only observable from outside the process.
	 */
	test("a browser that exits at once leaves no timer holding the process open", async () => {
		const started = Date.now();
		const proc = Bun.spawn(
			[
				process.execPath,
				"-e",
				`import { killAndWait } from ${JSON.stringify(HARNESS_PATH)};
const child = Bun.spawn(["sh", "-c", "while :; do sleep 0.2; done"], { stdout: "ignore", stderr: "ignore" });
await killAndWait(child, 30000);
console.log("returned");`,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		const [out, code] = await Promise.all([
			new Response(proc.stdout).text(),
			proc.exited,
		]);
		expect(code).toBe(0);
		expect(out.trim()).toBe("returned");
		expect(Date.now() - started).toBeLessThan(10000);
	}, 40000);
});

describe("the DevTools wait releases the process it was blocking", () => {
	const HARNESS = join(import.meta.dir, "..", "src", "utils", "cdp-harness.ts");

	/**
	 * The stream deliberately never closes, the way a live browser's stderr does not.
	 * An uncleared timeout kept the event loop alive for its whole budget, so every
	 * `demo --verify` sat idle for 15 seconds after printing its findings.
	 */
	test("a process that has its URL exits instead of waiting out the budget", async () => {
		const started = Date.now();
		const proc = Bun.spawn(
			[
				process.execPath,
				"-e",
				`import { waitForDevtoolsUrl, DEVTOOLS_URL_TIMEOUT_MS } from ${JSON.stringify(HARNESS)};
const stream = new ReadableStream({
	start(c) {
		c.enqueue(new TextEncoder().encode("DevTools listening on ws://127.0.0.1:1/probe\\n"));
	},
});
console.log(await waitForDevtoolsUrl(stream, DEVTOOLS_URL_TIMEOUT_MS));`,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		const [out, code] = await Promise.all([
			new Response(proc.stdout).text(),
			proc.exited,
		]);

		expect(code).toBe(0);
		expect(out.trim()).toBe("ws://127.0.0.1:1/probe");
		expect(Date.now() - started).toBeLessThan(DEVTOOLS_URL_TIMEOUT_MS / 2);
	}, DEVTOOLS_URL_TIMEOUT_MS * 2);
});
