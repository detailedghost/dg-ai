import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import type { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, generateSecretKey, getPublicKey, type NostrEvent } from "nostr-tools/pure";
import { publish } from "../../src/phone/chat";
import { PhoneDb } from "../../src/phone/db";
import {
	createPhonePool,
	INBOX_RELAY_CACHE_SECONDS,
	INBOX_RELAY_KIND,
	INBOX_RELAY_PARTIAL_CACHE_SECONDS,
	inboxLookupCache,
	lookupInboxRelays,
} from "../../src/phone/delivery";

const LOOKUP_MS = 400;
const INBOX = "wss://inbox.example";
const LAST = "wss://last.example";

const lookupRelays = async (...args: Parameters<typeof lookupInboxRelays>) => (await lookupInboxRelays(...args)).relays;

let home: string;
let db: PhoneDb;
let now: number;
let servers: Bun.Server<undefined>[];
let pool: ReturnType<typeof createPhonePool>;
let used: string[];

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "phone-inbox-lookup-"));
	now = Math.floor(Date.now() / 1000);
	db = PhoneDb.open(resolveDgPaths({ env: { DG_HOME: home } }), () => now);
	servers = [];
	used = [];
	pool = createPhonePool();
});

afterEach(() => {
	pool.close(used);
	pool.destroy();
	for (const server of servers) server.stop(true);
	db.close();
	rmSync(home, { recursive: true, force: true });
});

const sk = generateSecretKey();
const pubkey = getPublicKey(sk);

function list(relay: string, createdAt: number): NostrEvent {
	return signedList([["relay", relay]], createdAt);
}

function signedList(tags: string[][], createdAt: number): NostrEvent {
	return finalizeEvent({ kind: INBOX_RELAY_KIND, created_at: createdAt, tags, content: "" }, sk);
}

function relay(opts: { event?: NostrEvent; events?: NostrEvent[]; stalls?: boolean; ends?: "closed" | "drop" } = {}): string {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (request, self) => (self.upgrade(request) ? undefined : new Response("", { status: 400 })),
		websocket: {
			message(socket, raw) {
				const [verb, id] = JSON.parse(String(raw)) as [string, string];
				if (verb === "EVENT") return void socket.send(JSON.stringify(["OK", (id as unknown as NostrEvent).id, true, ""]));
				if (verb !== "REQ") return;
				if (opts.ends === "closed") return void socket.send(JSON.stringify(["CLOSED", id, "error: busy"]));
				if (opts.ends === "drop") return socket.close();
				for (const event of opts.events ?? (opts.event ? [opts.event] : [])) socket.send(JSON.stringify(["EVENT", id, event]));
				if (!opts.stalls) socket.send(JSON.stringify(["EOSE", id]));
			},
		},
	});
	servers.push(server);
	return `ws://127.0.0.1:${server.port}`;
}

function closedRelay(): string {
	const url = relay();
	servers.pop()?.stop(true);
	return url;
}

async function lookup(relays: string[]): Promise<string[]> {
	used.push(...relays);
	return lookupRelays(pool, relays, pubkey, inboxLookupCache(db, pubkey, () => now), LOOKUP_MS);
}

const fresh = () => inboxLookupCache(db, pubkey, () => now).read();

describe("inbox relay lookup over sockets", () => {
	it("keeps a full answer for the whole cache time", async () => {
		expect(await lookup([relay({ event: list(INBOX, 100) }), relay()])).toEqual([INBOX]);
		now += INBOX_RELAY_CACHE_SECONDS - 1;
		expect(fresh()).toEqual([INBOX]);
	});

	it("takes the lowest event id of two lists with the same time, in either order", async () => {
		const lists = [list(INBOX, 100), list(LAST, 100)];
		const lowest = lists[0]!.id < lists[1]!.id ? INBOX : LAST;
		for (const events of [lists, [...lists].reverse()]) {
			now += INBOX_RELAY_CACHE_SECONDS;
			expect(await lookup([relay({ events })])).toEqual([lowest]);
		}
	});

	it("uses the list of a fast relay when another relay does not answer in time, and keeps it for a short time", async () => {
		expect(await lookup([relay({ event: list(INBOX, 100) }), relay({ stalls: true })])).toEqual([INBOX]);
		now += INBOX_RELAY_PARTIAL_CACHE_SECONDS - 1;
		expect(fresh()).toEqual([INBOX]);
		now += 1;
		expect(fresh()).toBeUndefined();
	});

	it("uses a list that arrived from a relay that never ends its answer", async () => {
		expect(await lookup([relay({ event: list(INBOX, 100), stalls: true })])).toEqual([INBOX]);
	});

	it("does not keep an empty answer when one relay is down", async () => {
		expect(await lookup([relay(), closedRelay()])).toEqual([]);
		expect(fresh()).toBeUndefined();
	});

	it("keeps an empty answer when every relay gave one", async () => {
		expect(await lookup([relay(), relay()])).toEqual([]);
		expect(fresh()).toEqual([]);
	});

	it("uses a signed list that names no relay, even when another relay does not answer", async () => {
		inboxLookupCache(db, pubkey, () => now - 10 * INBOX_RELAY_CACHE_SECONDS).write([LAST], true);

		expect(await lookup([relay({ event: signedList([], 100) }), relay({ stalls: true })])).toEqual([]);
		expect(fresh()).toEqual([]);
		now += INBOX_RELAY_PARTIAL_CACHE_SECONDS;
		expect(fresh()).toBeUndefined();
	});

	it("falls back to the last known list when no signed list arrived and a relay did not answer", async () => {
		inboxLookupCache(db, pubkey, () => now - 10 * INBOX_RELAY_CACHE_SECONDS).write([LAST], true);

		expect(await lookup([relay(), relay({ stalls: true })])).toEqual([LAST]);
		expect(fresh()).toBeUndefined();
	});

	it("uses the found list when it cannot be saved", async () => {
		const url = relay({ event: list(INBOX, 100) });
		used.push(url);
		const cache = {
			read: () => undefined,
			write: () => {
				throw new Error("database is locked");
			},
			last: () => [LAST],
		};

		expect(await lookupRelays(pool, [url], pubkey, cache, LOOKUP_MS)).toEqual([INBOX]);
	});

	it("falls back to the last known list when no relay answers", async () => {
		inboxLookupCache(db, pubkey, () => now - 10 * INBOX_RELAY_CACHE_SECONDS).write([LAST], true);

		expect(await lookup([relay({ stalls: true }), closedRelay()])).toEqual([LAST]);
		expect(fresh()).toBeUndefined();
	});

	it.each(["read", "last"] as const)("goes on without the cache when its %s step fails", async (broken) => {
		const fail = () => {
			throw new Error("disk I/O error");
		};
		const cache = { read: () => undefined, write: fail, last: () => undefined, [broken]: fail };

		expect(await lookupRelays(pool, [closedRelay()], pubkey, cache, LOOKUP_MS)).toEqual([]);
	});

	it.each([{}, { stalls: true }, { ends: "closed" }, { ends: "drop" }] as const)("leaves no open operation on the relay (%j)", async (opts) => {
		const url = relay(opts);
		const connection = await (pool as unknown as SimplePool).ensureRelay(url);

		expect(await lookup([url])).toEqual([]);

		expect(connection.ongoingOperations).toBe(0);
	});

	it("keeps one copy of an event that several relays repeat", async () => {
		const event = list(INBOX, 100);
		const relays = [relay({ events: [event, event, event] }), relay({ event })];
		used.push(...relays);

		const answer = await pool.queryAnswered?.(relays, { kinds: [INBOX_RELAY_KIND], authors: [pubkey] }, 5_000);

		expect(answer).toMatchObject({ events: [{ id: event.id }], complete: true });
	});

	it("tells an answer of one relay from no answer at all", async () => {
		const healthy = relay({});
		const offline = "ws://127.0.0.1:1";
		used.push(healthy, offline);
		const ask = (relays: string[]) => pool.queryAnswered?.(relays, { kinds: [INBOX_RELAY_KIND], authors: [pubkey] }, 5_000);

		expect(await ask([healthy, offline])).toEqual({ events: [], complete: false, isSilent: false });
		expect(await ask([offline])).toEqual({ events: [], complete: false, isSilent: true });
	});

	it("holds only the newest events of a relay that sends more than the limit", async () => {
		const events = [10, 40, 20, 50, 30].map((at) => list(INBOX, at));
		const url = relay({ events });
		used.push(url);

		const answer = await pool.queryAnswered?.([url], { kinds: [INBOX_RELAY_KIND], authors: [pubkey], limit: 2 }, 5_000);

		expect(answer?.events.map((event) => event.created_at).sort()).toEqual([40, 50]);
	});

	it("uses the signed event after a forged copy with the same id", async () => {
		const event = list(INBOX, 100);
		const forged = { ...event, sig: "0".repeat(128) };

		expect(await lookup([relay({ events: [forged, event] })])).toEqual([INBOX]);
	});

	it("sends on a healthy relay when an old inbox relay never ends its handshake", async () => {
		const healthy = relay();
		const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
		const stalled = `ws://127.0.0.1:${silent.port}`;
		used.push(healthy, stalled);
		const event = finalizeEvent({ kind: 1059, created_at: 100, tags: [], content: "" }, sk);
		try {
			const report = await Promise.race([
				publish(pool, [healthy, stalled], event, { confirmMs: 5_000, firstOkGraceMs: 0 }),
				Bun.sleep(20_000).then(() => undefined),
			]);

			expect(report?.ok).toEqual([healthy]);
		} finally {
			silent.stop(true);
		}
	}, 30_000);
});
