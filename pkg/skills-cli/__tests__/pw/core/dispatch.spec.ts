import { describe, expect, test } from "bun:test";
import { CODE_COMMAND } from "../../../src/pw/code/index";
import { COMMANDS } from "../../../src/pw/commands/index";
import evalSpec from "../../../src/pw/commands/eval/spec";
import goto from "../../../src/pw/commands/goto/spec";
import clickSpec from "../../../src/pw/commands/click/spec";
import fillSpec from "../../../src/pw/commands/fill/spec";
import screenshotSpec from "../../../src/pw/commands/screenshot/spec";
import snapshotRun from "../../../src/pw/commands/snapshot/run";
import snapshotSpec from "../../../src/pw/commands/snapshot/spec";
import stateLoad from "../../../src/pw/commands/state-load/spec";
import { UsageError } from "../../../src/pw/core/args";
import {
	type DispatchOptions,
	describeError,
	dispatch,
} from "../../../src/pw/core/dispatch";
import type { CommandSpec, Ctx, DaemonHandler, HandlerResult, ParsedArgs } from "../../../src/pw/core/spec";
import {
	argsFor,
	fakeCtx,
	FakePage,
	fakeEvents,
	gateOptions,
	useTempScratch,
} from "../../../src/pw/test-support";

const scratch = useTempScratch();

const options = gateOptions;

const returning =
	(outcome: HandlerResult): DaemonHandler =>
	async () =>
		outcome;

describe("dispatch", () => {
	test("renders page, auto snapshot at depth 6, and exit code 0 for a page-changing command", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const out = await dispatch(
			returning({ snapshot: true }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options(),
		);
		expect(out.exitCode).toBe(0);
		expect(out.text).toContain(
			"### Page\n- Page URL: https://example.test/\n- Page Title: Example",
		);
		expect(out.text).toMatch(
			/### Snapshot\n\[Snapshot\]\(.+page-.+\.yml\) 19 B, 1 line/,
		);
		expect(page.snapshotCalls).toEqual([{ mode: "ai", depth: 6 }]);
	});

	test("writes no snapshot for a restricted session", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const out = await dispatch(
			returning({ snapshot: true }),
			goto,
			argsFor(goto, "a.test"),
			{ ...ctx, restricted: true },
			options(),
		);
		expect(out.exitCode).toBe(0);
		expect(out.text).not.toContain("### Snapshot");
		expect(page.snapshotCalls).toEqual([]);
	});

	test("prints a string result as is and any other result as JSON", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const text = (result: unknown) =>
			dispatch(
				returning({ result }),
				evalSpec,
				argsFor(evalSpec, "x"),
				ctx,
				options(),
			);
		expect((await text("plain")).text).toContain("### Result\nplain");
		expect((await text({ a: 1 })).text).toContain('### Result\n{\n  "a": 1\n}');
	});

	test("shows the page section only when the page header changed", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		const run = () =>
			dispatch(
				returning({ result: "1" }),
				evalSpec,
				argsFor(evalSpec, "x"),
				ctx,
				options({ state }),
			);
		expect((await run()).text).toContain("### Page");
		expect((await run()).text).not.toContain("### Page");
	});

	test("turns a thrown error into an Error section, exit code 1, and no snapshot", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const failing: DaemonHandler = async () => {
			throw new Error("Ref not found: e9. Take a new snapshot.");
		};
		const out = await dispatch(
			failing,
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options(),
		);
		expect(out.exitCode).toBe(1);
		expect(out.text).toStartWith(
			"### Error\nRef not found: e9. Take a new snapshot.",
		);
		expect(out.text).toContain("### Page");
		expect(out.text).not.toContain("### Snapshot");
		expect(page.snapshotCalls).toEqual([]);
	});

	test("an explicit snapshot request honors depth 0 as unlimited", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		await dispatch(
			returning({ snapshot: { depth: 0 } }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options(),
		);
		expect(page.snapshotCalls).toEqual([{ mode: "ai", depth: 0 }]);
	});

	test("scopes an explicit snapshot to its target and restores the ref map", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const out = await dispatch(
			returning({ snapshot: { target: "e3" } }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options(),
		);
		expect(out.text).toContain("[Snapshot](");
		expect(page.snapshotCalls).toEqual([{ mode: "ai", depth: 1 }]);
	});

	test("reports a missing snapshot target as an error", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.missing("aria-ref=e9");
		const out = await dispatch(
			returning({ snapshot: { target: "e9" } }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options(),
		);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("Ref not found: e9. Take a new snapshot.");
	});

	test("raw hides the auto snapshot but keeps the link of an explicit snapshot", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const auto = await dispatch(
			returning({ result: "v", snapshot: true }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options({ raw: true }),
		);
		expect(auto.text).toBe("v");
		const explicit = await dispatch(
			returning({ snapshot: {} }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options({ raw: true }),
		);
		expect(explicit.text).toStartWith("[Snapshot](");
	});

	test("shows the generated code only with codegen", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const handler = returning({ code: "await page.goto('x');" });
		expect(
			(await dispatch(handler, goto, argsFor(goto, "a.test"), ctx, options()))
				.text,
		).not.toContain("Ran Playwright code");
		expect(
			(
				await dispatch(
					handler,
					goto,
					argsFor(goto, "a.test"),
					ctx,
					options({ codegen: true }),
				)
			).text,
		).toContain("await page.goto('x');");
	});

	test("lists drained console events", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		ctx.events = fakeEvents({
			drain: () => [{ type: "error", text: "bad" }],
			totals: () => ({ errors: 1, warnings: 0 }),
		});
		const out = await dispatch(
			returning({ result: "1" }),
			evalSpec,
			argsFor(evalSpec, "x"),
			ctx,
			options(),
		);
		expect(out.text).toContain(
			"### Events\n- Console: 1 new (1 error)\n  - [error] bad",
		);
		expect(out.text).toContain("- Console: 1 errors, 0 warnings");
	});
});

describe("dispatch depth and modal state", () => {
	const depthOf = async (
		options: Partial<DispatchOptions>,
		snapshot: HandlerResult["snapshot"] = true,
	) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		await dispatch(
			returning({ snapshot }),
			goto,
			argsFor(goto, "a.test"),
			ctx,
			gateOptions(options),
		);
		return (page.snapshotCalls[0] as { depth: number }).depth;
	};

	test("defaults to 6, then env, then the session value", async () => {
		expect(await depthOf({})).toBe(6);
		expect(await depthOf({ envDepth: 3 })).toBe(3);
		expect(await depthOf({ envDepth: 3, sessionDepth: 9 })).toBe(9);
	});

	test("a per-call depth beats the session and env values, and 0 stays unlimited", async () => {
		expect(await depthOf({ envDepth: 3, sessionDepth: 9 }, { depth: 2 })).toBe(
			2,
		);
		expect(await depthOf({ sessionDepth: 9 }, { depth: 0 })).toBe(0);
	});

	test("lets a usage error from a handler reach the caller as exit code 2", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const failing: DaemonHandler = async () => {
			throw new UsageError("Invalid --status 'x'");
		};
		await expect(
			dispatch(failing, goto, argsFor(goto, "a.test"), ctx, options()),
		).rejects.toBeInstanceOf(UsageError);
	});

	test("prints downloads under Events and pending dialogs or choosers under Modal state", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, {
			drainNotices: () => ["- Downloaded a.csv to /tmp/a.csv"],
			modal: () => ['- [File chooser]: can be handled by the "upload" command'],
		});
		const out = await dispatch(
			returning({ result: "1" }),
			evalSpec,
			argsFor(evalSpec, "x"),
			ctx,
			options(),
		);
		expect(out.text).toContain("### Events\n- Downloaded a.csv to /tmp/a.csv");
		expect(out.text).toEndWith(
			'### Modal state\n- [File chooser]: can be handled by the "upload" command',
		);
	});

	test("returns at once with the modal state when a dialog opens during the action", async () => {
		let open: () => void = () => undefined;
		let pending = false;
		const { ctx, page } = fakeCtx(scratch.dir, undefined, {
			hasDialog: () => pending,
			modal: () =>
				pending
					? [
							'- ["alert" dialog with message "Hi"]: can be handled by the "dialog-accept" or "dialog-dismiss" command',
						]
					: [],
			watchDialog: () => ({
				opened: new Promise<void>((resolve) => {
					open = resolve;
				}),
				dispose: () => undefined,
			}),
		});
		const hanging: DaemonHandler = () => new Promise(() => undefined);
		const running = dispatch(
			hanging,
			goto,
			argsFor(goto, "a.test"),
			ctx,
			options(),
		);
		pending = true;
		open();
		const out = await running;
		expect(out.exitCode).toBe(0);
		expect(out.text).toBe(
			'### Modal state\n- ["alert" dialog with message "Hi"]: can be handled by the "dialog-accept" or "dialog-dismiss" command',
		);
		expect(page.snapshotCalls).toEqual([]);
	});
});

describe("describeError", () => {
	test("turns a missing Playwright binary into an install hint", () => {
		const message =
			"Executable doesn't exist at /h/.cache/ms-playwright/firefox-1509/firefox/firefox\n╔═╗";
		expect(describeError(new Error(message))).toBe(
			"Playwright firefox is not installed at /h/.cache/ms-playwright/firefox-1509/firefox/firefox. A system Firefox cannot stand in: playwright-core drives only its own Firefox build. run: bunx playwright-core install firefox",
		);
	});

	test("strips terminal colors and keeps only the first 12 lines", () => {
		const message = [
			"\u001b[31mfirst\u001b[39m",
			...Array.from({ length: 20 }, (_, i) => `line ${i}`),
		].join("\n");
		const lines = describeError(new Error(message)).split("\n");
		expect(lines).toHaveLength(12);
		expect(lines[0]).toBe("first");
	});

	test("shortens very long lines", () => {
		expect(describeError(new Error("x".repeat(1000))).length).toBeLessThan(310);
	});

	test("accepts a non-error value", () => {
		expect(describeError("oops")).toBe("oops");
	});
});

describe("dispatch phi_sites", () => {
	const phiSites = ["https://example.test"];
	const DATA_VERBS = [
		"snapshot",
		"screenshot",
		"eval",
		"run-code",
		"console",
		"network",
		"localstorage-get",
		"localstorage-list",
		"sessionstorage-get",
		"sessionstorage-list",
		"cookie-get",
		"cookie-list",
		"pdf",
	];

	test.each(DATA_VERBS)("refuses %s on a listed site before the handler runs", async (verb) => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		const handler: DaemonHandler = async () => {
			ran = true;
			return { result: "chart row 42" };
		};
		const out = await dispatch(handler, { ...evalSpec, name: verb, readsPage: true }, argsFor(evalSpec, "x"), ctx, options({ phiSites }));
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("https://example.test is listed in [pw] phi_sites");
		expect(out.text).not.toContain("chart row 42");
	});

	test("promises no allowance, names a way forward and does not tell the agent to remove the site", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const handler: DaemonHandler = async () => ({ result: "x" });

		const out = await dispatch(handler, { ...evalSpec, name: "snapshot", readsPage: true }, argsFor(evalSpec, "x"), ctx, options({ phiSites }));

		expect(out.text).not.toMatch(/can allow|allow this site|allow it/i);
		expect(out.text).toContain("use pw --ext");
		expect(out.text).not.toMatch(/remove the site/i);
	});

	test("refuses a data verb on a listed site reached through a trailing-dot host", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://example.test./patients/jane-doe";
		let ran = false;
		const handler: DaemonHandler = async () => {
			ran = true;
			return { result: "chart row 42" };
		};
		const out = await dispatch(handler, evalSpec, argsFor(evalSpec, "x"), ctx, options({ phiSites }));
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("chart row 42");
	});

	test("replaces the result when a read handler navigates onto a listed site", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.org/";
		const handler: DaemonHandler = async () => {
			page.url = () => "https://example.test/patients/jane-doe";
			return { result: "chart row 42" };
		};
		const out = await dispatch(handler, evalSpec, argsFor(evalSpec, "x"), ctx, options({ phiSites }));
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("https://example.test is listed in [pw] phi_sites");
		expect(out.text).not.toContain("chart row 42");
		expect(out.text).not.toContain("jane-doe");
	});

	test("reduces the page header to the origin on a listed site", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://example.test/patients/jane-doe";
		page.title = async () => "Jane Doe chart";
		const out = await dispatch(returning({}), goto, argsFor(goto, "a.test"), ctx, options({ phiSites }));
		expect(out.text).toContain("https://example.test");
		expect(out.text).not.toContain("jane-doe");
		expect(out.text).not.toContain("Jane Doe");
	});

	test("keeps the full header on a site that is not listed", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://example.test/patients/jane-doe";
		const out = await dispatch(returning({}), goto, argsFor(goto, "a.test"), ctx, options({ phiSites: ["https://other.org"] }));
		expect(out.text).toContain("https://example.test/patients/jane-doe");
	});

	test("flags every daemon verb that returns page content, and each other verb is named as checked", () => {
		const CHECKED_NOT_READING = new Set([
			"attach", "check", "click", "close", "close-all", "cookie-clear", "cookie-delete", "cookie-set", "dblclick",
			"delete-data", "dialog-accept", "dialog-dismiss", "drag", "fill", "go-back", "go-forward", "goto", "hover",
			"install-browser", "keydown", "keyup", "kill-all", "list", "localstorage-clear", "localstorage-delete",
			"localstorage-set", "mousedown", "mousemove", "mouseup", "mousewheel", "network-state-set", "open", "press",
			"reload", "resize", "route", "route-list", "select", "sessionstorage-clear", "sessionstorage-delete",
			"sessionstorage-set", "state-load", "state-save", "tab-close", "tab-new", "tab-select", "tracing-start",
			"tab-list", "tracing-stop", "type", "uncheck", "unroute", "upload", "video-start", "video-stop", "video-chapter",
		]);
		const daemon = [...COMMANDS, CODE_COMMAND].filter((entry) => entry.spec.side === "daemon").map((entry) => entry.spec);
		const reading = daemon.filter((spec) => spec.readsPage).map((spec) => spec.name).sort();
		expect(reading).toEqual([...DATA_VERBS].sort());
		const unclassified = daemon.filter((spec) => !spec.readsPage && !CHECKED_NOT_READING.has(spec.name)).map((spec) => spec.name);
		expect(unclassified).toEqual([]);
	});

	test("runs a data verb on a site that is not listed", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(returning({ result: "fine" }), evalSpec, argsFor(evalSpec, "x"), ctx, options({ phiSites: ["https://other.org"] }));
		expect(out.exitCode).toBe(0);
		expect(out.text).toContain("fine");
	});

	test("runs a data verb when the list is empty", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(returning({ result: "fine" }), evalSpec, argsFor(evalSpec, "x"), ctx, options({ phiSites: [] }));
		expect(out.exitCode).toBe(0);
	});

	test("writes no automatic snapshot and no console lines on a listed site", async () => {
		const { ctx, page } = fakeCtx(scratch.dir, undefined, {
			drain: () => [{ type: "log", text: "patient 42", timestamp: 0 }] as never,
		});
		const out = await dispatch(returning({ snapshot: true }), goto, argsFor(goto, "a.test"), ctx, options({ phiSites }));
		expect(out.exitCode).toBe(0);
		expect(out.text).not.toContain("### Snapshot");
		expect(out.text).not.toContain("patient 42");
		expect(page.snapshotCalls).toEqual([]);
	});

	test("withholds dialog text and download notices on a listed site", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, {
			drainNotices: () => ["- Downloaded jane-doe-chart.pdf to /tmp/jane-doe-chart.pdf"],
			modal: () => ['- ["alert" dialog with message "Jane Doe is overdue"]: can be handled by the "dialog-accept" command'],
		});
		const out = await dispatch(returning({}), goto, argsFor(goto, "a.test"), ctx, options({ phiSites }));
		expect(out.text).not.toContain("jane-doe");
		expect(out.text).not.toContain("Jane Doe");
		expect(out.text).toContain("withheld");
	});

	test("withholds dialog text when a dialog opens during the action on a listed site", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, {
			hasDialog: () => true,
			modal: () => ['- ["alert" dialog with message "Jane Doe is overdue"]: can be handled by the "dialog-accept" command'],
		});
		const out = await dispatch(returning({}), goto, argsFor(goto, "a.test"), ctx, options({ phiSites }));
		expect(out.text).not.toContain("Jane Doe");
		expect(out.text).toContain("withheld");
	});

	test("keeps dialog text and notices on a site that is not listed", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, {
			modal: () => ['- ["alert" dialog with message "Hi"]: x'],
		});
		const out = await dispatch(returning({}), goto, argsFor(goto, "a.test"), ctx, options({ phiSites: ["https://other.org"] }));
		expect(out.text).toContain('dialog with message "Hi"');
	});
});

describe("dispatch in a Blood Browser session", () => {
	const REFUSED = "pw state-load is refused in a Blood Browser session: dg puts no saved login into Blood Browser.";

	test("state-load is refused before its handler runs, and no cookie is added", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		let ran = false;
		const out = await dispatch(
			async () => ((ran = true), {}),
			stateLoad,
			argsFor(stateLoad, "/work/state.json"),
			ctx,
			options({ unguarded: true, blood: { fallback: true } }),
		);
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text.split("\n")).toContain(REFUSED);
		expect(page.calls.filter((call) => call.startsWith("context.addCookies"))).toEqual([]);
	});

	test("state-load runs in a session that is not Blood", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		await dispatch(async () => ((ran = true), {}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, options());
		expect(ran).toBe(true);
	});
});

describe("dispatch fallback in a Blood Browser session", () => {
	const DIRTY = (reason: string, dirtyVerb: string, verb: string) =>
		`dg stayed in Blood Browser (${reason}): pw ${dirtyVerb} already ran in this session, and a switch to Chromium would lose its effect or repeat an action. dg did not run pw ${verb} again. Next: run pw close, open with --scratch --headless --browser=chromium, and check what the earlier steps changed before you do one again.`;
	const blood = (state: DispatchOptions["state"] = {}) => options({ unguarded: true, blood: { fallback: true }, state });
	const plain = (state: DispatchOptions["state"] = {}) => options({ unguarded: true, blood: { fallback: false }, state });
	const chromium = (state: DispatchOptions["state"] = {}) => options({ state });
	const answering = (status: number | undefined, result: HandlerResult = {}): DaemonHandler => async (ctx) => {
		ctx.events.documentStatus = () => status;
		return result;
	};
	const failing = (message: string, ...status: [(number | undefined)?]): DaemonHandler => async (ctx) => {
		if (status.length > 0) ctx.events.documentStatus = () => status[0];
		throw new Error(message);
	};
	const lastErrorLine = (text: string): string | undefined => {
		const section = text.split("### Error\n")[1]?.split("\n### ")[0];
		return section?.trimEnd().split("\n").at(-1);
	};
	const run = (handler: DaemonHandler, spec: CommandSpec, args: ParsedArgs, ctx: Ctx, opts: DispatchOptions) =>
		dispatch(handler, spec, args, ctx, opts);

	test("a goto that passes with status 403 gives a 403 reason, no address and exit code 0", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await run(answering(403), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood());
		expect(out.exitCode).toBe(0);
		expect(out.fallback).toEqual({ reason: "the site answered 403" });
	});

	test("a screenshot and a snapshot of an element that time out start no switch", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const timeout = failing("screenshot: Timeout 5000ms exceeded.");
		for (const spec of [screenshotSpec, snapshotSpec]) {
			expect((await run(timeout, spec, argsFor(spec, "#missing"), ctx, blood())).fallback).toBeUndefined();
			expect((await run(timeout, spec, argsFor(spec), ctx, blood())).fallback).toEqual({ reason: "the page script failed" });
		}
	});

	test("the address for a switch is the one that the goto loaded, with no text directive", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), goto, argsFor(goto, "a.test/chart#:~:text=Ali"), ctx, blood(state));
		const out = await run(returning({}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
		expect(out.fallback?.address).toStartWith("https://a.test/chart");
		expect(out.fallback?.address).not.toContain("Ali");
	});

	test("a goto with status 429 gives no fallback member", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood());
		expect(out.fallback).toBeUndefined();
	});

	test("a read verb that fails after a goto carries the address that the caller gave", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.exitCode).toBe(1);
		expect(out.fallback).toEqual({ reason: "the page script failed", address: "http://127.0.0.1:1/a" });
	});

	test("a failed goto leaves out the address, and the last goto that passed stays the address", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state: DispatchOptions["state"] = {};
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const failed = await run(failing("goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:1/b"), goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		expect(failed.fallback).toEqual({ reason: "the page did not load: net::ERR_CONNECTION_REFUSED" });
		const later = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(later.fallback).toEqual({ reason: "the page script failed", address: "http://127.0.0.1:1/a" });
	});

	test("a goto whose automatic snapshot times out gives the page script reason and keeps text and exit code", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.ariaSnapshot = async () => {
			throw new Error("ariaSnapshot: Timeout 5000ms exceeded.");
		};
		const out = await run(returning({ snapshot: true }), goto, argsFor(goto, "a.test"), ctx, blood());
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("ariaSnapshot: Timeout 5000ms exceeded.");
		expect(out.fallback?.reason).toBe("the page script failed");
	});

	test("a snapshot verb on a crashed page gives the crash reason and the loaded address", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		page.ariaSnapshot = async () => {
			throw new Error("page.ariaSnapshot: Target crashed");
		};
		const out = await run(snapshotRun, snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.exitCode).toBe(1);
		expect(out.fallback).toEqual({ reason: "the page crashed", address: "http://127.0.0.1:1/a" });
	});

	test("a snapshot verb on a crashed page in a dirty session adds the dirty line", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), clickSpec, argsFor(clickSpec, "e1"), ctx, blood(state));
		page.ariaSnapshot = async () => {
			throw new Error("page.ariaSnapshot: Target crashed");
		};
		const out = await run(snapshotRun, snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
		expect(lastErrorLine(out.text)).toBe(DIRTY("the page crashed", "click", "snapshot"));
	});

	test("a 429 goto whose automatic snapshot fails gives no fallback, and a later read verb gives none either", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		page.ariaSnapshot = async () => {
			throw new Error("ariaSnapshot: Timeout 5000ms exceeded.");
		};
		const first = await run(answering(429, { snapshot: true }), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		expect(first.fallback).toBeUndefined();
		const later = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(later.fallback).toBeUndefined();
	});

	test("state-load after a 429 goto gives its reason and leaves out the 429 address", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const out = await run(async () => ({}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
		expect(out.fallback).toEqual({ reason: "state-load does not run in Blood Browser" });
	});

	test("state-load after a 429 goto and a click adds the dirty line", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		await run(returning({}), clickSpec, argsFor(clickSpec, "e1"), ctx, blood(state));
		const out = await run(async () => ({}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
		expect(lastErrorLine(out.text)).toBe(DIRTY("state-load does not run in Blood Browser", "click", "state-load"));
	});

	test("a goto that fails after a 429 goto still gives its fallback", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const out = await run(failing("goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:1/b", undefined), goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		expect(out.fallback).toEqual({ reason: "the page did not load: net::ERR_CONNECTION_REFUSED" });
	});

	test("a good goto after a 429 goto clears the limit and becomes the address", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		await run(answering(200), goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toEqual({ reason: "the page script failed", address: "http://127.0.0.1:1/b" });
	});

	test("a goto that fails with an unknown error after a 429 goto keeps the limit and the 429 address, so a failed snapshot gives no fallback", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		await run(failing("goto: Protocol error (Page.navigate): Cannot navigate to invalid URL"), goto, argsFor(goto, "bad"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
	});

	test("a goto that times out after a 429 answer gives no fallback, and a later read failure gives none either", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		const timedOut = failing("page.goto: Timeout 30000ms exceeded.", 429);
		const first = await run(timedOut, goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		expect(first.exitCode).toBe(1);
		expect(first.fallback).toBeUndefined();
		const later = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(later.fallback).toBeUndefined();
	});

	test("a goto that times out after a 429 answer keeps the earlier good address out of the limit", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const timedOut = failing("page.goto: Timeout 30000ms exceeded.", 429);
		await run(timedOut, goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		expect(state).toMatchObject({ limited: true, address: "http://127.0.0.1:1/a" });
	});

	test("a goto that times out after a 500 answer still gives the timeout reason", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const timedOut = failing("page.goto: Timeout 30000ms exceeded.", 500);
		const out = await run(timedOut, goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood());
		expect(out.fallback).toEqual({ reason: "the page did not load: timeout" });
	});

	test("a goto to the same document with a new fragment keeps the 429 limit", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		page.urlOverride = "http://127.0.0.1:1/a";
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		page.urlOverride = "http://127.0.0.1:1/a#section";
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a#section"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
		const load = await run(async () => ({}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
		expect(load.fallback).toEqual({ reason: "state-load does not run in Blood Browser" });
	});

	test("a fragment goto after a redirect to a 429 document keeps the limit, because the document is the one that answered", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		page.urlOverride = "http://127.0.0.1:1/limited";
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/start"), ctx, blood(state));
		page.urlOverride = "http://127.0.0.1:1/limited#section";
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/limited#section"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
	});

	test("a goto with no answer to another document clears the 429 limit", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		page.urlOverride = "http://127.0.0.1:1/a";
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		page.urlOverride = "about:blank";
		await run(answering(undefined), goto, argsFor(goto, "about:blank"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toEqual({ reason: "the page script failed", address: "about:blank" });
	});

	test("a goto that loads but whose snapshot fails with an unknown error still becomes the address", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		page.ariaSnapshot = async () => {
			throw new Error("ariaSnapshot: Execution context was destroyed");
		};
		await run(returning({ snapshot: true }), goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toEqual({ reason: "the page script failed", address: "http://127.0.0.1:1/b" });
	});

	test("a goto that a dialog interrupts keeps the status of its document", async () => {
		for (const [status, address] of [[429, undefined], [200, "http://127.0.0.1:1/a"]] as const) {
			const { ctx } = fakeCtx(scratch.dir, undefined, { hasDialog: () => true, modal: () => ['- ["alert" dialog with message "Hi"]: x'], documentStatus: () => status });
			const state: DispatchOptions["state"] = { address: "http://127.0.0.1:1/old" };
			await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
			const load = await run(returning({}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
			expect(load.fallback).toEqual({ reason: "state-load does not run in Blood Browser", ...(address ? { address } : {}) });
		}
	});

	test("a fragment goto keeps the 429 limit when the page changed its own address", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		page.urlOverride = "http://127.0.0.1:1/other#s";
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/other#s"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
	});

	test("a 429 document that goes on to another page by itself keeps the limit for its goto and for later read verbs", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		const redirected = (status: number, error?: string): DaemonHandler => async (own) => {
			own.events.rateLimits = () => ["http://127.0.0.1:1/limited"];
			own.events.documentStatus = () => status;
			if (error) throw new Error(error);
			return {};
		};
		const refused = await run(redirected(403), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		expect(refused.fallback).toBeUndefined();
		const late = await run(redirected(200, "goto: Timeout 60000ms exceeded."), goto, argsFor(goto, "http://127.0.0.1:1/a"), fakeCtx(scratch.dir).ctx, blood());
		expect(late.fallback).toBeUndefined();
		const read = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(read.fallback).toBeUndefined();
		await run(answering(200), goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		const again = await run(failing("goto: Timeout 60000ms exceeded.", undefined), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		expect(again.fallback).toBeUndefined();
		const redirectedTo = await run(failing("goto: Timeout 60000ms exceeded.", undefined), goto, argsFor(goto, "http://127.0.0.1:1/limited"), ctx, blood(state));
		expect(redirectedTo.fallback).toBeUndefined();
		const stalled = await run(failing("goto: Timeout 60000ms exceeded.", 200), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		expect(stalled.fallback).toBeUndefined();
		const other = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(other.fallback).toEqual({ reason: "the page script failed", address: "http://127.0.0.1:1/b" });
	});

	test("a goto says when only its snapshot failed and when a dialog is open", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.ariaSnapshot = async () => {
			throw new Error("ariaSnapshot: Timeout 5000ms exceeded.");
		};
		expect(await run(returning({ snapshot: true }), goto, argsFor(goto, "a.test"), ctx, chromium())).toMatchObject({ exitCode: 1, snapshotFailed: true });
		expect(await run(failing("goto: Timeout 60000ms exceeded."), goto, argsFor(goto, "a.test"), ctx, chromium())).not.toHaveProperty("snapshotFailed");
		const open = fakeCtx(scratch.dir, undefined, { hasDialog: () => true }).ctx;
		expect(await run(returning({}), goto, argsFor(goto, "a.test"), open, chromium())).toMatchObject({ exitCode: 0, dialog: true });
	});

	test("a dialog that opens while dg makes the reply is in the result", async () => {
		let open = false;
		const { ctx, page } = fakeCtx(scratch.dir, undefined, { hasDialog: () => open });
		page.ariaSnapshot = async () => {
			open = true;
			return "- generic [ref=e1]";
		};
		expect(await run(returning({ snapshot: true }), goto, argsFor(goto, "a.test"), ctx, chromium())).toMatchObject({ exitCode: 0, dialog: true });
	});

	test("a 429 address that then loads with no 429 answer can switch again", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const out = await run(answering(403), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		expect(out.fallback).toEqual({ reason: "the site answered 403" });
	});

	test("a page that goes to a 429 document by itself starts the limit", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(answering(200), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const out = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded", 429), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(out.fallback).toBeUndefined();
	});

	test("a goto that keeps the 429 document gives no fallback when its automatic snapshot fails", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		page.urlOverride = "http://127.0.0.1:1/a";
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		page.urlOverride = "http://127.0.0.1:1/a#s";
		page.ariaSnapshot = async () => {
			throw new Error("ariaSnapshot: Timeout 5000ms exceeded.");
		};
		const out = await run(returning({ snapshot: true }), goto, argsFor(goto, "http://127.0.0.1:1/a#s"), ctx, blood(state));
		expect(out.exitCode).toBe(1);
		expect(out.fallback).toBeUndefined();
	});

	test("a goto to the 429 address that fails with a timeout gives no fallback, and a goto to another address still does", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		page.urlOverride = "http://127.0.0.1:1/a";
		await run(answering(429), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		const same = await run(failing("page.goto: Timeout 30000ms exceeded.", undefined), goto, argsFor(goto, "http://127.0.0.1:1/a#s"), ctx, blood(state));
		expect(same.fallback).toBeUndefined();
		const other = await run(failing("page.goto: Timeout 30000ms exceeded.", undefined), goto, argsFor(goto, "http://127.0.0.1:1/b"), ctx, blood(state));
		expect(other.fallback).toEqual({ reason: "the page did not load: timeout" });
	});

	test("a goto that fails with an unknown error does not become the address", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), goto, argsFor(goto, "http://127.0.0.1:1/a"), ctx, blood(state));
		await run(failing("goto: Protocol error (Page.navigate): Cannot navigate to invalid URL"), goto, argsFor(goto, "bad"), ctx, blood(state));
		const later = await run(failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec), ctx, blood(state));
		expect(later.fallback).toEqual({ reason: "the page script failed", address: "http://127.0.0.1:1/a" });
	});

	test("a console line that holds a net error does not start a switch", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, { drain: () => [{ type: "error", text: "net::ERR_CONNECTION_REFUSED" }] });
		const out = await run(returning({}), goto, argsFor(goto, "a.test"), ctx, blood());
		expect(out.fallback).toBeUndefined();
	});

	test("state-load gives its reason, runs no handler and leaves the session clean", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state: DispatchOptions["state"] = {};
		let ran = false;
		const out = await run(async () => ((ran = true), {}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
		expect(ran).toBe(false);
		expect(out.fallback?.reason).toBe("state-load does not run in Blood Browser");
		expect(state.dirty).toBeUndefined();
	});

	test("after a click, a failed goto adds the dirty line as the last line and gives no fallback", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), clickSpec, argsFor(clickSpec, "e1"), ctx, blood(state));
		const out = await run(failing("goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:1/"), goto, argsFor(goto, "http://127.0.0.1:1/"), ctx, blood(state));
		expect(out.exitCode).toBe(1);
		expect(out.fallback).toBeUndefined();
		expect(lastErrorLine(out.text)).toBe(DIRTY("the page did not load: net::ERR_CONNECTION_REFUSED", "click", "goto"));
	});

	test("a click that crashes names click twice in the dirty line, runs once and gives no fallback", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let calls = 0;
		const out = await run(async () => ((calls += 1), Promise.reject(new Error("click: Target crashed"))), clickSpec, argsFor(clickSpec, "e1"), ctx, blood());
		expect(calls).toBe(1);
		expect(out.fallback).toBeUndefined();
		expect(lastErrorLine(out.text)).toBe(DIRTY("the page crashed", "click", "click"));
	});

	test("after a fill, state-load keeps its refusal first and the dirty line last, and adds no cookie", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), fillSpec, argsFor(fillSpec, "e1", "x"), ctx, blood(state));
		const out = await run(returning({}), stateLoad, argsFor(stateLoad, "/work/state.json"), ctx, blood(state));
		const lines = out.text.trimEnd().split("\n").filter((line) => line !== "");
		expect(lines).toContain("pw state-load is refused in a Blood Browser session: dg puts no saved login into Blood Browser.");
		expect(lastErrorLine(out.text)).toBe(DIRTY("state-load does not run in Blood Browser", "fill", "state-load"));
		expect(out.fallback).toBeUndefined();
		expect(page.calls.filter((call) => call.startsWith("context.addCookies"))).toEqual([]);
	});

	test("after a click, a goto with status 403 gives the result of a chromium session", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state = {};
		await run(returning({}), clickSpec, argsFor(clickSpec, "e1"), ctx, blood(state));
		const out = await run(answering(403), goto, argsFor(goto, "a.test"), ctx, blood(state));
		const sameState = {};
		const sameCtx = fakeCtx(scratch.dir).ctx;
		await run(returning({}), clickSpec, argsFor(clickSpec, "e1"), sameCtx, chromium(sameState));
		const same = await run(answering(403), goto, argsFor(goto, "a.test"), sameCtx, chromium(sameState));
		expect(out.exitCode).toBe(0);
		expect(out.fallback).toBeUndefined();
		expect(out.text).toBe(same.text);
	});

	test("a session opened without fallback adds no line and no member", async () => {
		const failures: [DaemonHandler, CommandSpec, ParsedArgs][] = [
			[failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec)],
			[answering(403), goto, argsFor(goto, "a.test")],
		];
		for (const [handler, spec, args] of failures) {
			const blooded = await run(handler, spec, args, fakeCtx(scratch.dir).ctx, plain());
			const base = await run(handler, spec, args, fakeCtx(scratch.dir).ctx, chromium());
			expect(blooded.fallback).toBeUndefined();
			expect(blooded.text).toBe(base.text);
			expect(blooded.exitCode).toBe(base.exitCode);
		}
	});

	test("a chromium session gets no added line and no member for each failure of the table", async () => {
		const cases: [DaemonHandler, CommandSpec, ParsedArgs][] = [
			[failing("goto: net::ERR_CONNECTION_REFUSED at x"), goto, argsFor(goto, "a.test")],
			[failing("goto: Timeout 60000ms exceeded."), goto, argsFor(goto, "a.test")],
			[failing("ariaSnapshot: RangeError: Page memory limit exceeded"), snapshotSpec, argsFor(snapshotSpec)],
			[failing("click: Target crashed"), clickSpec, argsFor(clickSpec, "e1")],
			[answering(403), goto, argsFor(goto, "a.test")],
		];
		for (const [handler, spec, args] of cases) {
			const out = await run(handler, spec, args, fakeCtx(scratch.dir).ctx, chromium());
			expect(out.fallback).toBeUndefined();
			expect(out.text).not.toContain("dg stayed in Blood Browser");
		}
	});

	test("a failure that says the browser has been closed gives no fallback member", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await run(failing("Target page, context or browser has been closed"), snapshotSpec, argsFor(snapshotSpec), ctx, blood());
		expect(out.exitCode).toBe(1);
		expect(out.fallback).toBeUndefined();
		expect(out.text).not.toContain("dg stayed in Blood Browser");
	});

	test("a verb that dg refuses before its handler does not mark the session dirty", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const state: DispatchOptions["state"] = {};
		await run(returning({}), clickSpec, argsFor(clickSpec, "e1"), ctx, options({ unguarded: true, blood: { fallback: true }, phiSites: ["https://other.org"], state }));
		expect(state.dirty).toBeUndefined();
	});
});
