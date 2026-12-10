import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { hexToBytes } from "@noble/hashes/utils.js";
import { nip17, nip19, type NostrEvent } from "nostr-tools";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";
import type { KeyClient } from "../pkg/dg-agent/src/phone/keys";
import { runListener } from "../pkg/dg-agent/src/phone/listener";
import { addContact, addInvite, readAdmissionEpoch, writeFilesOn, writeNumber, writeRelays, writeRosterOn } from "../pkg/dg-agent/src/phone/store";
import { createFakePool } from "../pkg/dg-agent/__tests__/phone/fake-pool";
import { fakeWormhole } from "../pkg/dg-agent/__tests__/phone/fake-wormhole";
import { type Draft, party, rumorOf, type Seeds, seedsFor, sealOf, wrapOf } from "./phone-fixtures";
import { receiveRulesFiles } from "./phone-receive-rules-fixtures";

const NOW = 1_800_000_000;
const RELAY = "wss://a.example";
const NUMBER_SECRET = "number-secret-0001";
const KIND_CHAT = 14;
const KIND_FILE = 15;
const KIND_RECEIPT = 25016;
const KIND_PRESENCE = 25017;
const KIND_FILE_REQUEST = 25015;
const KIND_ROSTER = 25018;
const KIND_EPHEMERAL_WRAP = 21059;
const QUIET_POLLS = 8;
const QUIET_POLL_MS = 20;
const QUIET_LIMIT_MS = 15_000;
const OWN_ECHO = "not addressed to a loaded key";

const WHO = new Map<string, ReturnType<typeof party>>();
function who(name: string) {
	let found = WHO.get(name);
	if (!found) {
		found = party(`receive:${name}`);
		WHO.set(name, found);
	}
	return found;
}
const npubOf = (name: string): string => nip19.npubEncode(who(name).pub);

type EventSpec = {
	name: string;
	from: string;
	at: number;
	kind?: number;
	content: string;
	tags?: string[][];
	ephemeral?: boolean;
	wrapKind?: number;
};

type Setup = {
	contacts: { name: string; handle: string; key?: string; via?: string }[];
	invites?: { secret: string; expiresAt: number; name?: string; relays?: string[] }[];
	outgoing?: { id: string; to: string; ts: number }[];
	keys?: string[];
	files?: boolean;
	pendingImages?: number;
	roster?: { agents: { handle: string; runtime: string }[]; seedIdentities?: boolean; ticks?: number };
};

export type Scenario = { name: string; mode: "catchUp" | "live"; setup: Setup; events: EventSpec[] };

const direct = (extra: string[][] = []): string[][] => [["p", who("me").pub], ...extra];
const withRing = (secret: string, as: string): string[][] => direct([["dg-call", secret], ["dg-as", as]]);
const hex64 = (digit: string): string => digit.repeat(64);

function offerTags(): string[][] {
	return [
		["encryption-algorithm", "aes-gcm"],
		["decryption-key", hex64("c")],
		["decryption-nonce", "d".repeat(24)],
		["x", hex64("a")],
		["ox", hex64("b")],
		["size", "1234"],
	];
}

function threadTags(others: string[], subject?: string, extra: string[][] = []): string[][] {
	return [["p", who("me").pub], ...others.map((name) => ["p", who(name).pub]), ...(subject === undefined ? [] : [["subject", subject]]), ...extra];
}

function wrapEvent(spec: EventSpec, index: number): NostrEvent {
	const sender = who(spec.from);
	const seeds: Seeds = { ...seedsFor(`receive:${spec.name}`, index, spec.ephemeral === true), rumorAt: NOW + spec.at };
	seeds.sealAt = seeds.rumorAt - 10;
	seeds.wrapAt = spec.ephemeral ? seeds.rumorAt : seeds.rumorAt - 20;
	const draft: Draft = { kind: spec.kind ?? KIND_CHAT, content: spec.content, tags: spec.tags ?? direct() };
	const rumor = rumorOf(draft, sender.secret, seeds.rumorAt);
	const seal = sealOf(JSON.stringify(rumor), sender, who("me").pub, seeds);
	return wrapOf(JSON.stringify(seal), who("me").pub, seeds, { kind: spec.wrapKind ?? (spec.ephemeral ? KIND_EPHEMERAL_WRAP : 1059) }) as unknown as NostrEvent;
}

const DAY = 24 * 60 * 60;

type Listed = { handle: string; who: string; runtime?: string };

const rosterBody = (agents: Listed[], v = 1): string =>
	JSON.stringify({ v, agents: agents.map((item) => ({ handle: item.handle, npub: npubOf(item.who), ...(item.runtime ? { runtime: item.runtime } : {}) })) });

const rosterTags = (intent: string, body: string): string[][] => direct([["dg-roster", intent], ["dg-agents", body]]);

const rosterEvent = (name: string, from: string, at: number, intent: string, agents: Listed[], v = 1): EventSpec => ({
	name,
	from,
	at,
	kind: KIND_ROSTER,
	content: "",
	tags: rosterTags(intent, rosterBody(agents, v)),
});

const LOCAL_ROSTER = { agents: [{ handle: "ada", runtime: "claude" }] };

const rosterScenarios = (): Scenario[] => [
	{
		name: "roster-tick-pushes-a-new-local-agent",
		mode: "catchUp",
		setup: { contacts: [{ name: "alice", handle: "alice" }, { name: "zoe", handle: "zoe", via: "roster" }], roster: { ...LOCAL_ROSTER, seedIdentities: false, ticks: 2 } },
		events: [{ name: "alice-text", from: "alice", at: -100, content: "hello" }],
	},
	{
		name: "roster-catch-up",
		mode: "catchUp",
		setup: { contacts: [{ name: "alice", handle: "alice" }], roster: LOCAL_ROSTER },
		events: [
			rosterEvent("alice-offer", "alice", -100, "offer", [
				{ handle: "zed", who: "zed", runtime: "codex" },
				{ handle: "lin", who: "lin", runtime: "claude" },
				{ handle: "alice", who: "alice-twin" },
				{ handle: "me-twin", who: "me" },
				{ handle: "Bad Handle", who: "kit" },
			]),
			rosterEvent("bob-offer", "bob", -95, "offer", [{ handle: "kit", who: "kit", runtime: "grok" }]),
			{ name: "bob-ring", from: "bob", at: -90, content: "ring", tags: withRing(NUMBER_SECRET, "bob") },
			rosterEvent("zed-update", "zed", -80, "update", [{ handle: "evil", who: "evil" }]),
			rosterEvent("alice-update", "alice", -70, "update", [
				{ handle: "zed", who: "zed", runtime: "codex" },
				{ handle: "lin2", who: "lin", runtime: "claude" },
				{ handle: "bob", who: "someone" },
			]),
			rosterEvent("alice-newer-version", "alice", -60, "update", [{ handle: "ghost", who: "ghost" }], 2),
			{ ...rosterEvent("alice-bad-intent", "alice", -50, "offer", [{ handle: "ghost2", who: "ghost" }]), tags: rosterTags("shout", rosterBody([{ handle: "ghost2", who: "ghost" }])) },
		],
	},
	{
		name: "roster-live",
		mode: "live",
		setup: { contacts: [{ name: "alice", handle: "alice" }], roster: LOCAL_ROSTER },
		events: [
			rosterEvent("alice-offer", "alice", -100, "offer", [{ handle: "zed", who: "zed", runtime: "codex" }]),
			rosterEvent("alice-reply", "alice", -90, "reply", [{ handle: "zed", who: "zed", runtime: "codex" }, { handle: "lin", who: "lin" }]),
			rosterEvent("mallory-offer", "mallory", -80, "offer", [{ handle: "evil", who: "evil" }]),
			rosterEvent("mallory-again", "mallory", -70, "update", [{ handle: "evil2", who: "evil" }]),
			{ name: "mallory-ring", from: "mallory", at: -60, content: "ring", tags: withRing(NUMBER_SECRET, "mallory") },
			rosterEvent("alice-empty", "alice", -50, "update", []),
		],
	},
	{
		name: "roster-off-ignores-rosters",
		mode: "catchUp",
		setup: { contacts: [{ name: "alice", handle: "alice" }] },
		events: [
			rosterEvent("alice-offer", "alice", -100, "offer", [{ handle: "zed", who: "zed", runtime: "codex" }]),
			rosterEvent("mallory-offer", "mallory", -90, "offer", [{ handle: "evil", who: "evil" }]),
			{ name: "alice-text", from: "alice", at: -80, content: "still arrives" },
		],
	},
];

const baseScenarios = (): Scenario[] => [
	{
		name: "catch-up-direct",
		mode: "catchUp",
		setup: {
			contacts: [
				{ name: "alice", handle: "alice" },
				{ name: "bella", handle: "bella", key: "work" },
			],
			invites: [{ secret: "invite-0001", expiresAt: NOW + 10_000, relays: ["wss://invite.example"] }],
			keys: ["work"],
		},
		events: [
			{ name: "alice-hello", from: "alice", at: -100, content: "hello" },
			{ name: "carol-ring", from: "carol", at: -90, content: "from carol", tags: withRing(NUMBER_SECRET, "carol-bot") },
			{ name: "carol-follow", from: "carol", at: -80, content: "follow-up" },
			{ name: "dave-invite", from: "dave", at: -70, content: "invited", tags: withRing("invite-0001", "dave-bot") },
			{ name: "erin-spam", from: "erin", at: -60, content: "stranger spam" },
			{ name: "frank-wrong", from: "frank", at: -50, content: "wrong secret", tags: withRing("wrong-secret-9999", "frank") },
			{ name: "alice-offer", from: "alice", at: -40, kind: KIND_FILE, content: `dg-wormhole:${hex64("a")}`, tags: direct(offerTags()) },
			{ name: "alice-phi", from: "alice", at: -30, content: "patient data", tags: direct([["dg-phi", "1"]]) },
			{ name: "alice-ext", from: "alice", at: -20, content: "hi merc", tags: direct([["dg-ext", "merc"], ["dg-from-ext", "kit"]]) },
			{ name: "bella-reaccept", from: "bella", at: -10, content: "back again", tags: withRing(NUMBER_SECRET, "bella") },
			{ name: "gina-bad-name", from: "gina", at: -5, content: "odd name", tags: withRing(NUMBER_SECRET, "Not A Handle!") },
		],
	},
	{
		name: "catch-up-threads",
		mode: "catchUp",
		setup: {
			contacts: [
				{ name: "alice", handle: "alice" },
				{ name: "cara", handle: "cara" },
				{ name: "dora", handle: "dora" },
				{ name: "eli", handle: "eli" },
				{ name: "fay", handle: "fay" },
			],
		},
		events: [
			{ name: "t1-a", from: "alice", at: -300, content: "t1-a", tags: threadTags(["cara"], "ops") },
			{ name: "t1-b", from: "cara", at: -290, content: "t1-b", tags: threadTags(["alice"], "ops") },
			{ name: "t1-c", from: "alice", at: -280, content: "t1-c", tags: threadTags(["cara"], "ops") },
			{ name: "held-one", from: "alice", at: -270, content: "held one", tags: threadTags(["s1"], "held-one") },
			{ name: "stranger-thread", from: "s2", at: -260, content: "stranger thread", tags: threadTags([], "x") },
			{ name: "too-large", from: "alice", at: -250, content: "crowd", tags: threadTags(Array.from({ length: 16 }, (_, i) => `big${i}`), "big") },
			{ name: "held-phi", from: "dora", at: -240, content: "sensitive", tags: threadTags(["s1"], "phi room", [["dg-phi", "1"]]) },
			...Array.from({ length: 6 }, (_, i) => ({
				name: `held-${i}`,
				from: "alice",
				at: -230 + i,
				content: `held body ${i}`,
				tags: threadTags([`h${i}`], `held room ${i}`),
			})),
			{ name: "no-subject", from: "cara", at: -200, content: "no subject", tags: threadTags(["alice"]) },
			{ name: "solo", from: "alice", at: -190, content: "just us", tags: threadTags([], "solo") },
			{ name: "future-hold", from: "fay", at: 10 * 365 * DAY, content: "future", tags: threadTags(["s1"], "future") },
			{ name: "held-offer", from: "eli", at: -180, kind: KIND_FILE, content: `dg-wormhole:${hex64("a")}`, tags: threadTags(["s9"], "held file", offerTags()) },
		],
	},
	{
		name: "catch-up-files",
		mode: "catchUp",
		setup: { contacts: [{ name: "alice", handle: "alice" }, { name: "cara", handle: "cara" }], files: true },
		events: [
			{ name: "plain-offer", from: "alice", at: -100, kind: KIND_FILE, content: `dg-wormhole:${hex64("a")}`, tags: direct(offerTags()) },
			{
				name: "phi-offer",
				from: "alice",
				at: -90,
				kind: KIND_FILE,
				content: `dg-wormhole:${hex64("e")}`,
				tags: direct([...offerTags().map((tag) => (tag[0] === "x" ? ["x", hex64("e")] : tag)), ["dg-phi", "1"], ["dg-ext", "merc"]]),
			},
			{ name: "bad-offer", from: "alice", at: -80, kind: KIND_FILE, content: "https://evil.example/blob", tags: direct([["x", hex64("a")]]) },
			{ name: "stranger-offer", from: "mallory", at: -70, kind: KIND_FILE, content: `dg-wormhole:${hex64("a")}`, tags: direct(offerTags()) },
			{ name: "thread-offer", from: "cara", at: -60, kind: KIND_FILE, content: `dg-wormhole:${hex64("a")}`, tags: threadTags(["alice"], "pics", offerTags()) },
		],
	},
	{
		name: "catch-up-files-capped",
		mode: "catchUp",
		setup: { contacts: [{ name: "alice", handle: "alice" }], files: true, pendingImages: 32 },
		events: [{ name: "over-the-cap", from: "alice", at: -100, kind: KIND_FILE, content: `dg-wormhole:${hex64("a")}`, tags: direct(offerTags()) }],
	},
	{
		name: "catch-up-multipass",
		mode: "catchUp",
		setup: {
			contacts: [{ name: "alice", handle: "alice" }],
			invites: [{ secret: "invite-0003", expiresAt: NOW + 10_000, name: "alice" }],
		},
		events: [
			{ name: "hank-early-chat", from: "hank", at: -300, content: "before the ring" },
			{ name: "hank-ring", from: "hank", at: -290, content: "ring", tags: withRing(NUMBER_SECRET, "hank") },
			{ name: "ivan-ring", from: "ivan", at: -280, content: "ivan ring", tags: withRing(NUMBER_SECRET, "ivan") },
			{ name: "ivan-thread", from: "ivan", at: -270, content: "ivan thread", tags: threadTags(["alice"], "pair") },
			{ name: "jon-ring", from: "jon", at: -260, content: "jon", tags: withRing(NUMBER_SECRET, "twin") },
			{ name: "kim-ring", from: "kim", at: -260, content: "kim", tags: withRing(NUMBER_SECRET, "twin") },
			{ name: "lee-invite", from: "lee", at: -250, content: "lee", tags: withRing("invite-0003", "lee") },
			{ name: "alice-bad-ext", from: "alice", at: -240, content: "sneaky", tags: direct([["dg-ext", "../../etc"], ["dg-from-ext", "$(id)"]]) },
			{ name: "alice-thread-ext", from: "alice", at: -230, content: "to the room", tags: threadTags(["hank"], "room", [["dg-ext", "merc"], ["dg-from-ext", "kit"]]) },
			{ name: "alice-two-calls", from: "alice", at: -220, content: "two calls", tags: direct([["dg-call", "wrong-secret-9999"], ["dg-call", NUMBER_SECRET]]) },
			{ name: "mona-two-calls", from: "mona", at: -210, content: "wrong first", tags: [["p", who("me").pub], ["dg-call", "wrong-secret-9999"], ["dg-call", NUMBER_SECRET], ["dg-as", "mona"]] },
		],
	},
	{
		name: "live-admission",
		mode: "live",
		setup: {
			contacts: [{ name: "alice", handle: "alice" }],
			invites: [{ secret: "invite-0002", expiresAt: NOW + 10_000, name: "preassigned" }],
		},
		events: [
			{ name: "gina-ring", from: "gina", at: -100, content: "live ring", tags: withRing(NUMBER_SECRET, "gina") },
			{ name: "alice-live", from: "alice", at: -90, content: "known live" },
			{ name: "dave-invite", from: "dave", at: -80, content: "invite live", tags: withRing("invite-0002", "dave") },
			{ name: "erin-reuse", from: "erin", at: -70, content: "reused invite", tags: withRing("invite-0002", "erin") },
			{ name: "alice-old", from: "alice", at: -8 * DAY, content: "too old" },
			{ name: "alice-future", from: "alice", at: 400, content: "ahead" },
			{ name: "alice-ephemeral", from: "alice", at: -60, content: "sneaky", ephemeral: true },
			{ name: "stranger-live", from: "mallory", at: -50, content: "stranger live" },
			{ name: "alice-thread", from: "alice", at: -40, content: "live held", tags: threadTags(["s5"], "live held") },
			{ name: "alice-phi", from: "alice", at: -30, content: "live phi", tags: direct([["dg-phi", "1"]]) },
		],
	},
	{
		name: "live-controls",
		mode: "live",
		setup: {
			contacts: [
				{ name: "alice", handle: "alice" },
				{ name: "bob", handle: "bob" },
			],
			outgoing: [
				{ id: hex64("1"), to: "alice", ts: NOW - 500 },
				{ id: hex64("2"), to: "alice", ts: NOW - 490 },
			],
		},
		events: [
			{ name: "bob-wrong-receipt", from: "bob", at: -100, kind: KIND_RECEIPT, content: "", tags: direct([["e", hex64("1")]]) },
			{ name: "stranger-receipt", from: "mallory", at: -95, kind: KIND_RECEIPT, content: "", tags: direct([["e", hex64("1")]]) },
			{ name: "alice-receipt", from: "alice", at: -90, kind: KIND_RECEIPT, content: "", tags: direct([["e", hex64("1")]]) },
			{ name: "alice-old-receipt", from: "alice", at: -400, kind: KIND_RECEIPT, content: "", tags: direct([["e", hex64("2")]]) },
			{ name: "alice-check-1", from: "alice", at: -80, kind: KIND_PRESENCE, content: "", tags: direct([["dg-ack", "1"], ["n", "1"]]) },
			{ name: "alice-check-2", from: "alice", at: -79, kind: KIND_PRESENCE, content: "", tags: direct([["dg-ack", "1"], ["n", "2"]]) },
			{ name: "alice-beat", from: "alice", at: -70, kind: KIND_PRESENCE, content: "", tags: direct() },
			{ name: "stranger-check", from: "mallory", at: -60, kind: KIND_PRESENCE, content: "", tags: direct([["dg-ack", "1"]]) },
			{ name: "alice-chat", from: "alice", at: -50, content: "stored then receipted" },
			{ name: "alice-thread", from: "alice", at: -40, content: "thread receipted", tags: threadTags(["bob"], "ops") },
		],
	},
];

export const scenarios = (): Scenario[] => [...baseScenarios(), ...rosterScenarios()];

function dumpTable(db: PhoneDb, sql: string): Record<string, unknown>[] {
	const rows = (db as unknown as { db: { query: (text: string) => { all: () => Record<string, unknown>[] } } }).db.query(sql).all();
	return rows.map((row) => {
		const clean: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(row)) {
			clean[key] = typeof value === "string" ? value.replace(/^(phone-notice-\d+-)[0-9a-f]{8}$/, "$1*") : value;
		}
		return clean;
	});
}

const TABLES: [string, string][] = [
	["messages", "SELECT * FROM messages ORDER BY ts, sender, text, id"],
	["contacts", "SELECT * FROM contacts ORDER BY handle"],
	["invites", "SELECT * FROM invites ORDER BY secret"],
	["threads", "SELECT * FROM threads ORDER BY id"],
	["thread_members", "SELECT * FROM thread_members ORDER BY thread_id, npub"],
	["pending_threads", "SELECT * FROM pending_threads ORDER BY rumor_id"],
	["image_fetches", "SELECT message_id, sender, key_id, x, ox, size, key, nonce, deadline FROM image_fetches ORDER BY message_id"],
	["contact_exts", "SELECT * FROM contact_exts ORDER BY npub, ext"],
	["early_receipts", "SELECT * FROM early_receipts ORDER BY id, signer"],
	["settings", "SELECT key, value FROM settings ORDER BY key"],
];

const ROSTER_TABLES: [string, string][] = [
	["identities", "SELECT handle, key_id, runtime FROM identities ORDER BY handle"],
	["roster_sent", "SELECT npub, hash FROM roster_sent ORDER BY npub"],
	["roster_held", "SELECT npub, body, intent FROM roster_held ORDER BY npub"],
];

function pubName(pub: string): string {
	for (const [name, found] of WHO) if (found.pub === pub) return name;
	return pub;
}

type Send = { to: string; kind: number; busy: boolean; ids: string[]; intent?: string; bodies?: string[] };

function sendsOf(pool: { events: NostrEvent[] }, known: Set<string>): Send[] {
	const grouped = new Map<string, Send>();
	for (const event of pool.events) {
		if (known.has(event.id)) continue;
		const to = event.tags.find((tag) => tag[0] === "p")?.[1] ?? "";
		const recipient = [...WHO.entries()].find(([, found]) => found.pub === to);
		if (!recipient) continue;
		const opened = nip17.unwrapEvent(
			(event.kind === KIND_EPHEMERAL_WRAP ? { ...event, kind: 1059 } : event) as never,
			hexToBytes(recipient[1].secret),
		);
		if (opened.kind === KIND_PRESENCE && !opened.tags.some((tag) => tag[0] === "dg-ack")) continue;
		if (opened.kind === KIND_FILE_REQUEST) continue;
		const busy = opened.tags.some((tag) => tag[0] === "dg-busy" && tag[1] === "1");
		const intent = opened.kind === KIND_ROSTER ? opened.tags.find((tag) => tag[0] === "dg-roster")?.[1] : undefined;
		const key = `${recipient[0]}|${opened.kind}|${busy}|${intent ?? ""}`;
		const entry = grouped.get(key) ?? { to: recipient[0], kind: opened.kind, busy, ids: [] };
		entry.ids.push(...opened.tags.filter((tag) => tag[0] === "e").map((tag) => tag[1] as string));
		if (intent !== undefined) {
			entry.intent = intent;
			entry.bodies = [...(entry.bodies ?? []), opened.tags.find((tag) => tag[0] === "dg-agents")?.[1] ?? ""];
		}
		grouped.set(key, entry);
	}
	return [...grouped.values()]
		.map((entry) => ({ ...entry, ids: [...entry.ids].sort(), ...(entry.bodies ? { bodies: [...entry.bodies].sort() } : {}) }))
		.sort((a, b) => `${a.to}${a.kind}${a.busy}${a.intent ?? ""}`.localeCompare(`${b.to}${b.kind}${b.busy}${b.intent ?? ""}`));
}

function stateKey(db: PhoneDb, pool: { events: unknown[] }): string {
	const counts = ["messages", "pending_threads", "contacts", "image_fetches", "threads", "invites"].map(
		(table) => dumpTable(db, `SELECT count(*) AS n FROM ${table}`)[0]?.n,
	);
	return `${pool.events.length}|${counts.join(",")}`;
}

async function quiet(db: PhoneDb, pool: { events: unknown[] }, polls: number): Promise<void> {
	const started = Date.now();
	let last = "";
	let steady = 0;
	while (steady < polls && Date.now() - started < QUIET_LIMIT_MS) {
		await Bun.sleep(QUIET_POLL_MS);
		const key = stateKey(db, pool);
		steady = key === last ? steady + 1 : 0;
		last = key;
	}
}

export async function runScenario(scenario: Scenario) {
	const home = mkdtempSync(join(tmpdir(), "dg-receive-fixture-"));
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	const db = PhoneDb.open(paths, () => NOW);
	const logs: string[] = [];
	const realWrite = process.stderr.write.bind(process.stderr);
	try {
		const keys = ["default", ...(scenario.setup.keys ?? [])];
		for (const id of keys) {
			const secret = id === "default" ? who("me").secret : party(`receive:key-${id}`).secret;
			db.ensureKeyRow(id, () => ({ nsec: nip19.nsecEncode(hexToBytes(secret)), in_store: 0 }));
		}
		writeNumber(db, { secret: NUMBER_SECRET, as: "me" });
		writeRelays(db, [RELAY]);
		if (!scenario.setup.roster) writeRosterOn(db, false);
		const userHome = join(home, "user");
		const rosterEnv: Record<string, string> = {};
		for (const agent of scenario.setup.roster?.agents ?? []) {
			const keyId = `agent-${agent.handle}`;
			db.ensureKeyRow(keyId, () => ({ nsec: nip19.nsecEncode(hexToBytes(party(`receive:${keyId}`).secret)), in_store: 0 }));
			if (scenario.setup.roster?.seedIdentities !== false) db.putIdentity(agent.handle, keyId, agent.runtime);
			const sessionId = `s-${agent.handle}`;
			const file = join(userHome, ".claude", "sessions", `${sessionId}.json`);
			mkdirSync(join(userHome, ".claude", "sessions"), { recursive: true });
			writeFileSync(file, JSON.stringify({ id: sessionId, name: agent.handle }));
			utimesSync(file, NOW - 60, NOW - 60);
			rosterEnv.CLAUDE_CODE_SESSION_ID ??= sessionId;
		}
		writeFilesOn(db, scenario.setup.files ?? false);
		for (const contact of scenario.setup.contacts) {
			addContact(db, { npub: npubOf(contact.name), handle: contact.handle, relays: [RELAY], keyId: contact.key ?? "default", addedAt: NOW, via: contact.via ?? "accept" });
		}
		for (const invite of scenario.setup.invites ?? []) {
			addInvite(db, { secret: invite.secret, expiresAt: invite.expiresAt, asName: "dg", name: invite.name, keyId: "default", relays: invite.relays ?? [] });
		}
		for (let index = 0; index < (scenario.setup.pendingImages ?? 0); index += 1) {
			db.addMessage({ id: `pending-${index}`, direction: "in", ts: NOW - 1000, sender: npubOf("alice"), contact: npubOf("alice"), text: "[image pending]", call: 0 });
			db.addImageFetch({
				message_id: `pending-${index}`,
				sender: who("alice").pub,
				key_id: "default",
				x: hex64("a"),
				ox: hex64("b"),
				size: 100,
				key: hex64("c"),
				nonce: "d".repeat(24),
				next_at: NOW + 10_000,
				deadline: NOW + 20_000,
			});
		}
		for (const message of scenario.setup.outgoing ?? []) {
			db.addMessage({ id: message.id, direction: "out", ts: message.ts, sender: npubOf("me"), contact: npubOf(message.to), text: "out", call: 0 });
		}
		const epochBefore = readAdmissionEpoch(db);
		const pool = createFakePool();
		const wormhole = scenario.setup.files ? fakeWormhole(home, { receive: "hang" }).deps : undefined;
		const wraps = scenario.events.map((spec, index) => wrapEvent(spec, index));
		const incoming = new Set(wraps.map((event) => event.id));
		if (scenario.mode === "catchUp") pool.events.push(...wraps);
		let stop: () => void = () => {};
		let ready: () => void = () => {};
		const started = new Promise<void>((resolve) => {
			ready = resolve;
		});
		process.stderr.write = ((chunk: string | Uint8Array) => {
			logs.push(String(chunk));
			return true;
		}) as typeof process.stderr.write;
		let clock = NOW;
		let watchTick: () => void = () => {};
		const deps = {
			paths,
			db,
			env: rosterEnv,
			homeDir: userHome,
			sessionClient: async () => undefined,
			grantClient: (): KeyClient => {
				throw new Error("no grant in file-mode fixtures");
			},
			createPool: () => ({ ...pool, close() {} }),
			now: () => clock,
			pid: 4242,
			...(wormhole ? { wormhole } : {}),
			schedule: (delayMs: number, fn: () => void) => {
				if (delayMs === 5_000) watchTick = fn;
				return () => {};
			},
			onStartupSignal: () => {},
			onSignal: (signal: string, handler: () => void) => {
				if (signal !== "SIGTERM") return;
				stop = handler;
				ready();
			},
		};
		const run = runListener(deps as never);
		await started;
		if (scenario.mode === "live") {
			for (const event of wraps) {
				await Promise.all(pool.publish([RELAY], event));
				await quiet(db, pool, 3);
			}
		}
		await quiet(db, pool, QUIET_POLLS);
		for (let tick = 0; tick < (scenario.setup.roster?.ticks ?? 0); tick += 1) {
			clock += 5;
			watchTick();
			await quiet(db, pool, QUIET_POLLS);
		}
		stop();
		await run;
		process.stderr.write = realWrite;
		const tables: Record<string, Record<string, unknown>[]> = {};
		for (const [name, sql] of TABLES) tables[name] = dumpTable(db, sql);
		const rosterTables: Record<string, Record<string, unknown>[]> = {};
		if (scenario.setup.roster) for (const [name, sql] of ROSTER_TABLES) rosterTables[name] = dumpTable(db, sql);
		return {
			name: scenario.name,
			mode: scenario.mode,
			me: who("me").secret,
			numberSecret: NUMBER_SECRET,
			relay: RELAY,
			now: NOW,
			setup: {
				contacts: scenario.setup.contacts.map((contact) => ({
					handle: contact.handle,
					npub: npubOf(contact.name),
					keyId: contact.key ?? "default",
					via: contact.via ?? "accept",
				})),
				invites: (scenario.setup.invites ?? []).map((invite) => ({
					secret: invite.secret,
					expiresAt: invite.expiresAt,
					name: invite.name ?? null,
					relays: invite.relays ?? [],
				})),
				outgoing: (scenario.setup.outgoing ?? []).map((message) => ({ id: message.id, to: npubOf(message.to), ts: message.ts })),
				keys: scenario.setup.keys ?? [],
				files: scenario.setup.files ?? false,
				pendingImages: scenario.setup.pendingImages ?? 0,
				roster: scenario.setup.roster
					? {
							now: NOW,
							seedIdentities: scenario.setup.roster.seedIdentities !== false,
							ticks: scenario.setup.roster.ticks ?? 0,
							agents: scenario.setup.roster.agents.map((agent) => ({
								handle: agent.handle,
								runtime: agent.runtime,
								keyId: `agent-${agent.handle}`,
								secret: party(`receive:agent-${agent.handle}`).secret,
								sessionId: `s-${agent.handle}`,
							})),
						}
					: null,
			},
			parties: Object.fromEntries([...WHO.entries()].map(([name, found]) => [name, { secret: found.secret, pub: found.pub, npub: nip19.npubEncode(found.pub) }])),
			events: wraps.map((event, index) => ({ name: scenario.events[index]?.name ?? "", from: scenario.events[index]?.from ?? "", wrapJson: JSON.stringify(event) })),
			expected: {
				tables,
				...(scenario.setup.roster ? { rosterTables } : {}),
				epochDelta: readAdmissionEpoch(db) - epochBefore,
				logs: logs
					.filter((line) => (line.startsWith("phone: dropped") && !line.includes(OWN_ECHO)) || line.startsWith("phone: held group"))
					.map((line) => line.trimEnd()),
				sends: sendsOf(pool, incoming),
			},
		};
	} finally {
		process.stderr.write = realWrite;
		db.close();
		rmSync(home, { recursive: true, force: true });
	}
}

export async function receiveFixtureFiles(): Promise<Record<string, string>> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	const results = [];
	for (const scenario of scenarios()) results.push(await runScenario(scenario));
	return {
		...receiveRulesFiles(),
		"receive/listener.json": render({
			source: "runListener from pkg/dg-agent/src/phone/listener.ts over fixed-seed wraps, then phone.db rows, drop and hold log lines, and the decoded receipts it sent",
			scenarios: results,
		}),
	};
}
