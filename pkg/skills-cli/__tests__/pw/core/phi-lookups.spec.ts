import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PHI_TARGET_REFUSED } from "@dg/common";
import { CODE_COMMAND } from "../../../src/pw/code/index";
import click from "../../../src/pw/commands/click/spec";
import check from "../../../src/pw/commands/check/run";
import checkSpec from "../../../src/pw/commands/check/spec";
import uncheck from "../../../src/pw/commands/uncheck/run";
import uncheckSpec from "../../../src/pw/commands/uncheck/spec";
import drag from "../../../src/pw/commands/drag/spec";
import runFill from "../../../src/pw/commands/fill/run";
import fill from "../../../src/pw/commands/fill/spec";
import goto from "../../../src/pw/commands/goto/spec";
import evaluate from "../../../src/pw/commands/eval/run";
import evaluateSpec from "../../../src/pw/commands/eval/spec";
import pdf from "../../../src/pw/commands/pdf/run";
import pdfSpec from "../../../src/pw/commands/pdf/spec";
import screenshot from "../../../src/pw/commands/screenshot/run";
import screenshotSpec from "../../../src/pw/commands/screenshot/spec";
import takeSnapshot from "../../../src/pw/commands/snapshot/run";
import snapshot from "../../../src/pw/commands/snapshot/spec";
import select from "../../../src/pw/commands/select/spec";
import { COMMANDS } from "../../../src/pw/commands/index";
import { type DispatchOptions, dispatch } from "../../../src/pw/core/dispatch";
import { UsageError } from "../../../src/pw/core/args";
import type { CommandSpec, DaemonHandler, HandlerResult } from "../../../src/pw/core/spec";
import tabClose from "../../../src/pw/commands/tab-close/run";
import tabCloseSpec from "../../../src/pw/commands/tab-close/spec";
import tabList from "../../../src/pw/commands/tab-list/run";
import tabListSpec from "../../../src/pw/commands/tab-list/spec";
import tabSelect from "../../../src/pw/commands/tab-select/run";
import tabSelectSpec from "../../../src/pw/commands/tab-select/spec";
import { pingText, trackOpeners } from "../../../src/pw/core/phi";
import { listTabs } from "../../../src/pw/core/tabs";
import { argsFor, FakePage, fakeCtx, gateOptions, useTempScratch } from "../../../src/pw/test-support";

const scratch = useTempScratch();
const phiSites = ["https://example.test"];
const HIDDEN = "hidden: PHI site";

const options = (overrides: Partial<DispatchOptions> = {}): DispatchOptions => gateOptions(overrides);
const returning =
	(outcome: HandlerResult): DaemonHandler =>
	async () =>
		outcome;

const daemonSpecs = (): CommandSpec[] => [...COMMANDS, CODE_COMMAND].filter((entry) => entry.spec.side === "daemon").map((entry) => entry.spec);

describe("a target of a local verb on a listed site", () => {
	const UNSAFE = ["getByText('Jane')", "getByLabel('Name')", "getByRole('button', { name: 'Jane' })", "text=Jane", "button:has-text('Jane')", "input[value^='A12']", "input:checked", "xpath=//td", "a >> text=Jane", "role=button[name='Jane']"];
	const CASES: [string, CommandSpec, string[]][] = [
		["click", click, []],
		["fill", fill, ["x"]],
		["drag", drag, []],
	];

	test.each(UNSAFE)("click refuses %s with no handler run", async (target) => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		const handler: DaemonHandler = async () => {
			ran = true;
			return {};
		};

		const out = await dispatch(handler, click, argsFor(click, target), ctx, options({ phiSites }));

		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(PHI_TARGET_REFUSED);
	});

	test.each(CASES)("%s refuses a text target and gives the same text for a text that is not on the page", async (_name, spec, rest) => {
		const { ctx } = fakeCtx(scratch.dir);
		const ask = (text: string) => dispatch(returning({}), spec, argsFor(spec, ...(spec === drag ? [text, "#b"] : [text, ...rest])), ctx, options({ phiSites }));

		const here = await ask("getByText('Example')");
		const gone = await ask("getByText('zzzz')");

		expect(here.text).toBe(gone.text);
		expect(here.text).toContain(PHI_TARGET_REFUSED);
	});

	test("drag refuses a text target in the end element too", async () => {
		const { ctx } = fakeCtx(scratch.dir);

		const out = await dispatch(returning({}), drag, argsFor(drag, "#a", "getByText('Jane')"), ctx, options({ phiSites }));

		expect(out.text).toContain(PHI_TARGET_REFUSED);
	});

	test("select refuses every call, because it looks an option up by its text", async () => {
		const { ctx } = fakeCtx(scratch.dir);

		const out = await dispatch(returning({}), select, argsFor(select, "#s", "Jane"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("pw select finds an option by its text");
		expect(out.text).not.toContain("--ext");
	});

	test.each(["#go", "e12", "f1e3", "button.primary", "getByTestId('save')", "getByRole('button').first()", "ul li:nth-child(2)", "[name=mrn]"])("click still runs %s", async (target) => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		const handler: DaemonHandler = async () => {
			ran = true;
			return {};
		};

		const out = await dispatch(handler, click, argsFor(click, target), ctx, options({ phiSites }));

		expect(ran).toBe(true);
		expect(out.exitCode).toBe(0);
	});

	test("a verb on a page that is not listed runs any target as before", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = 0;
		const handler: DaemonHandler = async () => {
			ran++;
			return {};
		};

		await dispatch(handler, click, argsFor(click, "getByText('Jane')"), ctx, options({ phiSites: ["https://other.org"] }));
		await dispatch(handler, select, argsFor(select, "#s", "Jane"), ctx, options({ phiSites: [] }));

		expect(ran).toBe(2);
	});

	test("every verb with a target positional names it, so a new verb cannot skip the rule", () => {
		const TARGET_NAMES = /^(target|startElement|endElement)$/;
		const missing = daemonSpecs().filter((spec) => !spec.readsPage).flatMap((spec) => spec.positionals.flatMap((positional, index) => (TARGET_NAMES.test(positional.name) && !spec.targets?.includes(index) ? [`${spec.name}:${positional.name}`] : [])));

		expect(missing).toEqual([]);
	});

	test("the verbs that name targets are the ones that act on an element", () => {
		const named = daemonSpecs().filter((spec) => spec.targets !== undefined).map((spec) => spec.name).sort();

		expect(named).toEqual(["check", "click", "dblclick", "drag", "fill", "hover", "select", "uncheck"]);
	});
});

describe("a page that turns listed while a local verb waits for its target", () => {
	const LISTED = "https://example.test/patients/jane-doe";
	const moving = async (spec: CommandSpec, argv: string[], moment: "handler" | "load", fails: boolean) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.org/";
		const move = () => void (page.url = () => LISTED);
		if (moment === "load") page.waitForLoadState = async () => move();
		const handler: DaemonHandler = async () => {
			if (moment === "handler") move();
			if (fails) throw new Error('waiting for getByText("Jane Doe")');
			return { code: "ran" };
		};
		return dispatch(handler, spec, argsFor(spec, ...argv), ctx, options({ phiSites }));
	};

	test.each([
		["click", click, ["getByText('Jane')"]],
		["select", select, ["#s", "Jane"]],
	] as const)("%s by text gives one reply, found or not", async (_name, spec, argv) => {
		const found = await moving(spec, [...argv], "handler", false);

		expect(found).toEqual(await moving(spec, [...argv], "handler", true));
		expect(found.exitCode).toBe(1);
		expect(found.text).toContain("The page moved to a PHI site while the command ran");
	});

	test("a click by text that opens a listed page during the load wait gives that reply too", async () => {
		expect(await moving(click, ["getByText('Jane')"], "load", false)).toEqual(await moving(click, ["getByText('Jane')"], "handler", true));
	});

	test.each([false, true])("a click by text gives that reply when the last tab closes on the listed page (fails: %s)", async (fails) => {
		const { ctx, page, context } = fakeCtx(scratch.dir);
		page.navigated("https://other.org/");
		const handler: DaemonHandler = async () => {
			page.navigated(LISTED);
			context.pages().length = 0;
			if (fails) throw new Error("Target page, context or browser has been closed");
			return { code: "ran" };
		};

		const out = await dispatch(handler, click, argsFor(click, "getByText('Jane')"), ctx, options({ phiSites }));

		expect(out).toEqual(await moving(click, ["getByText('Jane')"], "handler", true));
	});

	test("a click with a safe target keeps its own reply", async () => {
		const out = await moving(click, ["#go"], "handler", false);

		expect(out.exitCode).toBe(0);
	});

	test.each(["check", "uncheck"] as const)("%s answers the same when the page does not let the box change", async (name) => {
		const [handler, spec] = name === "check" ? [check, checkSpec] : [uncheck, uncheckSpec];
		const ask = async (blocked: boolean) => {
			const { ctx, page } = fakeCtx(scratch.dir);
			page.url = () => "https://other.org/";
			Object.assign(page.locator("#box"), {
				[name]: async () => {
					page.url = () => LISTED;
					if (blocked) throw new Error("Clicking the checkbox did not change its state");
				},
			});
			return dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));
		};

		expect(await ask(true)).toEqual(await ask(false));
	});

	test("a page read is refused when a dialog opened on the listed page", async () => {
		const { ctx, page } = fakeCtx(scratch.dir, undefined, { hasDialog: () => true, modal: () => ["- a dialog"] });
		page.url = () => "https://other.org/";
		const handler: DaemonHandler = async () => {
			page.url = () => LISTED;
			return { result: "Jane Doe" };
		};

		const out = await dispatch(handler, snapshot, argsFor(snapshot), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("Jane");
	});
});

describe("a file that a page read writes while the page turns listed", () => {
	const CASES: [string, DaemonHandler, CommandSpec, string[], (page: FakePage, turn: () => void) => void][] = [
		["screenshot", screenshot, screenshotSpec, ["--filename=out.png"], (page, turn) => {
			page.screenshot = async ({ path }) => (writeFileSync(path, "Jane Doe"), turn());
		}],
		["screenshot of an element", screenshot, screenshotSpec, ["#a", "--filename=out.png"], (page, turn) => {
			Object.assign(page.locator("#a"), { screenshot: async ({ path }: { path: string }) => (writeFileSync(path, "Jane Doe"), turn()) });
		}],
		["pdf", pdf, pdfSpec, ["--filename=out.pdf"], (page, turn) => {
			Object.assign(page, { pdf: async ({ path }: { path: string }) => (writeFileSync(path, "Jane Doe"), turn()) });
		}],
		["eval", evaluate, evaluateSpec, ["document.title", "--filename=out.json"], (page, turn) => {
			page.evaluate = async () => (turn(), "Jane Doe");
		}],
		["snapshot", takeSnapshot, snapshot, ["--filename=out.yml"], (page, turn) => {
			page.ariaSnapshot = async () => (turn(), "- text: Jane Doe");
		}],
	];
	const TURNS: [string, (page: FakePage) => void][] = [
		["stays on the listed site", (page) => page.navigated("https://example.test/patients/jane-doe")],
		["leaves the listed site again", (page) => (page.navigated("https://example.test/patients/jane-doe"), page.navigated("https://other.org/after"))],
	];

	test.each(CASES.flatMap((row) => TURNS.map((turn) => [`${row[0]}, page ${turn[0]}`, row, turn[1]] as const)))("%s: the file is not written and the old file stays", async (_name, [, handler, spec, argv, arrange], turn) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.navigated("https://other.org/");
		arrange(page, () => turn(page));
		const file = join(ctx.outputDir, (argv.at(-1) as string).replace("--filename=", ""));
		writeFileSync(file, "old");
		const before = readdirSync(ctx.outputDir).sort();

		const out = await dispatch(handler, spec, argsFor(spec, ...argv), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("is refused there");
		expect(readFileSync(file, "utf8")).toBe("old");
		expect(readdirSync(ctx.outputDir).sort()).toEqual(before);
	});

	test("the watch on the page ends with the command", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.navigated("https://other.org/");

		await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(page.listeners.size).toBe(0);
	});
});

describe("an error on a listed site", () => {
	const strict = 'locator.click: Error: strict mode violation: getByRole("button") resolved to 2 elements:\n  1) <button>Jane Doe</button> aka getByText("Jane Doe")';

	test("a driver error that quotes the page is replaced by one fixed text", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const handler: DaemonHandler = async () => {
			throw new Error(strict);
		};

		const out = await dispatch(handler, click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(`pw failed in the browser (details ${HIDDEN}).`);
		expect(out.text).not.toContain("Jane");
	});

	test("an error that a handler returns is replaced too", async () => {
		const { ctx } = fakeCtx(scratch.dir);

		const out = await dispatch(returning({ error: "Jane Doe is not here" }), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).not.toContain("Jane");
		expect(out.text).toContain(HIDDEN);
	});

	test("an error is replaced when the action left a listed page", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://example.test/patients/jane-doe";
		const handler: DaemonHandler = async () => {
			page.url = () => "https://other.org/";
			throw new Error("net::ERR_FAILED at https://example.test/patients/jane-doe");
		};

		const out = await dispatch(handler, goto, argsFor(goto, "https://other.org"), ctx, options({ phiSites }));

		expect(out.text).not.toContain("jane-doe");
	});

	test("an error is replaced when the action reached a listed page", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.org/";
		const handler: DaemonHandler = async () => {
			page.url = () => "https://example.test/patients/jane-doe";
			throw new Error('waiting for getByText("Jane Doe")');
		};

		const out = await dispatch(handler, click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).not.toContain("Jane");
	});

	test("the driver text is kept on a page that is not listed", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const handler: DaemonHandler = async () => {
			throw new Error(strict);
		};

		const out = await dispatch(handler, click, argsFor(click, "#go"), ctx, options({ phiSites: ["https://other.org"] }));

		expect(out.text).toContain("Jane Doe");
	});
});

describe("console, notices and dialogs of a page that was listed before the action", () => {
	const lines = [{ type: "log", text: "patient 42", timestamp: 0 }] as never;

	test("lines logged on a listed page do not come out after a goto to another site", async () => {
		const { ctx, page } = fakeCtx(scratch.dir, undefined, { drain: () => lines, drainNotices: () => ["- Downloaded jane-doe.pdf to /tmp/x.pdf"], modal: () => ['- ["alert" dialog with message "Jane Doe"]: x'] });
		page.url = () => "https://example.test/patients/jane-doe";
		const handler: DaemonHandler = async () => {
			page.url = () => "https://other.org/";
			return {};
		};

		const out = await dispatch(handler, goto, argsFor(goto, "https://other.org"), ctx, options({ phiSites }));

		expect(out.text).not.toContain("patient 42");
		expect(out.text).not.toContain("jane-doe");
		expect(out.text).not.toContain("Jane Doe");
		expect(out.text).toContain("https://other.org/");
	});

	test.each([
		["during the load wait", (page: FakePage, move: () => void) => void (page.waitForLoadState = async () => move())],
		["while the title is read", (page: FakePage, move: () => void) => void (page.title = async () => (move(), "Home"))],
	])("lines do not come out when the page moves onto a listed site %s", async (_name, arrange) => {
		const { ctx, page } = fakeCtx(scratch.dir, undefined, { drain: () => lines, drainNotices: () => ["- Downloaded jane-doe.pdf to /tmp/x.pdf"], modal: () => ['- ["alert" dialog with message "Jane Doe"]: x'] });
		page.url = () => "https://other.org/";
		arrange(page, () => void (page.url = () => "https://example.test/patients/jane-doe"));

		const out = await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).not.toMatch(/patient 42|jane-doe|Jane Doe/);
		expect(out.text).toContain("withheld");
	});

	test.each(["a new tab", "a tab that was open"])("lines and a snapshot do not come out when the command selects %s that passed a listed page", async (which) => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, { drain: () => lines });
		page.navigated("https://other.org/");
		const next = new FakePage();
		next.navigated("https://other.org/next");
		const open = () => void context.pages().push(next as never);
		if (which !== "a new tab") open();
		const handler: DaemonHandler = async () => {
			if (which === "a new tab") {
				open();
				for (const listener of context.pageListeners) listener(next as never);
			}
			ctx.selectTab(1);
			next.navigated("https://example.test/patients/jane-doe");
			next.navigated("https://other.org/next");
			return { snapshot: true };
		};

		const out = await dispatch(handler, tabSelectSpec, argsFor(tabSelectSpec, "1"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(0);
		expect(out.text).not.toContain("patient 42");
		expect(readdirSync(ctx.outputDir).filter((name) => name.endsWith(".yml"))).toEqual([]);
		expect([page.listeners.size, next.listeners.size, context.pageListeners.size]).toEqual([0, 0, 0]);
	});

	test("a snapshot of a tab that turned listed is not written when a popup becomes current", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, { drain: () => lines });
		page.navigated("https://other.org/");
		const opened = new FakePage();
		opened.navigated("https://other.org/next");
		const popup = new FakePage();
		popup.navigated("https://other.org/popup");
		opened.waitForLoadState = async () => {
			opened.navigated("https://example.test/patients/jane-doe");
			context.pages().push(popup as never);
			for (const listener of context.pageListeners) listener(popup as never);
			ctx.selectTab(2);
		};
		const handler: DaemonHandler = async () => {
			context.pages().push(opened as never);
			for (const listener of context.pageListeners) listener(opened as never);
			ctx.selectTab(1);
			return { snapshot: true };
		};

		const out = await dispatch(handler, tabSelectSpec, argsFor(tabSelectSpec, "1"), ctx, options({ phiSites }));

		expect(opened.snapshotCalls).toEqual([]);
		expect(out.text).not.toContain("patient 42");
		expect(readdirSync(ctx.outputDir).filter((name) => name.endsWith(".yml"))).toEqual([]);
	});

	test("a snapshot of a listed tab that a listed page selects is not written when a popup becomes current", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, { drain: () => lines });
		page.navigated("https://example.test/start");
		const other = new FakePage();
		other.navigated("https://example.test/patients/jane-doe");
		context.pages().push(other as never);
		const popup = new FakePage();
		popup.navigated("https://other.org/popup");
		other.waitForLoadState = async () => {
			context.pages().push(popup as never);
			for (const listener of context.pageListeners) listener(popup as never);
			ctx.selectTab(2);
		};
		const handler: DaemonHandler = async () => {
			ctx.selectTab(1);
			return { snapshot: true };
		};

		const out = await dispatch(handler, tabSelectSpec, argsFor(tabSelectSpec, "1"), ctx, options({ phiSites }));

		expect(other.snapshotCalls).toEqual([]);
		expect(out.text).not.toContain("patient 42");
		expect(readdirSync(ctx.outputDir).filter((name) => name.endsWith(".yml"))).toEqual([]);
	});

	test("a read of a tab that was current only while the handler ran is refused when that tab is listed", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir);
		page.navigated("https://other.org/");
		const other = new FakePage();
		other.navigated("https://example.test/patients/jane-doe");
		context.pages().push(other as never);
		const handler: DaemonHandler = async (own) => {
			await Promise.resolve();
			ctx.selectTab(1);
			const read = own.page().url();
			ctx.selectTab(0);
			return { result: `Jane Doe at ${read}` };
		};

		const out = await dispatch(handler, evaluateSpec, argsFor(evaluateSpec, "document.title"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("is refused there");
		expect(out.text).not.toMatch(/Jane|jane/);
	});

	test("a listed page in another tab hides nothing of the current tab", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, { drain: () => lines });
		page.navigated("https://other.org/");
		const other = new FakePage();
		context.pages().push(other as never);
		const handler: DaemonHandler = async () => {
			other.navigated("https://example.test/patients/jane-doe");
			return {};
		};

		const out = await dispatch(handler, click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).toContain("patient 42");
	});

	test.each([
		["after an action", click, ["#go"], 0],
		["of the snapshot command", snapshot, [], 1],
	] as const)("the snapshot %s is removed when the page moved onto a listed site while it was written", async (_name, spec, argv, exitCode) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.org/";
		page.ariaSnapshot = async () => {
			page.url = () => "https://example.test/patients/jane-doe";
			return "- text: Jane Doe";
		};

		const out = await dispatch(returning({ snapshot: true }), spec, argsFor(spec, ...argv), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(exitCode);
		expect(out.text).not.toContain("### Snapshot");
		expect(readdirSync(ctx.outputDir).filter((name) => name.endsWith(".yml"))).toEqual([]);
	});

	test("a snapshot error does not come out when the page moved onto a listed site", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.org/";
		page.ariaSnapshot = async () => {
			page.url = () => "https://example.test/patients/jane-doe";
			throw new Error('waiting for getByText("Jane Doe")');
		};

		const out = await dispatch(returning({ snapshot: true }), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("Jane");
	});

	test("lines of a page that is not listed come out as before", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, { drain: () => lines });

		const out = await dispatch(returning({}), goto, argsFor(goto, "https://third.org"), ctx, options({ phiSites: ["https://other.org"] }));

		expect(out.text).toContain("patient 42");
	});
});

describe("a blank popup of a listed page", () => {
	const lines = [{ type: "log", text: "patient 42", timestamp: 0 }] as never;
	const leaks: Parameters<typeof fakeCtx>[2] = { drain: () => lines, drainNotices: () => ["- Downloaded jane-doe.pdf to /tmp/x.pdf"], modal: () => ['- ["alert" dialog with message "Jane Doe"]: x'] };
	const popupOf = (openerUrl: string, between?: string) => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, leaks);
		page.navigated(openerUrl);
		const chain = [page, ...(between === undefined ? [] : [new FakePage()]), new FakePage()];
		for (const [index, popup] of chain.entries()) {
			if (index === 0) continue;
			popup.navigated("about:blank");
			popup.opener = async () => (chain[index - 1]?.isClosed() ? null : (chain[index - 1] as FakePage));
			context.pages().push(popup as never);
		}
		ctx.selectTab(chain.length - 1);
		return { ctx, page, context, popup: chain.at(-1) as FakePage };
	};

	test.each([
		["its opener", undefined],
		["a blank popup between them", "about:blank"],
	])("tab-list gives no console, notice or dialog text, by %s", async (_name, between) => {
		const { ctx } = popupOf("https://example.test/patients/jane-doe", between);

		const out = await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(0);
		expect(out.text).toContain("withheld");
		expect(out.text).not.toMatch(/patient 42|jane-doe|Jane Doe/);
	});

	test("a page read is refused before it runs, and a text target too", async () => {
		const { ctx, popup } = popupOf("https://example.test/patients/jane-doe");

		const read = await dispatch(takeSnapshot, snapshot, argsFor(snapshot), ctx, options({ phiSites }));
		const lookup = await dispatch(returning({}), click, argsFor(click, "getByText('Ali')"), ctx, options({ phiSites }));

		expect(read.text).toContain("is refused there");
		expect(popup.snapshotCalls).toEqual([]);
		expect(lookup.text).toContain(PHI_TARGET_REFUSED);
	});

	test("the opener still counts after it closed", async () => {
		const { ctx, page } = popupOf("https://example.test/patients/jane-doe");
		await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, options({ phiSites }));
		page.isClosed = () => true;

		const out = await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, options({ phiSites }));

		expect(out.text).toContain(`(current) [(${HIDDEN})](https://example.test)`);
		expect(out.text).not.toMatch(/patient 42|jane-doe|Jane Doe/);
	});

	test.each([
		["its opener", undefined],
		["a blank popup between them", "about:blank"],
	])("the listed opener still counts after it moved to another site, by %s", async (_name, between) => {
		const { ctx, page, popup } = popupOf("https://example.test/patients/jane-doe", between);
		await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));
		page.navigated("https://other.org/");

		const list = await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, options({ phiSites }));
		const read = await dispatch(takeSnapshot, snapshot, argsFor(snapshot), ctx, options({ phiSites }));

		expect(list.text).toContain(`(current) [(${HIDDEN})](https://example.test)`);
		expect(list.text).not.toMatch(/patient 42|jane-doe|Jane Doe/);
		expect(read.text).toContain("is refused there");
		expect(popup.snapshotCalls).toEqual([]);
	});

	test("the address of the opener at the time the popup opened counts, also with no command in between", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, leaks);
		page.navigated("https://example.test/patients/jane-doe");
		trackOpeners(ctx.context);
		const popup = new FakePage();
		popup.navigated("about:blank");
		popup.opener = async () => (page.isClosed() ? null : page);
		context.pages().push(popup as never);
		for (const listener of context.pageListeners) listener(popup as never);
		await Promise.resolve();
		await Promise.resolve();
		page.navigated("https://other.org/");
		page.isClosed = () => true;
		ctx.selectTab(1);

		const out = await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, options({ phiSites }));

		expect(out.text).toContain(`(current) [(${HIDDEN})](https://example.test)`);
		expect(out.text).not.toMatch(/patient 42|jane-doe|Jane Doe/);
	});

	test("a popup that moved to a page of its own is not listed because of its opener", async () => {
		const { ctx, popup } = popupOf("https://example.test/patients/jane-doe");
		await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));
		popup.navigated("https://other.org/home");

		const out = await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).toContain("patient 42");
	});

	test("lines do not come out when the command opens the popup and takes it", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, leaks);
		page.navigated("https://other.org/");
		const listed = new FakePage();
		listed.navigated("https://example.test/patients/jane-doe");
		context.pages().push(listed as never);
		const popup = new FakePage();
		popup.navigated("about:blank");
		popup.opener = async () => listed;
		const handler: DaemonHandler = async () => {
			context.pages().push(popup as never);
			for (const listener of context.pageListeners) listener(popup as never);
			await Promise.resolve();
			ctx.selectTab(2);
			return { snapshot: true };
		};

		const out = await dispatch(handler, tabSelectSpec, argsFor(tabSelectSpec, "2"), ctx, options({ phiSites }));

		expect(out.text).not.toMatch(/patient 42|jane-doe|Jane Doe/);
		expect(popup.snapshotCalls).toEqual([]);
	});

	test("the popup of a page that is not listed replies as before", async () => {
		const { ctx } = popupOf("https://other.org/home");

		const out = await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).toContain("patient 42");
	});
});

describe("the tab list on a listed site", () => {
	const tabsOf = (...urls: [string, string][]) => {
		const { ctx, context } = fakeCtx(scratch.dir);
		const pages = urls.map(([url, title]) => {
			const page = new FakePage();
			page.url = () => url;
			page.title = async () => title;
			return page;
		});
		(context as unknown as { pages: () => unknown[] }).pages = () => pages;
		ctx.selectTab(0);
		return ctx;
	};

	test("shows the tab number and the origin, and hides the title and the address", async () => {
		const ctx = tabsOf(["https://example.test/patients/jane-doe?x=1#top", "Jane Doe chart"], ["https://other.org/home", "Home"]);
		ctx.phiSites = ctx.listedSites = phiSites;

		const text = await listTabs(ctx);

		expect(text).toBe(`- 0: (current) [(${HIDDEN})](https://example.test)\n- 1: [Home](https://other.org/home)`);
	});

	test.each([["https://example.test/patients/jane-doe", `[(${HIDDEN})](https://example.test)`], ["https://other.org/home", "[Jane Doe chart](about:blank)"]])("shows a blank popup by the page that opened it (%s)", async (opener, row) => {
		const ctx = tabsOf([opener, "Home"], ["about:blank", "Jane Doe chart"]);
		ctx.phiSites = ctx.listedSites = phiSites;
		const [first, popup] = ctx.context.pages();
		Object.assign(popup as object, { opener: async () => first });

		expect((await listTabs(ctx)).split("\n")[1]).toBe(`- 1: ${row}`);
	});

	test("lists every tab as before when the list is empty or does not match", async () => {
		const ctx = tabsOf(["https://example.test/patients/jane-doe", "Jane Doe chart"]);

		expect(await listTabs(ctx)).toBe("- 0: (current) [Jane Doe chart](https://example.test/patients/jane-doe)");
		ctx.phiSites = ctx.listedSites = ["https://other.org"];
		expect(await listTabs(ctx)).toBe("- 0: (current) [Jane Doe chart](https://example.test/patients/jane-doe)");
	});

	test("hides a tab that moves onto a listed site while its title is read", async () => {
		const ctx = tabsOf(["https://other.org/home", "Home"]);
		ctx.phiSites = ctx.listedSites = phiSites;
		const [page] = ctx.context.pages() as unknown as FakePage[];
		if (page)
			page.title = async () => {
				page.url = () => "https://example.test/patients/jane-doe";
				return "Jane Doe chart";
			};

		expect(await listTabs(ctx)).toBe(`- 0: (current) [(${HIDDEN})](https://example.test)`);
	});

	test("drops a title that was read while the tab moved through a listed site", async () => {
		const ctx = tabsOf(["https://other.org/home", "Home"]);
		ctx.phiSites = ctx.listedSites = phiSites;
		const [page] = ctx.context.pages() as unknown as FakePage[];
		if (page)
			page.title = async () => {
				page.url = () => "https://other.org/after";
				return "Jane Doe chart";
			};

		expect(await listTabs(ctx)).toBe("- 0: (current) [](https://other.org/after)");
	});

	test.each(["blob:https://example.test/3f2a-jane", "filesystem:https://example.test/temporary/jane-doe", "view-source:https://example.test/patients/jane-doe"])("gives a hidden row for %s and refuses to read it", async (address) => {
		const ctx = tabsOf([address, "Jane Doe chart"]);

		const listed = await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, options({ phiSites }));
		const read = await dispatch(async () => ({ result: "chart row 42" }), { ...tabListSpec, name: "eval", readsPage: true }, argsFor(tabListSpec), ctx, options({ phiSites }));

		expect(listed.text).toContain(`- 0: (current) [(${HIDDEN})](https://example.test)`);
		expect(listed.text).not.toMatch(/jane/i);
		expect(read.exitCode).toBe(1);
		expect(read.text).not.toContain("chart row 42");
	});

	test("drops a title that was read while the tab went to a listed site and came back", async () => {
		const ctx = tabsOf(["https://other.org/home", "Home"], ["https://other.org/home", "Home"]);
		ctx.phiSites = ctx.listedSites = phiSites;
		for (const page of ctx.context.pages() as unknown as FakePage[])
			page.title = async () => {
				page.navigated("https://example.test/patients/jane-doe");
				page.navigated("https://other.org/home");
				return "Jane Doe chart";
			};

		expect(await listTabs(ctx)).toBe("- 0: (current) [](https://other.org/home)\n- 1: [](https://other.org/home)");
		for (const page of ctx.context.pages() as unknown as FakePage[]) expect(page.listeners.size).toBe(0);
	});

	test.each([
		["tab-list", tabList, tabListSpec, []],
		["tab-select", tabSelect, tabSelectSpec, ["0"]],
		["tab-close", tabClose, tabCloseSpec, ["1"]],
	] as const)("%s is not refused and gives the hidden rows", async (_name, handler, spec, args) => {
		expect(spec.readsPage).toBeUndefined();
		const ctx = tabsOf(["https://example.test/patients/jane-doe", "Jane Doe chart"], ["https://example.test/patients/john-roe", "John Roe chart"]);

		const out = await dispatch(handler, spec, argsFor(spec, ...args), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(0);
		expect(out.text).toContain(`- 0: (current) [(${HIDDEN})](https://example.test)`);
		expect(out.text).not.toMatch(/jane|john|Jane|John/);
	});
});

describe("the reply of open and the session ping on a listed site", () => {
	const page = (url: string, title: string) => {
		const fake = new FakePage();
		fake.url = () => url;
		fake.title = async () => title;
		return fake as never;
	};
	const totals = { errors: 0, warnings: 0 };

	test("gives the origin only for a restored page on a listed site", async () => {
		const text = await pingText(page("https://example.test/patients/jane-doe?x=1", "Jane Doe chart"), totals, phiSites, phiSites);

		expect(text).toBe("### Page\n- Page URL: https://example.test");
	});

	test("drops a title that was read while the page moved", async () => {
		const moving = new FakePage();
		moving.url = () => "https://other.org/home";
		moving.title = async () => {
			moving.url = () => "https://other.org/after";
			return "Jane Doe chart";
		};

		expect(await pingText(moving as never, totals, phiSites, phiSites)).toBe("### Page\n- Page URL: https://other.org/after");
	});

	test("gives the address and the title for a page that is not listed", async () => {
		const text = await pingText(page("https://other.org/home", "Home"), totals, phiSites, phiSites);

		expect(text).toBe("### Page\n- Page URL: https://other.org/home\n- Page Title: Home");
	});
});

describe("check and uncheck on a listed site", () => {
	const VERBS = [
		["check", check, checkSpec],
		["uncheck", uncheck, uncheckSpec],
	] as const;
	const ask = async (handler: DaemonHandler, spec: CommandSpec, sites: string[], blocked: boolean) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		if (blocked)
			Object.assign(page.locator("#box"), {
				[spec.name]: async () => {
					throw new Error("Clicking the checkbox did not change its state");
				},
			});
		return dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites: sites }));
	};

	test.each(VERBS)("%s answers the same when the page does not let the box change", async (name, handler, spec) => {
		const done = await ask(handler, spec, phiSites, false);
		const blocked = await ask(handler, spec, phiSites, true);

		expect(blocked).toEqual(done);
		expect(done.text).toContain(`Tried to ${name}. A PHI site does not say if the box was clicked or changed.`);
	});

	test.each(VERBS.flatMap((verb) => ["Timeout 5000ms exceeded", "strict mode violation: 2 elements", "Element is not attached to the DOM"].map((message) => [verb[0], message, verb] as const)))(
		"%s answers the same when the click makes the page redraw the box (%s)",
		async (name, message, [, handler, spec]) => {
			const { ctx, page } = fakeCtx(scratch.dir);
			Object.assign(page.locator("#box"), { [name]: async () => Promise.reject(new Error(message)) });

			expect(await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }))).toEqual(await ask(handler, spec, phiSites, false));
		},
	);

	const FAILURES: [string, (page: FakePage) => void, string][] = [
		["no element matches", (page) => (page.missing("#box"), void Object.assign(page.locator("#box"), { click: async () => Promise.reject(new Error("Timeout 5000ms exceeded")) })), "Timeout 5000ms exceeded"],
		["the target is no box", () => undefined, "locator.check: Error: Not a checkbox or radio button"],
		["the page is gone", (page) => void Object.assign(page.locator("#box"), { click: async () => Promise.reject(new Error("closed")) }), "Target page, context or browser has been closed"],
	];

	test.each(VERBS.flatMap((verb) => FAILURES.map((failure) => [verb[0], failure[0], verb, failure] as const)))("%s fails when %s", async (name, _why, [, handler, spec], [, arrange, message]) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		arrange(page);
		Object.assign(page.locator("#box"), { [name]: async () => Promise.reject(new Error(message)) });

		const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(`pw failed in the browser (details ${HIDDEN}).`);
	});

	test.each(VERBS.flatMap((verb) => [["is closed", "Target page, context or browser has been closed", true], ["crashed", "locator.check: Target crashed", false]].map(([why, message, closed]) => [verb[0], why, verb, message, closed] as const)))(
		"%s fails when the page %s after the wait",
		async (name, _why, [, handler, spec], message, closed) => {
			const { ctx, page } = fakeCtx(scratch.dir);
			Object.assign(page.locator("#box"), {
				[name]: async () => {
					page.isClosed = () => closed === true;
					throw new Error(String(message));
				},
			});

			const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

			expect(out.exitCode).toBe(1);
			expect(out.text).toContain(`pw failed in the browser (details ${HIDDEN}).`);
		},
	);

	test.each(VERBS.flatMap((verb) => [false, true].map((clicks) => [verb[0], clicks, verb] as const)))("%s leaves the focus on the box, clicked or not (%s)", async (name, clicks, [, handler, spec]) => {
		const window = new Window();
		window.document.body.innerHTML = '<input id="note"><input id="box" type="checkbox">';
		const at = (id: string) => window.document.getElementById(id) as unknown as HTMLElement;
		at("note").focus();
		const { ctx, page } = fakeCtx(scratch.dir);
		Object.assign(page.locator("#box"), {
			[name]: async () => void (clicks && at("note").focus()),
			evaluateAll: async (run: (boxes: unknown[]) => void) => {
				const held = Object.getOwnPropertyDescriptor(globalThis, "document");
				Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
				try {
					run([at("box")]);
				} finally {
					if (held) Object.defineProperty(globalThis, "document", held);
					else Reflect.deleteProperty(globalThis, "document");
				}
			},
		});

		const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

		expect(out.exitCode).toBe(0);
		expect(window.document.activeElement?.id).toBe("box");
		await window.happyDOM.close();
	});

	test.each(VERBS.flatMap((verb) => [false, true].flatMap((fails) => ["input[value='A12']", "#box"].map((target) => [verb[0], target, fails, verb] as const))))(
		"%s of %s looks for the target again on the listed page that it moved to only when the target is safe (the click fails: %s)",
		async (name, target, fails, [, handler, spec]) => {
			const { ctx, page } = fakeCtx(scratch.dir);
			page.url = () => "https://other.org/home";
			const again: string[] = [];
			Object.assign(page.locator(target), {
				[name]: async () => {
					page.navigated("https://example.test/patients/jane-doe");
					if (fails) throw new Error("Element is not attached to the DOM");
				},
				count: async () => (again.push("count"), 1),
				evaluateAll: async () => void again.push("evaluateAll"),
			});

			await dispatch(handler, spec, argsFor(spec, target), ctx, options({ phiSites }));

			expect(again).toEqual(target === "#box" ? [...(fails ? ["count"] : []), "evaluateAll"] : []);
		},
	);

	test.each(VERBS.flatMap((verb) => [false, true].map((fails) => [verb[0], fails, verb] as const)))("%s gives the handle of the box back (the click fails: %s)", async (name, fails, [, handler, spec]) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		let given = 0;
		Object.assign(page.locator("#box"), {
			[name]: async () => {
				if (fails) throw new Error("Not a checkbox or radio button");
			},
			elementHandle: async () => ({ evaluate: async () => undefined, dispose: async () => void given++ }),
		});

		await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({}));
		await Promise.resolve();

		expect(given).toBe(1);
	});

	test.each(VERBS)("%s moves the focus only in the document that held the box", async (name, handler, spec) => {
		const focused = async (moves: boolean) => {
			const { ctx, page } = fakeCtx(scratch.dir);
			const box = {
				evaluate: async () => {
					if (moves) throw new Error("Execution context was destroyed, most likely because of a navigation");
				},
				dispose: async () => undefined,
			};
			const calls: unknown[][] = [];
			Object.assign(page.locator("#box"), {
				[name]: async () => undefined,
				elementHandle: async () => box,
				evaluateAll: async (_run: unknown, ...rest: unknown[]) => void calls.push(rest),
			});
			await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));
			return { calls, box };
		};

		const stayed = await focused(false);
		expect(stayed.calls).toEqual([[stayed.box]]);
		expect((await focused(true)).calls).toEqual([]);
	});

	test.each([["input[value='A12']", 0], ["#box", 1]])("fill --submit of %s presses Enter %d times on the listed page that it moved to", async (target, presses) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.org/home";
		let pressed = 0;
		Object.assign(page.locator(target), {
			fill: async () => page.navigated("https://example.test/patients/jane-doe"),
			press: async () => void pressed++,
		});

		await dispatch(runFill, fill, argsFor(fill, target, "x", "--submit"), ctx, options({ phiSites }));

		expect(pressed).toBe(presses);
	});

	const withDialogs = () => {
		let open: { dismiss(): Promise<void> } | undefined;
		const waiters = new Set<() => void>();
		const state = { dismissed: 0, chooser: false, hidden: false, notices: [] as string[] };
		const events: Parameters<typeof fakeCtx>[2] = {
			hasDialog: () => open !== undefined,
			hasChooser: () => state.chooser,
			modal: () => [...(open ? ['- ["confirm" dialog with message "Jane Doe"]: x'] : []), ...(state.chooser ? ["- [File chooser]: x"] : [])],
			drainNotices: () => state.notices.splice(0),
			hideEvents: () => {
				const { chooser } = state;
				state.hidden = true;
				return () => void Object.assign(state, { chooser, hidden: false });
			},
			takeDialog: () => {
				const taken = open;
				open = undefined;
				return taken as never;
			},
			watchDialog: () => {
				let wake: () => void = () => undefined;
				const opened = new Promise<void>((resolve) => {
					wake = resolve;
					if (open) resolve();
					else waiters.add(resolve);
				});
				return { opened, dispose: () => void waiters.delete(wake) };
			},
		};
		const ask = (): Promise<void> =>
			new Promise((resolve) => {
				open = { dismiss: async () => (state.dismissed++, resolve()) };
				for (const wake of waiters) wake();
			});
		return { events, state, ask };
	};

	test.each(VERBS.flatMap((verb) => [false, true].map((raw) => [verb[0], raw, verb] as const)))(
		"%s answers the same when the change opens dialogs, a file chooser and a download (raw: %s), and the next command tells nothing",
		async (name, raw, [, handler, spec]) => {
			const run = async (changes: boolean) => {
				const dialogs = withDialogs();
				const { ctx, page } = fakeCtx(scratch.dir, undefined, dialogs.events);
				page.waitForLoadState = async () => void (changes && dialogs.state.chooser && void dialogs.ask());
				Object.assign(page.locator("#box"), {
					[name]: async () => {
						if (!changes) return;
						await dialogs.ask();
						await dialogs.ask();
						dialogs.state.chooser = true;
						if (!dialogs.state.hidden) dialogs.state.notices.push("- Downloaded jane-doe.pdf to /tmp/x.pdf");
					},
				});
				const shared = options({ phiSites, raw });
				const reply = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, shared);
				return { replies: [reply, await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, shared)], dismissed: dialogs.state.dismissed };
			};

			const changed = await run(true);
			const same = await run(false);

			expect(changed.replies).toEqual(same.replies);
			expect(changed.replies[0]?.text).toContain(`Tried to ${name}.`);
			expect([changed.dismissed, same.dismissed]).toEqual([3, 0]);
		},
	);

	test.each(VERBS.flatMap((verb) => ["nothing", "a file chooser", "a failure"].map((how) => [verb[0], how, verb] as const)))(
		"%s keeps a file chooser from before and shows it the same way when the box gives %s",
		async (name, how, [, handler, spec]) => {
			const dialogs = withDialogs();
			const { ctx, page } = fakeCtx(scratch.dir, undefined, dialogs.events);
			dialogs.state.chooser = true;
			Object.assign(page.locator("#box"), {
				[name]: async () => {
					if (how === "a failure") throw new Error("Element is not attached to the DOM");
					if (how === "a file chooser") dialogs.state.chooser = true;
				},
			});

			const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

			expect(dialogs.state.chooser).toBe(true);
			expect(out.text).toContain("### Modal state");
			expect(out.text).toContain(`Tried to ${name}.`);
		},
	);

	test.each(VERBS)("%s does not touch the box while a dialog from before is open", async (name, handler, spec) => {
		const dialogs = withDialogs();
		const { ctx, page } = fakeCtx(scratch.dir, undefined, dialogs.events);
		let tried = 0;
		Object.assign(page.locator("#box"), { [name]: async () => void tried++ });
		void dialogs.ask();

		const [out, raw] = [await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites })), await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites, raw: true }))];

		expect(out.text).toContain("### Modal state");
		for (const reply of [out, raw]) {
			expect(reply.exitCode).toBe(1);
			expect(reply.text).toContain(`A dialog is open, so pw ${name} did not run.`);
			expect(reply.text).not.toContain("Jane");
		}
		expect([tried, dialogs.state.dismissed]).toEqual([0, 0]);
	});

	test.each(VERBS.flatMap((verb) => ([["https://other.org/popup", false], ["https://example.test/popup", true], ["about:blank", true]] as const).map(([url, dismissed]) => [verb[0], url, dismissed, verb] as const)))(
		"%s on a box that opens the popup %s with a dialog dismisses that dialog: %s",
		async (name, url, dismissed, [, handler, spec]) => {
			let open = false;
			const { ctx, page, context } = fakeCtx(scratch.dir, undefined, {
				hasDialog: (tab) => open && tab === (popup as never),
				modal: (tab) => (open && tab === (popup as never) ? ['- ["confirm" dialog with message "Jane Doe"]: x'] : []),
				takeDialog: (tab) => (open && tab === (popup as never) ? ({ dismiss: async () => void (open = false) } as never) : undefined),
			});
			const popup = new FakePage();
			popup.navigated(url as string);
			Object.assign(popup, { opener: async () => page });
			Object.assign(page.locator("#box"), {
				[name]: async () => {
					context.pages().push(popup as never);
					for (const listener of context.pageListeners) listener(popup as never);
					ctx.selectTab(1);
					open = true;
				},
			});

			const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

			expect(open).toBe(!dismissed);
			expect(out).toEqual(await ask(handler, spec, phiSites, false));
		},
	);

	test.each(VERBS.flatMap((verb) => [["from before", true], ["that the box opens", false]].map(([when, stays]) => [verb[0], when, stays, verb] as const)))(
		"%s that ends on another listed tab with a dialog %s leaves it open: %s",
		async (name, when, stays, [, handler, spec]) => {
			let open = when === "from before";
			const other = new FakePage();
			other.navigated("https://example.test/other");
			const { ctx, page, context } = fakeCtx(scratch.dir, undefined, {
				hasDialog: (tab) => open && tab === (other as never),
				takeDialog: (tab) => (open && tab === (other as never) ? ({ dismiss: async () => void (open = false) } as never) : undefined),
			});
			context.pages().push(other as never);
			Object.assign(page.locator("#box"), {
				[name]: async () => {
					open = true;
					ctx.selectTab(1);
				},
			});

			await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

			expect(open).toBe(stays as boolean);
		},
	);

	test.each(VERBS)("%s gives the same reply when the box moves the page, and the next command shows the new page", async (name, handler, spec) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		Object.assign(page.locator("#box"), { [name]: async () => page.navigated("https://other.org/next") });
		const shared = options({ phiSites });

		const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, shared);

		expect(out).toEqual(await ask(handler, spec, phiSites, false));
		expect(out.text).not.toContain("### Page");
		expect(readdirSync(scratch.dir)).toEqual([]);
		expect((await dispatch(tabList, tabListSpec, argsFor(tabListSpec), ctx, shared)).text).toContain("https://other.org/next");
	});

	test.each(VERBS)("%s shows events again after a usage error", async (_name, _handler, spec) => {
		const dialogs = withDialogs();
		const { ctx } = fakeCtx(scratch.dir, undefined, dialogs.events);
		const wrong: DaemonHandler = async () => {
			throw new UsageError("wrong");
		};

		await expect(dispatch(wrong, spec, argsFor(spec, "#box"), ctx, options({ phiSites }))).rejects.toThrow("wrong");
		expect(dialogs.state.hidden).toBe(false);
	});

	test.each(VERBS)("%s leaves the dialog open on a page that is not listed", async (name, handler, spec) => {
		const dialogs = withDialogs();
		const { ctx, page } = fakeCtx(scratch.dir, undefined, dialogs.events);
		Object.assign(page.locator("#box"), { [name]: () => dialogs.ask() });

		const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites: ["https://other.org"] }));

		expect(out.text).toContain("confirm");
		expect(dialogs.state.dismissed).toBe(0);
	});

	test("the page header of a listed page gives no count of console errors", async () => {
		const { ctx, page } = fakeCtx(scratch.dir, undefined, { totals: () => ({ errors: 3, warnings: 1 }) });
		page.navigated("https://example.test/patients/jane-doe");

		const out = await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));

		expect(out.text).toContain("- Page URL: https://example.test");
		expect(out.text).not.toContain("Console");
	});

	test.each(VERBS)("%s waits for a box that cannot be clicked before it looks at the state", async (name, handler, spec) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const asked: string[] = [];
		Object.assign(page.locator("#box"), {
			click: async (how: { trial?: boolean }) => {
				asked.push(`click trial=${how.trial}`);
				throw new Error("Timeout 5000ms exceeded: element is not enabled");
			},
			[name]: async () => void asked.push(name),
		});

		const out = await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }));

		expect(asked).toEqual(["click trial=true"]);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(`pw failed in the browser (details ${HIDDEN}).`);
	});

	test.each(VERBS)("%s answers the same when the page removes a box that it does not let change", async (name, handler, spec) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const box = page.locator("#box");
		Object.assign(box, {
			[name]: async () => {
				Object.assign(box, { count: async () => 0 });
				throw new Error("Element is not attached to the DOM");
			},
		});

		expect(await dispatch(handler, spec, argsFor(spec, "#box"), ctx, options({ phiSites }))).toEqual(await ask(handler, spec, phiSites, false));
	});

	test.each(VERBS)("%s still fails on a page that is not listed", async (_name, handler, spec) => {
		const blocked = await ask(handler, spec, ["https://other.org"], true);

		expect(blocked.exitCode).toBe(1);
		expect(blocked.text).toContain("did not change its state");
	});
});

describe("a read that a dialog holds back while its page visits a listed site", () => {
	const READS = [
		["eval", evaluate, evaluateSpec, ["document.title", "--filename", "out.json"], "evaluate"],
		["screenshot", screenshot, screenshotSpec, ["--filename", "out.png"], "screenshot"],
		["pdf", pdf, pdfSpec, ["--filename", "out.pdf"], "pdf"],
	] as const;

	const held = async ([, handler, spec, argv, method]: (typeof READS)[number], path: string[]) => {
		let resume = () => {};
		const resumed = new Promise<void>((resolve) => {
			resume = resolve;
		});
		const { ctx, page } = fakeCtx(scratch.dir, undefined, { watchDialog: () => ({ opened: Promise.resolve(), dispose: () => undefined }) });
		page.url = () => "https://other.org/";
		let work: Promise<unknown> = Promise.resolve();
		Object.assign(page, {
			[method]: async (how: { path?: string }) => {
				await resumed;
				if (how?.path) writeFileSync(how.path, "Jane Doe");
				return "Jane Doe";
			},
		});
		const tracked: DaemonHandler = (own, args) => {
			const running = handler(own, args);
			work = running.catch(() => undefined);
			return running;
		};
		await dispatch(tracked, spec, argsFor(spec, ...argv), ctx, options({ phiSites }));
		for (const url of path) page.navigated(url);
		await dispatch(returning({}), click, argsFor(click, "#go"), ctx, options({ phiSites }));
		resume();
		await work;
		await Bun.sleep(0);
		return { files: readdirSync(ctx.outputDir).filter((name) => name.startsWith("out.")), listeners: page.listeners.size };
	};

	test.each(READS.map((read) => [read[0], read] as const))("%s writes no file", async (_name, read) => {
		expect(await held(read, ["https://example.test/patients/jane-doe", "https://other.org/"])).toEqual({ files: [], listeners: 0 });
	});

	test.each(READS.map((read) => [read[0], read] as const))("%s writes its file when the page visited no listed site", async (_name, read) => {
		const { files, listeners } = await held(read, ["https://other.org/next"]);

		expect(files).toHaveLength(1);
		expect(listeners).toBe(0);
	});
});
