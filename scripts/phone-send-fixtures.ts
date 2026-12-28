import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { hexToBytes } from "@noble/hashes/utils.js";
import { getPublicKey, nip17, nip19, type NostrEvent } from "nostr-tools";
import { publish, type PhonePool } from "../pkg/dg-agent/src/phone/chat";
import { phoneSay, phoneThreadNew, type PhoneDeps } from "../pkg/dg-agent/src/phone/commands";
import { canonicalRelay, INBOX_RELAY_CACHE_SECONDS, inboxLookupCache, lookupInboxRelays, publishRelaySet, relaysFromInboxEvent } from "../pkg/dg-agent/src/phone/delivery";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";
import type { KeyClient } from "../pkg/dg-agent/src/phone/keys";
import { addContact, writeInboxRelayCache, writeRelays } from "../pkg/dg-agent/src/phone/store";
import { createFakePool, type FakePool } from "../pkg/dg-agent/__tests__/phone/fake-pool";
import { hex, pubOf, rumorOf, type Seeds, seedsFor, sealOf, signed, wrapOf } from "./phone-fixtures";

const NOW = 1_800_000_000;
const KIND_INBOX = 10050;
const LOOKUP_MS = 50;
const SELF_LABEL = "send:self";
const PUBLISH_CONFIRM_MS = 600;
const PUBLISH_GRACE_MS = 200;
const CLOCK = "<clock>";
const WRAP_ID = "<wrap-id>";
const RUMOR_ID = "<rumor-id>";

type Tags = string[][];

const secretOf = (label: string): string => hex(`phone:send:${label}`);
const npubOfSecret = (secret: string): string => nip19.npubEncode(pubOf(secret));

function inboxEvent(authorLabel: string, relays: string[], createdAt: number, aux: string, extraTags: Tags = []): NostrEvent {
	const secret = secretOf(authorLabel);
	return signed(
		{ kind: KIND_INBOX, content: "", created_at: createdAt, tags: [...relays.map((relay) => ["relay", relay]), ...extraTags] },
		secret,
		hex(`phone:send:aux:${aux}`),
	) as unknown as NostrEvent;
}

function withTempDb<T>(run: (db: PhoneDb, home: string) => T | Promise<T>): Promise<T> {
	const home = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "dg-send-fixture-"));
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	const db = PhoneDb.open(paths, () => NOW);
	return Promise.resolve(run(db, home)).finally(() => {
		db.close();
		rmSync(home, { recursive: true, force: true });
	});
}

const cacheText = (db: PhoneDb): string | null => {
	const value = db.get<unknown>("inbox_relays");
	return value === undefined ? null : JSON.stringify(value);
};

function canonicalVectors() {
	const inputs = [
		"wss://relay.example",
		"wss://relay.example/",
		"wss://RELAY.Example",
		"wss://relay.example:443",
		"wss://relay.example:8443/path/",
		"wss://relay.example/a//b",
		"wss://relay.example/ws?x=1&a=2",
		"wss://relay.example/#frag",
		"wss://relay.example/ws/#frag",
		"ws://relay.example",
		"https://relay.example",
		"relay.example",
		"wss://",
		"wss://relay_example",
		"wss://relay.example/with space",
		"wss://user@relay.example",
		"wss://user@relay.example/ws",
		"WSS://Relay.Example/Ws",
		"wss:relay.example",
		"wss:///relay.example",
		"wss://relay.example/a/../b",
		"wss://relay.example/a/./b/",
		"wss://relay.example//",
		"wss://relay.example/?",
		"wss://relay.example/ws?",
		"wss://relay.example/?k=v",
		"wss://relay.example:0443",
		"wss://relay.example:65535",
		"wss://relay.example:65536",
		"wss://relay.example:",
		"wss://relay.example/a\\b",
		"wss://relay.example/caf\u00e9",
		"wss://relay.example/ws?q=a b&r=\"x\"",
		"wss://relay.example/\"quoted\"",
		"wss://relay.example/%7Efoo",
		"wss://relay.example\n/ws",
		"  wss://relay.example  ",
		"wss://[::1]",
		"wss://1.2.3.4:7447",
		"wss://127.1",
		"wss://2130706433",
		"wss://0x7f.0.0.1",
		"wss://0177.0.0.1",
		"wss://0X7F000001:8443",
		"wss://1.2.3.4.5",
		"wss://256.1.1.1",
		"wss://1.2.3.4.",
		"wss://1.2.3.04",
		"wss://1.2.3.4a",
		"wss://0x",
		"wss://b\u00fccher.example",
		"wss://B\u00dcCHER.Example:8443/ws",
		"wss://\u4e2d\u6587.example",
		"wss://caf\u00e9.example/caf\u00e9",
		"",
		"wss://%72elay.example",
		"wss://relay%2Eexample",
		"wss://b%C3%BCcher.example",
		"wss://relay%2Fexample",
		"wss://relay%zz.example",
		"wss://relay%.example",
		"wss://relay%25.example",
		"wss://%31.2.3.4",
		"wss://relay%00.example",
		"wss://%ff.example",
		"wss://xn--bcher-kva.example",
		"wss://XN--BCHER-KVA.example",
		"wss://xn--zzzzzzz.example",
		"wss://xn--relay.example",
		`wss://${"a".repeat(64)}.example`,
		`wss://${`${"a".repeat(60)}.`.repeat(5)}example`,
		"wss://\uff52\uff45lay.example",
		"wss://relay\u3002example",
		"wss://re\u00adlay.example",
		"wss://stra\u00dfe.example",
		"wss://\u03c2.example",
		"wss://a..example",
		"wss://.example",
		"wss://b\u00fccher.example.",
		"wss://-relay.example",
		"wss://ab--c.example",
		"wss://b\u00fc--c.example",
		"wss://\u0130.example",
		"wss://e\u0301.example",
		"wss://\ud83d\ude00.example",
		"wss://\u200d.example",
		"wss://relay\u2024example",
		"wss://\u2460.example",
		"wss://re%6Cay.example:%34",
		"wss://relay%3A8443.example",
		"wss://us%65r@relay.example",
		"wss://relay%20.example",
		"wss://%6Clocalhost",
		"wss://relay.example%2F",
		"wss://\u212a.example",
		"wss://1.2.3.%34",
		"wss://\uff11.2.3.4",
		"wss://xn--fa-hia.example",
		"wss://xn--strae-oqa.example",
		"wss://xn--Bcher-kva.example",
		"wss://a%5fb.example",
		"wss://a_b.example",
	];
	return { source: "canonicalRelay from pkg/dg-agent/src/phone/delivery.ts", rows: inputs.map((input) => ({ input, output: canonicalRelay(input) ?? null })) };
}

function relaySetVectors() {
	const r = (n: number): string => `wss://r${n}.example`;
	const many = Array.from({ length: 14 }, (_, i) => r(i + 1));
	const cases: { name: string; inbox: string[]; card: string[]; own: string[] }[] = [
		{ name: "all-empty", inbox: [], card: [], own: [] },
		{ name: "card-and-own", inbox: [], card: [r(1), r(2)], own: [r(3)] },
		{ name: "inbox-first", inbox: [r(9)], card: [r(1)], own: [r(3)] },
		{ name: "duplicates-collapse", inbox: [r(1), r(1)], card: [r(1), r(2)], own: [r(2), r(3)] },
		{ name: "own-equals-card-keeps-next-own", inbox: [], card: [r(1)], own: [r(1), r(2)] },
		{ name: "inbox-fills-cap-card-and-own-kept", inbox: many, card: [r(20), r(21)], own: [r(30), r(31)] },
		{ name: "inbox-fills-cap-no-own", inbox: many, card: [r(20)], own: [] },
		{ name: "inbox-fills-cap-no-card", inbox: many, card: [], own: [r(30)] },
		{ name: "cap-by-card-and-own", inbox: [], card: many, own: [r(30), r(31)] },
		{ name: "non-wss-dropped", inbox: ["ws://plain.example", r(1)], card: ["https://x.example", r(2)], own: ["bad", r(3)] },
		{ name: "canonical-forms-collapse", inbox: ["wss://R1.example/", "wss://r1.example:443"], card: [r(1)], own: [r(2)] },
		{ name: "protected-card-is-first-canonical", inbox: [r(8)], card: ["nope", r(1)], own: [r(2)] },
	];
	return {
		source: "publishRelaySet from pkg/dg-agent/src/phone/delivery.ts",
		rows: cases.map((item) => ({ ...item, relays: publishRelaySet(item) })),
	};
}

function inboxEventVectors() {
	const rows = [
		{ name: "two-relays", tags: [["relay", "wss://a.example"], ["relay", "wss://b.example"]] },
		{ name: "other-tags-ignored", tags: [["d", "x"], ["relay", "wss://a.example"], ["r", "wss://z.example"]] },
		{ name: "duplicates-and-bad", tags: [["relay", "wss://a.example/"], ["relay", "wss://a.example"], ["relay", "ws://c.example"], ["relay"]] },
		{ name: "none", tags: [] as Tags },
	];
	return rows.map((row) => ({
		name: row.name,
		tags: row.tags,
		relays: relaysFromInboxEvent({ kind: KIND_INBOX, tags: row.tags, content: "", created_at: NOW, pubkey: "", id: "", sig: "" }),
	}));
}

type LookupCase = {
	name: string;
	relays: string[];
	author: string;
	cacheBefore?: { relays: string[]; at: number };
	events?: { author: string; relays: string[]; createdAt: number; aux: string; extraTags?: Tags; tamper?: boolean }[];
	pool?: "hang" | "throw" | "partial";
};

async function lookupVectors() {
	const cases: LookupCase[] = [
		{ name: "hit", relays: ["wss://a.example"], author: "peer", cacheBefore: { relays: ["wss://cached.example"], at: NOW - 5 } },
		{ name: "hit-empty-list", relays: ["wss://a.example"], author: "peer", cacheBefore: { relays: [], at: NOW - 5 } },
		{ name: "stale-just-inside", relays: ["wss://a.example"], author: "peer", cacheBefore: { relays: ["wss://cached.example"], at: NOW - INBOX_RELAY_CACHE_SECONDS + 1 } },
		{
			name: "stale-at-ttl",
			relays: ["wss://a.example"],
			author: "peer",
			cacheBefore: { relays: ["wss://cached.example"], at: NOW - INBOX_RELAY_CACHE_SECONDS },
			events: [{ author: "peer", relays: ["wss://fresh.example"], createdAt: NOW - 10, aux: "stale" }],
		},
		{ name: "miss-found", relays: ["wss://a.example"], author: "peer", events: [{ author: "peer", relays: ["wss://inbox.example", "wss://inbox2.example"], createdAt: NOW - 10, aux: "found" }] },
		{
			name: "miss-newest-wins",
			relays: ["wss://a.example"],
			author: "peer",
			events: [
				{ author: "peer", relays: ["wss://old.example"], createdAt: NOW - 100, aux: "old" },
				{ author: "peer", relays: ["wss://new.example"], createdAt: NOW - 10, aux: "new" },
			],
		},
		{ name: "miss-nothing", relays: ["wss://a.example"], author: "peer" },
		{ name: "miss-wrong-author", relays: ["wss://a.example"], author: "peer", events: [{ author: "other", relays: ["wss://x.example"], createdAt: NOW - 10, aux: "wrong" }] },
		{ name: "miss-bad-signature", relays: ["wss://a.example"], author: "peer", events: [{ author: "peer", relays: ["wss://x.example"], createdAt: NOW - 10, aux: "forged", tamper: true }] },
		{
			name: "miss-non-wss-and-duplicates",
			relays: ["wss://a.example"],
			author: "peer",
			events: [{ author: "peer", relays: ["wss://in.example/", "wss://in.example", "ws://plain.example", "wss://q.example/ws?b=2&a=1"], createdAt: NOW - 10, aux: "forms" }],
		},
		{ name: "timeout", relays: ["wss://a.example"], author: "peer", pool: "hang" },
		{ name: "pool-throws", relays: ["wss://a.example"], author: "peer", pool: "throw" },
		{ name: "timeout-keeps-last-known", relays: ["wss://a.example"], author: "peer", pool: "hang", cacheBefore: { relays: ["wss://last.example"], at: NOW - 86_400 } },
		{ name: "pool-throws-keeps-last-known", relays: ["wss://a.example"], author: "peer", pool: "throw", cacheBefore: { relays: ["wss://last.example"], at: NOW - 86_400 } },
		{
			name: "partial-found",
			relays: ["wss://a.example", "wss://b.example"],
			author: "peer",
			pool: "partial",
			events: [{ author: "peer", relays: ["wss://inbox.example"], createdAt: NOW - 10, aux: "partial" }],
		},
		{
			name: "partial-list-names-no-relay-keeps-last-known",
			relays: ["wss://a.example", "wss://b.example"],
			author: "peer",
			pool: "partial",
			events: [{ author: "peer", relays: [], createdAt: NOW - 10, aux: "partial-empty" }],
			cacheBefore: { relays: ["wss://last.example"], at: NOW - INBOX_RELAY_CACHE_SECONDS },
		},
		{ name: "partial-nothing", relays: ["wss://a.example", "wss://b.example"], author: "peer", pool: "partial" },
		{
			name: "partial-nothing-keeps-last-known",
			relays: ["wss://a.example", "wss://b.example"],
			author: "peer",
			pool: "partial",
			cacheBefore: { relays: ["wss://last.example"], at: NOW - INBOX_RELAY_CACHE_SECONDS },
		},
		{ name: "no-relays", relays: [], author: "peer" },
	];
	const rows = [];
	for (const item of cases) {
		const row = await withTempDb(async (db) => {
			const pubkey = pubOf(secretOf(item.author));
			const other = pubOf(secretOf("other"));
			const seeded = { [other]: { relays: ["wss://kept.example", "wss://also.example?x=1&y=2"], at: NOW - 3 } };
			const before = { ...seeded, ...(item.cacheBefore ? { [pubkey]: item.cacheBefore } : {}) };
			db.set("inbox_relays", before);
			const stored = (item.events ?? []).map((ev) => {
				const built = inboxEvent(ev.author, ev.relays, ev.createdAt, ev.aux, ev.extraTags);
				return ev.tamper ? { ...built, content: "tampered" } : built;
			});
			const queries: { relays: string[]; filter: unknown }[] = [];
			const pool = {
				querySync: async (relays: string[], filter: unknown) => {
					queries.push({ relays, filter });
					if (item.pool === "hang") return new Promise<NostrEvent[]>(() => {});
					if (item.pool === "throw") throw new Error("relay exploded");
					return stored;
				},
				...(item.pool === "partial"
					? {
							queryAnswered: async (relays: string[], filter: unknown) => {
								queries.push({ relays, filter });
								return { events: stored, complete: false };
							},
						}
					: {}),
			} as unknown as PhonePool;
			const cacheBefore = cacheText(db);
			const result = await lookupInboxRelays(
				pool,
				item.relays,
				pubkey,
				inboxLookupCache(db, pubkey, () => NOW),
				LOOKUP_MS,
			);
			return {
				name: item.name,
				relays: item.relays,
				author: item.author,
				timeoutMs: LOOKUP_MS,
				events: stored,
				pooled: item.pool ?? null,
				cacheBefore,
				result: result.relays,
				current: result.current,
				queries,
				cacheAfter: cacheText(db),
			};
		});
		rows.push(row);
	}
	return {
		source: "lookupInboxRelays with its cache functions over a PhoneDb; the cache setting is one JSON object shared by every pubkey",
		nowSeconds: NOW,
		ttlSeconds: INBOX_RELAY_CACHE_SECONDS,
		rows,
	};
}

type Behavior = { at: number; result: "ok" | "hang" | string };
type PublishCase = {
	name: string;
	relays: string[];
	behavior: Record<string, Behavior>;
	found?: string[];
	firstOkFrom?: string[];
	grace: boolean;
};

async function publishVectors() {
	const a = "wss://a.example";
	const b = "wss://b.example";
	const c = "wss://c.example";
	const own = "wss://own.example";
	const cases: PublishCase[] = [
		{ name: "grace-cuts-the-slow-relay", relays: [a, b], behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 450, result: "ok" } }, grace: true },
		{ name: "slow-ok-inside-grace", relays: [a, b], behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 60, result: "ok" } }, grace: true },
		{ name: "hanging-relay-is-grace-not-req", relays: [a, b], behavior: { [a]: { at: 10, result: "ok" }, [b]: { at: 0, result: "hang" } }, found: [b], grace: true },
		{
			name: "own-relay-ok-does-not-start-grace",
			relays: [own, a],
			behavior: { [own]: { at: 0, result: "ok" }, [a]: { at: 350, result: "ok" } },
			firstOkFrom: [a],
			grace: true,
		},
		{
			name: "empty-first-ok-from-keeps-full-wait-and-req",
			relays: [a, b],
			behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 0, result: "hang" } },
			found: [b],
			firstOkFrom: [],
			grace: true,
		},
		{ name: "no-ok-waits-full-window", relays: [a, b], behavior: { [a]: { at: 0, result: "blocked: no" }, [b]: { at: 0, result: "hang" } }, grace: true },
		{ name: "all-rejected", relays: [a, b], behavior: { [a]: { at: 0, result: "blocked: no" }, [b]: { at: 20, result: "rate-limited:\nslow down" } }, grace: true },
		{ name: "reject-after-first-ok", relays: [a, b], behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 20, result: "denied" } }, grace: true },
		{ name: "full-mode-all-ok", relays: [a, b], behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 450, result: "ok" } }, grace: false },
		{ name: "full-mode-hang-found-by-id", relays: [a, b], behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 0, result: "hang" } }, found: [b], grace: false },
		{ name: "full-mode-hang-not-found", relays: [a, b], behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 0, result: "hang" } }, grace: false },
		{
			name: "three-relays-two-cut",
			relays: [a, b, c],
			behavior: { [a]: { at: 0, result: "ok" }, [b]: { at: 450, result: "ok" }, [c]: { at: 0, result: "hang" } },
			grace: true,
		},
	];
	const rows = [];
	for (const item of cases) {
		const seen: string[] = [];
		const pool = {
			publish: (relays: string[]) =>
				relays.map(
					(relay) =>
						new Promise<string>((resolve, reject) => {
							const plan = item.behavior[relay] as Behavior;
							if (plan.result === "hang") return;
							setTimeout(() => (plan.result === "ok" ? resolve("") : reject(new Error(plan.result))), plan.at);
						}),
				),
			querySync: async (relays: string[]) => {
				seen.push(...relays);
				return (item.found ?? []).includes(relays[0] as string) ? [{ id: "e".repeat(64) }] : [];
			},
		} as unknown as PhonePool;
		const event = { id: "e".repeat(64), kind: 1059, tags: [], content: "", created_at: NOW, pubkey: "", sig: "" } as NostrEvent;
		const report = await publish(pool, item.relays, event, {
			confirmMs: PUBLISH_CONFIRM_MS,
			reqTimeoutMs: 100,
			...(item.grace ? { firstOkGraceMs: PUBLISH_GRACE_MS } : {}),
			...(item.firstOkFrom ? { firstOkFrom: item.firstOkFrom } : {}),
		});
		rows.push({
			name: item.name,
			relays: item.relays,
			behavior: item.behavior,
			found: item.found ?? [],
			firstOkFrom: item.firstOkFrom ?? null,
			graceMs: item.grace ? PUBLISH_GRACE_MS : null,
			confirmMs: PUBLISH_CONFIRM_MS,
			reqMs: 100,
			queried: seen,
			report,
		});
	}
	return { source: "publish from pkg/dg-agent/src/phone/chat.ts with scripted relay timings; times are milliseconds", rows };
}

type Contact = { handle: string; relays: string[] };
type Scenario = {
	name: string;
	own: string[];
	contacts: Contact[];
	cache?: Record<string, { relays: string[]; at: number }>;
	inbox?: { contact: string; relays: string[] }[];
	hangLookup?: boolean;
	accepting: string[] | "all";
	group?: { handle: string; members: string[]; subject?: string };
	say: { target: string; text: string; as?: string };
};

const contactSecret = (handle: string): string => secretOf(`peer:${handle}`);

const SCENARIOS: Scenario[] = [
	{ name: "one-to-one", own: ["wss://own.example"], contacts: [{ handle: "velora", relays: ["wss://a.example"] }], accepting: "all", say: { target: "+velora", text: "hello there" } },
	{
		name: "ext-route",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		accepting: "all",
		say: { target: "+velora/merc", text: "to merc", as: "kit" },
	},
	{
		name: "from-ext-only",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		accepting: "all",
		say: { target: "+velora", text: "from kit", as: "kit" },
	},
	{
		name: "room-of-3",
		own: ["wss://own.example"],
		contacts: [
			{ handle: "velora", relays: ["wss://a.example"] },
			{ handle: "tamsin", relays: ["wss://b.example"] },
		],
		accepting: "all",
		group: { handle: "#ops", members: ["velora", "tamsin"], subject: "standup" },
		say: { target: "#ops", text: "morning all", as: "kit" },
	},
	{
		name: "room-one-behind",
		own: ["wss://own.example"],
		contacts: [
			{ handle: "velora", relays: ["wss://a.example"] },
			{ handle: "tamsin", relays: ["wss://b.example"] },
		],
		accepting: ["wss://a.example"],
		group: { handle: "#ops", members: ["velora", "tamsin"], subject: "standup" },
		say: { target: "#ops", text: "anyone there" },
	},
	{
		name: "room-one-peer-no-subject",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		accepting: "all",
		group: { handle: "#pair", members: ["velora"] },
		say: { target: "#pair", text: "two of us" },
	},
	{
		name: "all-relays-reject",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		accepting: [],
		say: { target: "+velora", text: "nobody takes this" },
	},
	{
		name: "lookup-miss",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		accepting: "all",
		say: { target: "+velora", text: "miss" },
	},
	{
		name: "lookup-hit",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		cache: { velora: { relays: ["wss://cached-inbox.example"], at: NOW - 30 } },
		accepting: "all",
		say: { target: "+velora", text: "hit" },
	},
	{
		name: "lookup-found",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		inbox: [{ contact: "velora", relays: ["wss://inbox-one.example", "wss://inbox-two.example"] }],
		accepting: "all",
		say: { target: "+velora", text: "found" },
	},
	{
		name: "lookup-timeout",
		own: ["wss://own.example"],
		contacts: [{ handle: "velora", relays: ["wss://a.example"] }],
		hangLookup: true,
		accepting: "all",
		say: { target: "+velora", text: "timeout" },
	},
	{ name: "no-contact", own: ["wss://own.example"], contacts: [], accepting: "all", say: { target: "+nobody", text: "hi" } },
	{ name: "no-group", own: ["wss://own.example"], contacts: [{ handle: "velora", relays: ["wss://a.example"] }], accepting: "all", say: { target: "#ghost", text: "hi" } },
];

type Opened = { kind: number; content: string; tags: Tags; pubkey: string; created_at: number | typeof CLOCK; id: string };

async function runScenario(item: Scenario) {
	return withTempDb(async (db, home) => {
		const selfSecret = secretOf(SELF_LABEL);
		db.putKey({ id: "default", nsec: nip19.nsecEncode(hexToBytes(selfSecret)), in_store: 0 });
		writeRelays(db, item.own);
		const secrets = new Map<string, string>([[pubOf(selfSecret), selfSecret]]);
		for (const contact of item.contacts) {
			const secret = contactSecret(contact.handle);
			secrets.set(pubOf(secret), secret);
			addContact(db, { npub: npubOfSecret(secret), handle: contact.handle, relays: contact.relays, keyId: "default", addedAt: NOW, via: "accept" });
		}
		for (const [handle, entry] of Object.entries(item.cache ?? {})) {
			writeInboxRelayCache(db, pubOf(contactSecret(handle)), entry.relays, entry.at);
		}
		const pool: FakePool = createFakePool(item.accepting);
		for (const [index, entry] of (item.inbox ?? []).entries()) {
			const secret = contactSecret(entry.contact);
			pool.events.push(
				signed(
					{ kind: KIND_INBOX, content: "", created_at: NOW - 20 - index, tags: entry.relays.map((relay) => ["relay", relay]) },
					secret,
					hex(`phone:send:aux:scenario:${item.name}:${index}`),
				) as unknown as NostrEvent,
			);
		}
		const inboxEvents = [...pool.events];
		const lookups: { relays: string[]; filter: unknown }[] = [];
		const sends: { relays: string[]; event: NostrEvent }[] = [];
		const innerQuery = pool.querySync.bind(pool);
		const innerPublish = pool.publish.bind(pool);
		pool.querySync = async (relays, filter, params) => {
			lookups.push({ relays, filter });
			if (item.hangLookup) return new Promise<NostrEvent[]>(() => {});
			return innerQuery(relays, filter, params);
		};
		pool.publish = (relays, event) => {
			sends.push({ relays, event });
			return innerPublish(relays, event);
		};
		const out: string[] = [];
		const deps: PhoneDeps = {
			paths: resolveDgPaths({ env: { DG_HOME: home } }),
			db,
			createPool: () => ({ ...pool, close: () => {} }),
			write: (text) => out.push(text),
			readStdin: async () => undefined,
			now: () => NOW,
			sessionClient: async () => undefined,
			grantClient: (): KeyClient => {
				throw new Error("no grant in file-mode fixtures");
			},
		};
		if (item.group) {
			await phoneThreadNew(item.group.handle, item.group.members.map((handle) => `+${handle}`), item.group.subject === undefined ? {} : { subject: item.group.subject }, deps);
			out.length = 0;
		}
		let error: { message: string; exitCode: number } | null = null;
		try {
			await phoneSay(item.say.target, item.say.text, deps, item.say.as === undefined ? {} : { as: item.say.as });
		} catch (err) {
			const failure = err as { message: string; exitCode?: number };
			error = { message: failure.message, exitCode: failure.exitCode ?? 1 };
		}
		const wrapIds = sends.map((sent) => sent.event.id);
		const normalize = (value: unknown): unknown => {
			let text = JSON.stringify(value);
			for (const id of wrapIds) text = text.split(id).join(WRAP_ID);
			return JSON.parse(text);
		};
		const opened = sends.map((sent): Opened => {
			const target = sent.event.tags.find((tag) => tag[0] === "p")?.[1] as string;
			const rumor = nip17.unwrapEvent(sent.event as never, hexToBytes(secrets.get(target) as string)) as unknown as Opened & { created_at: number };
			if (getPublicKey(hexToBytes(selfSecret)) !== rumor.pubkey) throw new Error(`scenario ${item.name}: rumor is not from the sender`);
			const clocked = rumor.created_at !== NOW;
			return { kind: rumor.kind, content: rumor.content, tags: rumor.tags, pubkey: rumor.pubkey, created_at: clocked ? CLOCK : rumor.created_at, id: clocked ? RUMOR_ID : rumor.id };
		});
		const rows = db.recentMessages(20);
		return {
			name: item.name,
			setup: {
				ownRelays: item.own,
				selfSecret,
				contacts: item.contacts.map((contact) => ({ ...contact, secret: contactSecret(contact.handle) })),
				cache: item.cache ?? null,
				inbox: item.inbox ?? null,
				inboxEvents,
				hangLookup: item.hangLookup ?? false,
				accepting: item.accepting,
				group: item.group ?? null,
				say: item.say,
				now: NOW,
			},
			result: {
				stdout: normalize(out.join("").trim() === "" ? [] : out.join("").trim().split("\n").map((line) => JSON.parse(line))),
				error,
				lookups: lookups.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
				sends: sends
					.map((sent, index) => ({ relays: sent.relays, kind: sent.event.kind, to: sent.event.tags.find((tag) => tag[0] === "p")?.[1] as string, rumor: opened[index] as Opened }))
					.sort((left, right) => left.to.localeCompare(right.to)),
				rows: normalize(rows),
				inboxRelays: cacheText(db),
			},
		};
	});
}

async function sayVectors() {
	const rows = [];
	for (const item of SCENARIOS) rows.push(await runScenario(item));
	return {
		source:
			"phoneSay from pkg/dg-agent/src/phone/commands.ts on a temp home with a fake pool and a seeded sender key; wrap ids are masked, and a rumor stamped with the real clock has its id and created_at masked",
		wrapIdMask: WRAP_ID,
		rumorIdMask: RUMOR_ID,
		clockMask: CLOCK,
		rows,
	};
}

type SayRow = Awaited<ReturnType<typeof runScenario>>;

function wrapVectors(say: SayRow[]) {
	const byName = (name: string): SayRow => {
		const found = say.find((row) => row.name === name);
		if (!found) throw new Error(`no scenario ${name}`);
		return found;
	};
	const rows: object[] = [];
	const add = (label: string, index: number, scenario: SayRow, kind: "chat" | "room", recipientHandle: string | "self") => {
		const sender = { secret: scenario.setup.selfSecret, pub: pubOf(scenario.setup.selfSecret) };
		const recipientSecret = recipientHandle === "self" ? sender.secret : contactSecret(recipientHandle);
		const recipient = { secret: recipientSecret, pub: pubOf(recipientSecret) };
		const sent = scenario.result.sends.find((row) => row.to === recipient.pub);
		if (!sent) throw new Error(`scenario ${scenario.name} has no send for ${recipientHandle}`);
		const seeds: Seeds = seedsFor(`send:${label}`, 400 + index, false);
		const tags = sent.rumor.tags;
		const draftTags = kind === "chat" ? tags.slice(1) : tags;
		const rumorAt = kind === "room" ? (sent.rumor.created_at as number) : seeds.rumorAt;
		const full: Tags = kind === "chat" ? [["p", recipient.pub], ...draftTags] : tags;
		const rumor = rumorOf({ kind: sent.rumor.kind, content: sent.rumor.content, tags: full }, sender.secret, rumorAt);
		const seal = sealOf(JSON.stringify(rumor), sender, recipient.pub, seeds);
		const wrap = wrapOf(JSON.stringify(seal), recipient.pub, seeds);
		const reopened = nip17.unwrapEvent(wrap as never, hexToBytes(recipient.secret));
		if (JSON.stringify(reopened) !== JSON.stringify(rumor)) throw new Error(`nostr-tools opened wrap row ${label} differently than expected`);
		rows.push({
			name: label,
			scenario: scenario.name,
			recipientHandle,
			kind,
			senderSecret: sender.secret,
			recipientSecret: recipient.secret,
			recipientPub: recipient.pub,
			content: sent.rumor.content,
			draftTags,
			rumorAt,
			rumorId: rumor.id,
			seeds,
			wrapJson: JSON.stringify(wrap),
		});
	};
	add("one-to-one", 0, byName("one-to-one"), "chat", "velora");
	add("ext-route", 1, byName("ext-route"), "chat", "velora");
	add("from-ext-only", 2, byName("from-ext-only"), "chat", "velora");
	add("room-member", 3, byName("room-of-3"), "room", "velora");
	add("room-self-copy", 4, byName("room-of-3"), "room", "self");
	add("room-no-subject", 5, byName("room-one-peer-no-subject"), "room", "velora");
	return {
		source: "the NIP-59 steps of nostr-tools replayed with fixed seeds over the rumors that phoneSay sent in send/say.json; C# must produce wrapJson byte for byte",
		rows,
	};
}

export async function sendFixtureFiles(): Promise<Record<string, string>> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	const say = await sayVectors();
	return {
		"send/canonical.json": render({ canonical: canonicalVectors(), sets: relaySetVectors(), inboxEvents: inboxEventVectors() }),
		"send/lookup.json": render(await lookupVectors()),
		"send/publish.json": render(await publishVectors()),
		"send/say.json": render(say),
		"send/wraps.json": render(wrapVectors(say.rows)),
	};
}
