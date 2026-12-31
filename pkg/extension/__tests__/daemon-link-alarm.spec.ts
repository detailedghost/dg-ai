import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
	type FakeSocket,
	installDaemonHealthStub,
	makeFakeSocket,
	makeStorage,
	makeLocalArea,
	settle,
} from "./utils/relay-harness";

mock.module("wxt/browser", () => ({ browser: {} }));

const { registerDaemonLink } = await import("@/lib/background");

const ALARM_NAME = "dg-link-retry";

beforeEach(() => {
	installDaemonHealthStub();
});

afterEach(() => {
	mock.restore();
});

function bootLink() {
	const sockets: FakeSocket[] = [];
	let onAlarm: ((alarm: { name: string }) => void) | undefined;
	const alarms = {
		create: mock((_name: string, _info: { periodInMinutes: number }) => undefined),
		clear: mock((_name: string) => Promise.resolve(true)),
		onAlarm: {
			addListener: mock((cb: (alarm: { name: string }) => void) => {
				onAlarm = cb;
			}),
		},
	};
	const api = {
		runtime: {
			onMessage: { addListener: mock(() => undefined) },
			getURL: mock((path: string) => `chrome-extension://test-ext/${path}`),
			sendMessage: mock(() => Promise.resolve(undefined)),
		},
		tabGroups: { onUpdated: { addListener: () => undefined, removeListener: () => undefined } },
		tabs: { create: mock(() => Promise.resolve()), onUpdated: { addListener: () => undefined, removeListener: () => undefined }, onRemoved: { addListener: () => undefined, removeListener: () => undefined } },
		storage: makeStorage(makeLocalArea()),
		alarms,
	};
	registerDaemonLink({
		browserApi: api as never,
		openSocket: () => {
			const socket = makeFakeSocket();
			sockets.push(socket);
			return socket;
		},
	});
	return { sockets, alarms, fire: (name = ALARM_NAME) => onAlarm?.({ name }) };
}

test("arms a 30 second alarm while no link socket is admitted", async () => {
	const { alarms } = bootLink();
	await settle();

	expect(alarms.create).toHaveBeenCalledWith(ALARM_NAME, {
		periodInMinutes: 0.5,
	});
});

test("clears the alarm once the link is admitted", async () => {
	const { sockets, alarms } = bootLink();
	await settle();

	sockets[0]?.dispatch("open");
	await settle();

	expect(alarms.clear).toHaveBeenCalledWith(ALARM_NAME);
});

test("arms the alarm again when the link drops", async () => {
	const { sockets, alarms } = bootLink();
	await settle();
	sockets[0]?.dispatch("open");
	await settle();
	alarms.create.mockClear();

	sockets[0]?.dispatch("close");
	await settle();

	expect(alarms.create).toHaveBeenCalledWith(ALARM_NAME, {
		periodInMinutes: 0.5,
	});
});

test("retries the link open when the alarm fires while disconnected", async () => {
	const { sockets, fire } = bootLink();
	await settle();
	const before = sockets.length;

	fire();
	await settle();

	expect(sockets.length).toBe(before + 1);
});

test("ignores an alarm with another name and an alarm that fires while connected", async () => {
	const { sockets, fire } = bootLink();
	await settle();
	sockets[0]?.dispatch("open");
	await settle();
	const before = sockets.length;

	fire("other");
	fire();
	await settle();

	expect(sockets.length).toBe(before);
});

const PRUNE_ALARM = "dg-agent-group-prune";
const DAY_MS = 24 * 60 * 60 * 1000;

function bootWithParked(parkedAt: number, existingAlarm?: { name: string }) {
	const local = makeLocalArea({
		"agentGroupParked:0123456789abcdef": {
			groupKey: "0123456789abcdef",
			groupId: 77,
			title: "claude · repo",
			color: "blue",
			parkedAt,
		},
		"pwExtGroupSites:0123456789abcdef": { sites: ["https://example.com"], at: parkedAt },
		"agentGroupPhi:0123456789abcdef:https://phi.test": { at: parkedAt },
		"agentGroupPhi:fedcba9876543210:https://phi.test": { at: parkedAt },
	});
	let onAlarm: ((alarm: { name: string }) => void) | undefined;
	const alarms = {
		create: mock((_name: string, _info: { periodInMinutes: number }) => undefined),
		clear: mock((_name: string) => Promise.resolve(true)),
		get: mock(async (name: string) => (existingAlarm?.name === name ? existingAlarm : undefined)),
		onAlarm: { addListener: mock((cb: (alarm: { name: string }) => void) => void (onAlarm = cb)) },
	};
	const storage = makeStorage(local);
	Object.assign(storage.session, { get: mock(async () => ({})) });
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
				query: mock(async () => []),
				onUpdated: { addListener: () => undefined, removeListener: () => undefined },
				onRemoved: { addListener: () => undefined, removeListener: () => undefined },
			},
			storage,
			alarms,
		} as never,
		openSocket: () => makeFakeSocket(),
	});
	return { local, alarms, fire: (name: string) => onAlarm?.({ name }) };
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

test("arms a daily alarm that prunes parked tab groups", async () => {
	const { alarms } = bootWithParked(Date.now());
	await settle();

	expect(alarms.create).toHaveBeenCalledWith(PRUNE_ALARM, { periodInMinutes: 24 * 60 });
});

test("the daily alarm drops a parked group older than 7 days and its kept sites", () =>
	withLocks(async () => {
		const { local, fire } = bootWithParked(Date.now() - 8 * DAY_MS);
		await settle();
		fire(PRUNE_ALARM);
		await settle();
		await settle();

		expect(local.data["agentGroupParked:0123456789abcdef"]).toBeUndefined();
		expect(local.data["pwExtGroupSites:0123456789abcdef"]).toBeUndefined();
		expect(local.data["agentGroupPhi:0123456789abcdef:https://phi.test"]).toBeUndefined();
	}));

test("the daily alarm keeps the PHI flag of a group that is parked, however old the flag is", () =>
	withLocks(async () => {
		const { local, fire } = bootWithParked(Date.now() - 2 * DAY_MS);
		local.data["agentGroupPhi:0123456789abcdef:https://phi.test"] = { at: Date.now() - 400 * DAY_MS };
		await settle();
		fire(PRUNE_ALARM);
		await settle();
		await settle();

		expect(local.data["agentGroupPhi:0123456789abcdef:https://phi.test"]).toBeDefined();
	}));

test("the daily alarm keeps a parked group used within 7 days", () =>
	withLocks(async () => {
		const { local, fire } = bootWithParked(Date.now() - 2 * DAY_MS);
		await settle();
		fire(PRUNE_ALARM);
		await settle();
		await settle();

		expect(local.data["agentGroupParked:0123456789abcdef"]).toBeDefined();
		expect(local.data["pwExtGroupSites:0123456789abcdef"]).toBeDefined();
	}));

test("the link retry alarm does not prune", () =>
	withLocks(async () => {
		const { local, fire } = bootWithParked(Date.now() - 8 * DAY_MS);
		await settle();
		fire(ALARM_NAME);
		await settle();

		expect(local.data["agentGroupParked:0123456789abcdef"]).toBeDefined();
	}));

test("keeps the daily prune alarm's schedule when the alarm already exists", async () => {
	const { alarms } = bootWithParked(Date.now(), { name: PRUNE_ALARM });
	await settle();

	expect(alarms.create).not.toHaveBeenCalledWith(PRUNE_ALARM, expect.anything());
});

test("arms no prune alarm where the browser cannot report existing alarms", async () => {
	const { alarms } = bootLink();
	await settle();

	expect(alarms.create).not.toHaveBeenCalledWith(PRUNE_ALARM, expect.anything());
});
