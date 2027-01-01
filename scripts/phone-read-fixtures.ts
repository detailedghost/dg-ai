import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { getPublicKey, nip19 } from "nostr-tools";
import { DgCliError } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import { phoneInbox, phoneVoicemail, phoneWatch, type PhoneDeps } from "../pkg/dg-agent/src/phone/commands";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";

const START = 1_800_000_000;
const ROOT_TOKEN = "@root@";
const RANDOM = 0.5;
const IMAGE = JSON.stringify({ sha256: "ab".repeat(32), type: "image/png", size: 1234 });
const ALICE = "npub1alice";
const BOB = "npub1bobbobbobbobbobbobbobbobbobbobbob";
const STRANGER = "npub1strangerstrangerstrangerstranger";

type Direction = "in" | "out";
type MessageSeed = {
	id: string;
	ts: number;
	sender: string;
	contact: string;
	text: string;
	direction?: Direction;
	call?: number;
	thread_id?: string;
	file?: string;
	phi?: boolean;
	ext?: string;
	peer_ext?: string;
};
type Seed = {
	contacts: { npub: string; handle: string }[];
	threads: { id: string; handle: string; subject: string }[];
	messages: MessageSeed[];
	delivered?: { id: string; signer: string; to: string }[];
	fileKeys?: string[];
	selfName?: string;
};
type Args = {
	handle?: string;
	count?: string;
	meta?: boolean;
	as?: string;
	for?: string;
	new?: boolean;
	untilMessage?: boolean;
	from?: string;
	in?: boolean;
	out?: boolean;
	since?: string;
	grep?: string;
	text?: boolean;
};
type Status = "same" | { differs: string };
type Run = {
	name: string;
	verb: "messages" | "unread" | "watch";
	args: Args;
	env?: Record<string, string>;
	inserts?: { atMs: number; messages: MessageSeed[] }[];
	presql?: string[];
	status: Status;
};
type Case = { name: string; seed: Seed; runs: Run[] };
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const seedHex = (label: string): string => bytesToHex(sha256(utf8ToBytes(label)));
const secretOf = (label: string): Uint8Array => Uint8Array.from(Buffer.from(seedHex(`phone:read:key:${label}`), "hex"));
const npubOfLabel = (label: string): string => nip19.npubEncode(getPublicKey(secretOf(label)));
const KEY_PREFIX = "@key:";
const resolve = (value: string): string => (value.startsWith(KEY_PREFIX) ? npubOfLabel(value.slice(KEY_PREFIX.length)) : value);
const ME = `${KEY_PREFIX}me`;
const CREW = "0123456789abcdef";

const msg = (id: string, over: Partial<MessageSeed> = {}): MessageSeed => ({
	id,
	ts: START - 100,
	sender: ALICE,
	contact: ALICE,
	text: `text of ${id}`,
	...over,
});
const run = (name: string, verb: Run["verb"], args: Args = {}, over: Partial<Run> = {}): Run => ({ name, verb, args, status: "same", ...over });
const differs = (id: string): Status => ({ differs: id });

const PEOPLE = { contacts: [{ npub: ALICE, handle: "alice" }, { npub: BOB, handle: "bob" }], threads: [{ id: CREW, handle: "#crew", subject: "crew" }] };

const RICH: Seed = {
	...PEOPLE,
	fileKeys: ["me"],
	selfName: "zed",
	messages: [
		msg("m01", { ts: START - 200, text: "hello" }),
		msg("m02", { ts: START - 190, call: 1, text: "ring" }),
		msg("m03", { ts: START - 180, sender: STRANGER, contact: STRANGER, text: 'quote " backslash \\ newline \n tab \t unicode é\u{1f4a9} sep\u2028 del \u007f' }),
		msg("m04", { ts: START - 170, direction: "out", sender: ME, contact: ALICE, text: "to alice" }),
		msg("m05", { ts: START - 160, sender: BOB, contact: BOB, text: "hi crew", thread_id: CREW }),
		msg("m06", { ts: START - 150, direction: "out", sender: ME, contact: CREW, text: "to crew", thread_id: CREW }),
		msg("m07", { ts: START - 140, text: "[image]", file: IMAGE }),
		msg("m08", { ts: START - 130, ext: "build", peer_ext: "ci" }),
		msg("m09", { ts: START - 120, ext: "other" }),
		msg("m10", { ts: START - 110, sender: "phone", text: "phone notice" }),
		msg("m11", { ts: START - 100, text: "[PHI: not stored]", phi: true }),
		msg("m13", { ts: START - 80, sender: STRANGER, contact: STRANGER, text: "stranger in crew", thread_id: CREW, peer_ext: "ci" }),
	],
	delivered: [{ id: "m04", signer: ALICE, to: ME }],
};

const messagesRuns: Run[] = [
	run("all", "messages"),
	run("meta", "messages", { meta: true }),
	run("count-3", "messages", { count: "3" }),
	run("count-padded", "messages", { count: " 3 " }),
	run("count-exponent", "messages", { count: "1e1" }),
	run("contact-plus", "messages", { handle: "+alice" }),
	run("contact-bare", "messages", { handle: "alice" }),
	run("contact-with-ext", "messages", { handle: "+alice/zz" }),
	run("contact-bad-ext", "messages", { handle: "+alice/BAD" }),
	run("contact-missing", "messages", { handle: "+ghost" }),
	run("group", "messages", { handle: "#crew" }),
	run("group-meta-count", "messages", { handle: "#crew", count: "1", meta: true }),
	run("group-missing", "messages", { handle: "#nope" }),
	run("group-bad-handle", "messages", { handle: "#BAD!" }),
	run("group-with-ext", "messages", { handle: "#crew/x" }),
	run("as-build", "messages", { as: "build" }),
	run("as-other-contact", "messages", { as: "other", handle: "+alice" }),
	run("as-env", "messages", {}, { env: { DG_PHONE_AS: "build" } }),
	run("as-flag-beats-env", "messages", { as: "other" }, { env: { DG_PHONE_AS: "build" } }),
	run("as-bad", "messages", { as: "BAD" }),
	run("as-env-bad", "messages", {}, { env: { DG_PHONE_AS: "Bad Name" } }),
	run("as-bad-checked-before-count", "messages", { as: "BAD", count: "0" }),
	run("count-zero", "messages", { count: "0" }),
	run("count-text", "messages", { count: "x" }),
	run("count-negative", "messages", { count: "-1" }),
	run("count-fraction", "messages", { count: "1.5" }),
	run("count-empty", "messages", { count: "" }),
	run("count-infinity", "messages", { count: "Infinity" }),
];

const filterRuns: Run[] = [
	run("from-contact", "messages", { from: "+alice" }),
	run("from-bare", "messages", { from: "alice" }),
	run("from-with-ext", "messages", { from: "+alice/ci", as: "build" }),
	run("from-group-sender", "messages", { from: "+bob" }),
	run("from-count-counts-matches", "messages", { from: "+alice", count: "2" }),
	run("from-in-group", "messages", { from: "+bob", handle: "#crew" }),
	run("from-group-handle", "messages", { from: "#crew" }),
	run("from-missing", "messages", { from: "+ghost" }),
	run("from-bad-ext", "messages", { from: "+alice/BAD" }),
	run("from-with-out", "messages", { from: "+alice", out: true }),
	run("from-checked-before-handle", "messages", { from: "+ghost", handle: "+nobody" }),
	run("in", "messages", { in: true }),
	run("out", "messages", { out: true }),
	run("in-and-out", "messages", { in: true, out: true }),
	run("since-duration", "messages", { since: "150s" }),
	run("since-boundary-utc", "messages", { since: "2027-01-15T07:57:30Z" }),
	run("since-offset", "messages", { since: "2027-01-15 08:57:30+01:00" }),
	run("since-no-zone-is-utc", "messages", { since: "2027-01-15T07:57:30" }),
	run("since-date-only", "messages", { since: "2027-01-15", count: "1" }),
	run("since-fraction-rounds-up", "messages", { since: "2027-01-15T07:57:29.25Z" }),
	run("since-days", "messages", { since: "1d", count: "2" }),
	run("since-bad-date", "messages", { since: "2027-02-29T00:00Z" }),
	run("since-bad-offset", "messages", { since: "2027-01-15T07:00-14:30" }),
	run("since-bad-unit", "messages", { since: "2w" }),
	run("since-trailing-newline", "messages", { since: "5m\n" }),
	run("count-checked-before-since", "messages", { count: "0", since: "x" }),
	run("grep", "messages", { grep: "CREW" }),
	run("grep-folds-ascii-only", "messages", { grep: "É" }),
	run("grep-in-group", "messages", { grep: "hi", handle: "#crew" }),
	run("grep-meta", "messages", { grep: "alice", meta: true }),
	run("text", "messages", { text: true }),
	run("text-meta", "messages", { text: true, meta: true }),
	run("text-as-build", "messages", { text: true, as: "build" }),
	run("text-filtered", "messages", { text: true, from: "+bob" }),
];

const unreadRuns: Run[] = [
	run("shared", "unread"),
	run("shared-again", "unread"),
	run("as-build", "unread", { as: "build" }),
	run("as-build-again", "unread", { as: "build" }),
	run("as-other-env", "unread", {}, { env: { DG_PHONE_AS: "other" } }),
	run("as-bad", "unread", { as: "BAD" }),
	run("messages-after", "messages"),
];

const WAITING: Seed = {
	...PEOPLE,
	messages: [
		msg("w01", { ts: START - 50, ext: "10" }),
		msg("w02", { ts: START - 49, ext: "9" }),
		msg("w03", { ts: START - 48, ext: "build" }),
		msg("w04", { ts: START - 47, ext: "build" }),
		msg("w05", { ts: START - 46, ext: "2" }),
		msg("w06", { ts: START - 45 }),
	],
};

const BACKLOG: Seed = { ...PEOPLE, messages: [msg("b01", { ts: START - 30 })] };

const watchRuns: Run[] = [
	run("backlog", "watch", { for: "1" }),
	run("backlog-then-live", "watch", { for: "2" }, { inserts: [{ atMs: 600, messages: [msg("b02", { ts: START })] }] }),
	run("empty", "watch", { for: "1" }),
	run("fraction-bound", "watch", { for: "0.3" }),
	run("as-bad", "watch", { as: "BAD", for: "1" }),
	run("for-zero", "watch", { for: "0" }),
	run("for-text", "watch", { for: "x" }),
	run("for-negative", "watch", { for: "-1" }),
	run("for-empty", "watch", { for: "" }),
	run("for-infinity", "watch", { for: "Infinity" }),
];

const WATCH_NEW: Case[] = [
	{
		name: "watch-new-skips-the-backlog",
		seed: BACKLOG,
		runs: [
			run("new", "watch", { new: true, for: "2" }, { inserts: [{ atMs: 300, messages: [msg("b02", { ts: START })] }] }),
			run("backlog-stays-unread", "unread"),
		],
	},
	{
		name: "watch-until-message",
		seed: { ...PEOPLE, messages: [msg("u00", { ts: START - 5 })] },
		runs: [
			run("until-message-backlog", "watch", { untilMessage: true, for: "5" }),
			run("until-message", "watch", { untilMessage: true, for: "5" }, { inserts: [{ atMs: 1000, messages: [msg("b02", { ts: START })] }] }),
			run("notice-does-not-end-the-wait", "watch", { untilMessage: true, for: "5" }, {
				inserts: [
					{ atMs: 500, messages: [msg("n01", { ts: START + 1, sender: "phone", text: "phone notice" })] },
					{ atMs: 1500, messages: [msg("b03", { ts: START + 2 })] },
				],
			}),
			run("until-message-times-out", "watch", { untilMessage: true, for: "1" }),
		],
	},
	{
		name: "watch-as-extension",
		seed: { ...PEOPLE, messages: [] },
		runs: [
			run("as-build", "watch", { as: "build", for: "2" }, {
				inserts: [
					{ atMs: 300, messages: [msg("e01", { ts: START, ext: "other" }), msg("e02", { ts: START + 1, ext: "build" }), msg("e03", { ts: START + 2 })] },
				],
			}),
		],
	},
];

const ROOM_OUT: Seed = {
	...PEOPLE,
	fileKeys: ["me"],
	messages: [
		msg("r01", { ts: START - 30, sender: BOB, contact: BOB, text: "from bob", thread_id: CREW }),
		msg("r02", { ts: START - 20, direction: "out", sender: ME, contact: CREW, text: "room out of a1", thread_id: CREW, peer_ext: "agent-a1" }),
		msg("r03", { ts: START - 10, direction: "out", sender: ME, contact: ALICE, text: "one to one of a1", ext: "agent-a1", peer_ext: "agent-a2" }),
		msg("r04", { ts: START - 5, direction: "out", sender: ME, contact: CREW, text: "room out of a2", thread_id: CREW, peer_ext: "agent-a2" }),
		msg("r05", { ts: START - 4, direction: "out", sender: ME, contact: CREW, text: "room out of nobody", thread_id: CREW }),
	],
};

const TIES: Seed = {
	...PEOPLE,
	messages: [
		msg("t-b", { ts: START - 50, text: "inserted first" }),
		msg("t-a", { ts: START - 50, text: "inserted second" }),
		msg("t-c", { ts: START - 40, text: "later" }),
	],
};

const CASES: Case[] = [
	{ name: "messages-views", seed: RICH, runs: messagesRuns },
	{ name: "messages-filters", seed: RICH, runs: filterRuns },
	{ name: "unread-views", seed: RICH, runs: unreadRuns },
	{
		name: "unread-text",
		seed: RICH,
		runs: [run("shared", "unread", { text: true }), run("as-build", "unread", { text: true, as: "build" }), run("messages-after", "messages")],
	},
	{
		name: "text-time-out-of-range",
		seed: {
			...PEOPLE,
			fileKeys: ["me"],
			messages: [msg("t01", { ts: -1, text: "before 1970" }), msg("t02", { ts: 253402300799, text: "last" }), msg("t03", { ts: 253402300800, text: "past" }), msg("t04", { ts: 9007199254740991, text: "far" })],
		},
		runs: [run("text", "messages", { text: true }), run("unread", "unread", { text: true })],
	},
	{
		name: "text-sent-to-a-removed-contact",
		seed: { ...PEOPLE, fileKeys: ["me"], messages: [msg("s01", { direction: "out", sender: ME, contact: STRANGER, text: "to a stranger" })] },
		runs: [run("text", "messages", { text: true })],
	},
	{
		name: "watch-text",
		seed: BACKLOG,
		runs: [run("backlog-then-live", "watch", { text: true, for: "2" }, { inserts: [{ atMs: 600, messages: [msg("b02", { ts: START, text: "two\nlines" })] }] })],
	},
	{ name: "unread-waiting-key-order", seed: WAITING, runs: [run("shared", "unread"), run("messages", "messages")] },
	{ name: "watch-backlog-and-live", seed: BACKLOG, runs: watchRuns },
	...WATCH_NEW,
	{
		name: "room-out-rows-of-another-extension",
		seed: ROOM_OUT,
		runs: [
			run("unread-as-a2", "unread", { as: "agent-a2" }),
			run("unread-as-a2-again", "unread", { as: "agent-a2" }),
			run("messages-as-a2-after", "messages", { as: "agent-a2" }),
			run("unread-as-a1", "unread", { as: "agent-a1" }),
		],
	},
	{
		name: "room-out-rows-after-a-native-read",
		seed: ROOM_OUT,
		runs: [
			run("unread-as-a2", "unread", { as: "agent-a2" }, { presql: [`INSERT INTO ext_reads (message_id, ext, read_at) VALUES ('r02', 'agent-a2', ${START})`] }),
		],
	},
	{
		name: "room-out-rows-shared-view",
		seed: ROOM_OUT,
		runs: [run("unread-shared", "unread"), run("messages-as-a2", "messages", { as: "agent-a2" }), run("messages-as-a1", "messages", { as: "agent-a1" })],
	},
	{
		name: "room-out-row-reaches-a-watcher",
		seed: { ...ROOM_OUT, messages: [] },
		runs: [
			run("watch-as-a2", "watch", { as: "agent-a2", for: "2" }, {
				inserts: [{ atMs: 300, messages: [ROOM_OUT.messages[1]!] }],
			}),
		],
	},
	{
		name: "equal-timestamps",
		seed: TIES,
		runs: [
			run("messages", "messages", {}, { status: differs("D4") }),
			run("messages-count-2", "messages", { count: "2" }, { status: differs("D4") }),
			run("unread", "unread", {}, { status: differs("D4") }),
		],
	},
	{
		name: "equal-timestamps-watch",
		seed: TIES,
		runs: [run("watch", "watch", { for: "1" }, { status: differs("D4") })],
	},
];

type Clock = { ms: number };

function seedDb(db: PhoneDb, spec: Seed): void {
	db.putKey({ id: "default", nsec: null, in_store: 1 });
	db.set("number_key", "default");
	for (const label of spec.fileKeys ?? []) db.putKey({ id: label, nsec: nip19.nsecEncode(secretOf(label)), in_store: 0 });
	if (spec.selfName !== undefined) db.set("number", { secret: "s", as: spec.selfName });
	for (const contact of spec.contacts) {
		db.insertContact({ npub: contact.npub, handle: contact.handle, relays: "[]", key_id: "default", added_at: START, via: "accept", origin_npub: null, runtime: null });
	}
	for (const thread of spec.threads) {
		db.insertThread({ id: thread.id, handle: thread.handle, subject: thread.subject, key_id: "default", created_at: START, via: "listen" });
	}
	addMessages(db, spec.messages);
	for (const item of spec.delivered ?? []) db.markDelivered(item.id, resolve(item.signer), resolve(item.to), START - 60);
}

function addMessages(db: PhoneDb, messages: MessageSeed[]): void {
	for (const message of messages) {
		db.addMessage({
			id: message.id,
			direction: message.direction ?? "in",
			ts: message.ts,
			sender: resolve(message.sender),
			contact: resolve(message.contact),
			text: message.text,
			call: message.call ?? 0,
			thread_id: message.thread_id,
			file: message.file,
			phi: message.phi,
			ext: message.ext,
			peer_ext: message.peer_ext,
		});
	}
}

/** A read mark holds the second and a random claim number; a fixture keeps the second. */
function withReadSecond(row: unknown): Json {
	const fields = row as Record<string, Json>;
	const { read_at } = fields;
	return typeof read_at === "number" && read_at > 1e12 ? { ...fields, read_at: Math.floor(read_at / 1e6) } : fields;
}

function dumpTables(db: PhoneDb): Record<string, Json[]> {
	const connection = (db as unknown as { db: { query(sql: string): { all(): unknown[] } } }).db;
	const names = (connection.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map(
		(row) => row.name,
	);
	const tables: Record<string, Json[]> = {};
	for (const name of names) tables[name] = connection.query(`SELECT * FROM "${name}" ORDER BY rowid`).all().map(withReadSecond);
	return tables;
}

async function execute(spec: Run, deps: PhoneDeps): Promise<{ error: string | null; exit: number }> {
	try {
		const { count, handle, meta, as, from, since, grep, text } = spec.args;
		if (spec.verb === "messages") phoneInbox({ n: count, handle, meta, as, from, in: spec.args.in, out: spec.args.out, since, grep, text }, deps);
		else if (spec.verb === "unread") await phoneVoicemail(deps, { as, text });
		else await phoneWatch({ for: spec.args.for, new: spec.args.new, as, untilMessage: spec.args.untilMessage, text }, deps, () => RANDOM);
		return { error: null, exit: 0 };
	} catch (error) {
		if (!(error instanceof DgCliError)) throw error;
		return { error: error.message, exit: error.exitCode };
	}
}

async function runCase(spec: Case) {
	const dir = mkdtempSync(join(tmpdir(), "phone-read-fixture-"));
	const clock: Clock = { ms: 0 };
	const now = () => START + Math.floor(clock.ms / 1000);
	const paths = resolveDgPaths({ env: { DG_HOME: dir } });
	const dbPath = PhoneDb.path(paths);
	const db = PhoneDb.openAt(dbPath, paths.phoneRoot, now);
	const other = PhoneDb.openAt(dbPath, paths.phoneRoot, now);
	try {
		seedDb(db, spec.seed);
		const runs = [];
		for (const item of spec.runs) {
			let out = "";
			const pending = [...(item.inserts ?? [])];
			const start = clock.ms;
			const deps = {
				paths,
				db,
				write: (text: string) => {
					out += text;
				},
				writeErr: () => {},
				now,
				env: item.env ?? {},
				sleep: async (ms: number) => {
					clock.ms += ms;
					while (pending.length > 0 && pending[0]!.atMs <= clock.ms - start) addMessages(other, pending.shift()!.messages);
				},
			} as unknown as PhoneDeps;
			for (const statement of item.presql ?? []) (db as unknown as { db: { run(sql: string): void } }).db.run(statement);
			const before = dumpTables(db);
			const result = await execute(item, deps);
			const tables = dumpTables(db);
			runs.push({
				name: item.name,
				verb: item.verb,
				args: item.args,
				env: item.env ?? {},
				inserts: item.inserts ?? [],
				presql: item.presql ?? [],
				status: item.status,
				stdout: out.split(paths.phoneRoot).join(ROOT_TOKEN),
				error: result.error,
				exit: result.exit,
				elapsedMs: clock.ms - start,
				tablesChanged: JSON.stringify(before) !== JSON.stringify(tables),
				tables,
			});
		}
		return { name: spec.name, seed: spec.seed, runs };
	} finally {
		other.close();
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

export async function readFixtureFiles(): Promise<Record<string, string>> {
	const rows = [];
	for (const spec of CASES) rows.push(await runCase(spec));
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	return {
		"read/cases.json": render({
			source: "phoneInbox, phoneVoicemail and phoneWatch from pkg/dg-agent/src/phone/commands.ts over a real PhoneDb, with a virtual clock and a second connection that inserts rows during watch; the phone root is replaced by @root@",
			root: ROOT_TOKEN,
			start: START,
			random: RANDOM,
			keyPrefix: KEY_PREFIX,
			keyLabels: Object.fromEntries(["me"].map((label) => [label, { nsec: nip19.nsecEncode(secretOf(label)), npub: npubOfLabel(label) }])),
			rows,
		}),
	};
}

const DAY_SECONDS = 86_400;
const PARITY_SHIFT = Math.floor(Date.now() / 1000 / DAY_SECONDS) * DAY_SECONDS - START;
const PARITY_SEED: Seed = { ...ROOM_OUT, messages: ROOM_OUT.messages.map((message) => ({ ...message, ts: message.ts + PARITY_SHIFT })) };

if (import.meta.main) {
	const [mode, home] = process.argv.slice(2);
	if (!home || (mode !== "--seed" && mode !== "--dump")) throw new Error("usage: phone-read-fixtures.ts --seed|--dump <dg-home>");
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	const db = PhoneDb.openAt(PhoneDb.path(paths), paths.phoneRoot, () => Math.floor(Date.now() / 1000));
	try {
		if (mode === "--seed") seedDb(db, PARITY_SEED);
		else {
			const tables = dumpTables(db);
			const messages = (tables.messages ?? []).map((row): Record<string, Json> => {
				const { read_at, received_at, ...rest } = row as Record<string, Json>;
				return { ...rest, read: read_at !== null };
			});
			const extReads = (tables.ext_reads ?? [])
				.map((row) => row as Record<string, Json>)
				.filter((row) => row.ext === "agent-a2")
				.map(({ message_id, ext }) => ({ message_id, ext }));
			process.stdout.write(`${JSON.stringify({ messages, extReads })}\n`);
		}
	} finally {
		db.close();
	}
}
