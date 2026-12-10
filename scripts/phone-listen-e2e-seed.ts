import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { hexToBytes } from "@noble/hashes/utils.js";
import { nip19 } from "nostr-tools";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";
import { createHookRunner } from "../pkg/dg-agent/src/phone/hook";
import { addContact } from "../pkg/dg-agent/src/phone/store";
import { party, rumorOf, sealOf, seedsFor, wrapOf } from "./phone-fixtures";
import { seedListenerHome } from "./native-listener-ram";

const KIND_CHAT = 14;
const TEXT = "e2e hello from alice";
const CAPTURE = 'cat >> "$0"; printf "\\n" >> "$0"';

export type E2eSeed = { nsec: string; wrapJson: string; expectedPayloads: string[] };

async function expectedPayloadsFor(messageId: string, at: number, aliceNpub: string): Promise<string[]> {
	const dir = mkdtempSync(join(tmpdir(), "phone-e2e-expected-"));
	const paths = resolveDgPaths({ env: { DG_HOME: dir } });
	const db = PhoneDb.openAt(join(dir, "phone.db"), dir, () => at);
	try {
		db.putKey({ id: "default", nsec: null, in_store: 1 });
		db.insertContact({ npub: aliceNpub, handle: "alice", relays: "[]", key_id: "default", added_at: at, via: "accept", origin_npub: null, runtime: null });
		db.addMessage({ id: messageId, direction: "in", ts: at, sender: aliceNpub, contact: aliceNpub, text: TEXT, call: 0 });
		const captureFile = join(dir, "capture");
		const target = { kind: "command" as const, argv: ["sh", "-c", CAPTURE, captureFile], timeoutMs: 10_000 };
		const runner = createHookRunner(db, target, () => () => {}, paths.phoneRoot);
		await runner.notify();
		await runner.settle();
		return readFileSync(captureFile, "utf8")
			.split("\n")
			.filter((line) => line.length > 0);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

export async function seedE2e(dgHome: string, relayUrl: string, now: number, rosterDefault = false): Promise<E2eSeed> {
	const me = party("e2e:me");
	const alice = party("e2e:alice");
	const aliceNpub = nip19.npubEncode(alice.pub);
	const env = { DG_HOME: dgHome };
	mkdirSync(dgHome, { recursive: true });
	seedListenerHome(env, relayUrl, hexToBytes(me.secret));
	const paths = resolveDgPaths({ env });
	const db = PhoneDb.open(paths, () => now);
	try {
		if (rosterDefault) db.unset("roster");
		else db.set("roster", false);
		addContact(db, { npub: aliceNpub, handle: "alice", relays: [relayUrl], keyId: "default", addedAt: now, via: "accept" });
	} finally {
		db.close();
	}
	const rumorAt = now - 60;
	const seeds = { ...seedsFor("e2e", 0, false), rumorAt, sealAt: rumorAt - 10, wrapAt: rumorAt - 20 };
	const rumor = rumorOf({ kind: KIND_CHAT, content: TEXT, tags: [["p", me.pub]] }, alice.secret, rumorAt);
	const seal = sealOf(JSON.stringify(rumor), alice, me.pub, seeds);
	const wrap = wrapOf(JSON.stringify(seal), me.pub, seeds);
	return {
		nsec: nip19.nsecEncode(hexToBytes(me.secret)),
		wrapJson: JSON.stringify(wrap),
		expectedPayloads: await expectedPayloadsFor(wrap.id, rumorAt, aliceNpub),
	};
}

if (import.meta.main) {
	const [dgHome, relayUrl, flag] = process.argv.slice(2);
	if (!dgHome || !relayUrl) throw new Error("usage: phone-listen-e2e-seed.ts <dg-home> <relay-url> [--roster-default]");
	process.stdout.write(`${JSON.stringify(await seedE2e(dgHome, relayUrl, Math.floor(Date.now() / 1000), flag === "--roster-default"))}\n`);
}
