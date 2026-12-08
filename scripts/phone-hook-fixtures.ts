import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";
import { createHookRunner } from "../pkg/dg-agent/src/phone/hook";
import {
	DEFAULT_ON_MESSAGE_TIMEOUT_SECONDS,
	nextOnMessageRetryDelayMs,
	ON_MESSAGE_MAX_ATTEMPTS,
	parseOnMessageTimeoutSeconds,
} from "../pkg/dg-agent/src/phone/push";

const NOW = 1_800_000_000;
const ROOT_TOKEN = "@root@";
const CAPTURE = 'cat >> "$0"; printf "\\n" >> "$0"';
const ALICE = "npub1alice";
const BOB = "npub1bobbobbobbobbobbobbobbobbobbobbob";
const IMAGE = JSON.stringify({ sha256: "ab".repeat(32), type: "image/png", size: 1234 });

type MessageSeed = {
	id: string;
	ts: number;
	sender: string;
	contact: string;
	text: string;
	call?: number;
	thread_id?: string;
	file?: string;
	ext?: string;
	peer_ext?: string;
	direction?: "in" | "out";
};
type ContactSeed = { npub: string; handle: string };
type ThreadSeed = { id: string; handle: string; subject: string };
type Case = { name: string; contacts: ContactSeed[]; threads: ThreadSeed[]; messages: MessageSeed[]; stillUnread?: string[]; imageFetch?: string[] };

const direct = (id: string, over: Partial<MessageSeed> = {}): MessageSeed => ({
	id,
	ts: NOW - 100,
	sender: ALICE,
	contact: ALICE,
	text: `text of ${id}`,
	...over,
});

const CASES: Case[] = [
	{ name: "direct-plain", contacts: [{ npub: ALICE, handle: "alice" }], threads: [], messages: [direct("m1")] },
	{ name: "direct-unknown-contact", contacts: [], threads: [], messages: [direct("m1")] },
	{ name: "direct-call", contacts: [{ npub: ALICE, handle: "alice" }], threads: [], messages: [direct("m1", { call: 1, text: "hello" })] },
	{
		name: "direct-ext-and-from-ext",
		contacts: [{ npub: ALICE, handle: "alice" }],
		threads: [],
		messages: [direct("m1", { ext: "build", peer_ext: "ci" }), direct("m2", { ts: NOW - 90, ext: "", peer_ext: "" })],
	},
	{ name: "direct-with-file", contacts: [{ npub: ALICE, handle: "alice" }], threads: [], messages: [direct("m1", { file: IMAGE, text: "[image]" })] },
	{
		name: "direct-file-json-rejected",
		contacts: [{ npub: ALICE, handle: "alice" }],
		threads: [],
		messages: [
			direct("m1", { file: JSON.stringify({ sha256: "ab".repeat(32), type: "image/gif", size: 1 }) }),
			direct("m2", { ts: NOW - 90, file: JSON.stringify({ sha256: "AB".repeat(32), type: "image/png", size: 1 }) }),
			direct("m3", { ts: NOW - 80, file: JSON.stringify({ sha256: "ab".repeat(32), type: "image/png", size: 1.5 }) }),
			direct("m4", { ts: NOW - 70, file: "not json" }),
			direct("m5", { ts: NOW - 60, file: JSON.stringify({ sha256: "ab".repeat(32), type: "image/jpeg", size: 9 }) }),
			direct("m6", { ts: NOW - 50, file: JSON.stringify({ sha256: "cd".repeat(32), type: "image/webp", size: 0 }) }),
		],
	},
	{
		name: "direct-escapes",
		contacts: [{ npub: ALICE, handle: "alice" }],
		threads: [],
		messages: [
			direct("m1", { text: 'quote " backslash \\ newline \n tab \t bell \u0007 unicode é\u{1f4a9} sep    del \u007f' }),
			direct("m2", { ts: NOW - 90, text: "<tag> & 'single' / slash" }),
		],
	},
	{
		name: "thread-known-sender",
		contacts: [{ npub: BOB, handle: "bob" }],
		threads: [{ id: "0123456789abcdef", handle: "#crew", subject: "crew" }],
		messages: [{ id: "t1", ts: NOW - 100, sender: BOB, contact: BOB, text: "hi crew", thread_id: "0123456789abcdef" }],
	},
	{
		name: "thread-unknown-sender",
		contacts: [],
		threads: [{ id: "fedcba9876543210", handle: "#late", subject: "late" }],
		messages: [{ id: "t1", ts: NOW - 100, sender: BOB, contact: BOB, text: "who am i", thread_id: "fedcba9876543210" }],
	},
	{
		name: "thread-with-file-and-peer-ext",
		contacts: [{ npub: BOB, handle: "+bob" }],
		threads: [{ id: "0123456789abcdef", handle: "#crew", subject: "crew" }],
		messages: [{ id: "t1", ts: NOW - 100, sender: BOB, contact: BOB, text: "[image]", thread_id: "0123456789abcdef", file: IMAGE, peer_ext: "ci", ext: "ignored" }],
	},
	{
		name: "oldest-first-ties-by-id",
		contacts: [{ npub: ALICE, handle: "alice" }],
		threads: [],
		messages: [direct("c", { ts: NOW - 50 }), direct("b", { ts: NOW - 50 }), direct("a", { ts: NOW - 40 }), direct("z", { ts: NOW - 60 })],
	},
	{
		name: "skips-system-sender-out-direction-and-pending-image",
		contacts: [{ npub: ALICE, handle: "alice" }],
		threads: [],
		messages: [
			direct("sys", { sender: "phone", contact: ALICE }),
			direct("sent", { direction: "out", sender: "npub1me" }),
			direct("pending", { text: "[image pending]" }),
			direct("ready", { ts: NOW - 20 }),
		],
		imageFetch: ["pending"],
		stillUnread: ["sys", "pending"],
	},
];

function seedDb(db: PhoneDb, spec: Case): void {
	db.putKey({ id: "default", nsec: null, in_store: 1 });
	for (const contact of spec.contacts) {
		db.insertContact({ npub: contact.npub, handle: contact.handle, relays: "[]", key_id: "default", added_at: NOW, via: "accept", origin_npub: null, runtime: null });
	}
	for (const thread of spec.threads) {
		db.insertThread({ id: thread.id, handle: thread.handle, subject: thread.subject, key_id: "default", created_at: NOW, via: "listen" });
	}
	for (const message of spec.messages) {
		db.addMessage({
			id: message.id,
			direction: message.direction ?? "in",
			ts: message.ts,
			sender: message.sender,
			contact: message.contact,
			text: message.text,
			call: message.call ?? 0,
			thread_id: message.thread_id,
			file: message.file,
			ext: message.ext,
			peer_ext: message.peer_ext,
		});
	}
	for (const id of spec.imageFetch ?? []) {
		db.addImageFetch({ message_id: id, sender: "ab".repeat(32), key_id: "default", x: "cd".repeat(32), ox: "ef".repeat(32), size: 100, key: "01".repeat(32), nonce: "02".repeat(12), next_at: NOW, deadline: NOW + 1000 });
	}
}

async function runCase(spec: Case) {
	const dir = mkdtempSync(join(tmpdir(), "phone-hook-fixture-"));
	const paths = resolveDgPaths({ env: { DG_HOME: dir } });
	const db = PhoneDb.openAt(join(dir, "phone.db"), dir, () => NOW);
	try {
		seedDb(db, spec);
		const captureFile = join(dir, "capture");
		const target = { kind: "command" as const, argv: ["sh", "-c", CAPTURE, captureFile], timeoutMs: 10_000 };
		const runner = createHookRunner(db, target, () => () => {}, paths.phoneRoot);
		await runner.notify();
		await runner.settle();
		let captured = "";
		try {
			captured = readFileSync(captureFile, "utf8");
		} catch {}
		const payloads = captured
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line) => line.split(paths.phoneRoot).join(ROOT_TOKEN));
		const unread = (db as unknown as { db: { query(sql: string): { all(): { id: string }[] } } }).db
			.query("SELECT id FROM messages WHERE read_at IS NULL AND id NOT LIKE 'phone-notice-%' ORDER BY id")
			.all()
			.map((row) => row.id);
		return { name: spec.name, contacts: spec.contacts, threads: spec.threads, messages: spec.messages, imageFetch: spec.imageFetch ?? [], payloads, unread };
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

function timeoutRow(value: string | undefined): { value: string | null; seconds: number | null } {
	try {
		return { value: value ?? null, seconds: parseOnMessageTimeoutSeconds(value) };
	} catch {
		return { value: value ?? null, seconds: null };
	}
}

const TIMEOUT_INPUTS = ["30", "5", "0.5", "1.5", "7.25", "0", "-1", "abc", "", " 5 ", "0x10", "1e2", "Infinity", "NaN", "5s", "+5", ".5", "5.", "00012"];

export async function hookFixtureFiles(): Promise<Record<string, string>> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	const rows = [];
	for (const spec of CASES) rows.push(await runCase(spec));
	return {
		"hook/payload.json": render({
			source: "createHookRunner from pkg/dg-agent/src/phone/hook.ts over a real PhoneDb, with a command that appends its stdin to a file; the phone root is replaced by @root@",
			root: ROOT_TOKEN,
			rows,
		}),
		"hook/retry.json": render({
			source: "nextOnMessageRetryDelayMs, ON_MESSAGE_MAX_ATTEMPTS and parseOnMessageTimeoutSeconds from pkg/dg-agent/src/phone/push.ts",
			maxAttempts: ON_MESSAGE_MAX_ATTEMPTS,
			defaultTimeoutSeconds: DEFAULT_ON_MESSAGE_TIMEOUT_SECONDS,
			delaysMs: Array.from({ length: 9 }, (_, attempt) => nextOnMessageRetryDelayMs(attempt)),
			timeouts: [...TIMEOUT_INPUTS.map(timeoutRow), timeoutRow(undefined)],
		}),
	};
}
