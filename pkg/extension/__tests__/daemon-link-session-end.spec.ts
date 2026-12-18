import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { CHAT_PROTOCOL_VERSION } from "@dg/common";
import {
	type FakeSocket,
	frameEvent as message,
	installDaemonHealthStub,
	makeFakeSocket,
	makeLocalArea,
	makeStorage,
	settle,
} from "./utils/relay-harness";

mock.module("wxt/browser", () => ({ browser: {} }));

const { registerDaemonLink } = await import("@/lib/background");

const KEY = "0123456789abcdef";
const MINUTE_MS = 60 * 1000;
const IDLE_ALARM = "dg-agent-group-idle";

beforeEach(() => {
	installDaemonHealthStub();
});

afterEach(() => {
	mock.restore();
});

type Seed = { binding?: Record<string, unknown>; handed?: number[]; lastActiveAt?: number };

function boot(seed: Seed = {}) {
	const local = makeLocalArea({ [`pwExtGroupSites:${KEY}`]: { sites: ["https://example.com"], at: 1 } });
	const session: Record<string, unknown> = {
		"agentTabs:s1": {
			sessionId: "s1",
			agentIdentity: "claude",
			groupId: 5,
			title: "claude · s1",
			color: "blue",
			...(seed.handed ? { handedTabIds: seed.handed } : {}),
			...(seed.lastActiveAt === undefined ? {} : { lastActiveAt: seed.lastActiveAt }),
		},
		...(seed.binding ? { "agentGroupBinding:s1": seed.binding } : {}),
	};
	const storage = makeStorage(local);
	Object.assign(storage.session, {
		get: mock(async (key: string | null) => (key === null ? { ...session } : { [key]: session[key] })),
		set: mock(async (items: Record<string, unknown>) => void Object.assign(session, items)),
		remove: mock(async (key: string) => void delete session[key]),
	});
	const tabs = new Map<number, number>([[11, 5], [12, 5], [13, 5]]);
	const remove = mock(async (id: number) => void tabs.delete(id));
	const ungroup = mock(async (ids: number[]) => void ids.forEach((id) => tabs.set(id, -1)));
	let onAlarm: ((alarm: { name: string }) => void) | undefined;
	const sockets: FakeSocket[] = [];
	registerDaemonLink({
		browserApi: {
			runtime: {
				onMessage: { addListener: mock(() => undefined) },
				getURL: mock((path: string) => `chrome-extension://test-ext/${path}`),
				sendMessage: mock(() => Promise.resolve(undefined)),
			},
			tabGroups: {
				get: mock(async () => {
					throw new Error("No group");
				}),
				query: mock(async () => []),
				onUpdated: { addListener: () => undefined, removeListener: () => undefined },
			},
			tabs: {
				create: mock(() => Promise.resolve()),
				query: mock(async ({ groupId }: { groupId?: number }) =>
					[...tabs].filter(([, group]) => group === groupId).map(([id]) => ({ id, groupId })),
				),
				remove,
				ungroup,
				onUpdated: { addListener: () => undefined, removeListener: () => undefined },
				onRemoved: { addListener: () => undefined, removeListener: () => undefined },
			},
			storage,
			alarms: {
				create: mock(() => undefined),
				clear: mock(() => Promise.resolve(true)),
				get: mock(async () => undefined),
				onAlarm: { addListener: mock((cb: (alarm: { name: string }) => void) => void (onAlarm = cb)) },
			},
		} as never,
		openSocket: () => {
			const socket = makeFakeSocket();
			sockets.push(socket);
			return socket;
		},
	});
	return {
		local,
		session,
		tabs,
		remove,
		ungroup,
		sockets,
		fireIdle: () => onAlarm?.({ name: IDLE_ALARM }),
	};
}

async function withLocks(run: () => Promise<void>): Promise<void> {
	const original = Object.getOwnPropertyDescriptor(navigator, "locks");
	Object.defineProperty(navigator, "locks", {
		value: { request: <T>(_name: string, task: () => Promise<T>) => task() },
		configurable: true,
	});
	try {
		await run();
	} finally {
		if (original) Object.defineProperty(navigator, "locks", original);
		else Reflect.deleteProperty(navigator, "locks");
	}
}

async function endSession(booted: ReturnType<typeof boot>) {
	await settle();
	const socket = booted.sockets[0] as FakeSocket;
	socket.dispatch("open");
	await settle();
	socket.dispatch("message", message({ type: "session-closed", sessionId: "s1", protocolVersion: CHAT_PROTOCOL_VERSION }));
	await settle();
	await settle();
}

describe("when the daemon sends session-closed", () => {
	test("closes the primary group and drops the sites kept for its key", () =>
		withLocks(async () => {
			const booted = boot({ binding: { groupKey: KEY, groupLabel: "claude · repo" } });
			await endSession(booted);

			expect([...booted.tabs.keys()]).toEqual([]);
			expect(booted.local.data[`pwExtGroupSites:${KEY}`]).toBeUndefined();
			expect(booted.local.data[`agentGroupParked:${KEY}`]).toBeUndefined();
			expect(booted.session["agentTabs:s1"]).toBeUndefined();
		}));

	test("closes a second group and keeps the sites of the primary group", () =>
		withLocks(async () => {
			const booted = boot({ binding: { groupKey: KEY, groupLabel: "claude · repo · 2", secondary: true } });
			await endSession(booted);

			expect([...booted.tabs.keys()]).toEqual([]);
			expect(booted.local.data[`pwExtGroupSites:${KEY}`]).toBeDefined();
		}));

	test("closes the group of a session that has no group key", () =>
		withLocks(async () => {
			const booted = boot();
			await endSession(booted);

			expect([...booted.tabs.keys()]).toEqual([]);
			expect(booted.session["agentTabs:s1"]).toBeUndefined();
		}));

	test("gives a tab the person handed over back and closes the rest", () =>
		withLocks(async () => {
			const booted = boot({ handed: [12] });
			await endSession(booted);

			expect(booted.tabs.get(12)).toBe(-1);
			expect([...booted.tabs.keys()].sort()).toEqual([12]);
			expect(booted.ungroup.mock.calls).toEqual([[[12]]]);
		}));
});

describe("the idle alarm", () => {
	test("closes a group idle for an hour and drops its kept sites", () =>
		withLocks(async () => {
			const booted = boot({ binding: { groupKey: KEY, groupLabel: "claude · repo" }, lastActiveAt: Date.now() - 61 * MINUTE_MS });
			await settle();
			booted.fireIdle();
			await settle();
			await settle();

			expect([...booted.tabs.keys()]).toEqual([]);
			expect(booted.local.data[`pwExtGroupSites:${KEY}`]).toBeUndefined();
		}));

	test("leaves a group active within the hour", () =>
		withLocks(async () => {
			const booted = boot({ lastActiveAt: Date.now() - 30 * MINUTE_MS });
			await settle();
			booted.fireIdle();
			await settle();
			await settle();

			expect([...booted.tabs.keys()].sort()).toEqual([11, 12, 13]);
		}));
});
