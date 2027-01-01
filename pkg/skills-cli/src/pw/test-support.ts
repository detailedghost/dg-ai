import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { onTestRunEnd } from "../../__tests__/test-run-end";
import { parse } from "./core/args";
import type { DispatchOptions } from "./core/dispatch";
import type { Events } from "./core/events";
import type { PhiList } from "./core/phi-guard";
import {
	readCmdline,
	remove,
	type SessionRecord,
	socketPathFor,
	write,
} from "./core/registry";
import { type DaemonRequest, type DaemonResult, serve } from "./core/socket";
import type { ClientEnv, CommandSpec, Ctx, ParsedArgs } from "./core/spec";

export function useTempEnv(name: string): { readonly dir: string } {
	const holder = { dir: "" };
	let previous: string | undefined;
	beforeEach(() => {
		previous = process.env[name];
		holder.dir = mkdtempSync(path.join(tmpdir(), "pw-test-"));
		process.env[name] = holder.dir;
	});
	afterEach(() => {
		if (previous === undefined) delete process.env[name];
		else process.env[name] = previous;
		rmSync(holder.dir, { recursive: true, force: true });
	});
	return holder;
}

export const useTempScratch = (): { readonly dir: string } =>
	useTempEnv("AI_SCRATCH_DIR");

export const argsFor = (spec: CommandSpec, ...argv: string[]): ParsedArgs =>
	parse([spec.name, ...argv], spec);

function writeFakeOutput(method: string, args: unknown[]): void {
	const target = (args[0] as { path?: unknown } | undefined)?.path;
	if (typeof target === "string" && (method === "pdf" || method === "stop"))
		writeFileSync(target, "x");
}

export type Recorded<T extends object> = T & {
	returns: Record<string, unknown>;
};

function recording<T extends object>(
	target: T,
	calls: string[],
	label: string,
): Recorded<T> {
	const returns: Record<string, unknown> = {};
	return new Proxy(target, {
		get(object, property, receiver) {
			if (property === "returns") return returns;
			if (
				typeof property !== "string" ||
				property === "then" ||
				property in object
			) {
				return Reflect.get(object, property, receiver);
			}
			return async (...args: unknown[]) => {
				calls.push(`${label}${property} ${JSON.stringify(args)}`);
				writeFakeOutput(property, args);
				const value = returns[property];
				if (value instanceof Error) throw value;
				return value;
			};
		},
	}) as Recorded<T>;
}

export class FakeLocator {
	readonly returns: Record<string, unknown> = {};
	readonly calls: string[] = [];

	constructor(
		readonly selector: string,
		private readonly matches = 1,
		private readonly evaluated: unknown = undefined,
	) {}

	async count(): Promise<number> {
		return this.matches;
	}

	async click(options?: unknown): Promise<void> {
		this.calls.push(`click ${JSON.stringify(options)}`);
	}

	async fill(text: string): Promise<void> {
		this.calls.push(`fill ${text}`);
	}

	async press(key: string): Promise<void> {
		this.calls.push(`press ${key}`);
	}

	async evaluate(source: unknown): Promise<unknown> {
		this.calls.push(`evaluate ${String(source)}`);
		return this.evaluated;
	}

	async elementHandle() {
		return { evaluate: async (): Promise<unknown> => undefined, dispose: async (): Promise<void> => undefined };
	}

	async screenshot(options: { path: string; type: string }): Promise<void> {
		this.calls.push(`screenshot ${options.type}`);
		writeFileSync(options.path, "image");
	}

	async ariaSnapshot(): Promise<string> {
		return `- scoped ${this.selector}`;
	}

	toString(): string {
		return `locator('${this.selector}')`;
	}
}

export class FakePage {
	readonly returns: Record<string, unknown> = {};
	readonly calls: string[] = [];
	readonly locators = new Map<string, FakeLocator>();
	evaluated: unknown = undefined;
	snapshotCalls: unknown[] = [];
	readonly keyboard = recording(
		{
			type: async (text: string) => void this.calls.push(`type ${text}`),
			press: async (key: string) => void this.calls.push(`press ${key}`),
		},
		this.calls,
		"keyboard.",
	);
	readonly mouse = recording({}, this.calls, "mouse.");
	readonly screencast = recording({}, this.calls, "screencast.");

	locator(selector: string): FakeLocator {
		const existing = this.locators.get(selector);
		if (existing) return existing;
		const created = new FakeLocator(selector);
		this.locators.set(selector, created);
		return created;
	}

	missing(selector: string): void {
		this.locators.set(selector, new FakeLocator(selector, 0));
	}

	async goto(url: string, options?: unknown): Promise<void> {
		this.calls.push(`goto ${url} ${JSON.stringify(options)}`);
	}

	readonly evaluateArgs: unknown[] = [];

	async evaluate(source: unknown, argument?: unknown): Promise<unknown> {
		this.calls.push(`evaluate ${String(source)}`);
		this.evaluateArgs.push(argument);
		return this.evaluated;
	}

	async screenshot(options: {
		path: string;
		type: string;
		fullPage: boolean;
	}): Promise<void> {
		this.calls.push(`screenshot ${options.type} fullPage=${options.fullPage}`);
		writeFileSync(options.path, "image");
	}

	async ariaSnapshot(options: unknown): Promise<string> {
		this.snapshotCalls.push(options);
		return "- generic [ref=e1]";
	}

	async waitForLoadState(): Promise<void> {}

	urlOverride: string | undefined;
	readonly listeners = new Set<(frame: unknown) => void>();
	readonly frame = { url: () => this.url() };
	readonly subframes: { url(): string }[] = [];

	frames(): unknown[] {
		return [this.frame, ...this.subframes];
	}

	mainFrame(): unknown {
		return this.frame;
	}

	on(_event: string, listener: (frame: unknown) => void): void {
		this.listeners.add(listener);
	}

	off(_event: string, listener: (frame: unknown) => void): void {
		this.listeners.delete(listener);
	}

	navigated(url: string): void {
		this.url = () => url;
		for (const listener of this.listeners) listener(this.frame);
	}

	frameNavigated(url: string): void {
		for (const listener of this.listeners) listener({ url: () => url });
	}

	url(): string {
		return this.urlOverride ?? "https://example.test/";
	}

	async opener(): Promise<FakePage | null> {
		return null;
	}

	async title(): Promise<string> {
		return "Example";
	}

	isClosed(): boolean {
		return false;
	}
}

type Fallback = { calls: string[]; returns: Record<string, unknown> };

function installFallback(prototype: object): void {
	const fallback = new Proxy(
		{},
		{
			get(_target, property, receiver: Fallback) {
				if (typeof property !== "string" || property === "then")
					return undefined;
				return async (...args: unknown[]) => {
					receiver.calls.push(`${property} ${JSON.stringify(args)}`);
					writeFakeOutput(property, args);
					const value = receiver.returns[property];
					if (value instanceof Error) throw value;
					return value;
				};
			},
		},
	);
	Object.setPrototypeOf(prototype, fallback);
}

installFallback(FakeLocator.prototype);
installFallback(FakePage.prototype);

export function fakeEvents(overrides: Partial<Events> = {}): Events {
	return {
		drain: () => [],
		totals: () => ({ errors: 0, warnings: 0 }),
		console: () => [],
		clearConsole: () => undefined,
		requests: () => [],
		document: () => undefined,
		rateLimited: () => false,
		refusedOpenedTab: () => false,
		clearRequests: () => undefined,
		drainNotices: () => [],
		note: () => undefined,
		announce: () => undefined,
		drainAnnouncements: () => [],
		modal: () => [],
		hasDialog: () => false,
		hasChooser: () => false,
		takeDialog: () => undefined,
		takeChooser: () => undefined,
		purgeDownloads: () => undefined,
		downloadMark: () => 0,
		dropDownloads: () => [],
		undeleted: () => [],
		kept: () => [],
		savesEnded: async () => undefined,
		hideEvents: () => () => undefined,
		watchDialog: () => ({
			opened: new Promise<void>(() => undefined),
			dispose: () => undefined,
		}),
		...overrides,
	};
}

export type FakeContext = Recorded<{
	pages(): Page[];
	readonly pageListeners: Set<(page: Page) => void>;
	tracing: Recorded<object>;
}>;

/** A list for a test. Like the real one, it counts a change when a read sees it. */
export function fakePhiList(sites: () => readonly string[], failure: () => string | undefined = () => undefined): PhiList {
	let seen = JSON.stringify([sites(), failure()]);
	let changes = 0;
	let listener = (): void => undefined;
	const refresh = (): readonly string[] => {
		const now = JSON.stringify([sites(), failure()]);
		const changed = now !== seen;
		seen = now;
		if (changed) {
			changes++;
			listener();
		}
		return sites();
	};
	return { get: refresh, refresh, failure, changes: () => changes, onChange: (next) => void (listener = next) };
}

/** Dispatch options for a test: the gate follows `phiSites`, so no test runs with a missing member. */
export function gateOptions(overrides: Partial<DispatchOptions> = {}): DispatchOptions {
	const phiSites = overrides.phiSites ?? [];
	return { raw: false, codegen: false, state: {}, phiSites, listedSites: overrides.listedSites ?? phiSites, unguarded: false, launchSites: phiSites, configError: undefined, clearError: undefined, blockError: undefined, recheck: () => phiSites, changed: () => false, undeleted: () => [], ...overrides };
}

export function fakeCtx(
	outputDir: string,
	page = new FakePage(),
	events: Partial<Events> = {},
): { ctx: Ctx; page: FakePage; context: FakeContext } {
	const pages: Page[] = [page as unknown as Page];
	const pageListeners = new Set<(page: Page) => void>();
	const context = recording(
		{
			pages: () => pages,
			pageListeners,
			on: (_event: string, listener: (page: Page) => void) => void pageListeners.add(listener),
			off: (_event: string, listener: (page: Page) => void) => void pageListeners.delete(listener),
			tracing: recording({}, page.calls, "tracing."),
		},
		page.calls,
		"context.",
	) as FakeContext;
	let current = 0;
	const ctx: Ctx = {
		context: context as unknown as Ctx["context"],
		page: () => context.pages()[current] as Page,
		selectTab: (index) => {
			current = index;
		},
		outputDir,
		clientCwd: "/work",
		phiSites: [],
		listedSites: [],
		events: fakeEvents(events),
		state: { routes: [], tracing: false },
	};
	return { ctx, page, context };
}

export function clientEnv(
	cwd = "/work",
): ClientEnv & { stdout: string[]; stderr: string[] } {
	const stdout: string[] = [];
	const stderr: string[] = [];
	return {
		cwd,
		stdout,
		stderr,
		out: (text) => void stdout.push(text),
		err: (text) => void stderr.push(text),
	};
}

let fakeDaemonPath: string | undefined;

function fakeDaemon(): string {
	if (fakeDaemonPath === undefined) {
		const root = mkdtempSync(path.join(tmpdir(), "pw-fake-daemon-"));
		onTestRunEnd(() => rmSync(root, { recursive: true, force: true }));
		const dir = path.join(root, "skills-cli", "src");
		mkdirSync(dir, { recursive: true });
		fakeDaemonPath = path.join(dir, "index.ts");
		writeFileSync(fakeDaemonPath, "await Bun.sleep(60_000);\n");
	}
	return fakeDaemonPath;
}

export function spawnFakeDaemonProcess(
	key: string,
): ReturnType<typeof Bun.spawn> {
	const script = fakeDaemon();
	const child = Bun.spawn([
		process.execPath,
		script,
		"pw",
		"daemon",
		JSON.stringify({ key }),
	]);
	const deadline = Date.now() + 2_000;
	while (!readCmdline(child.pid)?.includes(script) && Date.now() < deadline)
		Bun.sleepSync(2);
	return child;
}

export function useFakeDaemons(): { pidFor(key: string): number } {
	const children: ReturnType<typeof Bun.spawn>[] = [];
	afterEach(() => {
		for (const child of children.splice(0)) child.kill();
	});
	return {
		pidFor(key) {
			const child = spawnFakeDaemonProcess(key);
			children.push(child);
			return child.pid;
		},
	};
}

export type FakeReply = DaemonResult;

export async function startFakeDaemon(
	key: string,
	overrides: Partial<SessionRecord> = {},
	respond: (request: DaemonRequest) => FakeReply = () => ({
		text: "",
		exitCode: 0,
	}),
	{ keepRecordOnStop = false, stopText = "" }: { keepRecordOnStop?: boolean; stopText?: string } = {},
) {
	const child = spawnFakeDaemonProcess(key);
	const server = await serve(socketPathFor(key), async (request) => {
		if (request.method === "stop") {
			if (!keepRecordOnStop) remove(key);
			child.kill();
		}
		return {
			id: request.id,
			result:
				request.method === "stop"
					? { text: stopText, exitCode: 0 }
					: respond(request),
		};
	});
	const record: SessionRecord = {
		name: key.split("@")[0] as string,
		key,
		pid: child.pid,
		socketPath: socketPathFor(key),
		cwd: "/work",
		outputDir: "/tmp/out",
		mode: "local",
		browser: "chrome",
		headless: true,
		scratch: key.includes("@"),
		codegen: false,
		profileDir: null,
		startedAt: "2026-10-07T00:00:00.000Z",
		...overrides,
	};
	write(record);
	const dispose = () => {
		child.kill();
		server.close();
	};
	return { child, record, dispose };
}
