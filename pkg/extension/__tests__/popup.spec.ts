import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CHAT_DEFAULT_PORT } from "@dg/common";
import { GROUP_COLORS } from "@/lib/config";
import { Window } from "happy-dom";
import { MSG } from "@dg/pages/chat-messages";
import { DG_BROWSER_MSG } from "@/lib/dg-browser-messages";

mock.module("wxt/browser", () => ({ browser: {} }));

const { mountPopup } = await import("@/lib/features/popup");
const { renderAgentItems } = await import("@/lib/features/popup-agent-row");

type Row = Record<string, unknown>;

const NOW = 100_000;
const windows = new Set<Window>();
const globalsToRestore: Array<() => void> = [];

afterEach(async () => {
	jest.useRealTimers();
	for (const restore of globalsToRestore.splice(0).reverse()) restore();
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

function overrideGlobal(name: string, value: unknown): void {
	const original = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, {
		configurable: true,
		writable: true,
		value,
	});
	globalsToRestore.push(() => {
		if (original) Object.defineProperty(globalThis, name, original);
		else Reflect.deleteProperty(globalThis, name);
	});
}

function newRoot(): HTMLElement {
	const window = new Window();
	windows.add(window);
	const root = window.document.createElement("div");
	window.document.body.append(root);
	return root as unknown as HTMLElement;
}

function flush(): Promise<void> {
	return (async () => {
		for (let i = 0; i < 40; i += 1) await Promise.resolve();
	})();
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function session(overrides: Row = {}): Row {
	return {
		sessionId: "aaaaaaaa-1111-2222-3333-444444444444",
		agentIdentity: "claude-one",
		connected: true,
		presence: "cli",
		runs: [],
		...overrides,
	};
}

const run = (overrides: Row = {}): Row => ({
	sessionId: "aaaaaaaa-1111-2222-3333-444444444444",
	requestId: "req-1",
	feature: "pw-ext",
	startedAt: NOW - 6_000,
	...overrides,
});

type World = {
	connection: Row;
	replies: Record<string, unknown>;
	port: number | undefined;
	agentTabs: Row;
	tabsFail: boolean;
	holdTabs?: Promise<void>;
	holdAdopt?: Promise<void>;
};

const PAGE_URL = "https://example.test/page";

function activeTab(id: number, extra: Row = {}) {
	return Object.assign([{ id, url: PAGE_URL, ...extra }], { id });
}

type BootOptions = { tabId?: number; noActiveTab?: boolean; tab?: Row };

function boot(initial: Partial<World> = {}, options: BootOptions = {}) {
	const world: World = {
		connection: { connected: false, sessions: [] },
		replies: {},
		port: CHAT_DEFAULT_PORT,
		agentTabs: { groups: [] },
		tabsFail: false,
		...initial,
	};
	const listeners = new Set<(message: unknown) => void>();
	const runtime = {
		onMessage: {
			addListener: mock((listener: (message: unknown) => void) => {
				listeners.add(listener);
			}),
			removeListener: mock((listener: (message: unknown) => void) => {
				listeners.delete(listener);
			}),
		},
		openOptionsPage: mock(() => Promise.resolve()),
		sendMessage: mock((message: unknown) => {
			const type = (message as Row).type as string;
			if (type === MSG.connectionRequest) return Promise.resolve(world.connection);
			if (type === MSG.agentTabsRequest)
				return (world.holdTabs ?? Promise.resolve()).then(() =>
					world.tabsFail ? Promise.reject(new Error("asleep")) : world.agentTabs,
				);
			if (type === MSG.agentTabAdopt && world.holdAdopt)
				return world.holdAdopt.then(() => world.replies[type] ?? { ok: true });
			return Promise.resolve(world.replies[type] ?? { ok: true });
		}),
	};
	const root = newRoot();
	const handle = mountPopup(root, {
		runtime,
		findPort: () => Promise.resolve(world.port),
		now: () => NOW,
		queryActiveTab: () =>
			Promise.resolve(
				options.noActiveTab
					? []
					: options.tab
						? [options.tab]
						: activeTab(options.tabId ?? 7),
			),
	} as never);
	return {
		world,
		root,
		runtime,
		handle,
		broadcast: (payload: Row) => {
			for (const listener of listeners) listener({ type: MSG.connection, ...payload });
		},
		sent: (type: string) =>
			runtime.sendMessage.mock.calls
				.map(([message]) => message as Row)
				.filter((message) => message.type === type),
	};
}

async function mounted(initial: Partial<World> = {}, options: BootOptions = {}) {
	const harness = boot(initial, options);
	await harness.handle.ready;
	await settle();
	return harness;
}

function paired(...sessions: Row[]): Partial<World> {
	return {
		connection: {
			connected: sessions.some((s) => s.connected === true),
			sessions,
		},
	};
}

function byText<T extends Element>(root: ParentNode, selector: string, text: string): T | undefined {
	return [...root.querySelectorAll(selector)].find(
		(node) => node.textContent?.trim() === text,
	) as T | undefined;
}

function cards(root: HTMLElement): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>(".roster details.drive")];
}

function cardOf(root: HTMLElement, identity: string): HTMLElement {
	const found = cards(root).find((card) => card.textContent?.includes(identity));
	if (!found) throw new Error(`no card for ${identity}`);
	return found;
}

function iconOf(root: HTMLElement, label: string): HTMLButtonElement | null {
	return root.querySelector<HTMLButtonElement>(`.acts > [aria-label="${label}"]`);
}

function lineOf(card: HTMLElement, label: string): HTMLButtonElement | undefined {
	return [...card.querySelectorAll<HTMLButtonElement>(".d-foot button")].find((item) =>
		item.textContent?.includes(label),
	);
}

function isHidden(node: Element | null | undefined): boolean {
	return !node || node.closest("[hidden]") !== null;
}

function key(root: HTMLElement, name: string, target?: Element): void {
	const View = root.ownerDocument.defaultView as unknown as {
		KeyboardEvent: typeof KeyboardEvent;
	};
	(target ?? root.ownerDocument.body).dispatchEvent(
		new View.KeyboardEvent("keydown", { key: name, bubbles: true }),
	);
}

function clickOutside(root: HTMLElement): void {
	const View = root.ownerDocument.defaultView as unknown as {
		MouseEvent: typeof MouseEvent;
	};
	for (const type of ["pointerdown", "mousedown", "click"]) {
		root.ownerDocument.body.dispatchEvent(
			new View.MouseEvent(type, { bubbles: true }),
		);
	}
}

function stubClose(root: HTMLElement) {
	const close = mock(() => undefined);
	const view = root.ownerDocument.defaultView as unknown as { close: () => void };
	view.close = close;
	overrideGlobal("window", view);
	return close;
}

function supportVideo(on: boolean): void {
	overrideGlobal(
		"chrome",
		on ? { offscreen: {}, tabCapture: { getMediaStreamId: () => undefined } } : undefined,
	);
}

describe("mountPopup header", () => {
	test.each([
		["empty", {}, "no agents"],
		["daemon down", { port: undefined }, "daemon down"],
		["paired", paired(session()), "example.test · this tab"],
	])("the %s state shows the ghost brand mark and the sub line", async (_name, world, sub) => {
		const { root, handle } = await mounted(world as Partial<World>);

		expect(root.querySelector("h1.brand")?.textContent).toBe("DeeGee");
		expect(root.querySelector("h1.brand svg.brand-ghost")).not.toBeNull();
		expect(root.querySelector("img")).toBeNull();
		expect(root.querySelector(".sub")?.textContent?.trim()).toBe(sub);
		handle.destroy();
	});
});

describe("mountPopup empty state", () => {
	test("tells the user to start an agent when no agent is paired and the daemon is reachable", async () => {
		const { root, handle } = await mounted();

		expect(root.querySelector(".note[role='status']")?.textContent).toBe(
			"Start an agent with dg agent start.",
		);
		expect(root.querySelector(".note code")?.textContent).toBe("dg agent start");
		handle.destroy();
	});

	test("renders no code, QR or paste form", async () => {
		const { root, handle } = await mounted();

		expect(root.textContent).not.toMatch(/\d{6}/);
		expect(root.querySelector(".body svg")).toBeNull();
		expect(root.querySelector("input")).toBeNull();
		expect(root.querySelector("form")).toBeNull();
		expect(root.querySelector("details")).toBeNull();
		handle.destroy();
	});

	test("says the daemon is not running when no daemon answers", async () => {
		const { root, handle } = await mounted({ port: undefined });

		expect(root.querySelector(".note[role='status']")?.textContent).toBe(
			"Daemon not running. Run dg agent start.",
		);
		handle.destroy();
	});

	test("keeps the same node across ticks while the state does not change", async () => {
		jest.useFakeTimers();
		const harness = boot();
		await harness.handle.ready;
		await flush();
		const note = harness.root.querySelector(".note");

		jest.advanceTimersByTime(4000);
		await flush();

		expect(harness.root.querySelector(".note")).toBe(note);
		harness.handle.destroy();
	});

	test("a tick is skipped while the previous tick's reads are still in flight", async () => {
		jest.useFakeTimers();
		let release: () => void = () => undefined;
		const harness = boot();
		await harness.handle.ready;
		await flush();
		harness.world.holdTabs = new Promise<void>((resolve) => {
			release = resolve;
		});

		jest.advanceTimersByTime(2000);
		await flush();
		const connections = harness.sent(MSG.connectionRequest).length;
		jest.advanceTimersByTime(4000);
		await flush();

		expect(harness.sent(MSG.connectionRequest)).toHaveLength(connections);

		release();
		await flush();
		jest.advanceTimersByTime(2000);
		await flush();

		expect(harness.sent(MSG.connectionRequest).length).toBeGreaterThan(connections);
		harness.handle.destroy();
	});

	test("an adopted agent switches the popup to the paired view", async () => {
		const harness = await mounted();

		harness.world.connection = paired(session()).connection as Row;
		harness.broadcast(harness.world.connection);
		await settle();

		expect(harness.root.querySelector(".roster")?.getAttribute("aria-label")).toContain("1 agent connected");
		expect(harness.root.querySelector(".note code")).toBeNull();
		harness.handle.destroy();
	});
});

describe("mountPopup paired view", () => {
	const alpha = session({ sessionId: "aaaaaaaa-0000-0000-0000-000000000001", agentIdentity: "alpha" });
	const beta = session({
		sessionId: "bbbbbbbb-0000-0000-0000-000000000002",
		agentIdentity: "beta",
		connected: false,
		presence: undefined,
	});

	test("names the list with the agent count and shows no section headings", async () => {
		const two = await mounted(paired(alpha, beta));
		expect(two.root.querySelector(".roster")?.getAttribute("aria-label")).toBe("2 agents connected to this browser");
		expect(two.root.querySelector(".cnt")).toBeNull();
		two.handle.destroy();

		const one = await mounted(paired(alpha));
		expect(one.root.querySelector(".roster")?.getAttribute("aria-label")).toBe("1 agent connected to this browser");
		one.handle.destroy();
	});

	test("the line under the title names the site of this tab", async () => {
		const { root, handle } = await mounted(paired(alpha), { tab: { id: 7, url: "https://mail.example.test/inbox?q=1" } });

		expect(root.querySelector(".sub")?.textContent).toBe("mail.example.test · this tab");
		handle.destroy();
	});

	test.each([
		["there is no active tab", { noActiveTab: true }],
		["the tab shows a browser page", { tab: { id: 7, url: "chrome://extensions/" } }],
	])("the line under the title counts the agents when %s", async (_name, options) => {
		const { root, handle } = await mounted(paired(alpha, beta), options as BootOptions);

		expect(root.querySelector(".sub")?.textContent).toBe("2 agents");
		handle.destroy();
	});

	test("names the new site together with the rows, before the daemon probe answers", async () => {
		const options: BootOptions = { tab: { id: 7, url: "https://old.test/" } };
		const harness = await mounted(paired(beta), options);
		options.tab = { id: 8, url: "https://new.test/" };
		harness.world.port = new Promise(() => undefined) as never;

		harness.broadcast({});
		await settle();

		expect(harness.root.querySelector(".sub")?.textContent).toBe("new.test · this tab");
		harness.handle.destroy();
	});

	test("renders one row per agent with identity, chat and Unpair icons, and the short session id inside", async () => {
		const { root, handle } = await mounted(paired(alpha, beta));

		expect(cards(root)).toHaveLength(2);
		const card = cardOf(root, "alpha");
		const summary = card.querySelector("summary") as HTMLElement;
		expect(summary.querySelector("b")?.textContent).toBe("alpha");
		expect(summary.textContent).not.toContain("aaaaaaaa");
		expect(card.querySelector(".d-body")?.textContent).toContain("aaaaaaaa");
		expect(card.textContent).not.toContain("aaaaaaaa-0000");
		expect([...summary.querySelectorAll("button")].map((item) => item.getAttribute("aria-label"))).toEqual([
			"Open chat with alpha",
			"Unpair alpha",
		]);
		for (const icon of summary.querySelectorAll("button")) {
			expect(icon.getAttribute("title")).toBe(icon.getAttribute("aria-label"));
			expect(icon.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
		}
		expect(iconOf(root, "Unpair alpha")?.classList.contains("danger")).toBe(true);
		expect(root.querySelectorAll('[aria-label^="Unpair "]')).toHaveLength(2);
		handle.destroy();
	});

	test("adds the short id to the names of two agents with the same identity", async () => {
		const { root, handle } = await mounted(paired(alpha, { ...beta, agentIdentity: "alpha" }));

		expect(cards(root).map((card) => card.querySelector("b")?.textContent)).toEqual(["alpha (aaaaaaaa)", "alpha (bbbbbbbb)"]);
		expect(iconOf(root, "Unpair alpha (bbbbbbbb)")).not.toBeNull();
		handle.destroy();
	});

	test.each([
		["connected with cli presence", { connected: true, presence: "cli", runs: [] }, "Connected", "on"],
		["connected, cli, with a run", { connected: true, presence: "cli", runs: [run()] }, "Working", "busy"],
		["disconnected with a run", { connected: false, presence: "cli", runs: [run()] }, "Working", "busy"],
		["connected with no presence", { connected: true, presence: undefined, runs: [] }, "Idle", ""],
		["disconnected with cli presence", { connected: false, presence: "cli", runs: [] }, "Idle", ""],
		["connected but idle", { connected: true, presence: "idle", runs: [] }, "Idle", ""],
	])("pill for %s", async (_name, fields, label, variant) => {
		const { root, handle } = await mounted(paired(session(fields as Row)));

		const pill = root.querySelector(".roster .pill");
		expect(pill?.textContent?.trim()).toBe(label);
		expect(pill?.classList.contains("on")).toBe(variant === "on");
		expect(pill?.classList.contains("busy")).toBe(variant === "busy");
		handle.destroy();
	});

	test("shows run rows as feature label and elapsed seconds under the busy agent", async () => {
		const busy = session({
			agentIdentity: "busy-agent",
			runs: [
				run({ requestId: "r1", feature: "pw-ext", startedAt: NOW - 6_900 }),
				run({ requestId: "r2", feature: "proto", startedAt: NOW - 12_000 }),
				run({ requestId: "r3", feature: "inbox", startedAt: NOW - 1_000 }),
				run({ requestId: "r4", feature: "mystery-feature", startedAt: NOW - 3_000 }),
			],
		});
		const { root, handle } = await mounted(paired(busy));

		const rows = [...root.querySelectorAll("li.it.run")].map((row) => row.textContent?.trim());
		expect(rows).toEqual(["pw --ext 6s", "Prototype 12s", "Inbox 1s", "mystery-feature 3s"]);
		expect([...root.querySelectorAll("li.it.run .mono")].map((age) => age.textContent)).toEqual(["6s", "12s", "1s", "3s"]);
		expect([...root.querySelectorAll("li.it.act")].map((row) => row.textContent)).toEqual(["pw --ext 6s"]);
		expect(root.querySelector("ul.tree")).not.toBeNull();
		handle.destroy();
	});

	test("clamps a future start time to 0 seconds", async () => {
		const { root, handle } = await mounted(
			paired(session({ runs: [run({ startedAt: NOW + 5_000 })] })),
		);

		expect(root.querySelector("li.it.run")?.textContent?.trim()).toBe("pw --ext 0s");
		handle.destroy();
	});

	test("a row without runs has no tree", async () => {
		const { root, handle } = await mounted(
			paired(session({ agentIdentity: "busy", runs: [run()] }), alpha),
		);

		expect(cardOf(root, "alpha").querySelector("ul.tree")).toBeNull();
		expect(cardOf(root, "busy").querySelector(".d-body ul.tree")).not.toBeNull();
		handle.destroy();
	});

	test("shows a run age of a minute or more in minutes", async () => {
		const { root, handle } = await mounted(paired(session({ runs: [run({ startedAt: NOW - 95_000 })] })));

		expect(root.querySelector("li.it.run .mono")?.textContent).toBe("1m");
		handle.destroy();
	});

	test("renders no code, QR or paste form", async () => {
		const { root, handle } = await mounted(paired(alpha));

		expect(root.querySelector("input")).toBeNull();
		expect(root.querySelector(".body svg")).toBeNull();
		expect(root.textContent).not.toContain("Pair another agent");
		handle.destroy();
	});
});

describe("mountPopup reading the agent list", () => {
	test("re-reads on every connection broadcast", async () => {
		const harness = await mounted(paired(session({ agentIdentity: "alpha" })));
		const before = harness.sent(MSG.connectionRequest).length;

		harness.world.connection = paired(
			session({ agentIdentity: "alpha" }),
			session({ sessionId: "cccccccc-9", agentIdentity: "gamma" }),
		).connection as Row;
		harness.broadcast({});
		await settle();

		expect(harness.sent(MSG.connectionRequest).length).toBeGreaterThan(before);
		expect(harness.root.querySelector(".roster")?.getAttribute("aria-label")).toContain("2 agents");
		harness.handle.destroy();
	});

	test("re-reads every 2 s while visible", async () => {
		jest.useFakeTimers();
		const harness = boot(paired(session()));
		await harness.handle.ready;
		await flush();
		const before = harness.sent(MSG.connectionRequest).length;

		jest.advanceTimersByTime(2000);
		await flush();
		jest.advanceTimersByTime(2000);
		await flush();

		expect(harness.sent(MSG.connectionRequest).length - before).toBe(2);
		harness.handle.destroy();
	});

	test("does not re-read while the document is hidden", async () => {
		jest.useFakeTimers();
		const harness = boot(paired(session()));
		await harness.handle.ready;
		await flush();
		const doc = harness.root.ownerDocument;
		Object.defineProperty(doc, "hidden", { configurable: true, value: true });
		overrideGlobal("document", doc);
		const before = harness.sent(MSG.connectionRequest).length;

		jest.advanceTimersByTime(6000);
		await flush();

		expect(harness.sent(MSG.connectionRequest)).toHaveLength(before);
		harness.handle.destroy();
	});

	test("a re-read keeps the row node, its open state, its icons and the focus", async () => {
		const alpha = session({ agentIdentity: "alpha" });
		const harness = await mounted(paired(alpha));
		const card = cardOf(harness.root, "alpha") as HTMLDetailsElement;
		const chat = iconOf(harness.root, "Open chat with alpha");
		card.open = true;
		chat?.focus();

		harness.world.connection = paired({ ...alpha, runs: [run()] }).connection as Row;
		harness.broadcast({});
		await settle();

		expect(cardOf(harness.root, "alpha")).toBe(card);
		expect(card.querySelector(".pill")?.textContent?.trim()).toBe("Working");
		expect(card.open).toBe(true);
		expect(harness.root.ownerDocument.activeElement).toBe(chat);
		harness.handle.destroy();
	});

	test("destroy stops the timers and drops a late reply without rendering", async () => {
		jest.useFakeTimers();
		let release: ((reply: unknown) => void) | undefined;
		const root = newRoot();
		const runtime = {
			onMessage: { addListener: () => undefined, removeListener: () => undefined },
			openOptionsPage: () => Promise.resolve(),
			sendMessage: mock(
				() =>
					new Promise((resolve) => {
						release = resolve;
					}),
			),
		};
		const handle = mountPopup(root, {
			runtime,
			findPort: () => Promise.resolve(CHAT_DEFAULT_PORT),
			now: () => NOW,
			queryActiveTab: () => Promise.resolve(activeTab(1)),
		} as never);
		handle.destroy();
		const before = runtime.sendMessage.mock.calls.length;

		jest.advanceTimersByTime(10_000);
		release?.(paired(session({ agentIdentity: "ghost" })).connection);
		await flush();

		expect(runtime.sendMessage.mock.calls).toHaveLength(before);
		expect(root.textContent).not.toContain("ghost");
		expect(root.querySelectorAll(".roster .drive")).toHaveLength(0);
	});
});

describe("mountPopup actions", () => {
	test("Unpair sends the disconnect message for that session and re-reads", async () => {
		const alpha = session({ sessionId: "aaaaaaaa-0000-0000-0000-000000000001", agentIdentity: "alpha" });
		const harness = await mounted(paired(alpha));
		const before = harness.sent(MSG.connectionRequest).length;

		harness.root.querySelector<HTMLButtonElement>('[aria-label="Unpair alpha"]')?.click();
		await settle();

		expect(harness.sent(MSG.sessionDisconnect)).toEqual([
			{ type: MSG.sessionDisconnect, sessionId: alpha.sessionId },
		]);
		expect(harness.sent(MSG.connectionRequest).length).toBeGreaterThan(before);
		harness.handle.destroy();
	});

	test("each row has its own chat icon that sends the session id", async () => {
		const alpha = session({ sessionId: "aaaaaaaa-0000-0000-0000-000000000001", agentIdentity: "alpha" });
		const beta = session({ sessionId: "bbbbbbbb-0000-0000-0000-000000000002", agentIdentity: "beta" });
		const harness = await mounted(paired(alpha, beta));
		expect(harness.root.querySelectorAll('[aria-label^="Open chat with "]')).toHaveLength(2);

		iconOf(harness.root, "Open chat with beta")?.click();
		await settle();

		expect(harness.sent(MSG.openChat)).toEqual([
			{ type: MSG.openChat, sessionId: beta.sessionId },
		]);
		harness.handle.destroy();
	});

	test("a failed Open chat opens that row and shows the reply error in it", async () => {
		const harness = await mounted({
			...paired(session({ agentIdentity: "alpha" })),
			replies: {
				[MSG.openChat]: { ok: false, error: "Daemon unreachable. Start it with dg agent start, then retry." },
			},
		});
		const card = cardOf(harness.root, "alpha") as HTMLDetailsElement;
		expect(card.open).toBe(false);

		iconOf(harness.root, "Open chat with alpha")?.click();
		await settle();

		expect(card.open).toBe(true);
		expect(card.querySelector(".d-body .err[role='status']")?.textContent).toBe(
			"Daemon unreachable. Start it with dg agent start, then retry.",
		);
		harness.handle.destroy();
	});

	test("a failed Unpair opens that row, shows the error and keeps the icon", async () => {
		const harness = await mounted({
			...paired(session({ agentIdentity: "alpha" })),
			replies: { [MSG.sessionDisconnect]: { ok: false } },
		});

		iconOf(harness.root, "Unpair alpha")?.click();
		await settle();

		expect((cardOf(harness.root, "alpha") as HTMLDetailsElement).open).toBe(true);
		expect(cardOf(harness.root, "alpha").querySelector(".err")?.textContent).toBe("Could not unpair this agent. Try again.");
		expect(iconOf(harness.root, "Unpair alpha")?.disabled).toBe(false);
		harness.handle.destroy();
	});

	test("the header menu has Settings, which opens the options page", async () => {
		supportVideo(false);
		const harness = await mounted(paired(session()));
		const trigger = harness.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]');
		expect(trigger?.getAttribute("aria-haspopup")).toBe("menu");
		expect(trigger?.getAttribute("aria-expanded")).toBe("false");

		trigger?.click();
		await settle();
		byText<HTMLButtonElement>(harness.root, "[role='menuitem']", "Settings")?.click();
		await settle();

		expect(harness.runtime.openOptionsPage).toHaveBeenCalledTimes(1);
		harness.handle.destroy();
	});

	test("Record demo is absent when video recording is unsupported and present when supported", async () => {
		supportVideo(false);
		const off = await mounted(paired(session()));
		off.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]')?.click();
		await settle();
		expect(byText(off.root, "[role='menuitem']", "Record demo")).toBeUndefined();
		expect(byText(off.root, "[role='menuitem']", "Settings")).toBeDefined();
		off.handle.destroy();

		supportVideo(true);
		const on = await mounted(paired(session()));
		on.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]')?.click();
		await settle();
		expect(byText(on.root, "[role='menuitem']", "Record demo")).toBeDefined();
		on.handle.destroy();
	});

	async function recordDemoWith(
		reply: unknown,
		options: BootOptions = { tabId: 42 },
	) {
		supportVideo(true);
		const harness = await mounted(
			{ ...paired(session()), replies: { [MSG.recordDemo]: reply } },
			options,
		);
		const close = stubClose(harness.root);
		harness.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]')?.click();
		await settle();
		byText<HTMLButtonElement>(harness.root, "[role='menuitem']", "Record demo")?.click();
		await settle();
		return { harness, close };
	}

	test("Record demo sends the active tab id and closes the popup on started", async () => {
		const { harness, close } = await recordDemoWith({ outcome: "started" }, { tabId: 42 });

		expect(harness.sent(MSG.recordDemo)).toEqual([{ type: MSG.recordDemo, tabId: 42 }]);
		expect(close).toHaveBeenCalledTimes(1);
		harness.handle.destroy();
	});

	test.each([
		[{ outcome: "no-tour" }, "Open a page with a DeeGee video tour first."],
		[{ outcome: "refused", reason: "Approve this tour's automatic actions before recording." }, "Approve this tour's automatic actions before recording."],
		[{ outcome: "capture-failed", shortcut: "Alt+Shift+D" }, "Press Alt+Shift+D on the page to start recording."],
		[{ outcome: "capture-failed", shortcut: null }, "No keyboard shortcut is assigned to DeeGee. Assign one in your browser's extension shortcuts."],
	])("Record demo shows the text for %j and keeps the popup open", async (reply, text) => {
		const { harness, close } = await recordDemoWith(reply);

		expect(harness.root.textContent).toContain(text);
		expect(close).not.toHaveBeenCalled();
		harness.handle.destroy();
	});

	test("Record demo reports a missing active tab without asking the background or claiming there is no tour", async () => {
		const { harness, close } = await recordDemoWith(
			{ outcome: "started" },
			{ noActiveTab: true },
		);

		expect(harness.root.textContent).toContain("No active tab found. Open a page and try again.");
		expect(harness.root.textContent).not.toContain("video tour");
		expect(harness.sent(MSG.recordDemo)).toHaveLength(0);
		expect(close).not.toHaveBeenCalled();
		harness.handle.destroy();
	});

	test("Escape closes the header menu and returns focus to its trigger", async () => {
		supportVideo(true);
		const harness = await mounted(paired(session({ agentIdentity: "alpha" })));
		const trigger = harness.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]');

		trigger?.click();
		await settle();
		const item = harness.root.querySelector<HTMLElement>("[role='menuitem']");
		item?.focus();
		key(harness.root, "Escape", item ?? undefined);
		await settle();

		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		expect(harness.root.ownerDocument.activeElement).toBe(trigger);
		harness.handle.destroy();
	});

	test("an outside click closes the header menu", async () => {
		const harness = await mounted(paired(session({ agentIdentity: "alpha" })));
		const trigger = harness.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]');

		trigger?.click();
		await settle();
		expect(trigger?.getAttribute("aria-expanded")).toBe("true");
		clickOutside(harness.root);
		await settle();

		expect(trigger?.getAttribute("aria-expanded")).toBe("false");
		harness.handle.destroy();
	});
});

describe("renderAgentItems", () => {
	test("renders a run row from the agent alone, using the ambient document and clock", () => {
		overrideGlobal("document", newRoot().ownerDocument);
		const agent = {
			...session(),
			runs: [run({ startedAt: Date.now() - 6_000 })],
		} as never;

		const rows = renderAgentItems(agent);

		expect(rows.map((row) => row.textContent)).toEqual(["pw --ext 6s"]);
	});
});

describe("mountPopup daemon down while paired", () => {
	const down = session({ agentIdentity: "alpha", connected: false, presence: "cli" });

	test("shows one banner line with Retry above the cards, Idle pills and a working Unpair", async () => {
		const harness = await mounted({ ...paired(down), port: undefined });

		const text = harness.root.textContent ?? "";
		expect(text).toContain("Daemon not running. Run dg agent start.");
		const retry = byText<HTMLElement>(harness.root, "a, button", "Retry");
		expect(retry).toBeDefined();
		const banner = [...harness.root.querySelectorAll("*")].find(
			(node) => node.children.length === 0 && node.textContent?.includes("Daemon not running"),
		);
		const firstCard = cards(harness.root)[0] as HTMLElement;
		expect(
			(banner as Node).compareDocumentPosition(firstCard) & 4,
		).toBeTruthy();
		expect(harness.root.querySelector(".roster .pill")?.textContent?.trim()).toBe("Idle");

		retry?.click();
		await settle();
		expect(harness.sent(MSG.connectionRetry)).toHaveLength(1);

		harness.root.querySelector<HTMLButtonElement>('[aria-label="Unpair alpha"]')?.click();
		await settle();
		expect(harness.sent(MSG.sessionDisconnect)).toHaveLength(1);
		harness.handle.destroy();
	});

	test("no banner when sessions are disconnected but the daemon answers", async () => {
		const harness = await mounted({ ...paired(down), port: CHAT_DEFAULT_PORT });

		expect(harness.root.textContent).not.toContain("Daemon not running");
		harness.handle.destroy();
	});

	test("no banner while any session is connected", async () => {
		const harness = await mounted({
			...paired(down, session({ agentIdentity: "beta" })),
			port: undefined,
		});

		expect(harness.root.textContent).not.toContain("Daemon not running");
		harness.handle.destroy();
	});

	test("Open chat with no port shows the reply error inline", async () => {
		const harness = await mounted({
			...paired(down),
			port: undefined,
			replies: { [MSG.openChat]: { ok: false, error: "Daemon unreachable. Start it with dg agent start, then retry." } },
		});

		iconOf(harness.root, "Open chat with alpha")?.click();
		await settle();

		expect(cardOf(harness.root, "alpha").textContent).toContain("Daemon unreachable");
		harness.handle.destroy();
	});
});

describe("mountPopup token hygiene", () => {
	test("never renders a token even when the reply carries one", async () => {
		const harness = await mounted(
			paired(session({ agentIdentity: "alpha", token: "super-secret-token" })),
		);

		expect(harness.root.innerHTML).not.toContain("super-secret-token");
		harness.handle.destroy();
	});
});

const ALPHA_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const BETA_ID = "bbbbbbbb-0000-0000-0000-000000000002";

const tabRow = (tabId: number, overrides: Row = {}): Row => ({
	tabId,
	title: `Title ${tabId}`,
	url: `https://host-${tabId}.example.test/path`,
	selected: false,
	active: false,
	...overrides,
});

const groupOf = (sessionId: string, color: string, tabs: Row[]): Row => ({
	sessionId,
	color,
	tabs,
});

function withTabs(sessions: Row[], groups: Row[]): Partial<World> {
	return { ...paired(...sessions), agentTabs: { groups } };
}

const driveTabs = (root: HTMLElement): string | undefined =>
	root.querySelector(".drive .tabs")?.textContent ?? undefined;

function treeOf(root: HTMLElement, identity: string): HTMLElement | null {
	return cardOf(root, identity).querySelector("ul.tree") ?? null;
}


function accessibleText(node: Element): string {
	return [
		node.textContent ?? "",
		node.getAttribute("aria-label") ?? "",
		...[...node.querySelectorAll("[aria-label]")].map(
			(child) => child.getAttribute("aria-label") ?? "",
		),
	].join(" ");
}

function reasonOf(item: Element | undefined): string {
	if (!item) return "";
	const described = item.getAttribute("aria-describedby");
	const target = described ? item.ownerDocument.getElementById(described)?.textContent : "";
	return [
		item.getAttribute("title"),
		item.getAttribute("aria-description"),
		item.getAttribute("aria-label"),
		item.textContent,
		target,
	].join(" ");
}

const popupCss = ["popup", "options"]
	.map((entry) => readFileSync(new URL(`../entrypoints/${entry}/style.css`, import.meta.url), "utf8"))
	.join("\n");

describe("mountPopup agent tabs", () => {
	const alpha = session({ sessionId: ALPHA_ID, agentIdentity: "alpha" });
	const beta = session({ sessionId: BETA_ID, agentIdentity: "beta" });

	test("shows no tab list on a card, however many tabs the group holds", async () => {
		const harness = await mounted(
			withTabs(
				[alpha],
				[groupOf(ALPHA_ID, "blue", [tabRow(11, { title: "First page" }), tabRow(12, { selected: true })])],
			),
		);

		expect(treeOf(harness.root, "alpha")).toBeNull();
		expect(cardOf(harness.root, "alpha").textContent).not.toContain("First page");
		expect(harness.root.querySelector(".drive")?.textContent).not.toContain("First page");
		harness.handle.destroy();
	});

	test("renders only the run row for an agent with one run and tabs", async () => {
		const harness = await mounted(
			withTabs(
				[{ ...alpha, runs: [run({ sessionId: ALPHA_ID })] }],
				[groupOf(ALPHA_ID, "blue", [tabRow(11)])],
			),
		);

		const rows = [...(treeOf(harness.root, "alpha")?.querySelectorAll("li.it") ?? [])];

		expect(rows.map((row) => row.classList.contains("run"))).toEqual([true]);
		harness.handle.destroy();
	});

	test.each([
		["with tabs and no run", [tabRow(11)], [], "Driving"],
		["with tabs and a run", [tabRow(11)], [run({ sessionId: ALPHA_ID })], "Working"],
		["with no tabs and no run", [], [], "Connected"],
	])("one pill per agent %s", async (_name, tabs, runs, label) => {
		const harness = await mounted(withTabs([{ ...alpha, runs }], [groupOf(ALPHA_ID, "blue", tabs as Row[])]));

		const pills = [...cardOf(harness.root, "alpha").querySelectorAll(".pill")].map((pill) => pill.textContent);
		expect(pills).toEqual([label]);
		harness.handle.destroy();
	});

	describe("this tab", () => {
		const groups = [groupOf(ALPHA_ID, "blue", [tabRow(11)]), groupOf(BETA_ID, "red", [tabRow(7), tabRow(8)])];
		const openRows = (root: HTMLElement) =>
			cards(root).map((card) => [card.querySelector("b")?.textContent, (card as HTMLDetailsElement).open, card.classList.contains("here")]);

		test("puts the agent that holds this tab first, marked and open, and the others closed", async () => {
			const harness = await mounted(withTabs([alpha, beta], groups), { tabId: 7 });

			expect(openRows(harness.root)).toEqual([["beta", true, true], ["alpha", false, false]]);
			expect(cardOf(harness.root, "beta").querySelector("summary .here-tag")?.textContent).toBe("This tab");
			expect(cardOf(harness.root, "alpha").querySelector(".here-tag")).toBeNull();
			harness.handle.destroy();
		});

		test("opens no row when no agent holds this tab, and puts driving agents first", async () => {
			const harness = await mounted(withTabs([alpha, beta], [groups[1] as Row]), { tabId: 99 });

			expect(openRows(harness.root)).toEqual([["beta", false, false], ["alpha", false, false]]);
			harness.handle.destroy();
		});

		test("keeps the row closed across a read after the person closes it", async () => {
			const harness = await mounted(withTabs([alpha, beta], groups), { tabId: 7 });
			(cardOf(harness.root, "beta") as HTMLDetailsElement).open = false;

			harness.broadcast({});
			await settle();

			expect(openRows(harness.root)[0]).toEqual(["beta", false, true]);
			harness.handle.destroy();
		});

		test("keeps the focus on the chat icon when its row starts to drive, gets the mark and moves", async () => {
			const harness = await mounted(withTabs([alpha, beta], []), { tabId: 7 });
			const chat = iconOf(harness.root, "Open chat with beta");
			chat?.focus();
			harness.world.agentTabs = { groups: [groups[1]] };

			harness.broadcast({});
			await settle();

			expect(openRows(harness.root)[0]).toEqual(["beta", true, true]);
			expect(harness.root.ownerDocument.activeElement).toBe(chat);
			harness.handle.destroy();
		});

		test("moves the mark when the tab goes to another agent", async () => {
			const harness = await mounted(withTabs([alpha, beta], groups), { tabId: 7 });
			harness.world.agentTabs = { groups: [groupOf(ALPHA_ID, "blue", [tabRow(11), tabRow(7)]), groupOf(BETA_ID, "red", [tabRow(8)])] };

			harness.broadcast({});
			await settle();

			expect(openRows(harness.root)).toEqual([["alpha", true, true], ["beta", true, false]]);
			expect(harness.root.querySelectorAll(".here-tag")).toHaveLength(1);
			harness.handle.destroy();
		});
	});

	test("the row name stays on one line in the stylesheet", () => {
		const rule = popupCss.match(/\.drive-head > \.grow\s*\{([^}]*)\}/)?.[1] ?? "";

		expect(rule).toMatch(/white-space:\s*nowrap/);
		expect(rule).toMatch(/text-overflow:\s*ellipsis/);
	});

	test("the run title cell shrinks and ellipsizes in the stylesheet", () => {
		const rules = [...popupCss.matchAll(/([^{}]+)\{([^}]*)\}/g)]
			.filter(([, selector]) => /\.tree[^,]*\.t\b/.test(selector as string))
			.map(([, , body]) => body)
			.join(";");

		expect(rules).toMatch(/min-width:\s*0/);
		expect(rules).toMatch(/text-overflow:\s*ellipsis/);
		expect(rules).toMatch(/overflow:\s*hidden/);
	});

	test("the tree scrolls inside a max height in the stylesheet", () => {
		const rules = [...popupCss.matchAll(/([^{}]+)\{([^}]*)\}/g)]
			.filter(([, selector]) => (selector as string).trim() === ".tree")
			.map(([, , body]) => body)
			.join(";");

		expect(rules).toMatch(/max-height:\s*\d+px/);
		expect(rules).toMatch(/overflow-y:\s*auto/);
	});

	describe("group color", () => {
		const squareOf = (root: HTMLElement, identity: string) =>
			cardOf(root, identity).querySelector('[aria-hidden="true"]');

		test("shows an aria-hidden square before the identity and names the color in the accessible text", async () => {
			const harness = await mounted(
				withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]),
			);
			const card = cardOf(harness.root, "alpha");
			const square = squareOf(harness.root, "alpha");
			const order = [...card.querySelectorAll("*")];

			expect(square?.getAttribute("aria-hidden")).toBe("true");
			expect(square?.textContent).toBe("");
			expect(order.indexOf(square as Element)).toBeLessThan(
				order.indexOf(card.querySelector("b") as Element),
			);
			expect(accessibleText(card)).toContain("alpha, blue group");
			harness.handle.destroy();
		});

		test("renders a different square for every group color", async () => {
			const squares = new Set<string>();
			for (const color of GROUP_COLORS) {
				const harness = await mounted(
					withTabs([alpha], [groupOf(ALPHA_ID, color, [tabRow(11)])]),
				);
				squares.add(squareOf(harness.root, "alpha")?.outerHTML ?? "");
				expect(accessibleText(cardOf(harness.root, "alpha"))).toContain(`${color} group`);
				harness.handle.destroy();
			}

			expect(squares.size).toBe(GROUP_COLORS.length);
		});

		test.each(GROUP_COLORS)(
			"the stylesheet styles .gc-%s for light and for dark",
			(color) => {
				const dark = [
					...popupCss.matchAll(/@media \(prefers-color-scheme: dark\)\s*\{([\s\S]*?)\n\}/g),
				]
					.map(([, body]) => body)
					.join("\n");
				const light = popupCss.replace(/@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?\n\}/g, "");
				const rule = new RegExp(`\\.gc-${color}\\s*\\{[^}]*background:`);

				expect(light).toMatch(rule);
				expect(dark).toMatch(rule);
			},
		);

		test("shows a grey swatch and no screen-reader group text when no group record exists", async () => {
			const harness = await mounted(withTabs([alpha], []));

			const card = cardOf(harness.root, "alpha");

			expect(card.querySelector(".swatch")?.classList.contains("gc-grey")).toBe(true);
			expect(accessibleText(card)).not.toContain("group");
			harness.handle.destroy();
		});

		test("falls back to grey when a group record has an unknown color", async () => {
			const harness = await mounted(
				withTabs([alpha], [groupOf(ALPHA_ID, "chartreuse", [tabRow(11)])]),
			);

			const card = cardOf(harness.root, "alpha");

			expect(card.querySelector(".swatch")?.classList.contains("gc-grey")).toBe(true);
			expect(accessibleText(card)).toContain("grey group");
			harness.handle.destroy();
		});

		test("an unknown color still renders the card without throwing", async () => {
			const harness = await mounted(
				withTabs([alpha], [groupOf(ALPHA_ID, "chartreuse", [tabRow(11)])]),
			);

			expect(cardOf(harness.root, "alpha")).toBeDefined();
			harness.handle.destroy();
		});
	});

	describe("Add this tab", () => {
		const inGroup = (...ids: number[]) =>
			ids.map((id) => tabRow(id, { selected: false }));

		test("sends agentTabAdopt with the active tab id, session id and identity, then re-requests the list", async () => {
			const harness = await mounted(
				withTabs([alpha, beta], [groupOf(ALPHA_ID, "blue", []), groupOf(BETA_ID, "red", [])]),
				{ tabId: 7 },
			);
			const before = harness.sent(MSG.agentTabsRequest).length;

			const item = lineOf(cardOf(harness.root, "beta"), "Add this tab");
			expect(item).toBeDefined();
			expect(item?.getAttribute("aria-disabled")).toBeNull();
			item?.click();
			await settle();

			expect(harness.sent(MSG.agentTabAdopt)).toEqual([
				{ type: MSG.agentTabAdopt, sessionId: BETA_ID, agentIdentity: "beta", tabId: 7, origin: new URL(PAGE_URL).origin },
			]);
			expect(harness.sent(MSG.agentTabsRequest).length).toBeGreaterThan(before);
			harness.handle.destroy();
		});

		test("a refused adopt shows the reply error inside that card", async () => {
			const harness = await mounted(
				{
					...withTabs([alpha, beta], [groupOf(ALPHA_ID, "blue", []), groupOf(BETA_ID, "red", [])]),
					replies: { [MSG.agentTabAdopt]: { ok: false, error: "incognito tabs cannot be shared" } },
				},
				{ tabId: 7 },
			);

			lineOf(cardOf(harness.root, "beta"), "Add this tab")?.click();
			await settle();

			expect(cardOf(harness.root, "beta").querySelector(".note.err")?.textContent).toBe(
				"incognito tabs cannot be shared",
			);
			expect(cardOf(harness.root, "alpha").querySelector(".note.err")).toBeNull();
			harness.handle.destroy();
		});

		test.each([
			["there is no active tab", { noActiveTab: true }],
			["the active tab has no id", { tab: { url: PAGE_URL } }],
		])("is disabled when %s", async (_name, options) => {
			const harness = await mounted(
				withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]),
				options as BootOptions,
			);

			const item = lineOf(cardOf(harness.root, "alpha"), "Add this tab");
			item?.click();
			await settle();

			expect(item?.getAttribute("aria-disabled")).toBe("true");
			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			harness.handle.destroy();
		});

		test.each([
			["an incognito tab", { id: 7, url: PAGE_URL, incognito: true }],
			["a chrome:// page", { id: 7, url: "chrome://extensions/" }],
			["a web store page", { id: 7, url: "https://chromewebstore.google.com/detail/x" }],
			["a Proton Mail tab", { id: 7, url: "https://mail.proton.me/u/0/inbox" }],
			["a tab with no url", { id: 7 }],
		])("is disabled with a reason for %s", async (_name, tab) => {
			const harness = await mounted(
				withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]),
				{ tab },
			);

			const item = lineOf(cardOf(harness.root, "alpha"), "Add this tab");
			item?.click();
			await settle();

			expect(item?.getAttribute("aria-disabled")).toBe("true");
			expect(reasonOf(item).trim().length).toBeGreaterThan("Add this tab".length);
			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			harness.handle.destroy();
		});

		test("is disabled with the owner's name when the tab sits in a busy agent's group", async () => {
			const harness = await mounted(
				withTabs(
					[{ ...alpha, runs: [run({ sessionId: ALPHA_ID })] }, beta],
					[groupOf(ALPHA_ID, "blue", inGroup(7)), groupOf(BETA_ID, "red", [])],
				),
				{ tabId: 7 },
			);

			const item = lineOf(cardOf(harness.root, "beta"), "Add this tab");
			item?.click();
			await settle();

			expect(item?.getAttribute("aria-disabled")).toBe("true");
			expect(reasonOf(item)).toContain("alpha is using this tab");
			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			harness.handle.destroy();
		});

		test("stays enabled when the tab sits in another agent's group and that agent has no runs", async () => {
			const harness = await mounted(
				withTabs(
					[alpha, beta],
					[groupOf(ALPHA_ID, "blue", inGroup(7)), groupOf(BETA_ID, "red", [])],
				),
				{ tabId: 7 },
			);

			const item = lineOf(cardOf(harness.root, "beta"), "Add this tab");

			expect(item).toBeDefined();
			expect(item?.getAttribute("aria-disabled")).toBeNull();
			harness.handle.destroy();
		});

		test("stays disabled with a reason for a session that ended", async () => {
			const harness = await mounted(
				{ ...withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]), agentTabs: { groups: [groupOf(ALPHA_ID, "blue", [])], ended: [ALPHA_ID] } },
				{ tabId: 7 },
			);

			const item = lineOf(cardOf(harness.root, "alpha"), "Add this tab");
			item?.click();
			await settle();

			expect(item?.getAttribute("aria-disabled")).toBe("true");
			expect(reasonOf(item)).toContain("no longer controls");
			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			harness.handle.destroy();
		});

		test("reads Select this tab for a tab already in the agent's group and sends the adopt message", async () => {
			const harness = await mounted(
				withTabs(
					[{ ...alpha, runs: [run({ sessionId: ALPHA_ID })] }],
					[groupOf(ALPHA_ID, "blue", inGroup(7))],
				),
				{ tabId: 7 },
			);

			const item = lineOf(cardOf(harness.root, "alpha"), "Select this tab");

			expect(lineOf(cardOf(harness.root, "alpha"), "Add this tab")).toBeUndefined();
			expect(item).toBeDefined();
			expect(item?.getAttribute("aria-disabled")).toBeNull();
			item?.click();
			await settle();
			expect(harness.sent(MSG.agentTabAdopt)).toEqual([
				{ type: MSG.agentTabAdopt, sessionId: ALPHA_ID, agentIdentity: "alpha", tabId: 7, origin: new URL(PAGE_URL).origin },
			]);
			harness.handle.destroy();
		});

		test.each([
			["became another tab", { id: 8, url: PAGE_URL }],
			["went to another site", { id: 7, url: "https://other.test/page" }],
		])("sends nothing and says why when this tab %s after the last read", async (_name, tab) => {
			const options: BootOptions = { tab: { id: 7, url: PAGE_URL } };
			const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]), options);
			options.tab = tab;

			lineOf(cardOf(harness.root, "alpha"), "Add this tab")?.click();
			await settle();
			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			expect(cardOf(harness.root, "alpha").querySelector(".err")?.textContent).toBe("The tab changed. Try again.");

			lineOf(cardOf(harness.root, "alpha"), "Add this tab")?.click();
			await settle();
			expect(harness.sent(MSG.agentTabAdopt).map((message) => message.tabId)).toEqual([tab.id]);
			expect(cardOf(harness.root, "alpha").querySelector(".err")).toBeNull();
			harness.handle.destroy();
		});

		test.each([
			["became another tab", { id: 8, url: PAGE_URL }],
			["went to another site", { id: 7, url: "https://other.test/page" }],
		])("asks again when this tab %s and the popup already read it", async (_name, tab) => {
			const options: BootOptions = { tab: { id: 7, url: PAGE_URL } };
			const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]), options);
			options.tab = tab;
			harness.broadcast({});
			await settle();

			lineOf(cardOf(harness.root, "alpha"), "Add this tab")?.click();
			await settle();
			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			expect(cardOf(harness.root, "alpha").querySelector(".err")?.textContent).toBe("The tab changed. Try again.");

			lineOf(cardOf(harness.root, "alpha"), "Add this tab")?.click();
			await settle();
			expect(harness.sent(MSG.agentTabAdopt).map((message) => message.tabId)).toEqual([tab.id]);
			harness.handle.destroy();
		});

		test("sends nothing when this tab returns to the first site before the popup reads it again", async () => {
			const options: BootOptions = { tab: { id: 7, url: PAGE_URL } };
			const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]), options);
			options.tab = { id: 7, url: "https://other.test/page" };
			harness.broadcast({});
			await settle();
			options.tab = { id: 7, url: PAGE_URL };

			lineOf(cardOf(harness.root, "alpha"), "Add this tab")?.click();
			await settle();

			expect(harness.sent(MSG.agentTabAdopt)).toHaveLength(0);
			expect(cardOf(harness.root, "alpha").querySelector(".err")?.textContent).toBe("The tab changed. Try again.");
			harness.handle.destroy();
		});

		test("never moves a tab itself: the popup source calls neither tabs.group nor innerHTML", () => {
			const source = readFileSync(
				new URL("../lib/features/popup.ts", import.meta.url),
				"utf8",
			);

			expect(source).not.toMatch(/tabs\.group/);
			expect(source).not.toMatch(/innerHTML/);
		});
	});

	describe("live update", () => {
		test("a tick issues both requests and renders once the pair has answered", async () => {
			jest.useFakeTimers();
			const harness = boot(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));
			await harness.handle.ready;
			await flush();
			const connections = harness.sent(MSG.connectionRequest).length;
			const lists = harness.sent(MSG.agentTabsRequest).length;
			let release: () => void = () => undefined;
			harness.world.holdTabs = new Promise<void>((resolve) => {
				release = resolve;
			});
			harness.world.connection = paired({ ...alpha, runs: [run({ sessionId: ALPHA_ID })] })
				.connection as Row;
			harness.world.agentTabs = { groups: [groupOf(ALPHA_ID, "blue", [tabRow(11), tabRow(12)])] };

			jest.advanceTimersByTime(2000);
			await flush();

			expect(harness.sent(MSG.connectionRequest).length).toBe(connections + 1);
			expect(harness.sent(MSG.agentTabsRequest).length).toBe(lists + 1);
			expect(cardOf(harness.root, "alpha").querySelector(".pill")?.textContent?.trim()).toBe("Driving");
			expect(driveTabs(harness.root)).toBe("1 tab");

			release();
			await flush();

			expect(cardOf(harness.root, "alpha").querySelector(".pill")?.textContent?.trim()).toBe("Working");
			expect(driveTabs(harness.root)).toBe("2 tabs");
			harness.handle.destroy();
		});

		test("the open header menu survives the tick", async () => {
			jest.useFakeTimers();
			const harness = boot(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));
			await harness.handle.ready;
			await flush();
			const trigger = harness.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]');
			trigger?.click();
			await flush();
			const panel = harness.root.querySelector("[role='menu']");
			harness.world.agentTabs = {
				groups: [groupOf(ALPHA_ID, "blue", [tabRow(11), tabRow(12)])],
			};

			jest.advanceTimersByTime(2000);
			await flush();

			expect(trigger?.getAttribute("aria-expanded")).toBe("true");
			expect(harness.root.querySelector("[role='menu']")).toBe(panel);
			expect(driveTabs(harness.root)).toBe("2 tabs");
			harness.handle.destroy();
		});

		test("a rejected agentTabsRequest keeps the previous tab count while the pills still update", async () => {
			jest.useFakeTimers();
			const harness = boot(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));
			await harness.handle.ready;
			await flush();
			harness.world.tabsFail = true;
			harness.world.connection = paired({ ...alpha, runs: [run({ sessionId: ALPHA_ID })] })
				.connection as Row;

			jest.advanceTimersByTime(2000);
			await flush();

			expect(driveTabs(harness.root)).toBe("1 tab");
			expect(cardOf(harness.root, "alpha").querySelector(".pill")?.textContent?.trim()).toBe("Working");
			harness.handle.destroy();
		});

		test("drops a late agentTabsRequest reply after destroy without rendering", async () => {
			jest.useFakeTimers();
			let release: () => void = () => undefined;
			const hold = new Promise<void>((resolve) => {
				release = resolve;
			});
			const harness = boot({
				...withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]),
				holdTabs: hold,
			});
			harness.handle.destroy();

			release();
			await flush();

			expect(harness.root.querySelectorAll(".drive")).toHaveLength(0);
			expect(harness.root.querySelectorAll(".roster .drive")).toHaveLength(0);
		});

		test("an in-flight adopt suppresses the next tick and forces a re-read when it settles", async () => {
			jest.useFakeTimers();
			let release: () => void = () => undefined;
			const harness = boot(
				withTabs([alpha], [groupOf(ALPHA_ID, "blue", [])]),
				{ tabId: 7 },
			);
			await harness.handle.ready;
			await flush();
			harness.world.holdAdopt = new Promise<void>((resolve) => {
				release = resolve;
			});
			lineOf(cardOf(harness.root, "alpha"), "Add this tab")?.click();
			await flush();
			const connections = harness.sent(MSG.connectionRequest).length;
			const lists = harness.sent(MSG.agentTabsRequest).length;

			jest.advanceTimersByTime(4000);
			await flush();

			expect(harness.sent(MSG.connectionRequest)).toHaveLength(connections);
			expect(harness.sent(MSG.agentTabsRequest)).toHaveLength(lists);

			harness.world.agentTabs = {
				groups: [groupOf(ALPHA_ID, "blue", [tabRow(7, { selected: true, title: "adopted" })])],
			};
			release();
			await flush();

			expect(harness.sent(MSG.connectionRequest).length).toBeGreaterThan(connections);
			expect(harness.sent(MSG.agentTabsRequest).length).toBeGreaterThan(lists);
			expect(driveTabs(harness.root)).toBe("1 tab");
			harness.handle.destroy();
		});
	});
});

describe("mountPopup daemon changed", () => {
	const changed = (sessions: Row[] = []): Partial<World> => ({
		connection: { connected: false, sessions, daemonChanged: true, daemonId: "daemon-b" },
	});

	test("shows The daemon changed with a Trust this daemon button instead of the empty state", async () => {
		const { root } = await mounted(changed());

		expect(root.textContent).toContain("The daemon changed");
		expect(byText(root, "button", "Trust this daemon")).toBeDefined();
		expect(root.querySelector(".empty")).toBeNull();
	});

	test("shows the notice over a paired list when the pinned daemon is gone", async () => {
		const { root } = await mounted(changed([session({ connected: false })]));

		expect(root.textContent).toContain("The daemon changed");
		expect(cards(root)).toHaveLength(0);
	});

	test("does not show the notice when the connection reply reports no change", async () => {
		const { root } = await mounted();

		expect(root.textContent).not.toContain("The daemon changed");
		expect(byText(root, "button", "Trust this daemon")).toBeUndefined();
	});

	test("Trust this daemon sends the trust message and reads the state again", async () => {
		const harness = await mounted(changed());
		harness.world.connection = { connected: false, sessions: [] };

		byText<HTMLButtonElement>(harness.root, "button", "Trust this daemon")?.click();
		await settle();

		expect(harness.sent(MSG.trustDaemon)).toEqual([{ type: MSG.trustDaemon, daemonId: "daemon-b" }]);
		expect(harness.root.textContent).not.toContain("The daemon changed");
	});

	test("shows the error when trusting the daemon fails", async () => {
		const harness = await mounted(changed());
		harness.world.replies[MSG.trustDaemon] = { ok: false, error: "Daemon unreachable." };

		byText<HTMLButtonElement>(harness.root, "button", "Trust this daemon")?.click();
		await settle();

		expect(harness.root.textContent).toContain("Daemon unreachable.");
		expect(byText(harness.root, "button", "Trust this daemon")).toBeDefined();
	});
});

describe("mountPopup Stop for agents that drive tabs", () => {
	const alpha = session({ sessionId: ALPHA_ID, agentIdentity: "alpha" });
	const beta = session({ sessionId: BETA_ID, agentIdentity: "beta" });

	const driving = (root: HTMLElement) => root.querySelector<HTMLElement>("section.roster");
	const ALPHA = "alpha";
	const BETA = "beta";
	const stopButton = (root: HTMLElement, label: string) =>
		root.querySelector<HTMLButtonElement>(`[aria-label="Stop ${label}"]`);

	test.each([
		["no group", []],
		["a group with no tabs", [groupOf(ALPHA_ID, "blue", [])]],
	])("shows no Stop when %s exists", async (_name, groups) => {
		const harness = await mounted(withTabs([alpha], groups as Row[]));

		expect(stopButton(harness.root, ALPHA)).toBeNull();
		harness.handle.destroy();
	});

	test("lists each session that drives tabs with its name, tab count and a Stop button", async () => {
		const harness = await mounted(
			withTabs(
				[alpha, beta],
				[
					groupOf(ALPHA_ID, "blue", [tabRow(11)]),
					groupOf(BETA_ID, "red", [tabRow(21), tabRow(22)]),
				],
			),
		);

		const rows = [...(driving(harness.root)?.querySelectorAll(".drive") ?? [])];
		expect(rows.map((row) => row.querySelector("b")?.textContent)).toEqual([ALPHA, BETA]);
		expect(rows.map((row) => row.querySelector(".tabs")?.textContent)).toEqual(["1 tab", "2 tabs"]);
		expect(stopButton(harness.root, ALPHA)?.closest(".drive")).toBe(rows[0] as Element);
		expect(stopButton(harness.root, BETA)?.closest(".drive")).toBe(rows[1] as Element);
		harness.handle.destroy();
	});

	test("shows each driving session as an accordion row: swatch, name, tab count and status, with Stop in the line", async () => {
		const harness = await mounted(
			withTabs([alpha], [groupOf(ALPHA_ID, "orange", [tabRow(11), tabRow(12), tabRow(13)])]),
		);

		const row = driving(harness.root)?.querySelector<HTMLDetailsElement>("details.drive");
		const summary = row?.querySelector("summary");

		expect(row?.open).toBe(false);
		expect(summary?.querySelector(".swatch")?.classList.contains("gc-orange")).toBe(true);
		expect(summary?.querySelector(".swatch")?.getAttribute("aria-hidden")).toBe("true");
		expect(summary?.querySelector("b")?.textContent).toBe(ALPHA);
		expect(summary?.querySelector(".tabs")?.textContent).toBe("3 tabs");
		expect(summary?.querySelector(".pill")?.textContent).toBe("Driving");
		expect([...(summary?.querySelectorAll("button") ?? [])].map((item) => item.getAttribute("aria-label"))).toEqual([
			"Open chat with alpha",
			"Stop alpha",
		]);
		expect(row?.querySelector("li")).toBeNull();
		harness.handle.destroy();
	});

	test("keeps the swatch color and the open state of a row across a refresh", async () => {
		const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));
		const row = driving(harness.root)?.querySelector<HTMLDetailsElement>("details.drive");
		if (row) row.open = true;
		harness.world.agentTabs = { groups: [groupOf(ALPHA_ID, "red", [tabRow(11)])] };

		stopButton(harness.root, ALPHA)?.click();
		await settle();
		await settle();

		const same = driving(harness.root)?.querySelector<HTMLDetailsElement>("details.drive");
		expect(same).toBe(row as HTMLDetailsElement);
		expect(same?.open).toBe(true);
		expect(same?.querySelector(".swatch")?.classList.contains("gc-red")).toBe(true);
		harness.handle.destroy();
	});

	test("names a driving session that is no longer paired by its short id, also in the empty state", async () => {
		const harness = await mounted(withTabs([], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));

		expect(harness.root.querySelector(".sub")?.textContent).toBe("no agents");
		expect(driving(harness.root)?.querySelector(".d-body")?.textContent).toBe(ALPHA_ID.slice(0, 8));
		expect(driving(harness.root)?.querySelector("b")?.textContent).toBe(ALPHA_ID.slice(0, 8));
		expect([...(driving(harness.root)?.querySelectorAll("button") ?? [])]).toEqual([
			stopButton(harness.root, ALPHA_ID.slice(0, 8)) as HTMLButtonElement,
		]);
		harness.handle.destroy();
	});

	test("lets the person unpair an agent that drives tabs from its open row", async () => {
		const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));

		expect(iconOf(harness.root, "Unpair alpha")).toBeNull();
		lineOf(cardOf(harness.root, "alpha"), "Unpair")?.click();
		await settle();

		expect(harness.sent(MSG.sessionDisconnect)).toEqual([{ type: MSG.sessionDisconnect, sessionId: ALPHA_ID }]);
		harness.handle.destroy();
	});

	test("keeps the Stop list while the popup shows that the daemon changed", async () => {
		const harness = await mounted({
			connection: { connected: false, sessions: [], daemonChanged: true },
			agentTabs: { groups: [groupOf(ALPHA_ID, "blue", [tabRow(11)])] },
		});

		expect(harness.root.querySelector(".sub")?.textContent).toBe("daemon changed");
		expect(stopButton(harness.root, ALPHA_ID.slice(0, 8))).not.toBeNull();
		harness.handle.destroy();
	});

	test("Stop sends the stop message for that session and then shows Stopped after the tabs go", async () => {
		const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));
		harness.world.agentTabs = { groups: [] };

		stopButton(harness.root, ALPHA)?.click();
		await settle();
		await settle();

		expect(harness.sent(MSG.pwExtStop)).toEqual([{ type: MSG.pwExtStop, sessionId: ALPHA_ID }]);
		const row = driving(harness.root)?.querySelector(".drive");
		expect(row?.querySelector("b")?.textContent).toBe(ALPHA);
		expect(row?.querySelector("summary [role='status']")?.textContent).toBe("Stopped");
		expect(stopButton(harness.root, ALPHA)?.disabled).toBe(true);
		expect(iconOf(harness.root, "Unpair alpha")).toBeNull();
		expect(lineOf(cardOf(harness.root, "alpha"), "Unpair")).toBeDefined();
		harness.handle.destroy();
	});

	test("lists a session that holds access in dg's browser with no tab group, and its Stop sends the stop message", async () => {
		const dg = { sessionId: ALPHA_ID, agent: "alpha" };
		const harness = await mounted({ connection: { connected: true, sessions: [session({ sessionId: ALPHA_ID, agentIdentity: "alpha" })] }, replies: { [DG_BROWSER_MSG.use]: { ok: true, sessions: [dg] } } });
		const row = driving(harness.root)?.querySelector(".drive");
		expect(row?.querySelector("b")?.textContent).toBe(ALPHA);
		expect(row?.querySelector(".tabs")?.textContent).toBe("dg's browser");
		stopButton(harness.root, ALPHA)?.click();
		await settle();
		expect(harness.sent(MSG.pwExtStop)).toEqual([{ type: MSG.pwExtStop, sessionId: ALPHA_ID }]);
		harness.handle.destroy();
	});

	test("shows Revoke all when access in dg's browser is the only grant, and shows its error there", async () => {
		const harness = await mounted({ replies: { [DG_BROWSER_MSG.use]: { ok: true, sessions: [{ sessionId: ALPHA_ID, agent: "ghost" }] }, [MSG.webmcpRevokeAll]: { ok: false, error: "The store failed." } } });
		const revoke = [...(driving(harness.root)?.querySelectorAll("button") ?? [])].find((entry) => entry.textContent === "Revoke all");
		revoke?.click();
		await settle();
		await settle();
		expect(harness.sent(MSG.webmcpRevokeAll)).toEqual([{ type: MSG.webmcpRevokeAll }]);
		expect(driving(harness.root)?.textContent).toContain("The store failed.");
		harness.handle.destroy();
	});

	test("shows no Revoke all next to the agents when none holds access in dg's browser", async () => {
		const harness = await mounted(withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]));
		expect(driving(harness.root)?.textContent).not.toContain("Revoke all");
		harness.handle.destroy();
	});

	test("names a dg browser session that is not paired any more by its agent name and short id", async () => {
		const harness = await mounted({ replies: { [DG_BROWSER_MSG.use]: { ok: true, sessions: [{ sessionId: ALPHA_ID, agent: "ghost" }] } } });
		expect(stopButton(harness.root, `ghost (${ALPHA_ID.slice(0, 8)})`)).not.toBeNull();
		harness.handle.destroy();
	});

	test("reads a damaged reply as no session", async () => {
		const harness = await mounted({ replies: { [DG_BROWSER_MSG.use]: { ok: true, sessions: [null, { sessionId: 5 }, "x"] } } });
		expect(driving(harness.root)).toBeNull();
		harness.handle.destroy();
	});

	test("a failed Stop shows the error in that row and keeps the Stop button", async () => {
		const harness = await mounted({
			...withTabs([alpha], [groupOf(ALPHA_ID, "blue", [tabRow(11)])]),
			replies: { [MSG.pwExtStop]: { ok: false, error: "This session drives no agent tab." } },
		});

		stopButton(harness.root, ALPHA)?.click();
		await settle();
		await settle();

		const row = driving(harness.root)?.querySelector(".drive");
		expect(row?.querySelector(".err")?.textContent).toBe("This session drives no agent tab.");
		expect(stopButton(harness.root, ALPHA)?.disabled).toBe(false);
		harness.handle.destroy();
	});
});

describe("popup grants view", () => {
	const alpha = session({ sessionId: ALPHA_ID, agentIdentity: "alpha" });
	const EXPIRES = Date.UTC(2026, 11, 13);
	const sessionGrant = { kind: "session", sessionId: ALPHA_ID, site: "https://live.com", tool: "dg_outlook_move" };
	const rememberedGrant = { kind: "remembered", site: "https://live.com", tool: "dg_outlook_flag", expiresAt: EXPIRES };
	const section = (root: HTMLElement) => root.querySelector<HTMLElement>("section.webmcp");
	const revokeOf = (root: HTMLElement, tool: string) =>
		section(root)?.querySelector<HTMLButtonElement>(`[aria-label^="Revoke ${tool} "]`) ?? null;
	const openGrants = async (root: HTMLElement) => {
		root.querySelector<HTMLButtonElement>('[aria-label="Menu"]')?.click();
		await settle();
		[...root.querySelectorAll<HTMLButtonElement>("[role='menuitem']")]
			.find((item) => item.textContent?.startsWith("Grants"))
			?.click();
		await settle();
	};
	const withGrants = (grants: unknown[], extra: Partial<World> = {}): Partial<World> => ({
		...paired(alpha),
		...extra,
		replies: { [MSG.webmcpGrantsRequest]: { grants }, ...extra.replies },
	});

	test("the main view has no grants section; the menu lists Grants with the count", async () => {
		const harness = await mounted(withGrants([sessionGrant, rememberedGrant]));
		expect(section(harness.root)).toBeNull();
		expect(harness.root.classList.contains("grants-open")).toBe(false);
		harness.root.querySelector<HTMLButtonElement>('[aria-label="Menu"]')?.click();
		await settle();
		const labels = [...harness.root.querySelectorAll("[role='menuitem']")].map((item) => item.textContent);
		expect(labels[0]).toBe("Grants (2)");
		harness.handle.destroy();
	});

	test("opens from the menu, lists grants, and Back returns to the main view", async () => {
		const harness = await mounted(withGrants([sessionGrant, rememberedGrant]));
		await openGrants(harness.root);
		expect(harness.root.classList.contains("grants-open")).toBe(true);
		expect(harness.root.ownerDocument.activeElement?.textContent).toBe("‹ Back");
		expect(section(harness.root)?.querySelector(".cnt")?.textContent).toBe("Grants (2)");
		const rows = [...(section(harness.root)?.querySelectorAll(".drive") ?? [])].map((row) => row.textContent);
		expect(rows).toEqual([
			`dg_outlook_movelive.com · this sessionalpha (${ALPHA_ID.slice(0, 8)})Revoke`,
			"dg_outlook_flaglive.com · 30 daysRemembered until 2026-12-13Revoke",
		]);

		byText<HTMLButtonElement>(harness.root, "button", "‹ Back")?.click();
		expect(harness.root.classList.contains("grants-open")).toBe(false);
		expect(section(harness.root)).toBeNull();
		expect(harness.root.ownerDocument.activeElement?.getAttribute("aria-label")).toBe("Menu");
		harness.handle.destroy();
	});

	test("keeps Revoke all with no tool grant, since plain site allows can remain", async () => {
		const harness = await mounted(withGrants([]));
		await openGrants(harness.root);
		const view = section(harness.root) as HTMLElement;
		const visible = (text: string) =>
			[...view.querySelectorAll<HTMLElement>("p")].find((node) => node.textContent === text)?.hidden === false;
		expect(visible("No tool grants.")).toBe(true);
		expect(view.textContent).not.toContain("Agents ask before a tool runs.");
		const foot = byText<HTMLButtonElement>(view, "button", "Revoke all")?.closest<HTMLElement>(".row");
		expect(foot?.hidden).toBe(false);
		harness.handle.destroy();
	});

	test("says grants are loading, not failed, while the first read is in flight", async () => {
		let release: (value: unknown) => void = () => undefined;
		const held = new Promise((resolve) => {
			release = resolve;
		});
		const harness = boot({ ...paired(alpha), replies: { [MSG.webmcpGrantsRequest]: held } });
		await settle();
		await openGrants(harness.root);
		expect(section(harness.root)?.textContent).toContain("Loading grants.");
		expect(section(harness.root)?.textContent).not.toContain("Could not read grants.");
		release({ grants: [] });
		await harness.handle.ready;
		await settle();
		expect(section(harness.root)?.textContent).toContain("No tool grants.");
		harness.handle.destroy();
	});

	test("says grants could not be read when the request fails", async () => {
		const harness = await mounted({ ...paired(alpha), replies: { [MSG.webmcpGrantsRequest]: undefined } });
		await openGrants(harness.root);
		expect(section(harness.root)?.textContent).toContain("Could not read grants. Try again.");
		expect(section(harness.root)?.textContent).not.toContain("No tool grants.");
		const foot = byText<HTMLButtonElement>(section(harness.root) as HTMLElement, "button", "Revoke all")?.closest<HTMLElement>(".row");
		expect(foot?.hidden).toBe(true);
		harness.handle.destroy();
	});

	test("works with no agents paired", async () => {
		const harness = await mounted({
			...withGrants([sessionGrant]),
			...paired(),
		});
		await openGrants(harness.root);
		expect(section(harness.root)?.querySelectorAll(".drive").length).toBe(1);
		harness.handle.destroy();
	});

	test("Revoke sends that grant and Revoke all sends the revoke-all message", async () => {
		const harness = await mounted(withGrants([sessionGrant, rememberedGrant]));
		await openGrants(harness.root);
		revokeOf(harness.root, "dg_outlook_move")?.click();
		await settle();
		expect(harness.sent(MSG.webmcpRevoke)).toEqual([{ type: MSG.webmcpRevoke, grant: sessionGrant }]);
		byText<HTMLButtonElement>(harness.root, "button", "Revoke all")?.click();
		await settle();
		expect(harness.sent(MSG.webmcpRevokeAll)).toEqual([{ type: MSG.webmcpRevokeAll }]);
		expect(harness.sent(MSG.pwExtStop)).toEqual([]);
		harness.handle.destroy();
	});

	test("shows a failed revoke in the grants view", async () => {
		const harness = await mounted(
			withGrants([sessionGrant], { replies: { [MSG.webmcpRevoke]: { ok: false, error: "Unknown Web MCP grant." } } }),
		);
		await openGrants(harness.root);
		revokeOf(harness.root, "dg_outlook_move")?.click();
		await settle();
		await settle();
		expect(section(harness.root)?.querySelector(".err")?.textContent).toBe("Unknown Web MCP grant.");
		expect(revokeOf(harness.root, "dg_outlook_move")?.disabled).toBe(false);
		harness.handle.destroy();
	});
});

describe("popup kept tab groups", () => {
	const alpha = session({ sessionId: ALPHA_ID, agentIdentity: "alpha" });
	const DAY_MS = 24 * 60 * 60 * 1000;
	const KEPT_KEY = "0123456789abcdef";
	const kept = (root: HTMLElement) => root.querySelector<HTMLElement>("section.kept");
	const closeButton = (root: HTMLElement, title: string) =>
		root.querySelector<HTMLButtonElement>(`[aria-label="Close group ${title}"]`);
	const withKept = (parked: Row[]): Partial<World> => ({
		...paired(alpha),
		agentTabs: { groups: [], parked },
	});
	const keptGroup = { groupKey: KEPT_KEY, title: "claude · repo", tabs: 2, parkedAt: NOW - 3 * DAY_MS };

	test("shows no kept list when no group is kept", async () => {
		const harness = await mounted(withKept([]));

		expect(kept(harness.root)).toBeNull();
		harness.handle.destroy();
	});

	test("lists each kept group with its title, tab count, age and a Close group button", async () => {
		const harness = await mounted(withKept([keptGroup]));

		const row = kept(harness.root)?.querySelector("details.drive");
		expect(row?.querySelector("summary b")?.textContent).toBe("claude · repo");
		expect(row?.querySelector("summary .tabs")?.textContent).toBe("2 tabs · 3 days ago");
		expect(row?.querySelector(".d-body")?.contains(closeButton(harness.root, "claude · repo"))).toBe(true);
		harness.handle.destroy();
	});

	test("Close group sends the close message for that key and reads the list again", async () => {
		const harness = await mounted(withKept([keptGroup]));
		const before = harness.sent(MSG.agentTabsRequest).length;
		harness.world.agentTabs = { groups: [], parked: [] };

		closeButton(harness.root, "claude · repo")?.click();
		await settle();
		await settle();

		expect(harness.sent(MSG.agentGroupClose)).toEqual([{ type: MSG.agentGroupClose, groupKey: KEPT_KEY }]);
		expect(harness.sent(MSG.agentTabsRequest).length).toBeGreaterThan(before);
		expect(kept(harness.root)).toBeNull();
		harness.handle.destroy();
	});

	test("a failed Close group shows the error and keeps the button", async () => {
		const harness = await mounted({
			...withKept([keptGroup]),
			replies: { [MSG.agentGroupClose]: { ok: false, error: "This tab group is no longer kept." } },
		});

		closeButton(harness.root, "claude · repo")?.click();
		await settle();
		await settle();

		expect(kept(harness.root)?.querySelector(".err")?.textContent).toBe("This tab group is no longer kept.");
		expect(closeButton(harness.root, "claude · repo")?.disabled).toBe(false);
		harness.handle.destroy();
	});
});

describe("PHI allowance in the popup", () => {
	const view = (level?: "capture" | "all", phi = true) => ({
		ok: true,
		view: { origin: "https://chart.phi.test", phi, level },
	});
	const GET = "dg-phi-allowance:get";
	const SET = "dg-phi-allowance:set";

	test("shows nothing on a page that is not PHI", async () => {
		const { root } = await mounted({ replies: { [GET]: view(undefined, false) } });

		expect(root.querySelector(".phi")).toBeNull();
	});

	test("shows nothing when the background does not answer", async () => {
		const { root } = await mounted({ replies: { [GET]: undefined } });

		expect(root.querySelector(".phi")).toBeNull();
	});

	test("offers off, recording and prototypes only, and everything on a PHI site, with the end line", async () => {
		const { root } = await mounted({ replies: { [GET]: view() } });
		const box = root.querySelector(".phi") as HTMLElement;

		expect(box.textContent).toContain("PHI site");
		expect(box.textContent).toContain("Recording and prototypes only");
		expect(box.textContent).toContain("Everything");
		expect(box.textContent).toContain("Ends when you turn it off, when an agent session ends, after Stop or Revoke, and when the browser restarts or the extension reloads.");
		expect((box.querySelector("input:checked") as HTMLInputElement | null)?.nextElementSibling?.textContent).toBe("Off");
	});

	test("marks no choice while the saved one cannot be read, and lets the person clear it with Off", async () => {
		const unknown = { ok: true, view: { ...view().view, unknown: true } };
		const harness = await mounted({ replies: { [GET]: unknown, [SET]: view() } }, { tabId: 9 });
		const box = harness.root.querySelector(".phi") as HTMLElement;

		expect(box.querySelector("input:checked")).toBeNull();
		expect(box.querySelector("[role=status]")?.textContent).toContain("could not be read");
		expect([...box.querySelectorAll("label")].map((label) => label.textContent)).toEqual(["Off"]);
		(byText<HTMLElement>(harness.root, "label", "Off")?.querySelector("input") as HTMLInputElement).dispatchEvent(new (harness.root.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("change"));
		await settle();

		expect(harness.sent(SET)).toMatchObject([{ choice: "off", origin: "https://chart.phi.test" }]);
	});

	test("offers only Off and names the missing list while the daemon has not sent it", async () => {
		const { root } = await mounted({ replies: { [GET]: { ok: true, view: { ...view().view, unknown: "no-list" } } } }, { tabId: 9 });
		const box = root.querySelector(".phi") as HTMLElement;

		expect([...box.querySelectorAll("label")].map((label) => label.textContent)).toEqual(["Off"]);
		expect(box.textContent).toContain("has not sent its PHI site list");
		expect(box.textContent).toContain("dg session");
	});

	test("says PHI is okay here and marks the choice while an allowance is on", async () => {
		const { root } = await mounted({ replies: { [GET]: view("capture") } });
		const box = root.querySelector(".phi") as HTMLElement;

		expect(box.textContent).toContain("PHI is okay here");
		expect((box.querySelector("input:checked") as HTMLInputElement).nextElementSibling?.textContent).toBe("Recording and prototypes only");
	});

	test("sends the choice with the active tab when the person picks one", async () => {
		const harness = await mounted({ replies: { [GET]: view(), [SET]: view("all") } }, { tabId: 9 });
		const everything = byText<HTMLElement>(harness.root, "label", "Everything") as HTMLElement;

		(everything.querySelector("input") as HTMLInputElement).dispatchEvent(new (harness.root.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("change"));
		await settle();

		expect(harness.sent(SET)).toEqual([{ type: SET, tabId: 9, choice: "all", origin: "https://chart.phi.test" }]);
		expect(harness.root.querySelector(".phi")?.textContent).toContain("PHI is okay here");
	});

	test("shows no choices for the new site and says why when the background refuses the choice", async () => {
		const moved = {
			ok: false,
			reason: "The tab now shows https://ehr.phi.test, not https://chart.phi.test. Nothing was allowed.",
			view: { origin: "https://ehr.phi.test", phi: true, level: undefined },
		};
		const harness = await mounted({ replies: { [GET]: view(), [SET]: moved } }, { tabId: 9 });
		const everything = byText<HTMLElement>(harness.root, "label", "Everything") as HTMLElement;

		(everything.querySelector("input") as HTMLInputElement).dispatchEvent(new (harness.root.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("change"));
		await settle();

		const box = harness.root.querySelector(".phi") as HTMLElement;
		expect(box.querySelector("input")).toBeNull();
		expect(box.textContent).toContain("Nothing was allowed.");
		expect(box.querySelector("[role=status]")?.textContent).toContain("The tab changed. Open the popup again.");
	});

	test.each([
		["cannot save it", { ok: false }],
		["gives no clear answer", {}],
	])("says that the choice was not saved when the background %s, and keeps saying so", async (_, reply) => {
		jest.useFakeTimers();
		const harness = boot({ replies: { [GET]: view("all"), [SET]: reply } }, { tabId: 9 });
		await harness.handle.ready;
		await flush();
		const off = byText<HTMLElement>(harness.root, "label", "Off") as HTMLElement;

		(off.querySelector("input") as HTMLInputElement).dispatchEvent(new (harness.root.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("change"));
		await flush();
		for (let polls = 0; polls < 2; polls++) {
			const box = harness.root.querySelector(".phi") as HTMLElement;
			expect(box.querySelector("[role=status]")?.textContent).toContain("The choice was not saved");
			expect((box.querySelector("input:checked") as HTMLInputElement).nextElementSibling?.textContent).toBe("Everything");
			jest.advanceTimersByTime(2000);
			await flush();
		}
		harness.handle.destroy();
	});

	test.each(["before", "after"])("keeps the new choice when a read that began %s it answers late with the old one", async (order) => {
		jest.useFakeTimers();
		const harness = boot({ replies: { [GET]: view(), [SET]: view("all") } }, { tabId: 9 });
		await harness.handle.ready;
		await flush();
		const late = Promise.withResolvers<unknown>();
		const choice = Promise.withResolvers<unknown>();
		harness.world.replies[GET] = late.promise;
		harness.world.replies[SET] = choice.promise;
		const read = async () => {
			jest.advanceTimersByTime(2000);
			await flush();
		};
		const everything = byText<HTMLElement>(harness.root, "label", "Everything")?.querySelector("input") as HTMLInputElement;

		if (order === "before") await read();
		everything.dispatchEvent(new (harness.root.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("change"));
		await flush();
		if (order === "after") await read();
		choice.resolve(view("all"));
		await flush();
		late.resolve(view());
		await flush();

		expect((harness.root.querySelector(".phi input:checked") as HTMLInputElement).nextElementSibling?.textContent).toBe("Everything");
		harness.handle.destroy();
	});

	test("shows the last of two quick choices", async () => {
		const harness = await mounted({ replies: { [GET]: view() } }, { tabId: 9 });
		const pick = (label: string) => {
			const input = byText<HTMLElement>(harness.root, "label", label)?.querySelector("input") as HTMLInputElement;
			input.dispatchEvent(new (harness.root.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("change"));
		};
		const first = Promise.withResolvers<unknown>();
		harness.world.replies[SET] = first.promise;
		pick("Everything");
		await settle();
		harness.world.replies[SET] = view("capture");
		pick("Recording and prototypes only");
		await settle();
		first.resolve({ ok: false });
		await settle();

		const box = harness.root.querySelector(".phi") as HTMLElement;
		expect((box.querySelector("input:checked") as HTMLInputElement).nextElementSibling?.textContent).toBe("Recording and prototypes only");
		expect(box.textContent).not.toContain("not saved");
	});

	test("takes the choices away when the tab moves to another site while the popup is open", async () => {
		jest.useFakeTimers();
		const harness = boot({ replies: { [GET]: view() } }, { tabId: 9 });
		await harness.handle.ready;
		await flush();
		expect(harness.root.querySelectorAll(".phi input")).toHaveLength(3);

		harness.world.replies[GET] = { ok: true, view: { origin: "https://ehr.phi.test", phi: true, level: undefined } };
		jest.advanceTimersByTime(2000);
		await flush();

		const box = harness.root.querySelector(".phi") as HTMLElement;
		expect(box.querySelectorAll("input")).toHaveLength(0);
		expect(box.textContent).toContain("The tab changed. Open the popup again.");
		expect(box.textContent).not.toContain("https://ehr.phi.test");
		harness.handle.destroy();
	});

	test("keeps the choices away when the tab shows a page with no site and then the first site again", async () => {
		jest.useFakeTimers();
		const harness = boot({ replies: { [GET]: view() } }, { tabId: 9 });
		await harness.handle.ready;
		await flush();
		for (const reply of [{ ok: true, view: { phi: false } }, view()]) {
			harness.world.replies[GET] = reply;
			jest.advanceTimersByTime(2000);
			await flush();
		}

		const box = harness.root.querySelector(".phi") as HTMLElement;
		expect(box.querySelectorAll("input")).toHaveLength(0);
		expect(box.textContent).toContain("The tab changed. Open the popup again.");
		harness.handle.destroy();
	});

	test("keeps the choices away when the tab moves back to the first site", async () => {
		jest.useFakeTimers();
		const harness = boot({ replies: { [GET]: view() } }, { tabId: 9 });
		await harness.handle.ready;
		await flush();
		harness.world.replies[GET] = { ok: true, view: { origin: "https://ehr.phi.test", phi: true, level: undefined } };
		jest.advanceTimersByTime(2000);
		await flush();

		harness.world.replies[GET] = view();
		jest.advanceTimersByTime(2000);
		await flush();

		expect(harness.root.querySelectorAll(".phi input")).toHaveLength(0);
		harness.handle.destroy();
	});

	test("keeps the choices while the tab stays on the same site", async () => {
		jest.useFakeTimers();
		const harness = boot({ replies: { [GET]: view() } }, { tabId: 9 });
		await harness.handle.ready;
		await flush();

		harness.world.replies[GET] = view("capture");
		jest.advanceTimersByTime(2000);
		await flush();

		expect(harness.root.querySelectorAll(".phi input")).toHaveLength(3);
		expect(harness.root.querySelector(".phi")?.textContent).toContain("PHI is okay here");
		harness.handle.destroy();
	});
});
