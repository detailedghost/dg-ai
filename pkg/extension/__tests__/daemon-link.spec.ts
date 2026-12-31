import { STOP_TTL_MS } from "@/lib/background/session-control";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
	CHAT_DEFAULT_PORT,
	CHAT_PORT_FALLBACK_COUNT,
	CHAT_PROTOCOL_VERSION,
	OVERWATCH_SESSION_ID,
	PW_EXT_READ_VERBS,
	PW_EXT_DG_VERBS,
	PW_EXT_WEBMCP_VERBS,
	PW_EXT_WRITE_VERBS,
	type SessionBootstrap,
	validateChatFrame,
} from "@dg/common";
import { DG_BROWSER_MSG } from "@/lib/dg-browser-messages";
import { handleOverwatchFrameSafely } from "@/lib/background/local-pages";
import { createRememberedWebMcpGrants, type RememberedWebMcpGrants } from "@/lib/background/webmcp-approval";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";
import { createGrantStore, type GrantStore } from "@/lib/background/grant-store";
import { createIdbGrantNonces } from "@/lib/background/webmcp-grant-nonces";
import { IDBFactory } from "fake-indexeddb";
import { PW_EXT_STOP_MESSAGE } from "@/lib/features/pw-ext-ghost";
import { buildSessionListFrame as buildSessionListFrameShared } from "./utils/frame-fixtures";
import {
	captureGlobal,
	type FakeSocket,
	flushMicrotasks,
	makeBootstrapFactory,
	makeFakeSocket,
	frameEvent as message,
	type LocalArea,
	makeLocalArea,
	makeStorage,
	installDaemonHealthStub,
	settle,
	TEST_DAEMON_ID,
	TEST_PAGE_CODE,
} from "./utils/relay-harness";

mock.module("wxt/browser", () => ({ browser: {} }));

const KEEPALIVE_INTERVAL_MS = 60_000;

const realWebSocket = globalThis.WebSocket;

beforeEach(() => {
	installDaemonHealthStub();
	globalThis.WebSocket = class {
		send(): void {}
		close(): void {}
		addEventListener(): void {}
	} as unknown as typeof WebSocket;
});

afterEach(() => {
	globalThis.WebSocket = realWebSocket;
	mock.restore();
});

const { registerDaemonLink: registerLink, registerRecording } = await import("@/lib/background");
const { MSG } = await import("@dg/pages/chat-messages");

let lastLink: ReturnType<typeof registerLink> | undefined;
const registerDaemonLink: typeof registerLink = (options) => {
	lastLink = registerLink(options);
	return lastLink;
};
const { browser: mockedBrowser } = await import("wxt/browser");

const makeBootstrap = makeBootstrapFactory({
	port: CHAT_DEFAULT_PORT,
	sessionId: "sess-abc123",
	token: "tok-xyz789",
	agentIdentity: "claude-orchestrator",
});

function buildSessionListFrame(
	sessionId: string,
	overrides: Record<string, unknown> = {},
) {
	return buildSessionListFrameShared([], { sessionId, ...overrides });
}

type Listener = (
	msg: unknown,
	sender: unknown,
	sendResponse: (r: unknown) => void,
) => boolean | undefined;

const pairingKey = (sessionId: string) => `pairing:${sessionId}`;

function makeBrowserApi(local: LocalArea = makeLocalArea()) {
	let onMessageListener: Listener | undefined;
	const tabsCreate = mock((_props: { url: string }) => Promise.resolve());
	const tabsQuery = mock((_queryInfo: object) =>
		Promise.resolve([] as { id?: number; windowId?: number; url?: string }[]),
	);
	const tabsUpdate = mock(
		(_tabId: number, _props: { url?: string; active: boolean }) =>
			Promise.resolve(),
	);
	const tabsReload = mock((_tabId: number) => Promise.resolve());
	const windowsUpdate = mock((_windowId: number, _props: { focused: boolean }) =>
		Promise.resolve(),
	);
	const sendMessage = mock((_message: unknown) => Promise.resolve(undefined));
	const onStartupAdd = mock((_cb: () => void) => undefined);
	const onInstalledAdd = mock((_cb: () => void) => undefined);
	const api = {
		runtime: {
			onMessage: {
				addListener: mock((cb: Listener) => {
					onMessageListener = cb;
				}),
			},
			id: "test-ext",
			getURL: mock((path: string) => `chrome-extension://test-ext/${path}`),
			getManifest: () => ({ version: "1.9.3" }),
			sendMessage,
			onStartup: { addListener: onStartupAdd },
			onInstalled: { addListener: onInstalledAdd },
		},
		tabGroups: { onUpdated: { addListener: () => undefined, removeListener: () => undefined } },
		tabs: {
			onUpdated: { addListener: () => undefined, removeListener: () => undefined }, onRemoved: { addListener: () => undefined, removeListener: () => undefined },
			create: tabsCreate,
			query: tabsQuery,
			update: tabsUpdate,
			reload: tabsReload,
		},
		windows: { update: windowsUpdate },
		storage: makeStorage(local),
	};
	return {
		api,
		local,
		onStartupAdd,
		onInstalledAdd,
		tabsCreate,
		tabsQuery,
		tabsUpdate,
		tabsReload,
		windowsUpdate,
		sendMessage,
		getOnMessage: () => onMessageListener,
	};
}

function memorySession() {
	const held = new Map<string, unknown>();
	return {
		get: async (keys?: string | string[] | null) =>
			Object.fromEntries(keys == null ? held : (Array.isArray(keys) ? keys : [keys]).flatMap((key) => (held.has(key) ? [[key, held.get(key)]] : []))),
		set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => held.set(key, value)),
		remove: async (keys: string | string[]) => void (Array.isArray(keys) ? keys : [keys]).forEach((key) => held.delete(key)),
	};
}

function knownPhiList(sessionId: string, sites: string[] = []) {
	return { type: "phi-sites", sessionId, protocolVersion: CHAT_PROTOCOL_VERSION, sites, readable: true };
}

function extensionPageSender(api: ReturnType<typeof makeBrowserApi>["api"]) {
	return { url: api.runtime.getURL("options.html") };
}

test("registerDaemonLink is exported as a function from the background barrel", () => {
	expect(typeof registerDaemonLink).toBe("function");
});

test("the background entrypoint imports registerDaemonLink from the barrel and invokes it", () => {
	const source = readFileSync(
		fileURLToPath(new URL("../entrypoints/background.ts", import.meta.url)),
		"utf8",
	);
	expect(source).toMatch(
		/import\s*\{[^}]*\bregisterDaemonLink\b[^}]*\}\s*from\s*["']@\/lib\/background["']/,
	);
	expect(source).toMatch(/registerDaemonLink\s*\(/);
});

test("adopting a bootstrap connects without opening a tab", async () => {
	const { api, tabsCreate } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	const link = registerDaemonLink({ browserApi: api, openSocket });

	await link.adopt(makeBootstrap());

	expect(openSocket).toHaveBeenCalledTimes(1);
	expect(tabsCreate).not.toHaveBeenCalled();
});

test("ignores a marker-captured message from any extension context", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const openSocket = mock((_url: string) => makeFakeSocket());
	registerDaemonLink({ browserApi: api, openSocket });
	const sendResponse = mock(() => undefined);

	const keepChannel = getOnMessage()?.(
		{ type: "dg-chat:marker-captured", bootstrap: makeBootstrap() },
		extensionPageSender(api),
		sendResponse,
	);
	await settle();

	expect(keepChannel).toBeUndefined();
	expect(pairingKeys(local)).toEqual([]);
	expect(pairingWrites(local)).toEqual([]);
});

test("a pairing write that fails when the session confirms does not stop that session's keepalive", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	local.set.mockImplementation(() => Promise.reject(new Error("storage failed")));
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();

	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();

	const types = socket.send.mock.calls.map(
		([raw]) => (JSON.parse(raw as string) as { type: string }).type,
	);
	expect(types).toContain("keepalive");
});

const daemonHandleWithAgentIdentity = {
	pid: 4242,
	port: 4317,
	instanceId: "instance-1",
	versions: { package: "1.0.0", protocol: 1 },
	agentIdentity: "claude-orchestrator",
};

test.each([
	["a malformed bootstrap", { port: 4317 }],
	["a DaemonHandle carrying a spurious agentIdentity (no token)", daemonHandleWithAgentIdentity],
	["a well-formed bootstrap whose port falls outside the ratified range", makeBootstrap({ port: 9999 })],
])("adopt rejects %s without storing anything", async (_name, bootstrap) => {
	const { api, local, tabsCreate } = makeBrowserApi();
	const link = registerDaemonLink({ browserApi: api });

	await expect(link.adopt(bootstrap as never)).rejects.toThrow();
	await settle();

	expect(pairingWrites(local)).toEqual([]);
	expect(tabsCreate).not.toHaveBeenCalled();
});

test("registerDaemonLink falls back to the wxt browser global when no browserApi is passed", () => {
	const globalBrowser = mockedBrowser as Record<string, unknown>;
	const addListener = mock(() => undefined);
	globalBrowser.runtime = {
		onMessage: { addListener },
		getURL: mock((path: string) => path),
	};
	const hadTabs = Object.hasOwn(globalBrowser, "tabs");
	const tabs = globalBrowser.tabs;
	const hadGroups = Object.hasOwn(globalBrowser, "tabGroups");
	const groups = globalBrowser.tabGroups;
	globalBrowser.tabGroups = { onUpdated: { addListener: mock(() => undefined) } };
	globalBrowser.tabs = { onUpdated: { addListener: mock(() => undefined) }, onRemoved: { addListener: mock(() => undefined) } };
	try {
		expect(() => registerDaemonLink()).not.toThrow();
		expect(addListener).toHaveBeenCalledTimes(1);
	} finally {
		delete globalBrowser.runtime;
		if (hadTabs) globalBrowser.tabs = tabs;
		else delete globalBrowser.tabs;
		if (hadGroups) globalBrowser.tabGroups = groups;
		else delete globalBrowser.tabGroups;
	}
});

test("regression: lib/background/recording.ts no longer registers its own action.onClicked listener", () => {
	const source = readFileSync(
		fileURLToPath(new URL("../lib/background/recording.ts", import.meta.url)),
		"utf8",
	);
	expect(source).not.toMatch(/action\.onClicked/);
});

function daemonIdentity(daemonId = TEST_DAEMON_ID): Response {
	return {
		ok: true,
		json: async () => ({ daemon: "dg-daemon", instanceId: "inst-test", daemonId }),
	} as unknown as Response;
}

const pairingWrites = (local: LocalArea) =>
	local.set.mock.calls.filter(([items]) =>
		Object.keys(items).some((key) => key.startsWith("pairing:")),
	);

const pairingKeys = (local: LocalArea) =>
	Object.keys(local.data)
		.filter((key) => key.startsWith("pairing:"))
		.sort();

async function expectNoSessionFrames(sockets: FakeSocket[]): Promise<void> {
	for (const socket of sockets) socket.dispatch("open");
	await settle();
	for (const socket of sockets) {
		expect(sentTypes(socket).filter((type) => type !== "link-ready")).toEqual([]);
	}
}

function sentTypes(socket: FakeSocket): string[] {
	return socket.send.mock.calls.map(
		([raw]) => (JSON.parse(raw as string) as { type: string }).type,
	);
}

async function adoptBootstrap(bootstrap: SessionBootstrap): Promise<void> {
	await lastLink?.adopt(bootstrap);
	await settle();
}

test("sends no keepalive before the daemon confirms this session's connect handshake", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	await adoptBootstrap(makeBootstrap());

	socket.dispatch("open");
	await settle();
	await new Promise((resolve) => setTimeout(resolve, 50));

	expect(sentTypes(socket)).not.toContain("keepalive");
});

test("sends a keepalive immediately once the daemon confirms the session, then periodically after", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();
	socket.dispatch(
		"message",
		message(buildSessionListFrame(bootstrap.sessionId)),
	);

	const sentAfterConfirm = sentTypes(socket).filter((t) => t === "keepalive");
	expect(sentAfterConfirm.length).toBeGreaterThan(0);

	await new Promise((resolve) => setTimeout(resolve, 70));
	const sentAfterInterval = sentTypes(socket).filter((t) => t === "keepalive");
	expect(sentAfterInterval.length).toBeGreaterThan(sentAfterConfirm.length);
});

test("the production default keepalive interval is at most 20s, not just an overridable option", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	const realSetInterval = globalThis.setInterval;
	let requestedMs: number | undefined;
	globalThis.setInterval = ((_fn: () => void, ms?: number) => {
		requestedMs = ms;
		return 0 as unknown as ReturnType<typeof setInterval>;
	}) as typeof setInterval;
	try {
		registerDaemonLink({ browserApi: api, openSocket });
		const bootstrap = makeBootstrap();
		await adoptBootstrap(bootstrap);
		socket.dispatch("open");
		await settle();
		socket.dispatch(
			"message",
			message(buildSessionListFrame(bootstrap.sessionId)),
		);
	} finally {
		globalThis.setInterval = realSetInterval;
	}

	expect(requestedMs).toBeLessThanOrEqual(20_000);
});

test("the first frame sent on open is the connect capability handshake carrying the bootstrap's sessionId+token", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();

	expect(socket.send.mock.calls.length).toBeGreaterThan(0);
	const [rawFrame] = socket.send.mock.calls[0] as [string];
	const parsed = JSON.parse(rawFrame);
	expect(parsed).toEqual({
		type: "connect",
		sessionId: bootstrap.sessionId,
		token: bootstrap.token,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		extensionVersion: "1.9.3",
		pwExtVerbs: [...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS, ...PW_EXT_WEBMCP_VERBS, ...PW_EXT_DG_VERBS],
	});
});

test("the keepalive frames are real ratified ChatFrames, not ad-hoc pings the daemon would reject", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();
	socket.dispatch(
		"message",
		message(buildSessionListFrame(bootstrap.sessionId)),
	);
	await new Promise((resolve) => setTimeout(resolve, 40));

	const keepaliveFrames = socket.send.mock.calls
		.map(([raw]) => JSON.parse(raw as string))
		.filter((f) => f.type === "keepalive");
	expect(keepaliveFrames.length).toBeGreaterThan(0);
	for (const parsed of keepaliveFrames) {
		expect(() => validateChatFrame(parsed)).not.toThrow();
		expect(parsed).toEqual({
			type: "keepalive",
			sessionId: bootstrap.sessionId,
			token: bootstrap.token,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		});
	}
});

test("sends the first keepalive frame immediately once the daemon confirms the session, without waiting a full interval", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 10_000 });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();
	const sentBeforeConfirm = socket.send.mock.calls.length;

	socket.dispatch(
		"message",
		message(buildSessionListFrame(bootstrap.sessionId)),
	);

	const sentAfterConfirm = sentTypes(socket).slice(sentBeforeConfirm);
	expect(sentAfterConfirm).toContain("keepalive");
});

test("opens the WebSocket at the bootstrap's own port, never a hardcoded one", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket });
	const bootstrap = makeBootstrap({ port: CHAT_DEFAULT_PORT + 3 });

	await adoptBootstrap(bootstrap);

	expect(openSocket).toHaveBeenCalledWith(
		`ws://127.0.0.1:${CHAT_DEFAULT_PORT + 3}/ws`,
	);
});

test("keepalive stops once the socket reports itself closed, leaving no dangling timer", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();
	socket.dispatch(
		"message",
		message(buildSessionListFrame(bootstrap.sessionId)),
	);
	await new Promise((resolve) => setTimeout(resolve, 50));
	const sentBeforeClose = socket.send.mock.calls.length;
	expect(sentBeforeClose).toBeGreaterThan(0);

	socket.dispatch("close");
	await new Promise((resolve) => setTimeout(resolve, 50));

	expect(socket.send.mock.calls.length).toBe(sentBeforeClose);
});

test("keepalive stops once the socket reports an error, leaving no dangling timer", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();
	socket.dispatch(
		"message",
		message(buildSessionListFrame(bootstrap.sessionId)),
	);
	await new Promise((resolve) => setTimeout(resolve, 50));
	const sentBeforeError = socket.send.mock.calls.length;
	expect(sentBeforeError).toBeGreaterThan(0);

	socket.dispatch("error");
	await new Promise((resolve) => setTimeout(resolve, 50));

	expect(socket.send.mock.calls.length).toBe(sentBeforeError);
});

test("regression: with no chat tab attached, an inbound frame for a captured session still reaches the client's demux", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	const { client } = registerDaemonLink({ browserApi: api, openSocket });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	socket.dispatch("open");
	await settle();

	const received: unknown[] = [];
	client.onFrame((frame) => received.push(frame));

	socket.dispatch(
		"message",
		message({
			type: "agent-message",
			sessionId: bootstrap.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			body: "hello while the tab is closed",
		}),
	);

	expect(received).toHaveLength(1);
	expect((received[0] as { body: string }).body).toBe(
		"hello while the tab is closed",
	);
});

test("reports an overwatch open failure from the browser API", async () => {
	const { api, tabsCreate } = makeBrowserApi();
	const error = spyOn(console, "error").mockImplementation(() => undefined);
	tabsCreate.mockImplementation(() => Promise.reject(new Error("tab failed")));

	try {
		await handleOverwatchFrameSafely(
			{
				type: "overwatch-open",
				sessionId: OVERWATCH_SESSION_ID,
				protocolVersion: CHAT_PROTOCOL_VERSION,
				requestId: "open-request-1",
			},
			api,
			{ bootstrap: makeBootstrap(), complete: () => undefined },
		);

		expect(error).toHaveBeenCalledWith(
			"[dg-ai-extension] overwatch frame failed: tab failed",
		);
	} finally {
		error.mockRestore();
	}
});

test("an inbound overwatch-open focuses the existing board tab and replies to the daemon", async () => {
	const {
		api,
		getOnMessage,
		tabsCreate,
		tabsQuery,
		tabsUpdate,
		tabsReload,
		windowsUpdate,
	} = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);
	tabsQuery.mockImplementation(() =>
		Promise.resolve([
			{ id: 41, windowId: 7, url: `http://127.0.0.1:${bootstrap.port}/board` },
		]),
	);
	const tabsCreatedBeforeOpen = tabsCreate.mock.calls.length;

	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	socket.dispatch(
		"message",
		message({
			type: "overwatch-open",
			sessionId: OVERWATCH_SESSION_ID,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "open-request-1",
		}),
	);
	await settle();

	expect(tabsUpdate).toHaveBeenCalledWith(41, {
		url: expect.stringContaining("/board#"),
		active: true,
	});
	expect(tabsReload).toHaveBeenCalledWith(41);
	expect(windowsUpdate).toHaveBeenCalledWith(7, { focused: true });
	expect(tabsCreate).toHaveBeenCalledTimes(tabsCreatedBeforeOpen);
	expect(
		socket.send.mock.calls
			.map(([raw]) => JSON.parse(raw as string))
			.find((frame) => frame.type === "overwatch-open-result"),
	).toEqual({
		type: "overwatch-open-result",
		sessionId: bootstrap.sessionId,
		token: bootstrap.token,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		requestId: "open-request-1",
		ok: true,
	});
});

test("an overwatch-open completion waits for the replacement socket handshake after a disconnect", async () => {
	const sockets: FakeSocket[] = [];
	const openSocket = mock((_url: string) => {
		const socket = makeFakeSocket();
		sockets.push(socket);
		return socket;
	});
	const { api, getOnMessage, tabsQuery } = makeBrowserApi();
	let resolveQuery:
		| ((matches: { id?: number; windowId?: number; url?: string }[]) => void)
		| undefined;
	tabsQuery.mockImplementation(
		() =>
			new Promise((resolve) => {
				resolveQuery = resolve;
			}),
	);
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
		(async (input: RequestInfo | URL) =>
			String(input).endsWith("/chat/code")
				? Response.json({ code: TEST_PAGE_CODE })
				: daemonIdentity()) as unknown as typeof fetch,
	);
	registerDaemonLink({ browserApi: api, openSocket });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);

	sockets[0]?.dispatch("open");
	await settle();
	sockets[0]?.dispatch(
		"message",
		message(buildSessionListFrame(bootstrap.sessionId)),
	);
	await settle();
	sockets[0]?.dispatch(
		"message",
		message({
			type: "overwatch-open",
			sessionId: OVERWATCH_SESSION_ID,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "open-request-after-reconnect",
		}),
	);
	await flushMicrotasks();
	expect(resolveQuery).toBeDefined();

	const scheduled: Array<() => void> = [];
	const realSetTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void) => {
		scheduled.push(fn);
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as typeof setTimeout;

	try {
		sockets[0]?.dispatch("close");
		scheduled.shift()?.();
		await flushMicrotasks();
		sockets[1]?.dispatch("open");
		resolveQuery?.([]);
		await flushMicrotasks();

		expect(
			sockets[0]?.send.mock.calls.some(
				([raw]) => JSON.parse(raw as string).type === "overwatch-open-result",
			),
		).toBe(false);
		expect(
			sockets[1]?.send.mock.calls.some(
				([raw]) => JSON.parse(raw as string).type === "overwatch-open-result",
			),
		).toBe(false);

		sockets[1]?.dispatch(
			"message",
			message(buildSessionListFrame(bootstrap.sessionId)),
		);
		await flushMicrotasks();

		expect(
			sockets[1]?.send.mock.calls
				.map(([raw]) => JSON.parse(raw as string))
				.find((frame) => frame.type === "overwatch-open-result"),
		).toEqual({
			type: "overwatch-open-result",
			sessionId: bootstrap.sessionId,
			token: bootstrap.token,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "open-request-after-reconnect",
			ok: true,
		});
	} finally {
		globalThis.setTimeout = realSetTimeout;
		fetchSpy.mockRestore();
	}
});

test("registerDaemonLink drops a pw-ext result whose admission socket was replaced by a reconnect", async () => {
	const sockets: FakeSocket[] = [];
	const openSocket = mock((_url: string) => {
		const socket = makeFakeSocket();
		sockets.push(socket);
		return socket;
	});
	const { api, getOnMessage } = makeBrowserApi();
	const bootstrap = makeBootstrap();
	let finish: ((body: { ok: true; data: unknown }) => void) | undefined;
	const pwExtRun = mock(
		() =>
			new Promise<{ ok: true; data: unknown }>((resolve) => {
				finish = resolve;
			}),
	);
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
		(async (input: RequestInfo | URL) =>
			String(input).endsWith("/chat/code")
				? Response.json({ code: TEST_PAGE_CODE })
				: daemonIdentity()) as unknown as typeof fetch,
	);
	registerDaemonLink({ browserApi: api, openSocket, relayHandlers: { "pw-ext": pwExtRun as never } });
	await adoptBootstrap(bootstrap);
	sockets[0]?.dispatch("open");
	await settle();
	sockets[0]?.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	sockets[0]?.dispatch(
		"message",
		message({
			type: "pw-ext-browser-request",
			sessionId: bootstrap.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "pw-replaced",
			request: { verb: "current" },
			timeoutMs: 60_000,
		}),
	);
	await settle();
	expect(pwExtRun).toHaveBeenCalledTimes(1);

	const scheduled: Array<() => void> = [];
	const realSetTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void, ms?: number) => {
		if (ms !== KEEPALIVE_INTERVAL_MS) scheduled.push(fn);
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as typeof setTimeout;
	try {
		sockets[0]?.dispatch("close");
		scheduled.shift()?.();
		await flushMicrotasks();
		sockets[1]?.dispatch("open");
		await flushMicrotasks();
		sockets[1]?.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
		await flushMicrotasks();
	} finally {
		globalThis.setTimeout = realSetTimeout;
		fetchSpy.mockRestore();
	}
	expect(sockets).toHaveLength(2);
	finish?.({ ok: true, data: {} });
	await flushMicrotasks();

	for (const socket of sockets) {
		expect(
			socket.send.mock.calls.some(
				([raw]) => JSON.parse(raw as string).type === "pw-ext-browser-result",
			),
		).toBe(false);
	}
});

test("regression: the background's socket reopens automatically after the daemon connection drops", async () => {
	const sockets: FakeSocket[] = [];
	const openSocket = mock((_url: string) => {
		const s = makeFakeSocket();
		sockets.push(s);
		return s;
	});
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
		(async (input: RequestInfo | URL) =>
			String(input).endsWith("/chat/code")
				? Response.json({ code: TEST_PAGE_CODE })
				: daemonIdentity()) as unknown as typeof fetch,
	);

	const { api, getOnMessage } = makeBrowserApi();
	registerDaemonLink({ browserApi: api, openSocket });
	await adoptBootstrap(makeBootstrap());

	const scheduled: Array<() => void> = [];
	const realSetTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void) => {
		scheduled.push(fn);
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as typeof setTimeout;

	try {
		sockets[0]?.dispatch("open");
		sockets[0]?.dispatch("close");

		expect(scheduled.length).toBe(1);
		scheduled[0]?.();
		await flushMicrotasks();

		expect(sockets.length).toBe(2);
	} finally {
		globalThis.setTimeout = realSetTimeout;
		fetchSpy.mockRestore();
	}
});

test("regression: the background rediscovers a relocated daemon via GET /healthz, pinned to the stored daemonId over a decoy daemon", async () => {
	const sockets: FakeSocket[] = [];
	const openSocket = mock((_url: string) => {
		const s = makeFakeSocket();
		sockets.push(s);
		return s;
	});

	const decoyPort = CHAT_DEFAULT_PORT + 1;
	const relocatedPort = CHAT_DEFAULT_PORT + 3;
	let daemonRestarted = false;
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
		url: string,
	) => {
		const port = Number(/:(\d+)\/healthz$/.exec(url)?.[1]);
		if (!daemonRestarted) {
			if (port === CHAT_DEFAULT_PORT) {
				return {
					ok: true,
					json: async () => ({
						daemon: "dg-daemon",
						instanceId: "inst-fixed",
						daemonId: TEST_DAEMON_ID,
					}),
				} as unknown as Response;
			}
			return { ok: false } as unknown as Response;
		}
		if (port === decoyPort) {
			return {
				ok: true,
				json: async () => ({
					daemon: "dg-daemon",
					instanceId: "inst-other",
					daemonId: "squatter-daemon",
				}),
			} as unknown as Response;
		}
		if (port === relocatedPort) {
			return {
				ok: true,
				json: async () => ({
						daemon: "dg-daemon",
						instanceId: "inst-fixed",
						daemonId: TEST_DAEMON_ID,
					}),
			} as unknown as Response;
		}
		return { ok: false } as unknown as Response;
	}) as unknown as typeof fetch);

	const { api, getOnMessage } = makeBrowserApi();
	registerDaemonLink({ browserApi: api, openSocket });
	await adoptBootstrap(makeBootstrap({ port: CHAT_DEFAULT_PORT }));

	sockets[0]?.dispatch("open");
	await flushMicrotasks();

	const scheduled: Array<() => void> = [];
	const realSetTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void) => {
		scheduled.push(fn);
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as typeof setTimeout;

	try {
		daemonRestarted = true;
		sockets[0]?.dispatch("close");

		expect(scheduled.length).toBe(1);
		scheduled[0]?.();
		await flushMicrotasks();

		expect(sockets.length).toBe(2);
		expect(openSocket).toHaveBeenLastCalledWith(
			`ws://127.0.0.1:${relocatedPort}/ws`,
		);
	} finally {
		globalThis.setTimeout = realSetTimeout;
		fetchSpy.mockRestore();
	}
});

test("regression: the background's reconnect backoff grows across attempts and stays bounded", async () => {
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	const { api, getOnMessage } = makeBrowserApi();
	registerDaemonLink({ browserApi: api, openSocket });
	await adoptBootstrap(makeBootstrap());

	const delays: number[] = [];
	const realSetTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((_fn: () => void, ms?: number) => {
		delays.push(ms ?? 0);
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as typeof setTimeout;

	try {
		socket.dispatch("close");
		socket.dispatch("close");
	} finally {
		globalThis.setTimeout = realSetTimeout;
	}

	expect(delays.length).toBeGreaterThanOrEqual(2);
	expect(delays[1]).toBeGreaterThan(delays[0] as number);
	for (const d of delays) expect(d).toBeLessThanOrEqual(30_000);
});

test("a closed session stops drawing keepalives, so its dead token cannot burn the shared socket's budget", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket, keepaliveIntervalMs: 15 });
	const closing = makeBootstrap({
		sessionId: "sess-closing",
		token: "tok-closing",
	});
	const staying = makeBootstrap({
		sessionId: "sess-staying",
		token: "tok-staying",
	});
	await adoptBootstrap(closing);
	await adoptBootstrap(staying);

	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(closing.sessionId)));
	socket.dispatch("message", message(buildSessionListFrame(staying.sessionId)));
	await settle();

	socket.dispatch(
		"message",
		message({
			type: "session-closed",
			sessionId: closing.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await settle();
	const sentBefore = socket.send.mock.calls.length;

	await new Promise((resolve) => setTimeout(resolve, 70));

	const tokensAfter = socket.send.mock.calls
		.slice(sentBefore)
		.map(([raw]) => (JSON.parse(raw as string) as { token?: string }).token);
	expect(tokensAfter).not.toContain(closing.token);
	expect(tokensAfter).toContain(staying.token);
});

test("MSG.sessionClose relays to the daemon as a real session-close frame", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	const sendResponse = mock((_r: unknown) => undefined);

	getOnMessage()?.(
		{ type: MSG.sessionClose, sessionId: bootstrap.sessionId },
		extensionPageSender(api),
		sendResponse,
	);
	await settle();

	const sent = socket.send.mock.calls.map(([raw]) => JSON.parse(raw as string));
	expect(sent.some((f) => f.type === "session-close")).toBe(true);
	expect(sendResponse).toHaveBeenCalledWith({ ok: true });
});

test("regression: registerRecording still wires its message router, unaffected by the removed onClicked registration", () => {
	const restoreChrome = captureGlobal("chrome");
	const onMessageAddListener = mock(() => undefined);
	Object.defineProperty(globalThis, "chrome", {
		configurable: true,
		value: { runtime: { onMessage: { addListener: onMessageAddListener } } },
	});
	try {
		expect(() => registerRecording({ captureRefusal: async () => undefined, tabRefusal: async () => undefined, onChange: () => undefined })).not.toThrow();
		expect(onMessageAddListener).toHaveBeenCalledTimes(1);
	} finally {
		restoreChrome();
	}
});

test("a closed session's bootstrap is removed from local storage, so the next browser start never re-handshakes a dead capability", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const openSocket = mock((_url: string) => socket);
	registerDaemonLink({ browserApi: api, openSocket });
	const bootstrap = makeBootstrap();
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	expect(local.data).toHaveProperty([pairingKey(bootstrap.sessionId)]);

	socket.dispatch(
		"message",
		message({
			type: "session-closed",
			sessionId: bootstrap.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await settle();

	expect(local.data).not.toHaveProperty([pairingKey(bootstrap.sessionId)]);
});

test("the background announces the manifest version in its connect handshake", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(makeBootstrap());

	socket.dispatch("open");
	await settle();

	const connect = socket.send.mock.calls
		.map(([raw]) => JSON.parse(raw))
		.find((frame) => frame.type === "connect");
	expect(connect).toMatchObject({ extensionVersion: "1.9.3" });
});

test("the background lists the pw --ext verbs it supports in its connect handshake", async () => {
	const { api } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(makeBootstrap());

	socket.dispatch("open");
	await settle();

	const connect = socket.send.mock.calls
		.map(([raw]) => JSON.parse(raw))
		.find((frame) => frame.type === "connect");
	expect(connect.pwExtVerbs).toEqual([...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS, ...PW_EXT_WEBMCP_VERBS, ...PW_EXT_DG_VERBS]);
});

test("a socket error is relayed to the chat page as a connection change with its detail", async () => {
	const { api, getOnMessage, sendMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(makeBootstrap({ port: CHAT_DEFAULT_PORT }));

	socket.dispatch("error");
	await settle();

	expect(sendMessage).toHaveBeenCalledWith({
		type: MSG.connection,
		state: "reconnecting",
		connected: false,
		sessions: [{ sessionId: makeBootstrap().sessionId, agentIdentity: makeBootstrap().agentIdentity, connected: false, runs: [] }],
		detail: `could not reach the daemon on port ${CHAT_DEFAULT_PORT}`,
	});
});

test("a socket that opens is relayed to the chat page as connected", async () => {
	const { api, getOnMessage, sendMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(makeBootstrap());

	socket.dispatch("open");
	await settle();

	expect(sendMessage).toHaveBeenCalledWith({
		type: MSG.connection,
		state: "connected",
		connected: false,
		sessions: [{ sessionId: makeBootstrap().sessionId, agentIdentity: makeBootstrap().agentIdentity, connected: false, runs: [] }],
	});
});

test("the connection change names a paired session by its friendly name", async () => {
	const { api, sendMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(makeBootstrap({ friendlyName: "amber-otter" }));

	socket.dispatch("open");
	await settle();

	expect(sendMessage).toHaveBeenCalledWith(
		expect.objectContaining({
			sessions: [expect.objectContaining({ sessionId: makeBootstrap().sessionId, agentIdentity: "amber-otter" })],
		}),
	);
});

async function inboxRelay({ confirm = true, deferred = false } = {}) {
	const { api, getOnMessage, sendMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	let release: (() => void) | undefined;
	const pending = deferred ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve();
	const handler = mock(async (_input: { request: unknown }) => {
		await pending;
		return { ok: true as const, data: { messages: [], hasMore: false } };
	});
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { inbox: handler as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	if (confirm) socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	const request = { type: "inbox-browser-request", sessionId: bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION, requestId: "inbox-correlated-request",
		request: { operation: "list-messages", page: 0, pageSize: 50 } };
	const results = () => socket.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter((frame) => frame.type === "inbox-browser-result");
	return { socket, bootstrap, request, handler, sendMessage, release: () => release?.(), results };
}

test("registerDaemonLink sends a correlated authenticated inbox result directly to the daemon socket", async () => {
	const relay = await inboxRelay();
	relay.socket.dispatch("message", message(relay.request));
	await settle();
	expect(relay.handler).toHaveBeenCalledTimes(1);
	expect(relay.results()).toEqual([{ type: "inbox-browser-result", sessionId: relay.bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION, requestId: relay.request.requestId, token: relay.bootstrap.token,
		ok: true, data: { messages: [], hasMore: false } }]);
	expect(() => validateChatFrame(relay.results()[0])).not.toThrow();
	expect(relay.sendMessage.mock.calls.some(([event]) => (event as { frame?: { type: string } }).frame?.type === "inbox-browser-request")).toBe(false);
	expect(sentTypes(relay.socket)).not.toContain("user-message");
});

test("registerDaemonLink suppresses duplicate inbox requests while their provider operation is pending", async () => {
	const relay = await inboxRelay({ deferred: true });
	relay.socket.dispatch("message", message(relay.request));
	relay.socket.dispatch("message", message(relay.request));
	await settle();
	expect(relay.handler).toHaveBeenCalledTimes(1);
	expect(relay.results()).toEqual([]);
	relay.release();
	await settle();
	expect(relay.results()).toHaveLength(1);
});

test("registerDaemonLink rejects inbox execution before the authenticated session handshake is confirmed", async () => {
	const relay = await inboxRelay({ confirm: false });
	relay.socket.dispatch("message", message(relay.request));
	await settle();
	expect(relay.handler).not.toHaveBeenCalled();
	expect(relay.results()).toEqual([]);
});

test("registerDaemonLink rejects inbox requests for an uncaptured session", async () => {
	const relay = await inboxRelay();
	relay.socket.dispatch("message", message({ ...relay.request, sessionId: "uncaptured-session" }));
	await settle();
	expect(relay.handler).not.toHaveBeenCalled();
	expect(relay.results()).toEqual([]);
});

test("registerDaemonLink turns a proto-browser-request onFrame into a proto-browser-result", async () => {
	const { api, getOnMessage, sendMessage, tabsCreate } = makeBrowserApi();
	Object.assign(api.storage.session, memorySession());
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	socket.dispatch("message", message(knownPhiList(bootstrap.sessionId)));
	await settle();

	const request = {
		type: "proto-browser-request",
		sessionId: bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		requestId: "proto-correlated-request",
		phase: "scrape",
		slug: "account-summary",
		markedUrl: "https://example.test/account#_proto=fixture",
		timeoutMs: 45_000,
	};
	socket.dispatch("message", message(request));
	await settle();
	await flushMicrotasks();

	const results = socket.send.mock.calls
		.map(([raw]) => JSON.parse(raw as string) as Record<string, unknown>)
		.filter((frame) => frame.type === "proto-browser-result");
	expect(
		tabsCreate.mock.calls.map(
			(call) => call[0] as { url: string; active?: boolean },
		),
	).toContainEqual({
		url: request.markedUrl,
		active: true,
	});
	expect(results).toEqual([
		{
			type: "proto-browser-result",
			sessionId: bootstrap.sessionId,
			requestId: request.requestId,
			token: bootstrap.token,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			ok: false,
			error: "the extension could not open a tab for this URL",
		},
	]);
	expect(() => validateChatFrame(results[0])).not.toThrow();
	expect(
		sendMessage.mock.calls.some(
			([event]) =>
				(event as { frame?: { type: string } }).frame?.type ===
				"proto-browser-request",
		),
	).toBe(false);
});

test.each(["session-closed", "close", "error"])("registerDaemonLink discards a pending inbox result after %s", async (ending) => {
	const relay = await inboxRelay({ deferred: true });
	relay.socket.dispatch("message", message(relay.request));
	await settle();
	expect(relay.handler).toHaveBeenCalledTimes(1);
	if (ending === "session-closed") relay.socket.dispatch("message", message({ type: ending,
		sessionId: relay.bootstrap.sessionId, protocolVersion: CHAT_PROTOCOL_VERSION }));
	else relay.socket.dispatch(ending);
	relay.release();
	await settle();
	expect(relay.results()).toEqual([]);
});

test("registerDaemonLink aborts a pending pw-ext signal on an error drop", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	const signals: AbortSignal[] = [];
	const pwExt = mock((input: { signal: AbortSignal }) => {
		signals.push(input.signal);
		return new Promise<never>(() => undefined);
	});
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { "pw-ext": pwExt as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	socket.dispatch("message", message({
		type: "pw-ext-browser-request",
		sessionId: bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		requestId: "pw-drop",
		request: { verb: "current" },
		timeoutMs: 60_000,
	}));
	await settle();
	expect(signals[0]?.aborted).toBe(false);

	const errorFrame = {
		type: "error",
		sessionId: bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		code: "invalid-session",
		message: "unknown session",
	};
	socket.dispatch("message", message(errorFrame));
	await settle();

	expect(signals[0]?.aborted).toBe(true);
});

test("registerDaemonLink turns a pw-ext-browser-request into one tokened pw-ext-browser-result", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	const pwExtRun = mock(async () => ({
		ok: true as const,
		data: { text: "### Page" },
	}));
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { "pw-ext": pwExtRun as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();

	const request = {
		type: "pw-ext-browser-request",
		sessionId: bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		requestId: "pw-request",
		request: { verb: "current" },
		timeoutMs: 60_000,
	};
	socket.dispatch("message", message(request));
	socket.dispatch("message", message(request));
	await settle();
	await flushMicrotasks();

	expect(pwExtRun.mock.calls).toEqual([
		[
			{
				request: { verb: "current" },
				timeoutMs: 60_000,
				signal: expect.any(AbortSignal),
				progress: expect.any(Function),
				context: expect.objectContaining({
					sessionId: bootstrap.sessionId,
					agentIdentity: bootstrap.agentIdentity,
					fetchAsset: expect.any(Function),
					deleteAsset: expect.any(Function),
				}),
			},
		],
	] as never);
	const results = socket.send.mock.calls
		.map(([raw]) => JSON.parse(raw as string) as Record<string, unknown>)
		.filter((frame) => frame.type === "pw-ext-browser-result");
	expect(results).toEqual([
		{
			type: "pw-ext-browser-result",
			ok: true,
			data: { text: "### Page" },
			sessionId: bootstrap.sessionId,
			requestId: "pw-request",
			token: bootstrap.token,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		},
	]);
	expect(() => validateChatFrame(results[0])).not.toThrow();
});

test("registerDaemonLink ignores a pw-ext request for an unpaired session", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	const pwExtRun = mock(async () => ({ ok: false as const, error: "x" }));
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { "pw-ext": pwExtRun as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	socket.dispatch(
		"message",
		message({
			type: "pw-ext-browser-request",
			sessionId: "other-session",
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "pw-request",
			request: { verb: "current" },
			timeoutMs: 60_000,
		}),
	);
	await settle();
	expect(pwExtRun).not.toHaveBeenCalled();
});

test("registerDaemonLink cancels a pending pw-ext request when its session closes", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	let seen: AbortSignal | undefined;
	const pwExtRun = mock(
		({ signal }: { signal: AbortSignal }) =>
			new Promise<{ ok: false; error: string }>((resolve) => {
				seen = signal;
				signal?.addEventListener("abort", () =>
					resolve({ ok: false, error: "canceled" }),
				);
			}),
	);
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { "pw-ext": pwExtRun as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	socket.dispatch(
		"message",
		message({
			type: "pw-ext-browser-request",
			sessionId: bootstrap.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "pw-request",
			request: { verb: "click", target: "e1" },
			timeoutMs: 60_000,
		}),
	);
	await settle();
	expect(seen?.aborted).toBe(false);
	socket.dispatch(
		"message",
		message({
			type: "session-closed",
			sessionId: bootstrap.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await settle();
	expect(seen?.aborted).toBe(true);
});

test("registerDaemonLink aborts a pending pw-ext request on a daemon cancel frame", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	let seen: AbortSignal | undefined;
	let context: { fetchAsset(id: string): Promise<Blob> } | undefined;
	const pwExtRun = mock(
		({
			signal,
			context: ctx,
		}: {
			signal: AbortSignal;
			context?: { fetchAsset(id: string): Promise<Blob> };
		}) =>
			new Promise<{ ok: false; error: string }>((resolve) => {
				seen = signal;
				context = ctx;
				signal?.addEventListener("abort", () => resolve({ ok: false, error: "x" }));
			}),
	);
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { "pw-ext": pwExtRun as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	const base = {
		sessionId: bootstrap.sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		requestId: "pw-request",
	};
	socket.dispatch(
		"message",
		message({
			...base,
			type: "pw-ext-browser-request",
			request: { verb: "click", target: "e1" },
			timeoutMs: 60_000,
		}),
	);
	await settle();
	expect(typeof context?.fetchAsset).toBe("function");
	socket.dispatch("message", message({ ...base, requestId: "other", type: "pw-ext-browser-cancel" }));
	await settle();
	expect(seen?.aborted).toBe(false);
	socket.dispatch("message", message({ ...base, type: "pw-ext-browser-cancel" }));
	await settle();
	expect(seen?.aborted).toBe(true);
});

test("registerDaemonLink aborts a pw-ext request at its relay deadline", async () => {
	const { api, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	const bootstrap = makeBootstrap();
	let seen: AbortSignal | undefined;
	const pwExtRun = mock(
		({ signal }: { signal: AbortSignal }) =>
			new Promise<{ ok: false; error: string }>((resolve) => {
				seen = signal;
				signal?.addEventListener("abort", () => resolve({ ok: false, error: "x" }));
			}),
	);
	registerDaemonLink({ browserApi: api, openSocket: () => socket, relayHandlers: { "pw-ext": pwExtRun as never } });
	await adoptBootstrap(bootstrap);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
	await settle();
	socket.dispatch(
		"message",
		message({
			type: "pw-ext-browser-request",
			sessionId: bootstrap.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "pw-deadline",
			request: { verb: "current" },
			timeoutMs: 60,
		}),
	);
	await settle();
	expect(seen?.aborted).toBe(false);
	await new Promise((resolve) => setTimeout(resolve, 150));
	expect(seen?.aborted).toBe(true);
});

type Gate = { promise: Promise<void>; open(): void; fail(error: Error): void };

function makeGate(): Gate {
	let open!: () => void;
	let fail!: (error: Error) => void;
	const promise = new Promise<void>((resolve, reject) => {
		open = resolve;
		fail = reject;
	});
	return { promise, open, fail };
}

function storedPairings(...bootstraps: SessionBootstrap[]) {
	return Object.fromEntries(
		bootstraps.map((bootstrap) => [
			pairingKey(bootstrap.sessionId),
			{ ...bootstrap, daemonId: TEST_DAEMON_ID },
		]),
	);
}

function bootWithStored(
	bootstraps: SessionBootstrap[],
	options: {
		local?: LocalArea;
		relayHandlers?: Record<string, unknown>;
		rememberedWebMcpGrants?: RememberedWebMcpGrants;
		rememberedSiteGrants?: GrantStore;
	} = {},
) {
	const local = options.local ?? makeLocalArea(storedPairings(...bootstraps));
	const harness = makeBrowserApi(local);
	const sockets: FakeSocket[] = [];
	const openSocket = mock((_url: string) => {
		const socket = makeFakeSocket();
		sockets.push(socket);
		return socket;
	});
	const link = registerDaemonLink({
		browserApi: harness.api,
		openSocket,
		relayHandlers: options.relayHandlers as never,
		...(options.rememberedWebMcpGrants ? { rememberedWebMcpGrants: options.rememberedWebMcpGrants } : {}),
		rememberedSiteGrants: options.rememberedSiteGrants ?? memorySiteGrants(),
	});
	const ask = (payload: Record<string, unknown>) =>
		new Promise<Record<string, unknown> | undefined>((resolve) => {
			const kept = harness.getOnMessage()?.(
				payload,
				extensionPageSender(harness.api),
				(reply) => resolve(reply as Record<string, unknown>),
			);
			if (!kept) resolve(undefined);
		});
	const sentTypes = (socket: FakeSocket | undefined) =>
		(socket?.send.mock.calls ?? []).map(
			([raw]) => JSON.parse(raw as string) as Record<string, unknown>,
		);
	return { ...harness, link, local, sockets, openSocket, ask, sentTypes };
}

function sessionIdsOf(reply: Record<string, unknown> | undefined): string[] {
	const sessions = (reply?.sessions ?? []) as { sessionId: string }[];
	return sessions.map((session) => session.sessionId).sort();
}

function captureTimeouts() {
	const scheduled: Array<() => void> = [];
	const real = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void, ms?: number) => {
		if (ms === undefined || ms < 5000) scheduled.push(fn);
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as typeof setTimeout;
	return {
		scheduled,
		restore() {
			globalThis.setTimeout = real;
		},
	};
}

const FIRST = makeBootstrap({ sessionId: "sess-first", token: "tok-first-secret-value" });
const SECOND = makeBootstrap({ sessionId: "sess-second", token: "tok-second-secret-value" });

test("registerDaemonLink connects every stored pairing and sends one connect handshake per pairing when the socket opens", async () => {
	const { sockets, openSocket, sentTypes } = bootWithStored([FIRST, SECOND]);
	await settle();

	expect(openSocket).toHaveBeenCalledTimes(1);
	sockets[0]?.dispatch("open");
	await settle();

	const connects = sentTypes(sockets[0]).filter((frame) => frame.type === "connect");
	expect(
		connects.map((frame) => [frame.sessionId, frame.token]).sort(),
	).toEqual(
		[
			[FIRST.sessionId, FIRST.token],
			[SECOND.sessionId, SECOND.token],
		].sort(),
	);
});

test("registerDaemonLink registers exactly one onStartup and one onInstalled listener, synchronously", () => {
	const { api, onStartupAdd, onInstalledAdd } = makeBrowserApi();

	registerDaemonLink({ browserApi: api, openSocket: () => makeFakeSocket() });

	expect(onStartupAdd).toHaveBeenCalledTimes(1);
	expect(onInstalledAdd).toHaveBeenCalledTimes(1);
});

test("a connection request sent before the store read resolves waits and then replies with both stored sessions", async () => {
	const gate = makeGate();
	const local = makeLocalArea(storedPairings(FIRST, SECOND));
	const read = local.get.getMockImplementation?.() ?? (async () => ({ ...local.data }));
	local.get.mockImplementation(async () => {
		await gate.promise;
		return read();
	});
	const { ask } = bootWithStored([], { local });
	const reply = mock((_value: unknown) => undefined);
	const pending = ask({ type: MSG.connectionRequest }).then(reply);
	await settle();

	expect(reply).not.toHaveBeenCalled();
	gate.open();
	await pending;

	expect(sessionIdsOf(reply.mock.calls[0]?.[0] as Record<string, unknown>)).toEqual(
		[FIRST.sessionId, SECOND.sessionId].sort(),
	);
});

test("a stored pairing is listed by the connection request after startup", async () => {
	const { ask } = bootWithStored([FIRST]);
	await settle();

	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([
		FIRST.sessionId,
	]);
});

test("a store read failure is logged without the token and leaves storage untouched", async () => {
	const gate = makeGate();
	const local = makeLocalArea();
	local.get.mockImplementation(async () => {
		await gate.promise;
		return {};
	});
	const lines: string[] = [];
	const spies = (["error", "warn", "log", "info"] as const).map((method) =>
		spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(args.map(String).join(" "));
		}),
	);
	try {
		const { getOnMessage } = bootWithStored([], { local });
		const adopting = adoptBootstrap(FIRST);
		gate.fail(new Error(`read failed for ${FIRST.token}`));
		await adopting;

		expect(lines.length).toBeGreaterThan(0);
		expect(lines.join("\n")).not.toContain(FIRST.token);
		expect(local.set).not.toHaveBeenCalledWith(
			expect.objectContaining({ [pairingKey(FIRST.sessionId)]: expect.anything() }),
		);
		expect(local.remove).not.toHaveBeenCalled();
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
});

test("a store read failure at startup logs the failure and leaves stored pairings untouched", async () => {
	const local = makeLocalArea();
	local.get.mockImplementation(() => Promise.reject(new Error("read failed")));
	const lines: string[] = [];
	const spies = (["error", "warn", "log", "info"] as const).map((method) =>
		spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(args.map(String).join(" "));
		}),
	);
	try {
		bootWithStored([], { local });
		await settle();

		expect(lines.join("\n")).toContain("pairing storage failed");
		expect(pairingWrites(local)).toEqual([]);
		expect(local.remove).not.toHaveBeenCalled();
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
});

test("a store read failure at startup does not log a token-shaped secret from the error", async () => {
	const secret = "ghp_abcdef1234567890ABCDEF";
	const local = makeLocalArea();
	local.get.mockImplementation(() =>
		Promise.reject(new Error(`read failed for ${secret}`)),
	);
	const lines: string[] = [];
	const spies = (["error", "warn", "log", "info"] as const).map((method) =>
		spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(args.map(String).join(" "));
		}),
	);
	try {
		bootWithStored([], { local });
		await settle();

		expect(lines.join("\n")).toContain("pairing storage failed");
		expect(lines.join("\n")).not.toContain(secret);
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
});

test("a connection request still answers after a store read failure", async () => {
	const local = makeLocalArea();
	local.get.mockImplementation(() => Promise.reject(new Error("read failed")));
	const spies = (["error", "warn", "log", "info"] as const).map((method) =>
		spyOn(console, method).mockImplementation(() => undefined),
	);
	try {
		const { ask } = bootWithStored([], { local });

		const reply = await ask({ type: MSG.connectionRequest });

		expect(reply?.sessions).toEqual([]);
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
});

test("a stored pairing whose port is outside the daemon range never opens a socket", async () => {
	const tampered = makeBootstrap({
		sessionId: "sess-tampered",
		port: CHAT_DEFAULT_PORT + CHAT_PORT_FALLBACK_COUNT + 1,
	});
	const { sockets, ask } = bootWithStored([tampered]);
	await settle();

	await expectNoSessionFrames(sockets);
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([]);
});

test("a pairing left by an older extension under chat_session in the session area is not migrated and does not break startup", async () => {
	const legacy = makeBootstrap({ sessionId: "sess-legacy", token: "tok-legacy-secret-value" });
	const local = makeLocalArea();
	const harness = makeBrowserApi(local);
	const sessionData = { [`chat_session:${legacy.sessionId}`]: legacy };
	const session = harness.api.storage.session as unknown as {
		get: (keys?: unknown) => Promise<Record<string, unknown>>;
	};
	session.get = mock(async (_keys?: unknown) => ({ ...sessionData }));
	const sockets: FakeSocket[] = [];
	const openSocket = mock((_url: string) => {
		const socket = makeFakeSocket();
		sockets.push(socket);
		return socket;
	});
	registerDaemonLink({ browserApi: harness.api, openSocket });
	await settle();
	const reply = await new Promise<Record<string, unknown> | undefined>((resolve) => {
		harness.getOnMessage()?.(
			{ type: MSG.connectionRequest },
			extensionPageSender(harness.api),
			(value) => resolve(value as Record<string, unknown>),
		);
	});

	await expectNoSessionFrames(sockets);
	expect(sessionIdsOf(reply)).toEqual([]);
	expect(harness.api.storage.session.set).not.toHaveBeenCalled();
	expect(harness.api.storage.session.remove).not.toHaveBeenCalled();
	expect(pairingWrites(local)).toEqual([]);
	expect(local.remove).not.toHaveBeenCalled();
	expect(pairingKeys(local)).toEqual([]);
	expect(Object.keys(sessionData)).toEqual([`chat_session:${legacy.sessionId}`]);
});

test("MSG.sessionDisconnect on a stored pairing whose socket never connected removes the key before replying ok and drops the session", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask } = bootWithStored([], { local });
	await settle();
	let keyPresentAtReply: boolean | undefined;
	const reply = await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId }).then(
		(value) => {
			keyPresentAtReply = pairingKey(FIRST.sessionId) in local.data;
			return value;
		},
	);

	expect(reply).toEqual({ ok: true });
	expect(keyPresentAtReply).toBe(false);
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([]);
});

test("MSG.sessionDisconnect drops the session's unmask grants and remembered secrets", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local });
	await settle();
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(api.storage.session.remove).toHaveBeenCalledWith(`pwExtUnmask:${FIRST.sessionId}`);
	expect(api.storage.session.remove).toHaveBeenCalledWith(`pwExtSecrets:${FIRST.sessionId}`);
});

test("MSG.sessionDisconnect drops the session's dg_ Web MCP grants", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local });
	await settle();
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(api.storage.session.remove).toHaveBeenCalledWith(`webmcpGrants:${FIRST.sessionId}`);
});

test("MSG.sessionDisconnect drops the shared grants the session made", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local });
	await settle();
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(api.storage.session.remove).toHaveBeenCalledWith(`sharedGrants:${FIRST.sessionId}`);
});

test("a failed unmask cleanup still drops the session's dg_ Web MCP grants", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local });
	await settle();
	const remove = api.storage.session.remove as unknown as {
		mockImplementation(fn: (key: string) => Promise<void>): void;
	};
	remove.mockImplementation(async (key: string) => {
		if (key.startsWith("pwExtUnmask:")) throw new Error("storage broke");
	});
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(api.storage.session.remove).toHaveBeenCalledWith(`webmcpGrants:${FIRST.sessionId}`);
});

test("MSG.sessionDisconnect drops the session's allowed sites but keeps its Stop state", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local });
	await settle();
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(api.storage.session.remove).toHaveBeenCalledWith(`pwExtSites:${FIRST.sessionId}`);
	expect(api.storage.session.remove).not.toHaveBeenCalledWith(`pwExtStopped:${FIRST.sessionId}`);
});

test("a Stop click from this extension's ghost in a tab reaches the pw --ext handler; any other sender does nothing", async () => {
	const stopTab = mock(async (_tabId: number) => undefined);
	const handler = Object.assign(async () => ({ ok: true, data: { text: "" } }), { stop: async () => undefined, stopTab });
	const { api, getOnMessage } = bootWithStored([], { relayHandlers: { "pw-ext": handler } });
	await settle();
	const listener = getOnMessage();
	listener?.({ type: PW_EXT_STOP_MESSAGE }, { id: "other-extension", tab: { id: 7 }, url: "https://app.example.test/" }, () => undefined);
	listener?.({ type: PW_EXT_STOP_MESSAGE }, { id: api.runtime.id, url: "https://app.example.test/" }, () => undefined);
	listener?.({ type: PW_EXT_STOP_MESSAGE }, { id: api.runtime.id, tab: { id: 7 }, url: "https://app.example.test/" }, () => undefined);
	await settle();
	expect(stopTab.mock.calls).toEqual([[7]]);
});

test("a session whose last agent tab closed ends through the pw --ext handler", async () => {
	const endForLastTab = mock(async (_sessionId: string) => undefined);
	const handler = Object.assign(async () => ({ ok: true, data: { text: "" } }), { stop: async () => undefined, stopTab: async () => undefined, endForLastTab });
	const { link } = bootWithStored([], { relayHandlers: { "pw-ext": handler } });
	await settle();
	link.lastTabClosed(FIRST.sessionId);
	expect(endForLastTab.mock.calls).toEqual([[FIRST.sessionId]]);	link.lastTabClosed(FIRST.sessionId);
});

test("a popup Stop reaches the pw --ext stop path only from this extension's popup page and only for a session that holds an agent group", async () => {
	const stop = mock(async (_sessionId: string) => undefined);
	const handler = Object.assign(async () => ({ ok: true, data: { text: "" } }), { stop, stopTab: async () => undefined });
	const { api, getOnMessage } = bootWithStored([], { relayHandlers: { "pw-ext": handler } });
	const stored: Record<string, unknown> = { [`agentTabs:${FIRST.sessionId}`]: { sessionId: FIRST.sessionId, groupId: 5 } };
	Object.assign(api.storage.session, { get: mock(async () => stored) });
	await settle();
	const listener = getOnMessage();
	const popup = api.runtime.getURL("popup.html");
	const send = (message: Record<string, unknown>, sender: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, sender, resolve)) resolve(undefined);
		});
	const stopFirst = { type: MSG.pwExtStop, sessionId: FIRST.sessionId };

	expect(await send(stopFirst, { id: "other-extension", url: popup })).toBeUndefined();
	expect(await send(stopFirst, { id: api.runtime.id, url: api.runtime.getURL("options.html") })).toBeUndefined();
	expect(await send(stopFirst, { url: popup })).toBeUndefined();
	expect(await send({ type: MSG.pwExtStop }, { id: api.runtime.id, url: popup })).toBeUndefined();
	expect(await send({ type: MSG.pwExtStop, sessionId: "not-driving" }, { id: api.runtime.id, url: popup })).toEqual({
		ok: false,
		error: "This session drives no agent tab.",
	});
	expect(stop.mock.calls).toEqual([]);
	expect(await send(stopFirst, { id: api.runtime.id, url: `${popup}?from=toolbar` })).toEqual({ ok: true });
	expect(stop.mock.calls).toEqual([[FIRST.sessionId]]);
});

function memorySiteGrants(): GrantStore {
	const localData: Record<string, unknown> = {};
	return createGrantStore({
		storage: {
			local: {
				get: async (key: string) => ({ [key]: localData[key] }),
				set: async (items: Record<string, unknown>) => void Object.assign(localData, items),
			},
		},
		storageKey: "siteRemembered",
		kind: "site",
		signer: createWebMcpSigner({
			loadKey: () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
		}),
		nonces: createIdbGrantNonces(new IDBFactory()),
	});
}

function webMcpStores() {
	const localData: Record<string, unknown> = {};
	const remembered = createRememberedWebMcpGrants({
		storage: {
			local: {
				get: async (key: string) => ({ [key]: localData[key] }),
				set: async (items: Record<string, unknown>) => void Object.assign(localData, items),
			},
		},
		signer: createWebMcpSigner({
			loadKey: () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
		}),
		nonces: createIdbGrantNonces(new IDBFactory()),
	});
	const sessionData: Record<string, unknown> = {
		[`webmcpGrants:${FIRST.sessionId}`]: [{ site: "https://live.com", tool: "dg_outlook_move" }],
		[`webmcpGrants:${SECOND.sessionId}`]: [{ site: "https://live.com", tool: "dg_outlook_flag" }],
		[`pwExtSites:${FIRST.sessionId}`]: ["https://example.test"],
	};
	const session = {
		get: mock(async (key: string | null) => (key === null ? { ...sessionData } : { [key]: sessionData[key] })),
		set: mock(async (items: Record<string, unknown>) => void Object.assign(sessionData, items)),
		remove: mock(async (key: string) => void delete sessionData[key]),
	};
	return { remembered, sessionData, session };
}

test("the popup lists Web MCP session and remembered grants and revokes one or all", async () => {
	const { remembered, sessionData, session } = webMcpStores();
	await remembered.add({ site: "https://live.com", tool: "dg_outlook_move" });
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: remembered });
	Object.assign(api.storage.session, session);
	await settle();
	const listener = getOnMessage();
	const popup = { id: api.runtime.id, url: api.runtime.getURL("popup.html") };
	const send = (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, popup, resolve)) resolve(undefined);
		});

	expect(await send({ type: MSG.webmcpGrantsRequest })).toEqual({
		grants: [
			{ kind: "session", sessionId: FIRST.sessionId, site: "https://live.com", tool: "dg_outlook_move" },
			{ kind: "session", sessionId: SECOND.sessionId, site: "https://live.com", tool: "dg_outlook_flag" },
			{ kind: "remembered", site: "https://live.com", tool: "dg_outlook_move", expiresAt: expect.any(Number) },
		],
	});
	expect(
		await send({
			type: MSG.webmcpRevoke,
			grant: { kind: "session", sessionId: FIRST.sessionId, site: "https://live.com", tool: "dg_outlook_move" },
		}),
	).toEqual({ ok: true });
	expect(sessionData[`webmcpGrants:${FIRST.sessionId}`]).toBeUndefined();
	expect(sessionData[`webmcpGrants:${SECOND.sessionId}`]).toHaveLength(1);
	expect(
		await send({ type: MSG.webmcpRevoke, grant: { kind: "remembered", site: "https://live.com", tool: "dg_outlook_move" } }),
	).toEqual({ ok: true });
	expect(await remembered.list()).toEqual([]);
	await remembered.add({ site: "https://live.com", tool: "dg_outlook_move" });
	expect(await send({ type: MSG.webmcpRevokeAll })).toEqual({ ok: true });
	expect(await remembered.list()).toEqual([]);
	expect(Object.keys(sessionData).sort()).toEqual(["dgBrowserEndedAll", "pwExtCaptureEpochs"]);
});

test("the popup lists remembered site grants and Revoke removes only that one", async () => {
	const sites = memorySiteGrants();
	await sites.add({ scope: "all", site: "https://example.com", phi: true });
	await sites.add({ scope: "group", groupKey: "g1", site: "https://example.com" });
	const stores = webMcpStores();
	stores.sessionData[`pwExtSites:${FIRST.sessionId}`] = ["https://example.com", "https://example.test"];
	const unmaskOf = (origin: string) => ({ origin, groupId: 1, until: Date.now() + 60_000 });
	const other = unmaskOf("https://example.test");
	stores.sessionData[`pwExtUnmask:${FIRST.sessionId}`] = [unmaskOf("https://app.example.com"), other];
	const { api, getOnMessage } = bootWithStored([], { rememberedSiteGrants: sites, rememberedWebMcpGrants: stores.remembered });
	Object.assign(api.storage.session, stores.session);
	await settle();
	const listener = getOnMessage();
	const popup = { id: api.runtime.id, url: api.runtime.getURL("popup.html") };
	const send = (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, popup, resolve)) resolve(undefined);
		});

	expect(await send({ type: MSG.webmcpGrantsRequest })).toEqual({
		grants: expect.arrayContaining([
			{ kind: "site", scope: "all", site: "https://example.com", phi: true, expiresAt: expect.any(Number) },
			{ kind: "site", scope: "group", groupKey: "g1", site: "https://example.com", phi: false, expiresAt: expect.any(Number) },
		]),
	});
	expect(await send({ type: MSG.webmcpRevoke, grant: { kind: "site", scope: "group", site: "https://example.com" } })).toEqual({
		ok: false,
		error: "Unknown Web MCP grant.",
	});
	expect(await send({ type: MSG.webmcpRevoke, grant: { kind: "site", scope: "all", site: "https://example.com" } })).toEqual({ ok: true });
	expect(await sites.list()).toEqual([expect.objectContaining({ scope: "group", groupKey: "g1" })]);
	expect(stores.sessionData[`pwExtSites:${FIRST.sessionId}`]).toEqual(["https://example.test"]);
	expect(stores.sessionData[`pwExtUnmask:${FIRST.sessionId}`]).toEqual([other]);
	expect(await send({ type: MSG.webmcpRevokeAll })).toEqual({ ok: true });
	expect(stores.sessionData[`pwExtUnmask:${FIRST.sessionId}`]).toBeUndefined();
	expect(await sites.list()).toEqual([]);
});

test("Revoke removes a grant though the allowances cannot be cleared, and reports the failure", async () => {
	const { remembered, session, sessionData } = webMcpStores();
	await remembered.add({ site: "https://live.com", tool: "dg_outlook_move" });
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: remembered });
	Object.assign(api.storage.session, session);
	await settle();
	sessionData.phiAllowances = { "https://chart.phi.test": "all" };
	session.remove.mockImplementation(async (key: string | string[]) => {
		if (key === "phiAllowances") throw new Error("storage is unavailable");
		for (const name of [key].flat()) delete sessionData[name];
	});
	const { set } = session;
	Object.assign(api.storage.session, {
		set: async (items: Record<string, unknown>) => {
			if ("phiAllowances" in items) throw new Error("storage is unavailable");
			await set(items);
		},
	});
	const popup = { id: api.runtime.id, url: api.runtime.getURL("popup.html") };

	const reply = await new Promise<unknown>((resolve) => {
		getOnMessage()?.({ type: MSG.webmcpRevoke, grant: { kind: "remembered", site: "https://live.com", tool: "dg_outlook_move" } }, popup, resolve);
	});

	expect(await remembered.list()).toEqual([]);
	expect(reply).toMatchObject({ ok: false });
});

test("the popup lists shared grants and revokes them; revoking the session tool grant removes the shared one", async () => {
	const stores = webMcpStores();
	stores.sessionData[`sharedGrants:${FIRST.sessionId}`] = [
		{ kind: "site", site: "https://example.test", phi: true },
		{ kind: "tool", site: "https://live.com", tool: "dg_outlook_move" },
	];
	stores.sessionData[`sharedGrants:${SECOND.sessionId}`] = [{ kind: "tool", site: "https://live.com", tool: "dg_outlook_move" }];
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: stores.remembered });
	Object.assign(api.storage.session, stores.session);
	await settle();
	const listener = getOnMessage();
	const popup = { id: api.runtime.id, url: api.runtime.getURL("popup.html") };
	const send = (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, popup, resolve)) resolve(undefined);
		});

	expect(await send({ type: MSG.webmcpGrantsRequest })).toEqual({
		grants: expect.arrayContaining([
			{ kind: "shared", target: "site", sessionId: FIRST.sessionId, site: "https://example.test", phi: true },
			{ kind: "shared", target: "tool", sessionId: FIRST.sessionId, site: "https://live.com", tool: "dg_outlook_move" },
			{ kind: "shared", target: "tool", sessionId: SECOND.sessionId, site: "https://live.com", tool: "dg_outlook_move" },
		]),
	});
	await send({
		type: MSG.webmcpRevoke,
		grant: { kind: "session", sessionId: FIRST.sessionId, site: "https://live.com", tool: "dg_outlook_move" },
	});
	expect(stores.sessionData[`sharedGrants:${FIRST.sessionId}`]).toEqual([{ kind: "site", site: "https://example.test", phi: true }]);
	expect(stores.sessionData[`sharedGrants:${SECOND.sessionId}`]).toHaveLength(1);
	expect(await send({ type: MSG.webmcpRevoke, grant: { kind: "shared", target: "site", site: "https://example.test" } })).toEqual({
		ok: true,
	});
	expect(stores.sessionData[`sharedGrants:${FIRST.sessionId}`]).toEqual([]);
	expect(stores.sessionData[`pwExtSites:${FIRST.sessionId}`]).toEqual([]);
	await send({ type: MSG.webmcpRevokeAll });
	expect(Object.keys(stores.sessionData).filter((key) => key.startsWith("sharedGrants:"))).toEqual([]);
});

test("Web MCP grant messages from any sender but this extension's popup and options pages do nothing", async () => {
	const { remembered, sessionData, session } = webMcpStores();
	await remembered.add({ site: "https://live.com", tool: "dg_outlook_move" });
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: remembered });
	Object.assign(api.storage.session, session);
	await settle();
	const listener = getOnMessage();
	const popup = api.runtime.getURL("popup.html");
	const before = structuredClone(sessionData);
	for (const sender of [
		{ id: "other-extension", url: popup },
		{ id: api.runtime.id, url: api.runtime.getURL("review.html") },
		{ id: api.runtime.id, tab: { id: 7 }, url: "https://outlook.live.com/mail/0/" },
		{ url: popup },
	])
		for (const type of [MSG.webmcpGrantsRequest, MSG.webmcpRevokeAll])
			expect(await new Promise((resolve) => (listener?.({ type }, sender, resolve) ? undefined : resolve(undefined)))).toBeUndefined();
	await settle();
	expect(sessionData).toEqual(before);
	expect(await remembered.list()).toHaveLength(1);
});

test("a session end drops its Web MCP session grants and keeps remembered grants", async () => {
	const { remembered, sessionData, session } = webMcpStores();
	await remembered.add({ site: "https://live.com", tool: "dg_outlook_move" });
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local, rememberedWebMcpGrants: remembered });
	Object.assign(api.storage.session, session);
	await settle();
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(sessionData[`webmcpGrants:${FIRST.sessionId}`]).toBeUndefined();
	expect(sessionData[`webmcpGrants:${SECOND.sessionId}`]).toHaveLength(1);
	expect(await remembered.list()).toHaveLength(1);
});

test("a session disconnect from the popup ends every PHI allowance", async () => {
	const { sessionData, session } = webMcpStores();
	sessionData.phiAllowances = { "https://chart.phi.test": "all" };
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask, api } = bootWithStored([], { local });
	Object.assign(api.storage.session, session);
	await settle();
	await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();

	expect(sessionData.phiAllowances).toBeUndefined();
});

test("adopt writes no key until a session-list confirms the session", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(FIRST);
	socket.dispatch("open");
	await settle();

	expect(pairingWrites(local)).toEqual([]);
	expect(pairingKeys(local)).toEqual([]);

	socket.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
	await settle();

	expect(pairingKeys(local)).toEqual([pairingKey(FIRST.sessionId)]);
	expect(local.data[pairingKey(FIRST.sessionId)]).toEqual({
		...FIRST,
		daemonId: TEST_DAEMON_ID,
	});
});

describe("the PHI site list from the daemon", () => {
	const PHI = "https://chart.phi.test";
	const phiFrame = (sessionId: string, overrides: Record<string, unknown> = {}) => ({
		type: "phi-sites",
		sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		sites: [PHI],
		readable: true,
		...overrides,
	});

	async function connected() {
		const { api } = makeBrowserApi();
		Object.assign(api.storage.session, memorySession());
		const socket = makeFakeSocket();
		registerDaemonLink({ browserApi: api, openSocket: () => socket });
		await adoptBootstrap(FIRST);
		socket.dispatch("open");
		await settle();
		socket.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
		await settle();
		return { socket, gate: lastLink!.phiGate };
	}

	test("refuses capture until the daemon has sent the list, then knows the listed site", async () => {
		const { socket, gate } = await connected();
		expect(await gate.captureRefusal(`${PHI}/chart`)).toContain("has not sent its PHI site list");

		socket.dispatch("message", message(phiFrame(FIRST.sessionId)));
		await settle();

		expect(await gate.captureRefusal(`${PHI}/chart`)).toContain("is a PHI site");
		expect(await gate.captureRefusal("https://other.example/")).toBeUndefined();
	});

	test("refuses every page when the daemon says it could not read config.toml", async () => {
		const { socket, gate } = await connected();
		socket.dispatch("message", message(phiFrame(FIRST.sessionId, { sites: [], readable: false })));
		await settle();

		expect(await gate.captureRefusal("https://other.example/")).toContain("could not read config.toml");
	});

	test("ignores a list for a session this extension does not hold", async () => {
		const { socket, gate } = await connected();
		socket.dispatch("message", message(phiFrame("sess-unknown")));
		await settle();

		expect(await gate.captureRefusal(`${PHI}/chart`)).toContain("has not sent its PHI site list");
	});

	test("keeps a site that a later list drops, until the browser restarts", async () => {
		const { socket, gate } = await connected();
		socket.dispatch("message", message(phiFrame(FIRST.sessionId)));
		socket.dispatch("message", message(phiFrame(FIRST.sessionId, { sites: [] })));
		await settle();

		expect(await gate.captureRefusal(`${PHI}/chart`)).toContain("PHI site");
	});

	test("keeps a site when frames of the same list and an empty list arrive back to back", async () => {
		const { socket, gate } = await connected();
		socket.dispatch("message", message(phiFrame(FIRST.sessionId)));
		socket.dispatch("message", message(phiFrame(FIRST.sessionId, { sites: [] })));
		socket.dispatch("message", message(phiFrame(FIRST.sessionId)));
		await settle();

		expect(await gate.captureRefusal(`${PHI}/chart`)).toContain("PHI site");
	});
});

test("a session list that confirms another session does not persist an unconfirmed one", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(FIRST);
	await adoptBootstrap(SECOND);
	socket.dispatch("open");
	await settle();

	socket.dispatch("message", message(buildSessionListFrame(SECOND.sessionId)));
	await settle();

	expect(pairingKeys(local)).toEqual([pairingKey(SECOND.sessionId)]);
});

test("a session that never confirms leaves no key, even after the socket drops", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(FIRST);
	socket.dispatch("open");
	await settle();
	socket.dispatch("close");
	await settle();

	expect(pairingKeys(local)).toEqual([]);
	expect(pairingWrites(local)).toEqual([]);
});

test("a bad claim answered with invalid-session leaves no key", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(FIRST);
	socket.dispatch("open");
	await settle();

	socket.dispatch(
		"message",
		message({
			type: "error",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			code: "invalid-session",
			message: "invalid session",
		}),
	);
	await settle();

	expect(pairingKeys(local)).toEqual([]);
});

test("a pairing is not written twice when a second session list repeats the confirmation", async () => {
	const { api, local, getOnMessage } = makeBrowserApi();
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(FIRST);
	socket.dispatch("open");
	await settle();

	socket.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
	socket.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
	await settle();

	expect(pairingWrites(local)).toHaveLength(1);
});

async function confirmedPairing(options: { relayHandlers?: Record<string, unknown>; local?: LocalArea } = {}) {
	const boot = bootWithStored([FIRST], options);
	await settle();
	const socket = boot.sockets[0] as FakeSocket;
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
	await settle();
	return { ...boot, socket };
}

test("MSG.sessionDisconnect replies not ok when the stored key cannot be removed", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	local.remove = mock(async () => {
		throw new Error("quota");
	});
	const { ask } = bootWithStored([], { local });
	await settle();
	const reply = await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });

	expect(reply).toEqual({ ok: false });
});

test("MSG.sessionDisconnect sends session-disconnect, removes the key before replying ok, and drops the session", async () => {
	const removeGate = makeGate();
	const local = makeLocalArea(storedPairings(FIRST));
	const realRemove = local.remove.getMockImplementation?.();
	local.remove.mockImplementation(async (keys) => {
		await removeGate.promise;
		await realRemove?.(keys);
	});
	const { socket, ask } = await confirmedPairing({ local });
	const reply = mock((_value: unknown) => undefined);

	const pending = ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId }).then(reply);
	await settle();
	const sent = socket.send.mock.calls.map(([raw]) => JSON.parse(raw as string));
	expect(
		sent.some((f) => f.type === "session-disconnect" && f.sessionId === FIRST.sessionId),
	).toBe(true);
	socket.dispatch(
		"message",
		message({
			type: "session-disconnected",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await settle();
	expect(reply).not.toHaveBeenCalled();

	removeGate.open();
	await pending;

	expect(reply).toHaveBeenCalledWith({ ok: true });
	expect(local.data).not.toHaveProperty([pairingKey(FIRST.sessionId)]);
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([]);
});

test("MSG.sessionDisconnect removes the stored key and replies ok while the connection is down", async () => {
	const local = makeLocalArea(storedPairings(FIRST));
	const { ask } = bootWithStored([], { local });
	await settle();

	const reply = await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });

	expect(reply).toEqual({ ok: true });
	expect(local.data).not.toHaveProperty([pairingKey(FIRST.sessionId)]);
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([]);
});

test("MSG.connectionRetry rewrites the stored port of a confirmed pairing to the rediscovered daemon port", async () => {
	const relocatedPort = CHAT_DEFAULT_PORT + 2;
	const stored = makeBootstrap({
		sessionId: "sess-moved",
		token: "tok-moved-secret-value",
		port: CHAT_DEFAULT_PORT,
	});
	let moved = false;
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
		const port = Number(/:(\d+)\/healthz$/.exec(url)?.[1]);
		return port === (moved ? relocatedPort : CHAT_DEFAULT_PORT)
			? ({
					ok: true,
					json: async () => ({
						daemon: "dg-daemon",
						instanceId: "inst-moved",
						daemonId: TEST_DAEMON_ID,
					}),
				} as unknown as Response)
			: ({ ok: false } as unknown as Response);
	}) as unknown as typeof fetch);
	try {
		const local = makeLocalArea(storedPairings(stored));
		const boot = bootWithStored([], { local });
		await settle();
		const socket = boot.sockets[0] as FakeSocket;
		socket.dispatch("open");
		await settle();
		socket.dispatch("message", message(buildSessionListFrame(stored.sessionId)));
		await settle();
		moved = true;

		const reply = await boot.ask({ type: MSG.connectionRetry });
		await settle();

		expect(reply?.ok).toBe(true);
		expect(local.data[pairingKey(stored.sessionId)]).toEqual({
			...stored,
			daemonId: TEST_DAEMON_ID,
			port: relocatedPort,
		});
	} finally {
		fetchSpy.mockRestore();
	}
});

test("MSG.sessionDisconnect aborts that session's pending relay requests", async () => {
	let seen: AbortSignal | undefined;
	const pwExtRun = mock(
		({ signal }: { signal: AbortSignal }) =>
			new Promise<{ ok: false; error: string }>((resolve) => {
				seen = signal;
				signal.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }));
			}),
	);
	const { socket, ask } = await confirmedPairing({ relayHandlers: { "pw-ext": pwExtRun } });
	socket.dispatch(
		"message",
		message({
			type: "pw-ext-browser-request",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			requestId: "pw-unpair",
			request: { verb: "current" },
			timeoutMs: 60_000,
		}),
	);
	await settle();
	expect(seen?.aborted).toBe(false);

	const pending = ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
	await settle();
	socket.dispatch(
		"message",
		message({
			type: "session-disconnected",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await pending;

	expect(seen?.aborted).toBe(true);
});

test("MSG.sessionDisconnect from a sender that is not an extension page unpairs nothing", async () => {
	const { socket, local, getOnMessage } = await confirmedPairing();
	const reply = mock((_value: unknown) => undefined);

	getOnMessage()?.(
		{ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId },
		{ url: "https://example.com/" },
		reply,
	);
	await settle();

	expect(local.data).toHaveProperty([pairingKey(FIRST.sessionId)]);
	expect(
		socket.send.mock.calls.some(
			([raw]) => JSON.parse(raw as string).type === "session-disconnect",
		),
	).toBe(false);
});

test("an Unpair followed by a late adopt of the same session leaves no key", async () => {
	const setGate = makeGate();
	const { api, local, getOnMessage } = makeBrowserApi();
	const realSet = local.set.getMockImplementation?.();
	local.set.mockImplementation(async (items) => {
		await setGate.promise;
		await realSet?.(items);
	});
	const socket = makeFakeSocket();
	registerDaemonLink({ browserApi: api, openSocket: () => socket });
	await adoptBootstrap(FIRST);
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
	await settle();
	const reply = new Promise<unknown>((resolve) => {
		getOnMessage()?.(
			{ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId },
			extensionPageSender(api),
			resolve,
		);
	});
	await settle();
	socket.dispatch(
		"message",
		message({
			type: "session-disconnected",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await settle();

	setGate.open();
	await reply;
	await settle();

	expect(local.data).not.toHaveProperty([pairingKey(FIRST.sessionId)]);
});

test("an invalid-session error for a stored pairing removes its key, keeps the other pairing and schedules only the link reconnect", async () => {
	const { sockets, local, ask } = bootWithStored([FIRST]);
	await settle();
	const socket = sockets[0] as FakeSocket;
	socket.dispatch("open");
	await settle();
	const timers = captureTimeouts();
	try {
		socket.dispatch(
			"message",
			message({
				type: "error",
				sessionId: FIRST.sessionId,
				protocolVersion: CHAT_PROTOCOL_VERSION,
				code: "invalid-session",
				message: "invalid session",
			}),
		);
		await flushMicrotasks();
		socket.dispatch("close");
		await flushMicrotasks();

		expect(timers.scheduled).toHaveLength(1);
	} finally {
		timers.restore();
	}
	expect(sockets).toHaveLength(1);
	expect(local.data).not.toHaveProperty([pairingKey(FIRST.sessionId)]);
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([]);
});

test("an invalid-session error for one stored pairing leaves the other pairing stored and connected", async () => {
	const { sockets, local, ask } = bootWithStored([FIRST, SECOND]);
	await settle();
	const socket = sockets[0] as FakeSocket;
	socket.dispatch("open");
	await settle();

	socket.dispatch(
		"message",
		message({
			type: "error",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			code: "invalid-session",
			message: "invalid session",
		}),
	);
	await settle();

	expect(pairingKeys(local)).toEqual([pairingKey(SECOND.sessionId)]);
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([SECOND.sessionId]);
});

test("a session-closed frame removes the stored key of a pairing that never confirmed", async () => {
	const { sockets, local } = bootWithStored([FIRST]);
	await settle();
	const socket = sockets[0] as FakeSocket;
	socket.dispatch("open");
	await settle();

	socket.dispatch(
		"message",
		message({
			type: "session-closed",
			sessionId: FIRST.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
		}),
	);
	await settle();

	expect(local.data).not.toHaveProperty([pairingKey(FIRST.sessionId)]);
});

test("a protocol version mismatch drop keeps the stored key, forgets the session in memory and schedules only the link reconnect", async () => {
	const { sockets, local, ask } = bootWithStored([FIRST]);
	await settle();
	const socket = sockets[0] as FakeSocket;
	socket.dispatch("open");
	await settle();
	const timers = captureTimeouts();
	try {
		socket.dispatch(
			"message",
			message({
				type: "error",
				sessionId: FIRST.sessionId,
				protocolVersion: CHAT_PROTOCOL_VERSION,
				message: "protocol version mismatch: expected 9",
			}),
		);
		await flushMicrotasks();
		socket.dispatch("close");
		await flushMicrotasks();

		expect(timers.scheduled).toHaveLength(1);
	} finally {
		timers.restore();
	}
	expect(local.data[pairingKey(FIRST.sessionId)]).toEqual({
		...FIRST,
		daemonId: TEST_DAEMON_ID,
	});
	expect(local.remove).not.toHaveBeenCalled();
	expect(sessionIdsOf(await ask({ type: MSG.connectionRequest }))).toEqual([]);
});

test("a daemon that is down at browser start is not a drop: no key is removed and the connect retries", async () => {
	const { sockets, local } = bootWithStored([FIRST, SECOND]);
	await settle();
	const timers = captureTimeouts();
	try {
		sockets[0]?.dispatch("close");
		await flushMicrotasks();

		expect(timers.scheduled.length).toBeGreaterThan(0);
	} finally {
		timers.restore();
	}
	expect(local.remove).not.toHaveBeenCalled();
	expect(pairingKeys(local)).toEqual(
		[pairingKey(FIRST.sessionId), pairingKey(SECOND.sessionId)].sort(),
	);
});

test("the connection request reply and the connection broadcast carry no token", async () => {
	const { sockets, ask, sendMessage } = bootWithStored([FIRST, SECOND]);
	await settle();
	sockets[0]?.dispatch("open");
	await settle();
	sockets[0]?.dispatch("message", message(buildSessionListFrame(FIRST.sessionId)));
	await settle();

	const reply = await ask({ type: MSG.connectionRequest });
	const broadcasts = sendMessage.mock.calls
		.map(([sent]) => sent as { type?: string })
		.filter((sent) => sent.type === MSG.connection);

	expect(sessionIdsOf(reply)).toHaveLength(2);
	expect(broadcasts.length).toBeGreaterThan(0);
	for (const payload of [reply, ...broadcasts]) {
		const text = JSON.stringify(payload);
		expect(text).not.toContain("token");
		expect(text).not.toContain(FIRST.token);
		expect(text).not.toContain(SECOND.token);
	}
});

describe("pairing storage source contract", () => {
	const lib = new URL("../lib/", import.meta.url);
	const read = (path: string) => readFileSync(new URL(path, lib), "utf8");

	function sourceFiles(dir: URL): URL[] {
		return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
			entry.isDirectory()
				? sourceFiles(new URL(`${entry.name}/`, dir))
				: [new URL(entry.name, dir)],
		);
	}

	test.each([
		"background/daemon-link.ts",
		"background/pairing-store.ts",
	])("%s does not touch storage.session", (path) => {
		expect(read(path)).not.toMatch(/storage\.session/);
	});

	test("only pairing-store.ts spells the pairing key prefix", () => {
		const holders = sourceFiles(lib)
			.filter((file) => /pairing:/.test(readFileSync(file, "utf8")))
			.map((file) => file.pathname.split("/").pop());

		expect(holders).toEqual(["pairing-store.ts"]);
	});

	test("the pairing store reads and writes extension local storage", () => {
		expect(read("background/pairing-store.ts")).toMatch(/storage\.local/);
	});
});

describe("daemon identity pin", () => {
	function healthByPort(identities: Record<number, string | undefined>) {
		return spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
			const port = Number(/:(\d+)\/healthz$/.exec(url)?.[1]);
			const daemonId = identities[port];
			return daemonId === undefined
				? ({ ok: false } as unknown as Response)
				: daemonIdentity(daemonId);
		}) as unknown as typeof fetch);
	}

	test("adopt refuses a daemon that reports no daemonId and stores nothing", async () => {
		const { api, local } = makeBrowserApi();
		spyOn(globalThis, "fetch").mockImplementation((async () =>
			({
				ok: true,
				json: async () => ({ daemon: "dg-daemon", instanceId: "inst-old" }),
			}) as unknown as Response) as unknown as typeof fetch);
		const link = registerDaemonLink({ browserApi: api, openSocket: () => makeFakeSocket() });

		await expect(link.adopt(makeBootstrap())).rejects.toThrow(/did not identify/);
		await settle();

		expect(pairingWrites(local)).toEqual([]);
	});

	test("adopt refuses a second pairing that belongs to a different daemon", async () => {
		const { api } = makeBrowserApi();
		const socket = makeFakeSocket();
		healthByPort({ [CHAT_DEFAULT_PORT]: "daemon-a", [CHAT_DEFAULT_PORT + 1]: "daemon-b" });
		const link = registerDaemonLink({ browserApi: api, openSocket: () => socket });
		await link.adopt(makeBootstrap({ sessionId: "sess-a", port: CHAT_DEFAULT_PORT }));

		await expect(
			link.adopt(makeBootstrap({ sessionId: "sess-b", port: CHAT_DEFAULT_PORT + 1 })),
		).rejects.toThrow(/different daemon/);
	});

	test("a socket that opens on a port held by another daemon sends no token", async () => {
		const sockets: FakeSocket[] = [];
		const closes: number[] = [];
		const { api } = makeBrowserApi();
		const spy = healthByPort({ [CHAT_DEFAULT_PORT]: "daemon-a" });
		registerDaemonLink({
			browserApi: api,
			openSocket: () => {
				const socket = makeFakeSocket();
				sockets.push(socket);
				return Object.assign(socket, { close: () => closes.push(1) }) as never;
			},
		});
		await adoptBootstrap(makeBootstrap({ port: CHAT_DEFAULT_PORT }));
		spy.mockClear();
		healthByPort({ [CHAT_DEFAULT_PORT]: "squatter" });

		sockets[0]?.dispatch("open");
		await settle();

		expect(sockets[0]?.send.mock.calls.length).toBe(0);
		expect(closes).toEqual([1]);
	});

	test("connection retry and open chat refuse a port that only a squatter answers", async () => {
		const { api, tabsCreate } = makeBrowserApi();
		healthByPort({ [CHAT_DEFAULT_PORT]: "daemon-a" });
		const link = registerDaemonLink({ browserApi: api, openSocket: () => makeFakeSocket() });
		const bootstrap = makeBootstrap({ port: CHAT_DEFAULT_PORT });
		await adoptBootstrap(bootstrap);
		healthByPort({ [CHAT_DEFAULT_PORT]: "squatter", [CHAT_DEFAULT_PORT + 1]: "squatter" });

		expect(await link.daemonPort()).toBeUndefined();
		const reply = await new Promise<Record<string, unknown> | undefined>((resolve) => {
			const handler = (api.runtime.onMessage.addListener as unknown as {
				mock: { calls: [Listener][] };
			}).mock.calls[0]?.[0];
			handler?.(
				{ type: MSG.openChat, sessionId: bootstrap.sessionId },
				{ url: api.runtime.getURL("popup.html") },
				(r) => resolve(r as Record<string, unknown>),
			);
		});

		expect(reply?.ok).toBe(false);
		expect(tabsCreate).not.toHaveBeenCalled();
	});

	test("a stored pairing without a daemonId is not restored or connected", async () => {
		const { daemonId: _unpinned, ...legacy } = { ...makeBootstrap(), daemonId: "x" };
		const boot = bootWithStored([], {
			local: makeLocalArea({ [pairingKey(legacy.sessionId)]: legacy }),
		});
		await settle();

		await expectNoSessionFrames(boot.sockets);
	});
});

test("the options page may list and revoke Web MCP grants through the popup messages", async () => {
	const { remembered, session } = webMcpStores();
	await remembered.add({ site: "https://live.com", tool: "dg_outlook_move" });
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: remembered });
	Object.assign(api.storage.session, session);
	await settle();
	const listener = getOnMessage();
	const options = { id: api.runtime.id, tab: { id: 9 }, url: `${api.runtime.getURL("options.html")}#mcp` };
	const send = (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, options, resolve)) resolve(undefined);
		});

	expect(await send({ type: MSG.webmcpGrantsRequest })).toEqual({
		grants: expect.arrayContaining([{ kind: "remembered", site: "https://live.com", tool: "dg_outlook_move", expiresAt: expect.any(Number) }]),
	});
	expect(await send({ type: MSG.webmcpRevoke, grant: { kind: "remembered", site: "https://live.com", tool: "dg_outlook_move" } })).toEqual({ ok: true });
	expect(await remembered.list()).toEqual([]);
});

describe("pw --ext Stop report to the daemon", () => {
	const reports = (socket: FakeSocket) =>
		socket.send.mock.calls
			.map(([raw]) => JSON.parse(raw as string) as Record<string, unknown>)
			.filter((frame) => frame.type === "pw-ext-stop");

	const storedSession = (stored: Record<string, unknown>) =>
		mock(async (key: string | null) => (key === null ? { ...stored } : { [key]: stored[key] }));

	async function confirmed(stored: Record<string, unknown>) {
		const { api } = makeBrowserApi();
		Object.assign(api.storage.session, { get: storedSession(stored) });
		const socket = makeFakeSocket();
		registerDaemonLink({ browserApi: api, openSocket: mock((_url: string) => socket) });
		const bootstrap = makeBootstrap();
		await adoptBootstrap(bootstrap);
		socket.dispatch("open");
		await settle();
		socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
		await settle();
		return { socket, bootstrap };
	}

	test("sends the Stop of a live tombstone with the session token once the daemon confirms the session", async () => {
		const { socket, bootstrap } = await confirmed({ [`pwExtStopped:${makeBootstrap().sessionId}`]: Date.now() });
		expect(reports(socket)).toEqual([
			{ type: "pw-ext-stop", sessionId: bootstrap.sessionId, token: bootstrap.token, protocolVersion: expect.any(Number) },
		]);
	});

	test("still sends the Stop of a tombstone older than 24 hours while the daemon lists the session", async () => {
		const key = `pwExtStopped:${makeBootstrap().sessionId}`;
		const { socket, bootstrap } = await confirmed({ [key]: Date.now() - STOP_TTL_MS - 1 });
		expect(reports(socket)).toEqual([expect.objectContaining({ type: "pw-ext-stop", sessionId: bootstrap.sessionId })]);
	});

	test("frees a tombstone older than 24 hours once the daemon no longer lists the session", async () => {
		const key = `pwExtStopped:${makeBootstrap().sessionId}`;
		const stored: Record<string, unknown> = { [key]: Date.now() - STOP_TTL_MS - 1 };
		const { api } = makeBrowserApi();
		const remove = mock(async (gone: string) => void delete stored[gone]);
		Object.assign(api.storage.session, { get: storedSession(stored), remove });
		const socket = makeFakeSocket();
		registerDaemonLink({ browserApi: api, openSocket: mock((_url: string) => socket) });
		await adoptBootstrap(makeBootstrap());
		socket.dispatch("open");
		await settle();
		socket.dispatch("message", message(buildSessionListFrame("another-session")));
		await settle();
		expect(remove).toHaveBeenCalledWith(key);
		expect(reports(socket)).toEqual([]);
	});

	test("reports a Stop once per socket, not on every session list", async () => {
		const stored = { [`pwExtStopped:${makeBootstrap().sessionId}`]: Date.now() };
		const { socket, bootstrap } = await confirmed(stored);
		socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
		await settle();
		expect(reports(socket)).toHaveLength(1);
	});

	async function reconnecting(stored: Record<string, unknown>, options: { adopt: boolean }) {
		const { api } = makeBrowserApi();
		Object.assign(api.storage.session, { get: storedSession(stored) });
		const sockets: FakeSocket[] = [];
		const openSocket = mock((_url: string) => {
			const socket = makeFakeSocket();
			sockets.push(socket);
			return socket;
		});
		const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
			(async (input: RequestInfo | URL) =>
				String(input).endsWith("/chat/code") ? Response.json({ code: TEST_PAGE_CODE }) : daemonIdentity()) as unknown as typeof fetch,
		);
		registerDaemonLink({ browserApi: api, openSocket });
		const bootstrap = makeBootstrap();
		if (options.adopt) await adoptBootstrap(bootstrap);
		sockets[0]?.dispatch("open");
		await settle();
		return { sockets, bootstrap, fetchSpy };
	}

	async function reconnect(sockets: FakeSocket[]) {
		const scheduled: Array<() => void> = [];
		const realSetTimeout = globalThis.setTimeout;
		globalThis.setTimeout = ((fn: () => void, ms?: number) => {
			if (ms !== KEEPALIVE_INTERVAL_MS) scheduled.push(fn);
			return 0 as unknown as ReturnType<typeof setTimeout>;
		}) as typeof setTimeout;
		try {
			sockets[0]?.dispatch("close");
			scheduled.shift()?.();
			await flushMicrotasks();
			sockets[1]?.dispatch("open");
			await flushMicrotasks();
		} finally {
			globalThis.setTimeout = realSetTimeout;
		}
	}

	test("reports the Stop again on the socket that replaces a closed one", async () => {
		const stored = { [`pwExtStopped:${makeBootstrap().sessionId}`]: Date.now() };
		const { sockets, bootstrap, fetchSpy } = await reconnecting(stored, { adopt: true });
		try {
			sockets[0]?.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
			await settle();
			await reconnect(sockets);
			sockets[1]?.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
			await settle();
			expect(sockets).toHaveLength(2);
			expect(reports(sockets[0] as FakeSocket)).toHaveLength(1);
			expect(reports(sockets[1] as FakeSocket)).toHaveLength(1);
		} finally {
			fetchSpy.mockRestore();
		}
	});

	test("reports no Stop for a session this extension holds no pairing for", async () => {
		const stored = { [`pwExtStopped:${makeBootstrap().sessionId}`]: Date.now() };
		const { sockets, bootstrap, fetchSpy } = await reconnecting(stored, { adopt: false });
		try {
			sockets[0]?.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
			await settle();
			expect(reports(sockets[0] as FakeSocket)).toEqual([]);
		} finally {
			fetchSpy.mockRestore();
		}
	});

	test("retries a Stop whose send failed and logs the failure", async () => {
		const stored = { [`pwExtStopped:${makeBootstrap().sessionId}`]: Date.now() };
		const warn = spyOn(console, "warn").mockImplementation(() => undefined);
		const { sockets, bootstrap, fetchSpy } = await reconnecting(stored, { adopt: true });
		try {
			const socket = sockets[0] as FakeSocket;
			let failures = 1;
			const realSend = socket.send;
			socket.send = mock((raw: string) => {
				if (failures > 0 && JSON.parse(raw).type === "pw-ext-stop") {
					failures -= 1;
					throw new Error("socket is closing");
				}
				return realSend(raw);
			});
			socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
			await settle();
			expect(warn.mock.calls.some(([line]) => String(line).includes("socket is closing"))).toBe(true);
			socket.dispatch("message", message(buildSessionListFrame(bootstrap.sessionId)));
			await settle();
			const { calls, results } = socket.send.mock as unknown as { calls: [string][]; results: Array<{ type: string }> };
			const outcomes = calls.flatMap(([raw], index) => (JSON.parse(raw) as { type: string }).type === "pw-ext-stop" ? [results[index]?.type] : []);
			expect(outcomes).toEqual(["throw", "return"]);
		} finally {
			warn.mockRestore();
			fetchSpy.mockRestore();
		}
	});
});

test("a popup Close group drops the kept group and its kept sites, only from this extension's popup page", async () => {
	const key = "0123456789abcdef";
	const local = makeLocalArea({
		...storedPairings(),
		[`agentGroupParked:${key}`]: { groupKey: key, groupId: 77, title: "claude · repo", color: "blue", parkedAt: 1 },
		[`pwExtGroupSites:${key}`]: { sites: ["https://example.com"], at: 1 },
	});
	const original = Object.getOwnPropertyDescriptor(navigator, "locks");
	Object.defineProperty(navigator, "locks", {
		value: { request: <T>(_name: string, task: () => Promise<T>) => task() },
		configurable: true,
	});
	try {
		const { api, getOnMessage } = bootWithStored([], { local });
		Object.assign(api.tabGroups, {
			get: mock(async () => {
				throw new Error("No group");
			}),
			query: mock(async () => []),
		});
		Object.assign(api.storage.session, { get: mock(async () => ({})) });
		await settle();
		const listener = getOnMessage();
		const popup = api.runtime.getURL("popup.html");
		const send = (message: Record<string, unknown>, sender: Record<string, unknown>) =>
			new Promise<unknown>((resolve) => {
				if (!listener?.(message, sender, resolve)) resolve(undefined);
			});
		const close = { type: MSG.agentGroupClose, groupKey: key };

		expect(await send(close, { id: "other-extension", url: popup })).toBeUndefined();
		expect(await send(close, { id: api.runtime.id, url: api.runtime.getURL("options.html") })).toBeUndefined();
		expect(await send({ type: MSG.agentGroupClose }, { id: api.runtime.id, url: popup })).toBeUndefined();
		expect(local.data[`agentGroupParked:${key}`]).toBeDefined();

		expect(await send(close, { id: api.runtime.id, url: popup })).toEqual({ ok: true });
		expect(local.data[`agentGroupParked:${key}`]).toBeUndefined();
		expect(local.data[`pwExtGroupSites:${key}`]).toBeUndefined();
	} finally {
		if (original) Object.defineProperty(navigator, "locks", original);
		else Reflect.deleteProperty(navigator, "locks");
	}
});

describe("the PHI allowance ends when control ends", () => {
	const SITE = "https://chart.phi.test/a";

	async function withAllowance(bootstraps: SessionBootstrap[] = []) {
		const boot = bootWithStored(bootstraps);
		const stored: Record<string, unknown> = { [`agentTabs:${FIRST.sessionId}`]: { sessionId: FIRST.sessionId, groupId: 5 } };
		const held = new Map<string, unknown>();
		Object.assign(boot.api.storage.session, {
			get: mock(async (key: unknown) => (key === null ? { ...stored, ...Object.fromEntries(held) } : typeof key === "string" && held.has(key) ? { [key]: held.get(key) } : stored)),
			set: mock(async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => held.set(key, value))),
			remove: mock(async (keys: string | string[]) => void (Array.isArray(keys) ? keys : [keys]).forEach((key) => held.delete(key))),
		});
		await settle();
		await boot.link.allowances.set(SITE, "all");
		expect(await boot.link.allowances.levelOf(SITE)).toBe("all");
		return boot;
	}
	const sendFrom = (boot: Awaited<ReturnType<typeof withAllowance>>, message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			const sender = { id: boot.api.runtime.id, url: boot.api.runtime.getURL("popup.html") };
			if (!boot.getOnMessage()?.(message, sender, resolve)) resolve(undefined);
		});

	test("Revoke all ends it", async () => {
		const boot = await withAllowance();

		await sendFrom(boot, { type: MSG.webmcpRevokeAll });

		expect(await boot.link.allowances.levelOf(SITE)).toBeUndefined();
	});

	test("Revoke of one grant ends it", async () => {
		const boot = await withAllowance();

		await sendFrom(boot, { type: MSG.webmcpRevoke, grant: { kind: "remembered", site: "https://live.com", tool: "t" } });

		expect(await boot.link.allowances.levelOf(SITE)).toBeUndefined();
	});

	test("Stop of a session ends it", async () => {
		const boot = await withAllowance();

		await sendFrom(boot, { type: MSG.pwExtStop, sessionId: FIRST.sessionId });
		await settle();

		expect(await boot.link.allowances.levelOf(SITE)).toBeUndefined();
	});

	test("the end of a session ends it", async () => {
		const boot = await withAllowance([FIRST]);

		await sendFrom(boot, { type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
		await settle();
		await settle();

		expect(await boot.link.allowances.levelOf(SITE)).toBeUndefined();
	});

	test("the end of a session ends it while the close of its tab group still waits", async () => {
		const original = Object.getOwnPropertyDescriptor(navigator, "locks");
		Object.defineProperty(navigator, "locks", { value: { request: () => new Promise(() => undefined) }, configurable: true });
		try {
			const boot = await withAllowance([FIRST]);

			await sendFrom(boot, { type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
			await settle();

			expect(await boot.link.allowances.levelOf(SITE)).toBeUndefined();
		} finally {
			if (original) Object.defineProperty(navigator, "locks", original);
			else Reflect.deleteProperty(navigator, "locks");
		}
	});
});

test("the popup lists read-only site grants of live sessions and revokes one, a Revoke all removes them", async () => {
	const stores = webMcpStores();
	const live = { site: "https://example.test", access: "read", source: "prompt" };
	stores.sessionData[`pwExtScoped:${FIRST.sessionId}`] = [live, { ...live, site: "https://other.test" }];
	stores.sessionData[`pwExtScoped:${SECOND.sessionId}`] = [live];
	stores.sessionData[`pwExtStopped:${SECOND.sessionId}`] = Date.now();
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: stores.remembered });
	Object.assign(api.storage.session, stores.session);
	await settle();
	const listener = getOnMessage();
	const popup = { id: api.runtime.id, url: api.runtime.getURL("popup.html") };
	const send = (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, popup, resolve)) resolve(undefined);
		});

	const listed = (await send({ type: MSG.webmcpGrantsRequest })) as { grants: unknown[] };
	expect(listed.grants.filter((grant) => (grant as { kind: string }).kind === "scoped")).toEqual([
		{ kind: "scoped", sessionId: FIRST.sessionId, ...live },
		{ kind: "scoped", sessionId: FIRST.sessionId, ...live, site: "https://other.test" },
	]);

	expect(
		await send({ type: MSG.webmcpRevoke, grant: { kind: "scoped", sessionId: FIRST.sessionId, site: "https://example.test", access: "read", source: "prompt" } }),
	).toEqual({ ok: true });
	expect(stores.sessionData[`pwExtScoped:${FIRST.sessionId}`]).toEqual([{ ...live, site: "https://other.test" }]);
	expect(await send({ type: MSG.webmcpRevoke, grant: { kind: "scoped", site: "https://other.test" } })).toEqual({
		ok: false,
		error: "Unknown Web MCP grant.",
	});

	expect(await send({ type: MSG.webmcpRevokeAll })).toEqual({ ok: true });
	expect(Object.keys(stores.sessionData).filter((key) => key.startsWith("pwExtScoped:"))).toEqual([]);
});

describe("sessions that hold access in dg's own browser", () => {
	const held = (always = false) => ({ agent: "claude", askedAt: Date.now() - 1, always: always ? Date.now() - 1 : 0, endedAt: 0, at: Date.now() });
	const sender = (api: ReturnType<typeof bootWithStored>["api"], page: string) => ({ id: api.runtime.id, url: api.runtime.getURL(page) });
	const sendFrom = (listener: ReturnType<typeof bootWithStored>["getOnMessage"], from: Record<string, unknown>) => (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!(listener() as ((m: unknown, s: unknown, r: (value: unknown) => void) => unknown) | undefined)?.(message, from, resolve)) resolve(undefined);
		});

	test("a popup Stop works for a session with no agent group, and still refuses a session that holds nothing", async () => {
		const stop = mock(async (_sessionId: string) => undefined);
		const handler = Object.assign(async () => ({ ok: true, data: { text: "" } }), { stop, stopTab: async () => undefined });
		const { api, getOnMessage } = bootWithStored([], { relayHandlers: { "pw-ext": handler } });
		Object.assign(api.storage.session, { get: mock(async () => ({ [`dgBrowserUse:${FIRST.sessionId}`]: held() })) });
		await settle();
		const send = sendFrom(getOnMessage, sender(api, "popup.html"));
		expect(await send({ type: MSG.pwExtStop, sessionId: "not-driving" })).toEqual({ ok: false, error: "This session drives no agent tab." });
		expect(await send({ type: MSG.pwExtStop, sessionId: FIRST.sessionId })).toEqual({ ok: true });
		expect(stop.mock.calls).toEqual([[FIRST.sessionId]]);
	});

	test("the popup lists them, and no other page can read the list", async () => {
		const { api, getOnMessage } = bootWithStored([]);
		Object.assign(api.storage.session, { get: mock(async () => ({ [`dgBrowserUse:${FIRST.sessionId}`]: held(), unrelated: 1 })) });
		await settle();
		expect(await sendFrom(getOnMessage, sender(api, "popup.html"))({ type: DG_BROWSER_MSG.use })).toEqual({ ok: true, sessions: [{ sessionId: FIRST.sessionId, agent: "claude" }] });
		expect(await sendFrom(getOnMessage, sender(api, "options.html"))({ type: DG_BROWSER_MSG.use })).toBeUndefined();
		expect(await sendFrom(getOnMessage, { id: "other-extension", url: api.runtime.getURL("popup.html") })({ type: DG_BROWSER_MSG.use })).toBeUndefined();
	});

	test("Revoke all ends them", async () => {
		const { remembered, sessionData, session } = webMcpStores();
		sessionData[`dgBrowserUse:${FIRST.sessionId}`] = held();
		sessionData[`dgBrowserUse:${SECOND.sessionId}`] = held();
		const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: remembered });
		Object.assign(api.storage.session, session);
		await settle();
		const send = sendFrom(getOnMessage, sender(api, "popup.html"));
		expect(((await send({ type: DG_BROWSER_MSG.use })) as { sessions: unknown[] }).sessions).toHaveLength(2);
		expect(await send({ type: MSG.webmcpRevokeAll })).toEqual({ ok: true });
		expect(await send({ type: DG_BROWSER_MSG.use })).toEqual({ ok: true, sessions: [] });
	});

	test("Unpair ends the session's access", async () => {
		const local = makeLocalArea(storedPairings(FIRST));
		const { sessionData, session } = webMcpStores();
		sessionData[`dgBrowserUse:${FIRST.sessionId}`] = held();
		sessionData[`dgBrowserUse:${SECOND.sessionId}`] = held();
		const { ask, api, getOnMessage } = bootWithStored([], { local });
		Object.assign(api.storage.session, session);
		await settle();
		await ask({ type: MSG.sessionDisconnect, sessionId: FIRST.sessionId });
		await settle();
		expect(await sendFrom(getOnMessage, sender(api, "popup.html"))({ type: DG_BROWSER_MSG.use })).toEqual({ ok: true, sessions: [{ sessionId: SECOND.sessionId, agent: "claude" }] });
	});

	test("Turn off from the options page ends the sessions that got a login through Always, and no other page can ask", async () => {
		const sessionData: Record<string, unknown> = { [`dgBrowserUse:${FIRST.sessionId}`]: held(true), [`dgBrowserUse:${SECOND.sessionId}`]: held(false) };
		const { api, getOnMessage } = bootWithStored([]);
		Object.assign(api.storage.session, {
			get: mock(async (key: string | null) => (key === null ? { ...sessionData } : { [key]: sessionData[key] })),
			set: mock(async (items: Record<string, unknown>) => void Object.assign(sessionData, items)),
			remove: mock(async (key: string) => void delete sessionData[key]),
		});
		await settle();
		expect(await sendFrom(getOnMessage, sender(api, "popup.html"))({ type: DG_BROWSER_MSG.always, turnOff: true })).toBeUndefined();
		expect(await sendFrom(getOnMessage, sender(api, "options.html"))({ type: DG_BROWSER_MSG.always, turnOff: true })).toEqual({ ok: true, on: false });
		expect(await sendFrom(getOnMessage, sender(api, "popup.html"))({ type: DG_BROWSER_MSG.use })).toEqual({ ok: true, sessions: [{ sessionId: SECOND.sessionId, agent: "claude" }] });
	});
});

test("the popup lists read-only site grants of live sessions and revokes one, a Revoke all removes them", async () => {
	const stores = webMcpStores();
	const live = { site: "https://example.test", access: "read", source: "prompt" };
	stores.sessionData[`pwExtScoped:${FIRST.sessionId}`] = [live, { ...live, site: "https://other.test" }];
	stores.sessionData[`pwExtScoped:${SECOND.sessionId}`] = [live];
	stores.sessionData[`pwExtStopped:${SECOND.sessionId}`] = Date.now();
	const { api, getOnMessage } = bootWithStored([], { rememberedWebMcpGrants: stores.remembered });
	Object.assign(api.storage.session, stores.session);
	await settle();
	const listener = getOnMessage();
	const popup = { id: api.runtime.id, url: api.runtime.getURL("popup.html") };
	const send = (message: Record<string, unknown>) =>
		new Promise<unknown>((resolve) => {
			if (!listener?.(message, popup, resolve)) resolve(undefined);
		});

	const listed = (await send({ type: MSG.webmcpGrantsRequest })) as { grants: unknown[] };
	expect(listed.grants.filter((grant) => (grant as { kind: string }).kind === "scoped")).toEqual([
		{ kind: "scoped", sessionId: FIRST.sessionId, ...live },
		{ kind: "scoped", sessionId: FIRST.sessionId, ...live, site: "https://other.test" },
	]);

	expect(
		await send({ type: MSG.webmcpRevoke, grant: { kind: "scoped", sessionId: FIRST.sessionId, site: "https://example.test", access: "read", source: "prompt" } }),
	).toEqual({ ok: true });
	expect(stores.sessionData[`pwExtScoped:${FIRST.sessionId}`]).toEqual([{ ...live, site: "https://other.test" }]);
	expect(await send({ type: MSG.webmcpRevoke, grant: { kind: "scoped", site: "https://other.test" } })).toEqual({
		ok: false,
		error: "Unknown Web MCP grant.",
	});

	expect(await send({ type: MSG.webmcpRevokeAll })).toEqual({ ok: true });
	expect(Object.keys(stores.sessionData).filter((key) => key.startsWith("pwExtScoped:"))).toEqual([]);
});
