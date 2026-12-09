import type { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { getPublicKey, nip19 } from "nostr-tools";
import type { DgPaths } from "@dg/common/node";
import { type Direction, PhoneDb } from "../pkg/dg-agent/src/phone/db";
import { adoptListenerPid, isListenerArgs, keyFingerprint, listenerPidRecord } from "../pkg/dg-agent/src/phone/listener";
import { markKeyInStore } from "../pkg/dg-agent/src/phone/keys";
import * as store from "../pkg/dg-agent/src/phone/store";
import { DG_AGENT_PACKAGE_VERSION } from "../pkg/dg-agent/src/version";

type Args = Record<string, unknown>;
type Step = { op: string; args: Args };
type Case = { name: string; steps: Step[] };
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const START = 1_800_000_000;
const DAY = 86_400;
const HOUR = 3_600;
const DB_NOTICE_MASK = { pattern: "^(phone-notice-\\d+-)[0-9a-f]{8}$", replacement: "$1*" };
const VERSION_PLACEHOLDER = "@version@";

const seedHex = (label: string): string => bytesToHex(sha256(utf8ToBytes(label)));
const step = (op: string, args: Args = {}): Step => ({ op, args });
const sql = (text: string, params: Args = {}): Step => step("sql", { sql: text, params });
const text = (a: Args, key: string): string => a[key] as string;
const num = (a: Args, key: string): number => a[key] as number;
const maybe = (a: Args, key: string): string | null | undefined => a[key] as string | null | undefined;
const list = (a: Args, key: string): string[] => a[key] as string[];
const secretOf = (a: Args, key: string): Uint8Array => Uint8Array.from(Buffer.from(text(a, key), "hex"));

const raw = (db: PhoneDb): Database => (db as unknown as { db: Database }).db;

function contactWrite(a: Args) {
	return {
		npub: text(a, "npub"),
		handle: text(a, "handle"),
		relays: text(a, "relays"),
		key_id: text(a, "key_id"),
		added_at: num(a, "added_at"),
		via: text(a, "via"),
		origin_npub: maybe(a, "origin_npub") ?? null,
		runtime: maybe(a, "runtime") ?? null,
	};
}

function messageWrite(a: Args) {
	return {
		id: text(a, "id"),
		direction: text(a, "direction") as Direction,
		ts: num(a, "ts"),
		sender: text(a, "sender"),
		contact: text(a, "contact"),
		text: text(a, "text"),
		call: num(a, "call"),
		thread_id: maybe(a, "thread_id"),
		file: maybe(a, "file"),
		phi: a.phi === true,
		ext: maybe(a, "ext"),
		peer_ext: maybe(a, "peer_ext"),
	};
}

type Ctx = { db: PhoneDb; setNow: (value: number) => void };
const OPS: Record<string, (ctx: Ctx, a: Args) => unknown> = {
	clock: (ctx, a) => ctx.setNow(num(a, "now")),
	sql: ({ db }, a) => raw(db).query(text(a, "sql")).run((a.params ?? {}) as Record<string, string | number | null>),
	addMessage: ({ db }, a) => db.addMessage(messageWrite(a)),
	markRead: ({ db }, a) => db.markRead(list(a, "ids")),
	bumpAttempts: ({ db }, a) => db.bumpAttempts(text(a, "id")),
	markDelivered: ({ db }, a) => db.markDelivered(text(a, "id"), text(a, "signer"), text(a, "to"), num(a, "at")),
	markDeliveredBurst: ({ db }, a) => {
		for (let i = 0; i < num(a, "count"); i += 1) db.markDelivered(`${text(a, "prefix")}${i}`, text(a, "signer"), text(a, "to"), num(a, "at") + i);
	},
	markBusy: ({ db }, a) => db.markBusy(text(a, "id"), text(a, "signer"), text(a, "to"), num(a, "at")),
	touchLastSeen: ({ db }, a) => db.touchLastSeen(text(a, "npub"), num(a, "at")),
	touchContactExt: ({ db }, a) => db.touchContactExt(text(a, "npub"), text(a, "ext"), num(a, "at")),
	touchContactExtBurst: ({ db }, a) => {
		for (let i = 0; i < num(a, "count"); i += 1) db.touchContactExt(text(a, "npub"), `${text(a, "prefix")}${i}`, num(a, "at") + i);
	},
	insertContact: ({ db }, a) => db.insertContact(contactWrite(a)),
	putContact: ({ db }, a) => db.putContact(contactWrite(a)),
	setContactKeyId: ({ db }, a) => db.setContactKeyId(text(a, "npub"), text(a, "key_id")),
	removeContact: ({ db }, a) => store.removeContact(db, text(a, "handle")).handle,
	putIdentity: ({ db }, a) => db.putIdentity(text(a, "handle"), text(a, "key_id"), text(a, "runtime")),
	removeIdentity: ({ db }, a) => db.removeIdentity(text(a, "handle")),
	writeRosterSent: ({ db }, a) => db.writeRosterSent(text(a, "npub"), text(a, "hash")),
	clearRosterSent: ({ db }, a) => db.clearRosterSent(text(a, "npub")),
	holdRoster: ({ db }, a) => db.holdRoster(text(a, "npub"), text(a, "body"), text(a, "intent")),
	takeHeldRoster: ({ db }, a) => db.takeHeldRoster(text(a, "npub")) ?? null,
	consumeInvite: ({ db }, a) => store.consumeInvite(db, text(a, "secret")),
	insertThread: ({ db }, a) =>
		db.insertThread({
			id: text(a, "id"),
			handle: text(a, "handle"),
			subject: text(a, "subject"),
			key_id: text(a, "key_id"),
			created_at: num(a, "created_at"),
			via: text(a, "via"),
		}),
	insertThreadMember: ({ db }, a) => db.insertThreadMember(text(a, "thread_id"), text(a, "npub")),
	insertPending: ({ db }, a) =>
		db.insertPending({
			rumor_id: text(a, "rumor_id"),
			room_id: text(a, "room_id"),
			sender: text(a, "sender"),
			members: text(a, "members"),
			subject: maybe(a, "subject") ?? null,
			text: text(a, "text"),
			ts: num(a, "ts"),
			phi: a.phi === true,
		}),
	deletePending: ({ db }, a) => db.deletePending(list(a, "ids")),
	syncHeldNotice: ({ db }) => db.syncHeldNotice(),
	upsertHeldNotice: ({ db }, a) => db.upsertHeldNotice(text(a, "text")),
	addImageFetch: ({ db }, a) =>
		db.addImageFetch({
			message_id: text(a, "message_id"),
			sender: text(a, "sender"),
			key_id: text(a, "key_id"),
			x: text(a, "x"),
			ox: text(a, "ox"),
			size: num(a, "size"),
			key: text(a, "key"),
			nonce: text(a, "nonce"),
			next_at: num(a, "next_at"),
			deadline: num(a, "deadline"),
		}),
	retryImageFetchesFrom: ({ db }, a) => db.retryImageFetchesFrom(text(a, "sender"), num(a, "now")),
	deferImageFetch: ({ db }, a) => db.deferImageFetch(text(a, "id"), num(a, "attempts"), num(a, "next_at")),
	finishImage: ({ db }, a) => db.finishImage(text(a, "id"), text(a, "text"), maybe(a, "file") ?? null),
	addVaultItem: ({ db }, a) =>
		db.addVaultItem({
			id: text(a, "id"),
			name: text(a, "name"),
			sender: text(a, "sender"),
			type: text(a, "type"),
			size: num(a, "size"),
			key_period: text(a, "key_period"),
			created_at: num(a, "created_at"),
			expires_at: num(a, "expires_at"),
			ext: maybe(a, "ext") ?? null,
		}),
	removeVaultItem: ({ db }, a) => db.removeVaultItem(text(a, "id")),
	pruneMessages: ({ db }) => db.pruneMessages(),
	writeCursor: ({ db }, a) => store.writeCursor(db, num(a, "cursor")),
	bumpAdmissionEpoch: ({ db }) => store.bumpAdmissionEpoch(db),
	notePhoneDrift: ({ db }, a) => store.notePhoneDrift(db, text(a, "token"), text(a, "text"), num(a, "now")),
	addPhoneNotice: ({ db }, a) => store.addPhoneNotice(db, text(a, "text"), num(a, "now")),
	set: ({ db }, a) => db.set(text(a, "key"), JSON.parse(text(a, "json"))),
	setOnce: ({ db }, a) => db.setOnce(text(a, "key"), JSON.parse(text(a, "json"))),
	numberKeyId: ({ db }) => store.numberKeyId(db),
	getKey: ({ db }, a) => db.getKey(text(a, "id")) ?? null,
	putKey: ({ db }, a) => db.putKey({ id: text(a, "id"), nsec: maybe(a, "nsec") ?? null, in_store: num(a, "in_store") }),
	ensureKeyRow: ({ db }, a) => db.ensureKeyRow(text(a, "id"), () => ({ nsec: maybe(a, "nsec") ?? null, in_store: num(a, "in_store") })),
	markKeyInStore: ({ db }, a) => markKeyInStore(db, text(a, "id"), secretOf(a, "sk")),
};

function dumpTables(db: PhoneDb): Record<string, Json[]> {
	const connection = raw(db);
	const names = (connection.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map(
		(row) => row.name,
	);
	const tables: Record<string, Json[]> = {};
	for (const name of names) {
		tables[name] = (connection.query(`SELECT * FROM "${name}" ORDER BY rowid`).all() as Json[]).map((row) => maskNotice(name, row));
	}
	return tables;
}

function maskNotice(table: string, row: Json): Json {
	if (table !== "messages" || typeof row !== "object" || row === null || Array.isArray(row)) return row;
	const id = row.id;
	if (typeof id !== "string") return row;
	return { ...row, id: id.replace(new RegExp(DB_NOTICE_MASK.pattern), DB_NOTICE_MASK.replacement) };
}

function runCase(spec: Case) {
	const dir = mkdtempSync(join(tmpdir(), "phone-db-fixture-"));
	let now = START;
	const db = PhoneDb.openAt(join(dir, "phone.db"), dir, () => now);
	try {
		const ctx: Ctx = {
			db,
			setNow: (value) => {
				now = value;
			},
		};
		const steps = spec.steps.map((item) => {
			const apply = OPS[item.op];
			if (!apply) throw new Error(`phone db fixture ${spec.name} has no op ${item.op}`);
			let result: unknown;
			try {
				result = apply(ctx, item.args);
			} catch {
				return { ...item, throws: true };
			}
			if (item.op === "sql" || result === undefined) return item;
			return { ...item, result: result as Json };
		});
		return { name: spec.name, steps, tables: dumpTables(db) };
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

const keySeed = (id: string, inStore = 0) =>
	sql("INSERT INTO keys (id, nsec, in_store, created_at) VALUES ($id, $nsec, $inStore, $createdAt)", {
		id,
		nsec: inStore === 1 ? null : nip19.nsecEncode(Uint8Array.from(Buffer.from(seedHex(`phone:db:key:${id}`), "hex"))),
		inStore,
		createdAt: START,
	});

const seedSecret = (label: string): string => seedHex(`phone:db:key:${label}`);
const seedNsec = (label: string): string => nip19.nsecEncode(Uint8Array.from(Buffer.from(seedSecret(label), "hex")));

const NPUB = (name: string): string => `npub1${name}`;
const contact = (name: string, over: Args = {}): Args => ({
	npub: NPUB(name),
	handle: name,
	relays: '["wss://relay.one","wss://relay.two"]',
	key_id: "default",
	added_at: START,
	via: "accept",
	...over,
});
const incoming = (id: string, over: Args = {}): Args => ({
	id,
	direction: "in",
	ts: START - 100,
	sender: NPUB("alice"),
	contact: NPUB("alice"),
	text: `text of ${id}`,
	call: 0,
	...over,
});
const outgoing = (id: string, over: Args = {}): Args => ({
	id,
	direction: "out",
	ts: START - 50,
	sender: NPUB("me"),
	contact: NPUB("alice"),
	text: `text of ${id}`,
	call: 0,
	...over,
});

function messageCases(): Case[] {
	const imageFile = JSON.stringify({ sha256: "ab".repeat(32), type: "image/png", size: 1234 });
	return [
		{
			name: "messages-and-receipts",
			steps: [
				keySeed("default"),
				step("insertContact", contact("alice")),
				step("insertThread", { id: "thread-1", handle: "#crew", subject: "crew", key_id: "default", created_at: START, via: "listen" }),
				step("insertThreadMember", { thread_id: "thread-1", npub: NPUB("alice") }),
				step("insertThreadMember", { thread_id: "thread-1", npub: NPUB("bob") }),
				step("addMessage", incoming("in-1")),
				step("addMessage", incoming("in-1", { text: "same id again" })),
				step("addMessage", incoming("in-old", { ts: START - 8 * DAY })),
				step("addMessage", incoming("in-rich", { thread_id: "thread-1", file: imageFile, phi: true, ext: "build", peer_ext: "ci" })),
				step("addMessage", incoming("in-quote", { text: 'quote " backslash \\ newline \n tab \t unicode é\u{1f4a9}' })),
				step("markDelivered", { id: "out-early", signer: NPUB("alice"), to: NPUB("me"), at: START - 40 }),
				step("markDelivered", { id: "out-early", signer: NPUB("bob"), to: NPUB("me"), at: START - 30 }),
				step("addMessage", outgoing("out-early")),
				step("addMessage", outgoing("out-direct")),
				step("markDelivered", { id: "out-direct", signer: NPUB("alice"), to: NPUB("me"), at: START + 5 }),
				step("markDelivered", { id: "out-direct", signer: NPUB("alice"), to: NPUB("me"), at: START + 6 }),
				step("addMessage", outgoing("out-thread", { thread_id: "thread-1", contact: "thread-1" })),
				step("markDelivered", { id: "out-thread", signer: NPUB("bob"), to: NPUB("me"), at: START + 7 }),
				step("markDelivered", { id: "out-wrong-signer", signer: NPUB("mallory"), to: NPUB("me"), at: START + 8 }),
				sql("INSERT INTO pings (id, contact, sender, sent_at) VALUES ($id, $contact, $sender, $sentAt)", {
					id: "ping-1",
					contact: NPUB("alice"),
					sender: NPUB("me"),
					sentAt: START,
				}),
				sql("INSERT INTO pings (id, contact, sender, sent_at) VALUES ($id, $contact, $sender, $sentAt)", {
					id: "ping-2",
					contact: NPUB("alice"),
					sender: NPUB("me"),
					sentAt: START,
				}),
				step("markBusy", { id: "ping-1", signer: NPUB("alice"), to: NPUB("me"), at: START + 9 }),
				step("markBusy", { id: "ping-1", signer: NPUB("alice"), to: NPUB("me"), at: START + 10 }),
				step("markDelivered", { id: "ping-2", signer: NPUB("alice"), to: NPUB("me"), at: START + 11 }),
				step("markBusy", { id: "ping-2", signer: NPUB("alice"), to: NPUB("me"), at: START + 12 }),
				step("markRead", { ids: ["in-1", "in-rich", "no-such-row"] }),
				step("bumpAttempts", { id: "in-quote" }),
				step("bumpAttempts", { id: "in-quote" }),
				step("bumpAttempts", { id: "no-such-row" }),
			],
		},
		{
			name: "early-receipts-keep-the-newest",
			steps: [keySeed("default"), step("markDeliveredBurst", { prefix: "burst-", count: 260, signer: NPUB("alice"), to: NPUB("me"), at: START })],
		},
		{ name: "prune-phi-after-a-day", steps: [...pruneSeeds(), step("clock", { now: START + 25 * HOUR }), step("pruneMessages"), ...pruneRetries()] },
		{ name: "prune-after-the-message-ttl", steps: [...pruneSeeds(), step("clock", { now: START + 8 * DAY }), step("pruneMessages")] },
		{
			name: "prune-forgets-tombstones",
			steps: [
				...pruneSeeds(),
				step("clock", { now: START + 25 * HOUR }),
				step("pruneMessages"),
				step("clock", { now: START + 18 * DAY }),
				step("pruneMessages"),
			],
		},
	];
}

function pruneSeeds(): Step[] {
	return [
		keySeed("default"),
		step("insertContact", contact("alice")),
		step("addMessage", incoming("plain", { ts: START - 10 })),
		step("addMessage", incoming("phi-message", { phi: true })),
		step("insertPending", {
			rumor_id: "phi-pending",
			room_id: "room-1",
			sender: NPUB("alice"),
			members: "[]",
			subject: "held",
			text: "held phi",
			ts: START - 5,
			phi: true,
		}),
		step("insertPending", { rumor_id: "plain-pending", room_id: "room-1", sender: NPUB("alice"), members: "[]", subject: null, text: "held plain", ts: START - 4 }),
		step("syncHeldNotice"),
		sql("INSERT INTO pings (id, contact, sender, sent_at) VALUES ($id, $contact, $sender, $sentAt)", {
			id: "old-ping",
			contact: NPUB("alice"),
			sender: NPUB("me"),
			sentAt: START,
		}),
	];
}

function pruneRetries(): Step[] {
	return [
		step("addMessage", incoming("phi-message", { ts: START + 25 * HOUR - 5 })),
		step("insertPending", { rumor_id: "phi-pending", room_id: "room-1", sender: NPUB("alice"), members: "[]", subject: null, text: "again", ts: START + 25 * HOUR - 3 }),
	];
}

function contactCases(): Case[] {
	return [
		{
			name: "contacts-and-extensions",
			steps: [
				keySeed("default"),
				keySeed("work"),
				step("insertContact", contact("alice")),
				step("insertContact", contact("alice")),
				step("insertContact", contact("clone", { npub: NPUB("alice2"), handle: "alice" })),
				step("insertContact", contact("bob", { origin_npub: NPUB("hub"), runtime: "claude" })),
				step("insertContact", contact("ghost", { key_id: "missing-key" })),
				step("putContact", contact("alice", { handle: "alice-renamed", key_id: "work", via: "invite", added_at: START + 99 })),
				step("setContactKeyId", { npub: NPUB("bob"), key_id: "work" }),
				step("touchLastSeen", { npub: NPUB("alice"), at: START + 20 }),
				step("touchLastSeen", { npub: NPUB("alice"), at: START + 10 }),
				step("touchLastSeen", { npub: NPUB("alice"), at: START + 30 }),
				step("touchLastSeen", { npub: NPUB("stranger"), at: START + 30 }),
				step("touchContactExt", { npub: NPUB("alice"), ext: "build", at: START + 1 }),
				step("touchContactExt", { npub: NPUB("alice"), ext: "build", at: START + 5 }),
				step("touchContactExt", { npub: NPUB("alice"), ext: "build", at: START + 2 }),
				step("touchContactExt", { npub: NPUB("stranger"), ext: "build", at: START + 1 }),
				step("touchContactExtBurst", { npub: NPUB("bob"), prefix: "ext-", count: 20, at: START + 100 }),
				step("removeContact", { handle: "alice-renamed" }),
				step("removeContact", { handle: "no-such-handle" }),
			],
		},
		{
			name: "identities-and-rosters",
			steps: [
				keySeed("default"),
				step("putIdentity", { handle: "beta", key_id: "default", runtime: "claude" }),
				step("putIdentity", { handle: "alpha", key_id: "default", runtime: "codex" }),
				step("putIdentity", { handle: "beta", key_id: "work", runtime: "grok" }),
				step("removeIdentity", { handle: "alpha" }),
				step("removeIdentity", { handle: "never-there" }),
				step("writeRosterSent", { npub: NPUB("alice"), hash: "hash-1" }),
				step("clock", { now: START + 1 }),
				step("writeRosterSent", { npub: NPUB("alice"), hash: "hash-2" }),
				step("writeRosterSent", { npub: NPUB("bob"), hash: "hash-3" }),
				step("clearRosterSent", { npub: NPUB("bob") }),
				...Array.from({ length: 10 }, (_, i): Step[] => [
					step("clock", { now: START + 10 + i }),
					step("holdRoster", { npub: NPUB(`held${i}`), body: `body ${i}`, intent: i % 2 === 0 ? "hello" : "reply" }),
				]).flat(),
				step("holdRoster", { npub: NPUB("held5"), body: "replaced body", intent: "reply" }),
				step("takeHeldRoster", { npub: NPUB("held7") }),
				step("takeHeldRoster", { npub: NPUB("held7") }),
				step("takeHeldRoster", { npub: NPUB("held0") }),
			],
		},
	];
}

function settingsCases(): Case[] {
	const invite = (secret: string, expiresAt: number) =>
		sql("INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ($secret, $expiresAt, $asName, $name, $keyId, $relays)", {
			secret,
			expiresAt,
			asName: "dg",
			name: null,
			keyId: "default",
			relays: "[]",
		});
	return [
		{
			name: "invites-and-settings",
			steps: [
				keySeed("default"),
				invite("live-secret", START + 100),
				invite("expired-secret", START - 1),
				invite("boundary-secret", START),
				step("consumeInvite", { secret: "live-secret" }),
				step("consumeInvite", { secret: "live-secret" }),
				step("consumeInvite", { secret: "expired-secret" }),
				step("consumeInvite", { secret: "boundary-secret" }),
				step("consumeInvite", { secret: "unknown-secret" }),
				step("writeCursor", { cursor: START - 5 }),
				step("writeCursor", { cursor: START }),
				step("bumpAdmissionEpoch"),
				step("notePhoneDrift", { token: "keys:abc", text: "key changed", now: START + 1 }),
				step("notePhoneDrift", { token: "keys:abc", text: "key changed", now: START + 2 }),
				step("notePhoneDrift", { token: "binary:1.0.0", text: "listener binary changed", now: START + 3 }),
				step("addPhoneNotice", { text: "a local notice", now: START + 4 }),
				step("addPhoneNotice", { text: "another é notice", now: START + 5 }),
				step("set", { key: "number", json: '{"secret":"s3cret","as":"dg","rotatedAt":1799999999}' }),
				step("set", { key: "relays", json: '["wss://a.example","wss://b.example"]' }),
				step("set", { key: "files", json: "true" }),
				step("set", { key: "publish_confirm_ms", json: "2500" }),
				step("set", { key: "number_key", json: '"default"' }),
				step("set", { key: "files", json: "false" }),
			],
		},
	];
}

function keyCases(): Case[] {
	return [
		{
			name: "number-key-defaults-once-and-persists",
			steps: [
				step("getKey", { id: "default" }),
				step("numberKeyId"),
				step("numberKeyId"),
				step("setOnce", { key: "number_key", json: '"other"' }),
			],
		},
		{
			name: "number-key-saved-id-wins-over-the-default",
			steps: [step("set", { key: "number_key", json: '"work"' }), step("numberKeyId")],
		},
		{
			name: "setting-written-once-keeps-the-first-writer",
			steps: [
				step("setOnce", { key: "relays", json: '["wss://a.example"]' }),
				step("setOnce", { key: "relays", json: '["wss://b.example"]' }),
				step("setOnce", { key: "files", json: "true" }),
				step("set", { key: "files", json: "false" }),
				step("setOnce", { key: "files", json: "true" }),
			],
		},
		{
			name: "key-rows-put-ensure-and-move-to-the-store",
			steps: [
				step("putKey", { id: "default", nsec: seedNsec("default"), in_store: 0 }),
				step("getKey", { id: "default" }),
				step("clock", { now: START + 10 }),
				step("putKey", { id: "default", nsec: seedNsec("default-replaced"), in_store: 0 }),
				step("ensureKeyRow", { id: "work", nsec: seedNsec("work"), in_store: 0 }),
				step("ensureKeyRow", { id: "work", nsec: seedNsec("work-other"), in_store: 0 }),
				step("ensureKeyRow", { id: "moved", nsec: null, in_store: 1 }),
				step("markKeyInStore", { id: "work", sk: seedSecret("work-other") }),
				step("markKeyInStore", { id: "work", sk: seedSecret("work") }),
				step("getKey", { id: "work" }),
				step("markKeyInStore", { id: "agent-new", sk: seedSecret("agent-new") }),
				step("markKeyInStore", { id: "moved", sk: seedSecret("anything") }),
				step("ensureKeyRow", { id: "work", nsec: seedNsec("work-third"), in_store: 0 }),
				step("getKey", { id: "no-such-key" }),
			],
		},
	];
}

function threadCases(): Case[] {
	const pending = (id: string, room: string, over: Args = {}): Args => ({
		rumor_id: id,
		room_id: room,
		sender: NPUB("alice"),
		members: JSON.stringify([NPUB("alice"), NPUB("me")]),
		subject: "plans",
		text: `held ${id}`,
		ts: START - 10,
		...over,
	});
	return [
		{
			name: "threads-and-held-rooms",
			steps: [
				keySeed("default"),
				step("insertThread", { id: "thread-a", handle: "#plans", subject: "plans", key_id: "default", created_at: START, via: "listen" }),
				step("insertThread", { id: "thread-b", handle: "#plans", subject: "dup handle", key_id: "default", created_at: START, via: "listen" }),
				step("insertThread", { id: "thread-c", handle: "#c", subject: "wrong key", key_id: "no-such-key", created_at: START, via: "listen" }),
				step("insertThreadMember", { thread_id: "thread-a", npub: NPUB("alice") }),
				step("insertThreadMember", { thread_id: "thread-a", npub: NPUB("alice") }),
				step("insertThreadMember", { thread_id: "no-such-thread", npub: NPUB("alice") }),
				step("syncHeldNotice"),
				step("insertPending", pending("p1", "room-1")),
				step("insertPending", pending("p1", "room-1", { text: "same rumor again" })),
				step("insertPending", pending("p2", "room-1")),
				step("insertPending", pending("p3", "room-2", { subject: null, phi: true })),
				step("syncHeldNotice"),
				step("clock", { now: START + 5 }),
				step("syncHeldNotice"),
				sql("INSERT INTO ext_reads (message_id, ext, read_at) VALUES ($id, $ext, $at)", { id: "phone-held-threads", ext: "build", at: START + 6 }),
				step("clock", { now: START + 10 }),
				step("upsertHeldNotice", { text: "2 held groups" }),
				step("markRead", { ids: ["phone-held-threads"] }),
				step("upsertHeldNotice", { text: "2 held groups" }),
				step("deletePending", { ids: ["p3", "no-such-rumor"] }),
				step("syncHeldNotice"),
				step("deletePending", { ids: ["p1", "p2"] }),
				step("syncHeldNotice"),
				step("syncHeldNotice"),
			],
		},
	];
}

function imageCases(): Case[] {
	const fetch = (id: string, over: Args = {}): Args => ({
		message_id: id,
		sender: "ab".repeat(32),
		key_id: "default",
		x: "11".repeat(32),
		ox: "22".repeat(32),
		size: 4096,
		key: "33".repeat(32),
		nonce: "44".repeat(12),
		next_at: START + 60,
		deadline: START + 3600,
		...over,
	});
	const png = JSON.stringify({ sha256: "22".repeat(32), type: "image/png", size: 4096 });
	return [
		{
			name: "image-fetches-and-vault",
			steps: [
				keySeed("default"),
				step("addMessage", incoming("img-1", { text: "[image pending]" })),
				step("addMessage", incoming("img-2", { text: "[image pending]" })),
				step("addMessage", incoming("img-3", { text: "[image pending]" })),
				step("addImageFetch", fetch("img-1")),
				step("addImageFetch", fetch("img-1", { size: 1 })),
				step("addImageFetch", fetch("img-2", { sender: "cd".repeat(32), next_at: START + 600 })),
				step("addImageFetch", fetch("img-3", { next_at: START + 700 })),
				step("retryImageFetchesFrom", { sender: "ab".repeat(32), now: START + 5 }),
				step("retryImageFetchesFrom", { sender: "cd".repeat(32), now: START + 700 }),
				step("deferImageFetch", { id: "img-2", attempts: 3, next_at: START + 900 }),
				sql("INSERT INTO ext_reads (message_id, ext, read_at) VALUES ($id, $ext, $at)", { id: "img-1", ext: "build", at: START + 1 }),
				step("markRead", { ids: ["img-1"] }),
				step("bumpAttempts", { id: "img-1" }),
				step("finishImage", { id: "img-1", text: "[image]", file: png }),
				step("finishImage", { id: "img-3", text: "[image unavailable: fetch failed]" }),
				sql("DELETE FROM messages WHERE id = 'img-2'"),
				step("pruneMessages"),
				step("addVaultItem", {
					id: "a".repeat(32),
					name: "Scan",
					sender: NPUB("alice"),
					type: "image/png",
					size: 99,
					key_period: "2026-12",
					created_at: START,
					expires_at: START + DAY,
					ext: "build",
				}),
				step("addVaultItem", {
					id: "b".repeat(32),
					name: "SCAN",
					sender: NPUB("alice"),
					type: "image/png",
					size: 99,
					key_period: "2026-12",
					created_at: START,
					expires_at: START + DAY,
				}),
				step("addVaultItem", {
					id: "c".repeat(32),
					name: "short-lived",
					sender: NPUB("alice"),
					type: "image/jpeg",
					size: 12,
					key_period: "2026-12",
					created_at: START,
					expires_at: START + 10,
				}),
				step("clock", { now: START + 11 }),
				step("pruneMessages"),
				step("removeVaultItem", { id: "a".repeat(32) }),
				step("removeVaultItem", { id: "z".repeat(32) }),
			],
		},
		{
			name: "outbox-prune",
			steps: [
				keySeed("default"),
				sql("INSERT INTO outbox (sha256, key_id, created_at, phi) VALUES ($sha, $keyId, $createdAt, $phi)", {
					sha: "aa".repeat(32),
					keyId: "default",
					createdAt: START,
					phi: 0,
				}),
				sql("INSERT INTO outbox (sha256, key_id, created_at, phi) VALUES ($sha, $keyId, $createdAt, $phi)", {
					sha: "bb".repeat(32),
					keyId: "default",
					createdAt: START,
					phi: 1,
				}),
				sql("INSERT INTO outbox_recipients (sha256, pubkey) VALUES ($sha, $pubkey)", { sha: "aa".repeat(32), pubkey: "cc".repeat(32) }),
				sql("INSERT INTO outbox_recipients (sha256, pubkey) VALUES ($sha, $pubkey)", { sha: "bb".repeat(32), pubkey: "dd".repeat(32) }),
				step("clock", { now: START + 25 * HOUR }),
				step("pruneMessages"),
				step("clock", { now: START + 8 * DAY }),
				step("pruneMessages"),
			],
		},
	];
}

function dbCases(): Case[] {
	return [...messageCases(), ...contactCases(), ...settingsCases(), ...keyCases(), ...threadCases(), ...imageCases()];
}

function schemaFixture() {
	const dir = mkdtempSync(join(tmpdir(), "phone-db-schema-"));
	const db = PhoneDb.openAt(join(dir, "phone.db"), dir, () => START);
	try {
		const connection = raw(db);
		const statements = (connection.query("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all() as { sql: string }[]).map((row) => row.sql);
		const { user_version: userVersion } = connection.query("PRAGMA user_version").get() as { user_version: number };
		return {
			source: "sqlite_master of a database the Bun PhoneDb created and migrated to its newest schema; C# never migrates, so its tests build a database from these statements",
			userVersion,
			statements,
		};
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

function dbFixture() {
	return {
		source: "every step runs through the Bun PhoneDb and store.ts with a fixed clock in a fresh database; C# must produce the same step results and the same rows, read in rowid order",
		start: START,
		idMask: DB_NOTICE_MASK,
		cases: dbCases().map(runCase),
	};
}

const LISTENER_KEYS = ["default", "work", "zeta"].map((id) => {
	const secretKey = seedHex(`phone:listener:key:${id}`);
	return { id, secretKey, nsec: nip19.nsecEncode(Uint8Array.from(Buffer.from(secretKey, "hex"))), publicKey: getPublicKey(Uint8Array.from(Buffer.from(secretKey, "hex"))) };
});
const pubsOf = (ids: string[]) => LISTENER_KEYS.filter((key) => ids.includes(key.id)).map((key) => ({ id: key.id, pub: key.publicKey }));

function pidRecord(
	input: { pid: number; hook: { argv: string[]; timeoutMs: number } | null; relays: string[]; keys: { id: string; pub: string }[]; since: number },
) {
	const dir = mkdtempSync(join(tmpdir(), "phone-pid-fixture-"));
	try {
		const hook = input.hook ? { kind: "command" as const, ...input.hook } : undefined;
		const record = listenerPidRecord({ pid: input.pid, hook }, input.relays, input.keys, input.since);
		adoptListenerPid({ phoneRoot: dir } as DgPaths, record, () => true);
		const written = readFileSync(join(dir, "listener.pid"), "utf8");
		const stamped = `"version":"${DG_AGENT_PACKAGE_VERSION}"`;
		if (!written.includes(stamped)) throw new Error("pid fixture did not carry the package version");
		return written.replace(stamped, `"version":"${VERSION_PLACEHOLDER}"`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function pidFixture() {
	const cases = [
		{ name: "no-hook-two-keys", pid: 4242, hook: null, relays: ["wss://relay.damus.io", "wss://nos.lol"], keys: pubsOf(["default", "work"]), since: START },
		{ name: "keys-listed-out-of-order", pid: 7, hook: null, relays: [], keys: pubsOf(["zeta", "default", "work"]).reverse(), since: START + 5 },
		{ name: "no-keys", pid: 31337, hook: null, relays: ["wss://relay.primal.net"], keys: [], since: 0 },
		{
			name: "hook-with-quoted-argv",
			pid: 99,
			hook: { argv: ["notify-send", "--urgency=low", 'say "hi" \\ é\u{1f4a9}', ""], timeoutMs: 7000 },
			relays: ["wss://relay.damus.io"],
			keys: pubsOf(["default"]),
			since: START,
		},
		{ name: "hook-timeout-rounds-half-up", pid: 5, hook: { argv: ["a"], timeoutMs: 2500 }, relays: [], keys: pubsOf(["default"]), since: START },
		{ name: "hook-timeout-rounds-down", pid: 5, hook: { argv: ["a"], timeoutMs: 2499 }, relays: [], keys: pubsOf(["default"]), since: START },
		{ name: "hook-timeout-half-second", pid: 5, hook: { argv: ["a"], timeoutMs: 500 }, relays: [], keys: pubsOf(["default"]), since: START },
		{ name: "hook-timeout-under-half-second", pid: 5, hook: { argv: ["a"], timeoutMs: 499 }, relays: [], keys: pubsOf(["default"]), since: START },
		{ name: "hook-timeout-zero", pid: 5, hook: { argv: ["a"], timeoutMs: 0 }, relays: [], keys: pubsOf(["default"]), since: START },
		{ name: "hook-default-timeout", pid: 5, hook: { argv: ["a"], timeoutMs: 30000 }, relays: [], keys: pubsOf(["default"]), since: START },
	];
	return {
		source: "listener.pid text written by the Bun listener (listenerPidRecord and adoptListenerPid) with the package version replaced by a placeholder; C# must write the same bytes for the same input",
		versionPlaceholder: VERSION_PLACEHOLDER,
		keys: LISTENER_KEYS,
		fingerprints: [
			{ name: "empty", keys: [], fingerprint: keyFingerprint([]) },
			{ name: "one-key", keys: pubsOf(["default"]), fingerprint: keyFingerprint(pubsOf(["default"])) },
			{ name: "sorted-ids-are-ordinal", keys: pubsOf(["zeta", "default", "work"]), fingerprint: keyFingerprint(pubsOf(["zeta", "default", "work"])) },
			{ name: "uppercase-id-sorts-first", keys: [{ id: "Zed", pub: "aa" }, { id: "alpha", pub: "bb" }], fingerprint: keyFingerprint([{ id: "Zed", pub: "aa" }, { id: "alpha", pub: "bb" }]) },
		],
		records: cases.map((item) => ({ ...item, json: pidRecord(item) })),
	};
}

function argsFixture() {
	const rows: { args: string[]; note: string }[] = [
		{ args: ["/usr/local/bin/dg", "agent", "phone", "listen"], note: "the C# listener's own command line" },
		{ args: ["/usr/local/bin/dg", "agent", "phone", "listen", "--on-message", "notify-send", "--on-message-timeout", "7"], note: "the C# listener with a hook" },
		{ args: ["dg-agent", "phone", "listen"], note: "the Bun listener" },
		{ args: ["dg-agent", "phone", "__run"], note: "the old verb" },
		{ args: ["dg-agent", "phone-friend", "__run"], note: "the legacy phone-friend process" },
		{ args: ["dg-agent", "phone", "number"], note: "another phone verb" },
		{ args: ["dg", "agent", "phone", "open"], note: "open, not listen" },
		{ args: ["bash", "-c", "echo listen phone"], note: "any process whose words include both" },
		{ args: ["listen"], note: "listen alone" },
		{ args: ["phone"], note: "phone alone" },
		{ args: [], note: "no words" },
		{ args: ["Phone", "Listen"], note: "case matters" },
	];
	return {
		source: "isListenerArgs of the Bun listener over command lines, including the line the C# listener runs under",
		rows: rows.map((row) => ({ ...row, isListener: isListenerArgs(row.args) })),
	};
}

export function dbFixtureFiles(): Record<string, string> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	return {
		"db/schema.json": render(schemaFixture()),
		"db/store.json": render(dbFixture()),
		"listener/pid.json": render(pidFixture()),
		"listener/args.json": render(argsFixture()),
	};
}
