import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import { Command } from "commander";
import { generateSecretKey, getPublicKey, nip17, nip19, nip59, type NostrEvent } from "nostr-tools";
import { decodeCard, encodeCard, NO_EXPIRY } from "../../src/phone/card";
import { type KeyEntry, ring, unwrapIncoming } from "../../src/phone/chat";
import {
	phoneAccept,
	phoneContacts,
	phoneContactsRemove,
	phoneContactsRename,
	phoneFiles,
	phoneInbox,
	phoneInvite,
	phoneNumber,
	phoneSay,
	phoneStatus,
	phoneThreadNew,
	phoneVoicemail,
	phoneWatch,
	type PhoneDeps,
	registerPhoneCommands,
	WATCH_MAX_DELAY_MS,
	WATCH_MIN_DELAY_MS,
	WATCH_TICK_MS,
} from "../../src/phone/commands";
import { WATCH_CUTOFF_ENV } from "../../src/phone/watch";
import { OUTBOX_DIR, PHONE_SYSTEM_SENDER, PhoneDb } from "../../src/phone/db";
import { MAX_IMAGE_BYTES } from "../../src/phone/image";
import { keyPeriod, storeVaultItem, VAULT_TTL_SECONDS, vaultKeyName } from "../../src/phone/vault";
import { createFakeCredentials, type FakeCredentials } from "./fake-vault";
import { createFileKey, ensureNumberKey, readFileKey } from "../../src/phone/keys";
import { listenerPidPath } from "../../src/phone/listener";
import {
	addContact,
	type ContactRecord,
	DEFAULT_RELAYS,
	findContactByHandle,
	gateFor,
	listContacts,
	liveInvites,
	numberKeyId,
	readRelays,
	removeContact,
	subscriptionRelays,
	writeListener,
	writeNumberKeyId,
} from "../../src/phone/store";
import { jpegWithGpsExif } from "./fake-image";
import { createFakePool, freshNpub as realNpub, makeHomeTracker, makePhoneDeps, parseNdjson, type FakePool } from "./fake-pool";

let tracker: ReturnType<typeof makeHomeTracker>;
let out: string[];
let pool: FakePool;
const NOW = Math.floor(Date.now() / 1000);

function deps(home: string, poolOverride: FakePool = pool): PhoneDeps {
	const d = makePhoneDeps({ home, pool: poolOverride, write: (text) => out.push(text), now: NOW });
	tracker.trackDb(d.db);
	return d;
}

function freshHome(): string {
	return tracker.freshHome();
}

function lines(): unknown[] {
	return parseNdjson(out);
}

function findHandle(peer: PhoneDeps, handle: string): ContactRecord | undefined {
	return listContacts(peer.db).find((contact) => contact.handle === handle);
}

function callCard(npub: string, handle: string, relays: string[] = ["wss://a.example"]): string {
	return encodeCard({ npub, relays, secret: "cd".repeat(32), exp: NO_EXPIRY, handle });
}

function ownedCard(handle: string, relays: string[] = ["wss://a.example"]): { card: string; npub: string; sk: Uint8Array } {
	const sk = generateSecretKey();
	const npub = nip19.npubEncode(getPublicKey(sk));
	return { card: callCard(npub, handle, relays), npub, sk };
}

/** Asserts a refused accept exits 1 and leaves contacts, keys, the number-key setting, messages, and stdout untouched. */
async function expectRefused(peer: PhoneDeps, message: string, run: () => Promise<void>): Promise<void> {
	const contacts = listContacts(peer.db);
	const keys = peer.db.listKeyIds();
	const numberKey = peer.db.get<string>("number_key");
	out = [];
	let thrown: unknown;
	try {
		await run();
	} catch (err) {
		thrown = err;
	}
	expect(thrown).toBeInstanceOf(DgCliError);
	const error = thrown as DgCliError;
	expect(error.exitCode).toBe(1);
	expect(error.message).toBe(message);
	expect(listContacts(peer.db)).toEqual(contacts);
	expect(peer.db.listKeyIds()).toEqual(keys);
	expect(peer.db.get<string>("number_key")).toBe(numberKey);
	expect(peer.db.recentMessages(20)).toEqual([]);
	expect(out).toEqual([]);
	expect(pool.events).toEqual([]);
}

function addTestContact(db: PhoneDb, overrides: Partial<ContactRecord> = {}): ContactRecord {
	const record: ContactRecord = {
		npub: realNpub(),
		handle: "velora",
		relays: ["wss://a.example"],
		keyId: numberKeyId(db),
		addedAt: NOW,
		via: "accept",
		...overrides,
	};
	addContact(db, record);
	return record;
}

function blockMessageRows(db: PhoneDb, raise = "ABORT, 'no'"): void {
	(db as unknown as { db: Database }).db.run(
		`CREATE TRIGGER no_rows BEFORE INSERT ON messages BEGIN SELECT RAISE(${raise}); END`,
	);
}

beforeEach(() => {
	tracker = makeHomeTracker("dg-phone-cli-");
	out = [];
	pool = createFakePool();
});

afterEach(() => {
	tracker.cleanup();
});

describe("number", () => {
	it("creates a number on first call and prints the same card on a second call", async () => {
		const d = deps(freshHome());

		await phoneNumber({}, d);
		const first = lines()[0] as { card: string; npub: string; as: string; rotated: boolean };
		out = [];
		await phoneNumber({}, d);
		const second = lines()[0] as { card: string };

		expect(first.as).toBe("dg");
		expect(first.rotated).toBe(false);
		expect(second.card).toBe(first.card);
		expect(decodeCard(first.card, NOW).npub).toBe(first.npub);
	});

	it("--rotate prints a different card and sets rotated true", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		const before = lines()[0] as { card: string };
		out = [];

		await phoneNumber({ rotate: true }, d);
		const after = lines()[0] as { card: string; rotated: boolean };

		expect(after.rotated).toBe(true);
		expect(after.card).not.toBe(before.card);
	});

	it("--as saves the self name and --relay persists the relay list, both read back by the next call", async () => {
		const d = deps(freshHome());
		await phoneNumber({ as: "dante", relay: ["wss://custom.example"] }, d);
		out = [];

		await phoneNumber({}, d);
		const printed = lines()[0] as { as: string; relays: string[] };

		expect(printed.as).toBe("dante");
		expect(printed.relays).toEqual(["wss://custom.example"]);
	});

	it("never carries an expiry", async () => {
		const d = deps(freshHome());

		await phoneNumber({}, d);

		expect((lines()[0] as { expires_at: null; open_invites: unknown[] }).expires_at).toBeNull();
		expect((lines()[0] as { open_invites: unknown[] }).open_invites).toEqual([]);
	});

	it("shows the expiry invite just printed on a following number, while the number card itself stays open", async () => {
		const d = deps(freshHome());
		await phoneInvite({ name: "barron", ttl: "24" }, d);
		const invited = lines()[0] as { expires_at: string };
		out = [];

		await phoneNumber({}, d);
		const printed = lines()[0] as { expires_at: string | null; open_invites: { handle: string; expires_at: string }[] };

		expect(invited.expires_at).not.toBeNull();
		expect(printed.expires_at).toBeNull();
		expect(printed.open_invites).toEqual([{ handle: "+barron", expires_at: invited.expires_at }]);
	});

	it("reports the live listener from the pid file, and null when none is running", async () => {
		const d = deps(freshHome());

		await phoneNumber({}, d);
		expect(lines()[0]).toMatchObject({ listener: null });

		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: process.pid, since: NOW, hook: null }));
		out = [];
		await phoneNumber({}, d);

		expect(lines()[0]).toMatchObject({ listener: { pid: process.pid, since: NOW } });
	});

	it("rejects a bad --as", async () => {
		const d = deps(freshHome());

		await expect(phoneNumber({ as: "Not Ok" }, d)).rejects.toThrow(DgCliError);
	});
});

describe("invite", () => {
	it("prints a card whose secret and expiry are a fresh one-time invite", async () => {
		const d = deps(freshHome());

		await phoneInvite({}, d);
		const printed = lines()[0] as { card: string; expires_at: string; as: string; handle: string | null };
		const decoded = decodeCard(printed.card, NOW);

		expect(decoded.exp).toBe(NOW + 24 * 3600);
		expect(printed.expires_at).toBe(new Date((NOW + 24 * 3600) * 1000).toISOString());
		expect(printed.as).toBe("dg");
		expect(printed.handle).toBeNull();
	});

	it("saves --relay on the invite and adds it to the listener subscription without changing the number relays", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];

		await phoneInvite({ relay: ["wss://invite.example"] }, d);

		const printed = lines()[0] as { card: string };
		expect(decodeCard(printed.card, NOW).relays).toEqual(["wss://invite.example"]);
		expect(readRelays(d.db)).toEqual(DEFAULT_RELAYS);
		expect(liveInvites(d.db)[0]?.relays).toEqual(["wss://invite.example"]);
		expect(subscriptionRelays(d.db)).toEqual([...DEFAULT_RELAYS, "wss://invite.example"]);
	});

	it("--name pre-assigns the contact's handle and reports it", async () => {
		const d = deps(freshHome());

		await phoneInvite({ name: "grok" }, d);

		expect((lines()[0] as { handle: string }).handle).toBe("+grok");
	});

	it("rejects a ttl that is not a positive number of hours", async () => {
		const d = deps(freshHome());

		await expect(phoneInvite({ ttl: "0" }, d)).rejects.toThrow('ttl must be a positive number of hours, got "0"');
		await expect(phoneInvite({ ttl: "soon" }, d)).rejects.toThrow("ttl must be a positive number of hours");
	});

	it("rejects --name already used by a contact", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		addTestContact(d.db, { handle: "grok" });

		await expect(phoneInvite({ name: "grok" }, d)).rejects.toThrow('"grok" is already used by +grok');
	});
});

describe("accept", () => {
	it("admits a fresh contact from the new card; the pre-rotate card's secret no longer admits", async () => {
		const owner = deps(freshHome());
		await phoneNumber({}, owner);
		const oldCard = (lines()[0] as { card: string }).card;
		out = [];
		await phoneNumber({ rotate: true }, owner);
		const newCard = (lines()[0] as { card: string }).card;
		out = [];

		const peer = deps(freshHome(), pool);
		await phoneAccept(newCard, "hi there", peer);
		const accepted = lines()[0] as { handle: string; npub: string };
		expect(accepted.handle).toBe("+dg");

		const [ringEvent] = pool.events;
		const ownerKey = await ensureNumberKey(owner);
		const keyEntry: KeyEntry = { id: numberKeyId(owner.db), pub: getPublicKey(ownerKey.sk), sk: ownerKey.sk };
		const ownerGate = gateFor(owner.db);

		const admittedNew = unwrapIncoming(ringEvent, [keyEntry], ownerGate, NOW);
		expect(admittedNew?.message.call).toBe(true);
		expect(admittedNew?.newContact).toMatchObject({ via: "number" });

		const oldSecret = decodeCard(oldCard, NOW).secret;
		expect(oldSecret).not.toBe(decodeCard(newCard, NOW).secret);
		const anotherCaller = generateSecretKey();
		const staleRing = ring("too late", anotherCaller, getPublicKey(ownerKey.sk), oldSecret, "latecomer");

		expect(unwrapIncoming(staleRing, [keyEntry], ownerGate, NOW)).toBeNull();
	});

	it("removes the contact it just added when no relay accepts", async () => {
		const owner = deps(freshHome());
		await phoneNumber({}, owner);
		const card = (lines()[0] as { card: string }).card;
		out = [];

		const peer = deps(freshHome(), createFakePool([]));

		await expect(phoneAccept(card, "hi", peer)).rejects.toThrow("no relay accepted the call");
		expect(listContacts(peer.db)).toEqual([]);
	});

	it("prints the result and keeps the contact when the sent call cannot be saved", async () => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const peer = deps(freshHome(), pool);
		blockMessageRows(peer.db);
		out = [];

		await expect(phoneAccept(card, "hi", peer)).rejects.toThrow("the message was sent but could not be saved");

		expect(lines()).toMatchObject([{ handle: "+dg", id: expect.any(String) }]);
		expect(listContacts(peer.db)).toHaveLength(1);
	});

	it("stops waiting for a blocked output after a call is sent and warns not to send it again", async () => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const peer = deps(freshHome(), pool);
		await phoneNumber({}, peer);
		const warnings: string[] = [];
		const stuck = { ...peer, write: () => new Promise<void>(() => {}), writeErr: (text: string) => void warnings.push(text), printWaitMs: 20 };

		await phoneAccept(card, "hi", stuck);

		expect(warnings).toContain("dg agent: the message was sent but its result could not be printed; do not send it again\n");
		expect(peer.db.recentMessages(5).map((row) => row.text)).toContain("hi");
	});

	it("stops waiting for a blocked output after an invite is saved and warns that its card was not shown", async () => {
		const d = deps(freshHome());
		const warnings: string[] = [];
		const stuck = { ...d, write: () => new Promise<void>(() => {}), writeErr: (text: string) => void warnings.push(text), printWaitMs: 20 };

		await phoneInvite({ name: "barron" }, stuck);

		expect(warnings).toContain("dg agent: the invite was saved but its card could not be printed; run the command again\n");
	});

	it("keeps the call and the new relays of a contact when the reader of the output is gone", async () => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const { npub, relays } = decodeCard(card, NOW);
		const peer = deps(freshHome(), pool);
		await phoneNumber({}, peer);
		addTestContact(peer.db, { npub, relays: ["wss://old.example"] });
		peer.write = () => Promise.reject(new Error("broken pipe"));

		await expect(phoneAccept(card, "hi", peer)).rejects.toThrow("broken pipe");

		expect(listContacts(peer.db).map((contact) => contact.relays)).toEqual([relays]);
		expect(peer.db.recentMessages(5).map((row) => row.text)).toContain("hi");
	});

	it.each([true, false])("saves the contact and shares the roster while the output is blocked (existing contact: %p)", async (existing) => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const { npub, relays } = decodeCard(card, NOW);
		const peer = deps(freshHome(), pool);
		await phoneNumber({}, peer);
		if (existing) addTestContact(peer.db, { npub, relays: ["wss://old.example"] });
		const blocked = Promise.withResolvers<void>();
		peer.write = () => blocked.promise;
		const sent = () => new Set(pool.events.map((event) => event.id)).size;

		const accepting = phoneAccept(card, "hi", peer);
		try {
			const deadline = Date.now() + 2_000;
			while (sent() < 2 && Date.now() < deadline) await Bun.sleep(5);

			expect(sent()).toBe(2);
			expect(listContacts(peer.db).map((contact) => contact.relays)).toEqual([relays]);
			expect(peer.db.unreadMessages().map((row) => row.text)).toEqual(existing ? [] : ["accepted +dg"]);
		} finally {
			blocked.resolve();
			await accepting;
		}
	});

	it("shares the roster when an old file stops the local notice", async () => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const peer = deps(freshHome(), pool);
		await phoneNumber({}, peer);
		out = [];
		const broken = spyOn(peer.db as unknown as { pruneMessages(): void }, "pruneMessages").mockImplementation(() => {
			throw new Error("permission denied");
		});
		try {
			await phoneAccept(card, "hi", peer);
		} finally {
			broken.mockRestore();
		}

		expect(lines()).toMatchObject([{ handle: "+dg" }]);
		expect(new Set(pool.events.map((event) => event.id)).size).toBe(2);
	});

	it("shares the roster when the new relays of a contact cannot be saved", async () => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const peer = deps(freshHome(), pool);
		await phoneNumber({}, peer);
		addTestContact(peer.db, { npub: decodeCard(card, NOW).npub, relays: ["wss://old.example"] });
		(peer.db as unknown as { db: Database }).db.run("CREATE TRIGGER no_contact BEFORE UPDATE ON contacts BEGIN SELECT RAISE(ABORT, 'no contact'); END");

		await expect(phoneAccept(card, "hi", peer)).rejects.toThrow("no contact");

		expect(new Set(pool.events.map((event) => event.id)).size).toBe(2);
	});

	it("restarts a stale listener after an accept when the reader of the output is gone", async () => {
		await phoneNumber({}, deps(freshHome()));
		const card = (lines()[0] as { card: string }).card;
		const peer = deps(freshHome(), pool);
		await phoneNumber({}, peer);
		writeFileSync(listenerPidPath(peer.paths), JSON.stringify({ pid: process.ppid, since: 1, hook: null, version: "0.0.0" }));
		const killed: number[] = [];
		const closed = { ...peer, write: () => Promise.reject(new Error("broken pipe")), kill: (pid: number) => void killed.push(pid), isOurListener: () => true };

		await expect(phoneAccept(card, "hi", closed)).rejects.toThrow("broken pipe");

		expect(killed).toEqual([process.ppid]);
	});

	it("re-accepting a contact it already holds upserts relays and keeps the handle", async () => {
		const owner = deps(freshHome());
		await phoneNumber({}, owner);
		const card = (lines()[0] as { card: string }).card;
		out = [];
		const peer = deps(freshHome(), pool);
		await phoneAccept(card, "hi", peer);
		const firstHandle = (lines()[0] as { handle: string }).handle;
		out = [];

		await phoneAccept(card, "hi again", peer);
		const secondHandle = (lines()[0] as { handle: string }).handle;

		expect(secondHandle).toBe(firstHandle);
		expect(listContacts(peer.db)).toHaveLength(1);
	});

	it("rings an existing contact with that contact's key and does not mint a number key", async () => {
		const peer = deps(freshHome(), pool);
		const workSk = createFileKey(peer.db, "work") as Uint8Array;
		const contactSk = generateSecretKey();
		const contactNpub = nip19.npubEncode(getPublicKey(contactSk));
		addTestContact(peer.db, { npub: contactNpub, handle: "velora", keyId: "work" });
		const card = encodeCard({
			npub: contactNpub,
			relays: ["wss://a.example"],
			secret: "ab".repeat(32),
			exp: NO_EXPIRY,
			handle: "velora",
		});

		await phoneAccept(card, "hi", peer);

		const rumor = nip59.unwrapEvent(pool.events[0], contactSk);
		expect(rumor.pubkey).toBe(getPublicKey(workSk));
		expect(listContacts(peer.db)[0]?.keyId).toBe("work");
		expect(peer.db.getKey("default")).toBeUndefined();
	});

	it("records a local accepted notice and marks that contact", async () => {
		const owner = deps(freshHome());
		await phoneNumber({}, owner);
		const card = (lines()[0] as { card: string }).card;
		out = [];
		const peer = deps(freshHome(), pool);

		await phoneAccept(card, "hi", peer);
		out = [];
		phoneContacts(peer);
		expect(lines()[0]).toMatchObject({ handle: "+dg", marker: "accepted" });

		out = [];
		phoneInbox({}, peer);
		const system = (lines() as { text: string; system?: boolean }[]).find((row) => row.text === "accepted +dg");
		expect(system).toMatchObject({ system: true });
	});

	it("refuses a v1 card, which carries no self name, and writes nothing", async () => {
		const peer = deps(freshHome());
		const npub = realNpub();
		const v1 = `dgcall1${Buffer.from(
			JSON.stringify({ v: 1, npub, relays: ["wss://a.example"], secret: "ab".repeat(32), exp: 9_999_999_999 }),
		).toString("base64url")}`;

		await expectRefused(
			peer,
			'this call card\'s self name is missing or "default"; pass --name <handle> to accept it',
			() => phoneAccept(v1, "hi", peer),
		);
	});

	it("accepts a v1 card when --name is set", async () => {
		const owned = ownedCard("ignored");
		const v1 = `dgcall1${Buffer.from(
			JSON.stringify({ v: 1, npub: owned.npub, relays: ["wss://a.example"], secret: "ab".repeat(32), exp: 9_999_999_999 }),
		).toString("base64url")}`;
		const peer = deps(freshHome(), pool);

		await phoneAccept(v1, "hi", peer, { name: "grok" });

		expect(listContacts(peer.db)).toMatchObject([{ handle: "grok", npub: owned.npub, keyId: "default", via: "accept" }]);
		expect(findHandle(peer, "grok-2")).toBeUndefined();
	});

	it("keeps the first contact when two accepts of the same new npub race with different names", async () => {
		const peer = deps(freshHome(), pool);
		const { card } = ownedCard("dg");

		const results = await Promise.allSettled([
			phoneAccept(card, "hi", peer, { name: "first" }),
			phoneAccept(card, "hi", peer, { name: "second" }),
		]);

		expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(listContacts(peer.db)).toHaveLength(1);
		expect(listContacts(peer.db)[0]?.handle).toBe("first");
	});

	it("stores a v1 card with an uppercase npub under the lowercase npub and reuses the contact", async () => {
		const owned = ownedCard("ignored");
		const v1 = `dgcall1${Buffer.from(
			JSON.stringify({ v: 1, npub: owned.npub.toUpperCase(), relays: ["wss://a.example"], secret: "ab".repeat(32), exp: 9_999_999_999 }),
		).toString("base64url")}`;
		const peer = deps(freshHome(), pool);

		await phoneAccept(v1, "hi", peer, { name: "grok" });
		await expect(phoneAccept(v1, "hi", peer, { name: "other" })).rejects.toThrow("this npub is already +grok");

		expect(listContacts(peer.db)).toMatchObject([{ handle: "grok", npub: owned.npub }]);
	});

	it("refuses a card whose key is not a valid public key and saves no contact", async () => {
		const peer = deps(freshHome(), pool);
		const card = callCard(nip19.npubEncode("ff".repeat(32)), "grok");

		await expect(phoneAccept(card, "hi", peer)).rejects.toThrow(DgCliError);

		expect(listContacts(peer.db)).toEqual([]);
	});

	it('refuses a card whose self name is "default" and writes nothing', async () => {
		const peer = deps(freshHome());
		const card = callCard(realNpub(), "default");

		await expectRefused(
			peer,
			'this call card\'s self name is missing or "default"; pass --name <handle> to accept it',
			() => phoneAccept(card, "hi", peer),
		);
	});

	it("accepts a default-named card when --name is an explicit handle, including the word default", async () => {
		const peer = deps(freshHome(), pool);
		const named = ownedCard("default");
		const explicitDefault = ownedCard("default");

		await phoneAccept(named.card, "hi", peer, { name: "+grok" });
		expect(listContacts(peer.db).map((contact) => contact.handle)).toEqual(["grok"]);

		await phoneAccept(explicitDefault.card, "hi", peer, { name: "default" });
		expect(listContacts(peer.db).map((contact) => contact.handle).sort()).toEqual(["default", "grok"]);
	});

	it('accepts a self name that merely contains "default", such as default-2', async () => {
		const peer = deps(freshHome(), pool);
		const owned = ownedCard("default-2");

		await phoneAccept(owned.card, "hi", peer);

		expect(listContacts(peer.db)).toMatchObject([{ handle: "default-2", npub: owned.npub, via: "accept" }]);
	});

	it("does not overwrite a contact when the card self name matches its handle but the npub differs", async () => {
		const peer = deps(freshHome());
		createFileKey(peer.db, "dg");
		const kept = addTestContact(peer.db, { handle: "dg", keyId: "dg", relays: ["wss://kept.example"], via: "migrated" });
		const card = callCard(realNpub(), "dg", ["wss://new.example"]);

		await expectRefused(
			peer,
			"+dg already belongs to a different contact; pass --name <other handle>, or rename or remove it",
			() => phoneAccept(card, "hi", peer),
		);
		expect(listContacts(peer.db)).toEqual([kept]);
		expect(peer.db.getContactByHandle("dg-2")).toBeUndefined();
	});

	it('does not overwrite a contact whose key id is "default" when the card self name is "default"', async () => {
		const peer = deps(freshHome());
		createFileKey(peer.db, "default");
		const kept = addTestContact(peer.db, {
			handle: "merc",
			keyId: "default",
			relays: ["wss://kept.example"],
			via: "migrated",
		});
		const card = callCard(realNpub(), "default", ["wss://new.example"]);

		await expectRefused(
			peer,
			'this call card\'s self name is missing or "default"; pass --name <handle> to accept it',
			() => phoneAccept(card, "hi", peer),
		);
		expect(listContacts(peer.db)).toEqual([kept]);
	});

	it("refuses --name that belongs to a different npub and does not suffix it", async () => {
		const peer = deps(freshHome());
		createFileKey(peer.db, "default");
		const kept = addTestContact(peer.db, { handle: "grok", relays: ["wss://kept.example"] });
		const card = callCard(realNpub(), "default");

		await expectRefused(
			peer,
			"+grok already belongs to a different contact; pass --name <other handle>, or rename or remove it",
			() => phoneAccept(card, "hi", peer, { name: "+grok" }),
		);
		expect(listContacts(peer.db)).toEqual([kept]);
		expect(peer.db.getContactByHandle("grok-2")).toBeUndefined();
	});

	it("keeps a known npub's handle and key when the card self name is default or some other name", async () => {
		const peer = deps(freshHome(), pool);
		const workSk = createFileKey(peer.db, "work") as Uint8Array;
		const owned = ownedCard("default", ["wss://fresh.example"]);
		const saved = addTestContact(peer.db, {
			npub: owned.npub,
			handle: "velora",
			keyId: "work",
			relays: ["wss://old.example"],
			via: "migrated",
		});

		await phoneAccept(owned.card, "again", peer);
		await phoneAccept(callCard(owned.npub, "someone", ["wss://fresh.example"]), "third", peer, { name: "+velora" });

		expect(listContacts(peer.db)).toEqual([{ ...saved, relays: ["wss://fresh.example"] }]);
		expect(peer.db.getContactByHandle("velora-2")).toBeUndefined();
		expect(peer.db.getContactByHandle("default")).toBeUndefined();
		expect(peer.db.getKey("default")).toBeUndefined();
		const rumor = nip59.unwrapEvent(pool.events[0], owned.sk);
		expect(rumor.pubkey).toBe(getPublicKey(workSk));
	});

	it("refuses to rename a known npub through --name", async () => {
		const peer = deps(freshHome());
		createFileKey(peer.db, "work");
		const kept = addTestContact(peer.db, { handle: "velora", keyId: "work" });

		await expectRefused(
			peer,
			"this npub is already +velora; rename or remove that contact before accepting it under a new name",
			() => phoneAccept(callCard(kept.npub, "velora"), "hi", peer, { name: "renamed" }),
		);
		expect(listContacts(peer.db)).toEqual([kept]);
	});

	it("rejects a --name that is not a handle and writes nothing", async () => {
		const peer = deps(freshHome());
		const card = callCard(realNpub(), "alice");

		await expectRefused(
			peer,
			'--name must be 1-32 lowercase letters, digits, or dashes, got "+Grok"',
			() => phoneAccept(card, "hi", peer, { name: "+Grok" }),
		);
	});

	it("signs a new contact with the number key, which is default until number_key says otherwise", async () => {
		const peer = deps(freshHome(), pool);
		const dgSk = createFileKey(peer.db, "dg") as Uint8Array;
		const owned = ownedCard("merc");

		await phoneAccept(owned.card, "hi", peer);

		const contact = listContacts(peer.db)[0];
		expect(contact).toMatchObject({ handle: "merc", npub: owned.npub, keyId: "default", via: "accept" });
		expect(peer.db.get<string>("number_key")).toBe("default");
		const defaultSk = readFileKey(peer.db, "default") as Uint8Array;
		const rumor = nip59.unwrapEvent(pool.events[0], owned.sk);
		expect(rumor.pubkey).toBe(getPublicKey(defaultSk));
		expect(getPublicKey(defaultSk)).not.toBe(getPublicKey(dgSk));
	});

	it("signs a new contact with number_key when migration pointed that at an old line", async () => {
		const peer = deps(freshHome(), pool);
		const dgSk = createFileKey(peer.db, "dg") as Uint8Array;
		writeNumberKeyId(peer.db, "dg");
		const owned = ownedCard("merc");

		await phoneAccept(owned.card, "hi", peer);

		expect(listContacts(peer.db)[0]).toMatchObject({ handle: "merc", keyId: "dg", via: "accept" });
		expect(peer.db.getKey("default")).toBeUndefined();
		const rumor = nip59.unwrapEvent(pool.events[0], owned.sk);
		expect(rumor.pubkey).toBe(getPublicKey(dgSk));
	});

	it("signs a new contact with --key and does not mint the number key", async () => {
		const peer = deps(freshHome(), pool);
		const workSk = createFileKey(peer.db, "work") as Uint8Array;
		const owned = ownedCard("default");

		await phoneAccept(owned.card, "hi", peer, { name: "grok", key: "work" });

		expect(listContacts(peer.db)).toMatchObject([{ handle: "grok", npub: owned.npub, keyId: "work", via: "accept" }]);
		expect(peer.db.getKey("default")).toBeUndefined();
		expect(peer.db.get<string>("number_key")).toBeUndefined();
		const rumor = nip59.unwrapEvent(pool.events[0], owned.sk);
		expect(rumor.pubkey).toBe(getPublicKey(workSk));
	});

	it("refuses --key when that key does not exist and writes nothing", async () => {
		const peer = deps(freshHome());
		const card = callCard(realNpub(), "merc");

		await expectRefused(peer, 'no phone key "missing"; phone accept will not create one', () =>
			phoneAccept(card, "hi", peer, { key: "missing" }),
		);
	});

	it("refuses to switch an existing contact onto --key", async () => {
		const peer = deps(freshHome());
		createFileKey(peer.db, "work");
		createFileKey(peer.db, "dg");
		const kept = addTestContact(peer.db, { handle: "velora", keyId: "work" });

		await expectRefused(
			peer,
			'+velora stays on key "work"; phone accept will not switch its key',
			() => phoneAccept(callCard(kept.npub, "velora"), "hi", peer, { key: "dg" }),
		);
		expect(listContacts(peer.db)[0]?.keyId).toBe("work");
	});

	it("errors with 'no call card given' on empty stdin", async () => {
		const peer = deps(freshHome());

		await expect(phoneAccept("-", undefined, peer)).rejects.toThrow("no call card given");
	});

	it("reads a card from stdin when the argument is - and also accepts the card as an argument", async () => {
		const peer = deps(freshHome(), pool);
		const fromStdin = ownedCard("ada");
		const fromArg = ownedCard("bea");
		peer.readStdin = async () => `${fromStdin.card}\n`;
		const program = new Command();
		program.exitOverride();
		registerPhoneCommands(program, () => peer);

		await program.parseAsync(["phone", "accept", "-", "from-stdin"], { from: "user" });
		await program.parseAsync(["phone", "accept", fromArg.card, "from-arg"], { from: "user" });

		expect(listContacts(peer.db).map((contact) => contact.handle).sort()).toEqual(["ada", "bea"]);
	});

	it("errors on an expired card", async () => {
		const owner = deps(freshHome());
		await phoneInvite({ ttl: "1" }, owner);
		const card = (lines()[0] as { card: string }).card;
		const peer = deps(freshHome());
		peer.now = () => NOW + 3601;

		await expect(phoneAccept(card, "hi", peer)).rejects.toThrow("expired");
	});

	it("wires --name and --key on accept and on the dial synonym", async () => {
		const peer = deps(freshHome(), pool);
		const workSk = createFileKey(peer.db, "work") as Uint8Array;
		const owned = ownedCard("default");
		const program = new Command();
		program.exitOverride();
		registerPhoneCommands(program, () => peer);

		await program.parseAsync(["phone", "accept", "--name", "grok", "--key", "work", owned.card, "hi"], { from: "user" });

		expect(listContacts(peer.db)).toMatchObject([{ handle: "grok", npub: owned.npub, keyId: "work", via: "accept" }]);
		const rumor = nip59.unwrapEvent(pool.events[0], owned.sk);
		expect(rumor.pubkey).toBe(getPublicKey(workSk));

		const other = ownedCard("default");
		await expect(
			program.parseAsync(["phone", "dial", "--name", "grok", other.card, "hi"], { from: "user" }),
		).rejects.toThrow("+grok already belongs to a different contact; pass --name <other handle>, or rename or remove it");
		expect(listContacts(peer.db)).toHaveLength(1);
		expect(listContacts(peer.db)[0]).toMatchObject({ handle: "grok", npub: owned.npub, keyId: "work" });
	});
});

describe("text", () => {
	it("signs with the contact's key_id and publishes to the contact's relays", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		addTestContact(d.db, { handle: "aaa", relays: ["wss://a.example"] });
		addTestContact(d.db, { handle: "bbb", relays: ["wss://b.example"] });

		await phoneSay("+aaa", "hello first", d);
		const first = lines()[0] as { handle: string; id: string; relays_ok: string[] };
		out = [];
		await phoneSay("+bbb", "hello second", d);
		const second = lines()[0] as { handle: string; id: string; relays_ok: string[] };

		expect(first).toMatchObject({ handle: "+aaa", relays_ok: ["wss://a.example", ...DEFAULT_RELAYS] });
		expect(second).toMatchObject({ handle: "+bbb", relays_ok: ["wss://b.example", ...DEFAULT_RELAYS] });
		expect(first.id).not.toBe(second.id);
	});

	it("signs with a legacy key_id, not the number key, so an old peer's one-npub gate keeps accepting us", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		const legacySk = createFileKey(d.db, "work") as Uint8Array;
		const contactSk = generateSecretKey();
		addTestContact(d.db, { npub: nip19.npubEncode(getPublicKey(contactSk)), handle: "velora", keyId: "work" });

		await phoneSay("+velora", "hi", d);

		const [sentEvent] = pool.events;
		const rumor = nip17.unwrapEvent(sentEvent, contactSk);
		const numberKey = await ensureNumberKey(d);
		expect(rumor.pubkey).toBe(getPublicKey(legacySk));
		expect(rumor.pubkey).not.toBe(getPublicKey(numberKey.sk));
	});

	it.skipIf(process.platform === "win32")("saves a sent message when an old file cannot be removed", async () => {
		const home = freshHome();
		const d = deps(home);
		await phoneNumber({}, d);
		addTestContact(d.db);
		const folder = join(d.paths.phoneRoot, OUTBOX_DIR);
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "a".repeat(64)), "old");
		utimesSync(join(folder, "a".repeat(64)), NOW - 3 * 86_400, NOW - 3 * 86_400);
		chmodSync(folder, 0o500);
		out = [];
		try {
			await phoneSay("+velora", "hello", d);
		} finally {
			chmodSync(folder, 0o700);
		}

		expect(lines()).toHaveLength(1);
		expect(d.db.recentMessages(5).map((row) => row.text)).toContain("hello");
	});

	it("counts a sent message as saved when the listener saved it first", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		const add = d.db.addMessage.bind(d.db);
		const twice = spyOn(d.db, "addMessage").mockImplementation((message) => {
			add(message);
			return add(message);
		});
		out = [];
		try {
			await phoneSay("+velora", "hello", d);
		} finally {
			twice.mockRestore();
		}

		expect(lines()).toHaveLength(1);
	});

	it("counts a sent message as saved when a held receipt fails after the row is saved", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		(d.db as unknown as { db: Database }).db.run(
			`CREATE TRIGGER early AFTER INSERT ON messages BEGIN
				INSERT INTO early_receipts (id, signer, recipient, at) VALUES (NEW.id, 'npub1other', NEW.sender, NEW.received_at);
			END;
			CREATE TRIGGER keep_early BEFORE DELETE ON early_receipts BEGIN SELECT RAISE(ABORT, 'busy'); END;`,
		);
		out = [];

		await phoneSay("+velora", "hello", d);

		expect(lines()).toHaveLength(1);
		expect(d.db.recentMessages(5).map((row) => row.text)).toContain("hello");
	});

	it("counts a sent message as saved when the database fails right after the insert", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		const broken = spyOn(d.db, "getMessage").mockImplementation(() => {
			throw new Error("disk I/O error");
		});
		out = [];
		try {
			await phoneSay("+velora", "hello", d);
		} finally {
			broken.mockRestore();
		}

		expect(lines()).toHaveLength(1);
		expect(d.db.recentMessages(5).map((row) => row.text)).toContain("hello");
	});

	it.each(["ABORT, 'no'", "IGNORE"])("prints the result and exits 1 when a sent message cannot be saved (%s)", async (raise) => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		blockMessageRows(d.db, raise);
		out = [];

		const thrown = await phoneSay("+velora", "hello", d).then(
			() => undefined,
			(err: unknown) => err,
		);

		expect(thrown).toBeInstanceOf(DgCliError);
		expect(thrown).toMatchObject({ message: "the message was sent but could not be saved", exitCode: 1 });
		expect(lines()).toMatchObject([{ handle: "+velora", delivered: false }]);
	});

	it("prints the result and exits 1 when a sent group message cannot be saved", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		await phoneThreadNew("#all", ["+velora"], {}, d);
		blockMessageRows(d.db);
		out = [];

		await expect(phoneSay("#all", "hello", d)).rejects.toThrow("the message was sent but could not be saved");

		expect(lines()).toMatchObject([{ handle: "#all", behind: [] }]);
	});

	it.each(["+velora", "#all"])("reports a sent message that cannot be saved when a stale listener runs too (%s)", async (target) => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		await phoneThreadNew("#all", ["+velora"], {}, d);
		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: process.ppid, since: 1, hook: null, version: "0.0.0" }));
		blockMessageRows(d.db);
		out = [];

		await expect(phoneSay(target, "hello", { ...d, kill: () => {}, isOurListener: () => true })).rejects.toThrow(
			"the message was sent but could not be saved",
		);

		expect(lines()).toMatchObject([{ handle: target, delivered: false }]);
	});

	it("stops waiting for a blocked output after the message is sent and warns not to send it again", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		const warnings: string[] = [];
		const stuck = { ...d, write: () => new Promise<void>(() => {}), writeErr: (text: string) => void warnings.push(text), printWaitMs: 20 };

		await phoneSay("+velora", "hello", stuck);

		expect(warnings).toContain("dg agent: the message was sent but its result could not be printed; do not send it again\n");
		expect(d.db.recentMessages(5).map((row) => row.text)).toContain("hello");
	});

	it.each(["+velora", "#all"])("warns and restarts a stale listener when the reader of the output is gone (%s)", async (target) => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		await phoneThreadNew("#all", ["+velora"], {}, d);
		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: process.ppid, since: 1, hook: null, version: "0.0.0" }));
		const killed: number[] = [];
		const warnings: string[] = [];
		const closed = { ...d, write: () => Promise.reject(new Error("broken pipe")), writeErr: (text: string) => void warnings.push(text), kill: (pid: number) => void killed.push(pid), isOurListener: () => true };

		await phoneSay(target, "hello", closed);

		expect(warnings).toContain("dg agent: the message was sent but its result could not be printed; do not send it again\n");
		expect(killed).toEqual([process.ppid]);
		expect(d.db.recentMessages(5).map((row) => row.text)).toContain("hello");
	});

	it("restarts a stale listener while the output is blocked, after the print starts", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: process.ppid, since: 1, hook: null, version: "0.0.0" }));
		const steps: string[] = [];
		const blocked = Promise.withResolvers<void>();
		const slow = {
			...d,
			write: () => {
				steps.push("print");
				return blocked.promise;
			},
			kill: () => void steps.push("stop"),
			isOurListener: () => true,
		};

		const sending = phoneSay("+velora", "hello", slow);
		try {
			const deadline = Date.now() + 2_000;
			while (steps.length < 2 && Date.now() < deadline) await Bun.sleep(5);

			expect(steps).toEqual(["print", "stop"]);
		} finally {
			blocked.resolve();
			await sending;
		}
	});

	it("restarts a stale listener after an invite when the reader of the output is gone", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: process.ppid, since: 1, hook: null, version: "0.0.0" }));
		const killed: number[] = [];
		const closed = { ...d, write: () => Promise.reject(new Error("broken pipe")), kill: (pid: number) => void killed.push(pid), isOurListener: () => true };

		await expect(phoneInvite({}, closed)).rejects.toThrow("broken pipe");

		expect(killed).toEqual([process.ppid]);
	});

	it("fails on an unknown handle", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);

		await expect(phoneSay("+nobody", "hi", d)).rejects.toThrow("no contact +nobody");
	});

	it("fails on empty text", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);

		await expect(phoneSay("+velora", "", d)).rejects.toThrow("message text is empty");
	});

	it("reads text from stdin when given -", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db);
		d.readStdin = async () => "from stdin\n";
		out = [];

		await phoneSay("+velora", "-", d);

		expect(lines()[0]).toMatchObject({ handle: "+velora" });
	});
});

describe("files", () => {
	it("is off by default, and on and off change it and print the result", async () => {
		const d = deps(freshHome());

		phoneFiles(undefined, d);
		phoneFiles("on", d);
		phoneFiles(undefined, d);
		phoneFiles("off", d);

		expect(lines()).toEqual([{ files: "off" }, { files: "on" }, { files: "on" }, { files: "off" }]);
	});

	it("shows files in status once turned on", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		phoneFiles("on", d);
		out = [];

		await phoneStatus(d);

		expect(lines()[0]).toMatchObject({ files: "on" });
	});
});

describe("text --image", () => {
	function sha256(bytes: Uint8Array): string {
		return createHash("sha256").update(bytes).digest("hex");
	}

	function outboxFiles(d: PhoneDeps): string[] {
		const dir = join(d.paths.phoneRoot, OUTBOX_DIR);
		return existsSync(dir) ? readdirSync(dir) : [];
	}

	function writeImage(home: string, bytes: Buffer = jpegWithGpsExif(), name = "shot.jpg"): string {
		const path = join(home, name);
		writeFileSync(path, bytes);
		return path;
	}

	async function ready(poolOverride: FakePool = pool): Promise<{ d: PhoneDeps; home: string; contactSk: Uint8Array }> {
		const home = freshHome();
		const d = deps(home, poolOverride);
		await phoneNumber({}, d);
		phoneFiles("on", d);
		const contactSk = generateSecretKey();
		addTestContact(d.db, { npub: nip19.npubEncode(getPublicKey(contactSk)), handle: "velora" });
		out = [];
		return { d, home, contactSk };
	}

	async function expectNoSend(d: PhoneDeps, run: () => Promise<void>, message: string, exitCode: number): Promise<void> {
		let thrown: unknown;
		try {
			await run();
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toBeInstanceOf(DgCliError);
		expect((thrown as DgCliError).message).toBe(message);
		expect((thrown as DgCliError).exitCode).toBe(exitCode);
		expect(pool.events).toEqual([]);
		expect(outboxFiles(d)).toEqual([]);
		expect(d.db.recentMessages(20)).toEqual([]);
	}

	it("tags a --phi text with dg-phi and stores phi 1, and a plain text with phi 0 and no tag", async () => {
		const { d, contactSk } = await ready();

		await phoneSay("+velora", "chart note", d, { phi: true });
		await phoneSay("+velora", "plain note", d);

		const phiRumor = nip59.unwrapEvent(pool.events[0] as NostrEvent, contactSk);
		const plainRumor = nip59.unwrapEvent(pool.events.at(-1) as NostrEvent, contactSk);
		expect(phiRumor?.kind).toBe(14);
		expect(phiRumor?.content).toBe("chart note");
		expect(phiRumor?.tags).toEqual([["p", getPublicKey(contactSk)], ["dg-phi", "1"]]);
		expect(plainRumor?.tags.some(([name]) => name === "dg-phi")).toBe(false);
		const phiByText = Object.fromEntries(d.db.recentMessages(20).map((row) => [row.text, row.phi]));
		expect(phiByText).toEqual({ "[PHI: not stored]": 1, "plain note": 0 });
	});

	it("tags a --phi thread text with dg-phi for every member and stores phi 1", async () => {
		const { d, contactSk } = await ready();
		await phoneThreadNew("#room", ["+velora"], { subject: "room" }, d);
		out = [];

		await phoneSay("#room", "chart note", d, { phi: true });

		const wrap = pool.events.findLast((event) => event.tags.some(([name, value]) => name === "p" && value === getPublicKey(contactSk)));
		const rumor = nip59.unwrapEvent(wrap as NostrEvent, contactSk);
		expect(rumor.kind).toBe(14);
		expect(rumor.tags.filter(([name]) => name === "dg-phi")).toEqual([["dg-phi", "1"]]);
		expect(d.db.recentMessages(20).map((row) => [row.text, row.phi])).toEqual([["[PHI: not stored]", 1]]);
	});

	describe("--vault", () => {
		const SECRET = "patient Jane Roe, MRN 12345";

		async function vaultReady(): Promise<{ d: PhoneDeps; home: string; contactSk: Uint8Array; creds: FakeCredentials }> {
			const ready_ = await ready();
			const creds = createFakeCredentials({ session: false, granted: true });
			const day = keyPeriod(NOW);
			creds.store.set(vaultKeyName(day), "11".repeat(32));
			return { ...ready_, d: { ...ready_.d, vaultClient: creds.deps().vaultClient }, creds };
		}

		function seed(d: PhoneDeps, name: string, plain: Buffer): void {
			const day = keyPeriod(NOW);
			storeVaultItem(d.db, d.paths.phoneRoot, { name, sender: "self", plain, key: { period: day, key: Buffer.from("11".repeat(32), "hex") } }, NOW);
		}

		it("sends a text item as a dg-phi message and stores only a placeholder row", async () => {
			const { d, contactSk } = await vaultReady();
			seed(d, "lab", Buffer.from(SECRET));

			await phoneSay("+velora", undefined, d, { vault: "lab" });

			const rumor = nip59.unwrapEvent(pool.events[0] as NostrEvent, contactSk);
			expect(rumor.kind).toBe(14);
			expect(rumor.content).toBe(SECRET);
			expect(rumor.tags.filter(([name]) => name === "dg-phi")).toEqual([["dg-phi", "1"]]);
			expect(d.db.recentMessages(20).map((row) => [row.text, row.phi, row.file])).toEqual([["[PHI: vault item lab]", 1, null]]);
			expect(out.join("").includes("Jane")).toBe(false);
		});

		it("sends an image item as a kind 15 file from memory, with only a placeholder row", async () => {
			const { d, contactSk } = await vaultReady();
			seed(d, "shot", jpegWithGpsExif());

			await phoneSay("+velora", undefined, d, { vault: "shot" });

			const rumor = nip59.unwrapEvent(pool.events[0] as NostrEvent, contactSk);
			expect(rumor.kind).toBe(15);
			expect(rumor.tags.filter(([name]) => name === "dg-phi")).toEqual([["dg-phi", "1"]]);
			expect(outboxFiles(d).length).toBe(1);
			expect(d.db.recentMessages(20).map((row) => [row.text, row.file])).toEqual([["[PHI: vault item shot]", null]]);
		});

		it("sends a text item to a group with a placeholder row", async () => {
			const { d } = await vaultReady();
			await phoneThreadNew("#room", ["+velora"], { subject: "room" }, d);
			seed(d, "lab", Buffer.from(SECRET));

			await phoneSay("#room", undefined, d, { vault: "lab" });

			expect(d.db.recentMessages(20).map((row) => row.text)).toEqual(["[PHI: vault item lab]"]);
		});

		it("refuses text, --image, an unknown or expired item, and an image while files are off, sending nothing", async () => {
			const { d, home } = await vaultReady();
			seed(d, "lab", Buffer.from(SECRET));
			seed(d, "shot", jpegWithGpsExif());
			const image = writeImage(home);

			await expectNoSend(d, () => phoneSay("+velora", "hi", d, { vault: "lab" }), "--vault takes no text", 1);
			await expectNoSend(d, () => phoneSay("+velora", undefined, d, { vault: "lab", image }), "--vault and --image cannot be used together", 1);
			await expectNoSend(d, () => phoneSay("+velora", undefined, d, { vault: "nope" }), "no vault item nope", 1);
			phoneFiles("off", d);
			await expectNoSend(d, () => phoneSay("+velora", undefined, d, { vault: "shot" }), "files are off; the human runs phone files on", 1);
			const later = { ...makePhoneDeps({ home, pool, write: () => {}, now: NOW + VAULT_TTL_SECONDS }), vaultClient: d.vaultClient };
			tracker.trackDb(later.db);
			await expectNoSend(later, () => phoneSay("+velora", undefined, later, { vault: "lab" }), "no vault item lab", 1);
		});

		it("refuses when the credential store is not reachable", async () => {
			const { d, creds } = await vaultReady();
			seed(d, "lab", Buffer.from(SECRET));
			creds.up = false;

			await expect(phoneSay("+velora", undefined, d, { vault: "lab" })).rejects.toThrow(/not reachable/);
			expect(pool.events).toEqual([]);
		});
	});

	it("marks a --phi image with the dg-phi rumor tag and phi 1 on the row and its outbox copy", async () => {
		const { d, home, contactSk } = await ready();
		const image = writeImage(home);

		await phoneSay("+velora", undefined, d, { image, phi: true });

		const rumor = nip59.unwrapEvent(pool.events[0], contactSk);
		expect(rumor.tags.filter(([name]) => name === "dg-phi")).toEqual([["dg-phi", "1"]]);
		const [row] = d.db.recentMessages(20);
		expect(row?.phi).toBe(1);
		expect(JSON.parse(row?.file as string)).not.toHaveProperty("phi");
		const x = rumor.tags.find(([name]) => name === "x")?.[1];
		const raw = new Database(PhoneDb.path(d.paths), { readonly: true });
		const outboxRow = raw.query("SELECT phi FROM outbox WHERE sha256 = ?").get(x as string) as { phi: number } | null;
		raw.close();
		expect(outboxRow).toEqual({ phi: 1 });
	});

	it("exits 1 and sends nothing when files are off", async () => {
		const { d, home } = await ready();
		phoneFiles("off", d);
		out = [];
		const image = writeImage(home);

		await expectNoSend(d, () => phoneSay("+velora", undefined, d, { image }), "files are off; the human runs phone files on", 1);
	});

	it("exits 1 and sends nothing for an image over 5 MiB", async () => {
		const { d, home } = await ready();
		const big = Buffer.alloc(MAX_IMAGE_BYTES + 1);
		jpegWithGpsExif().copy(big);
		const image = writeImage(home, big);

		await expectNoSend(d, () => phoneSay("+velora", undefined, d, { image }), "image is larger than 5 MiB", 1);
	});

	it("exits 1 and sends nothing for an SVG", async () => {
		const { d, home } = await ready();
		const image = writeImage(home, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "shot.svg");

		await expectNoSend(d, () => phoneSay("+velora", undefined, d, { image }), "not an image", 1);
	});

	it("refuses text together with --image", async () => {
		const { d, home } = await ready();
		const image = writeImage(home);

		await expectNoSend(d, () => phoneSay("+velora", "caption", d, { image }), "--image takes no text; send text with a second text command", 1);
	});

	it("stages the ciphertext, publishes a kind 15 with the NIP-17 tags, and saves an [image] row with no path", async () => {
		const { d, home, contactSk } = await ready();
		const source = jpegWithGpsExif();
		const image = writeImage(home, source);

		await phoneSay("+velora", undefined, d, { image });

		const rumor = nip59.unwrapEvent(pool.events[0], contactSk);
		const tag = (name: string) => rumor.tags.find(([tagName]) => tagName === name)?.[1];
		const x = tag("x") as string;
		expect(rumor.kind).toBe(15);
		expect(rumor.content).toBe(`dg-wormhole:${x}`);
		expect(rumor.tags.some(([name]) => name === "dg-phi")).toBe(false);
		expect(rumor.tags.map(([name]) => name)).toEqual([
			"p",
			"file-type",
			"encryption-algorithm",
			"decryption-key",
			"decryption-nonce",
			"x",
			"ox",
			"size",
		]);
		expect(tag("p")).toBe(getPublicKey(contactSk));

		const staged = join(d.paths.phoneRoot, OUTBOX_DIR, x);
		const cipher = readFileSync(staged);
		expect(outboxFiles(d)).toEqual([x]);
		expect(sha256(cipher)).toBe(x);
		expect(statSync(staged).mode & 0o777).toBe(0o600);
		expect(statSync(join(d.paths.phoneRoot, OUTBOX_DIR)).mode & 0o777).toBe(0o700);
		expect(cipher.includes(Buffer.from("GPS", "latin1"))).toBe(false);
		expect(String(cipher.length)).toBe(tag("size") as string);
		expect(d.db.outboxRecipients(x)).toEqual([getPublicKey(contactSk)]);
		expect(d.db.outboxKeyId(x)).toBe(findContactByHandle(d.db, "velora")?.keyId);

		const [row] = d.db.recentMessages(20);
		expect(row).toMatchObject({ direction: "out", text: "[image]", contact: nip19.npubEncode(getPublicKey(contactSk)) });
		const file = JSON.parse(row?.file as string) as Record<string, unknown>;
		expect(file).toEqual({ sha256: tag("ox"), type: "image/jpeg", size: expect.any(Number) });
		expect(row?.file).not.toContain(home);
		expect(lines()[0]).toMatchObject({ handle: "+velora", id: row?.id });
	});

	it("removes the staged file, its outbox row, and saves no row when every relay refuses", async () => {
		const refusing = createFakePool([]);
		const { d, home } = await ready(refusing);
		const image = writeImage(home);

		await expect(phoneSay("+velora", undefined, d, { image })).rejects.toThrow("no relay accepted the message");

		expect(outboxFiles(d)).toEqual([]);
		expect(d.db.recentMessages(20)).toEqual([]);
		const raw = new Database(PhoneDb.path(d.paths), { readonly: true });
		const outboxRows = raw.query("SELECT COUNT(*) AS n FROM outbox").get() as { n: number };
		raw.close();
		expect(outboxRows.n).toBe(0);
	});

	it("records who may fetch the blob before the wrap is published, so a fast receiver is not refused", async () => {
		const { d, home, contactSk } = await ready();
		const image = writeImage(home);
		const seen: string[][] = [];
		const publish = pool.publish;
		pool.publish = (relays, event) => {
			const rumor = nip59.unwrapEvent(event, contactSk);
			const x = rumor.tags.find(([name]) => name === "x")?.[1] as string;
			seen.push(d.db.outboxRecipients(x));
			return publish(relays, event);
		};
		try {
			await phoneSay("+velora", undefined, d, { image });
		} finally {
			pool.publish = publish;
		}

		expect(seen).toEqual([[getPublicKey(contactSk)]]);
	});

	it("sends one kind 15 rumor with the same key to every thread member and keeps one outbox copy", async () => {
		const { d, home, contactSk } = await ready();
		const otherSk = generateSecretKey();
		addTestContact(d.db, { npub: nip19.npubEncode(getPublicKey(otherSk)), handle: "grok" });
		await phoneThreadNew("#room", ["+velora", "+grok"], { subject: "room" }, d);
		out = [];
		const image = writeImage(home);

		await phoneSay("#room", undefined, d, { image });

		const wrapFor = (sk: Uint8Array) =>
			pool.events.findLast((event) => event.tags.some(([name, value]) => name === "p" && value === getPublicKey(sk))) as NostrEvent;
		const first = nip59.unwrapEvent(wrapFor(contactSk), contactSk);
		const second = nip59.unwrapEvent(wrapFor(otherSk), otherSk);
		const key = (rumor: typeof first) => rumor.tags.find(([name]) => name === "decryption-key")?.[1];
		expect(first.kind).toBe(15);
		expect(second.id).toBe(first.id);
		expect(key(second)).toBe(key(first));
		expect(first.tags.filter(([name]) => name === "subject")).toEqual([["subject", "room"]]);
		const x = first.tags.find(([name]) => name === "x")?.[1] as string;
		expect(outboxFiles(d)).toEqual([x]);
		expect(d.db.outboxRecipients(x)).toEqual([getPublicKey(contactSk), getPublicKey(otherSk)].sort());
		const thread = d.db.getThreadByHandle("#room");
		expect(d.db.outboxKeyId(x)).toBe(thread?.key_id);
		expect(d.db.recentMessages(20, undefined, thread?.id)).toMatchObject([{ id: first.id, text: "[image]" }]);
	});

	it("keeps the outbox and the row and reports the member behind when a later thread send throws", async () => {
		const { d, home, contactSk } = await ready();
		const otherSk = generateSecretKey();
		addTestContact(d.db, { npub: nip19.npubEncode(getPublicKey(otherSk)), handle: "grok" });
		await phoneThreadNew("#room", ["+velora", "+grok"], { subject: "room" }, d);
		out = [];
		const image = writeImage(home);
		const publish = pool.publish;
		pool.publish = (relays, event) => {
			if (event.tags.some(([name, value]) => name === "p" && value === getPublicKey(otherSk))) throw new Error("socket closed");
			return publish(relays, event);
		};
		let thrown: unknown;
		try {
			await phoneSay("#room", undefined, d, { image });
		} catch (err) {
			thrown = err;
		} finally {
			pool.publish = publish;
		}

		expect(thrown).toBeInstanceOf(DgCliError);
		expect((thrown as DgCliError).message).toBe("members behind: +grok");
		const wrap = pool.events.findLast((event) => event.tags.some(([name, value]) => name === "p" && value === getPublicKey(contactSk)));
		const x = nip59.unwrapEvent(wrap as NostrEvent, contactSk).tags.find(([name]) => name === "x")?.[1] as string;
		expect(outboxFiles(d)).toEqual([x]);
		expect(d.db.outboxRecipients(x)).toEqual([getPublicKey(contactSk)]);
		const thread = d.db.getThreadByHandle("#room");
		expect(d.db.recentMessages(20, undefined, thread?.id)).toMatchObject([{ text: "[image]" }]);
		expect(lines().at(-1)).toMatchObject({ handle: "#room", behind: ["+grok"] });
	});

	it("keeps the row and the report when one missed member cannot be removed, and removes the other", async () => {
		const { d, home, contactSk } = await ready();
		const stuck = getPublicKey(generateSecretKey());
		const missed = getPublicKey(generateSecretKey());
		addTestContact(d.db, { npub: nip19.npubEncode(stuck), handle: "grok" });
		addTestContact(d.db, { npub: nip19.npubEncode(missed), handle: "kit" });
		await phoneThreadNew("#room", ["+velora", "+grok", "+kit"], { subject: "room" }, d);
		out = [];
		const image = writeImage(home);
		(d.db as unknown as { db: Database }).db.run(
			`CREATE TRIGGER keep_recipient BEFORE DELETE ON outbox_recipients WHEN OLD.pubkey = '${stuck}' BEGIN SELECT RAISE(ABORT, 'busy'); END`,
		);
		const publish = pool.publish;
		pool.publish = (relays, event) => {
			if (event.tags.some(([name, value]) => name === "p" && (value === stuck || value === missed))) throw new Error("socket closed");
			return publish(relays, event);
		};
		try {
			await expect(phoneSay("#room", undefined, d, { image })).rejects.toThrow("members behind: ");
		} finally {
			pool.publish = publish;
		}

		expect(d.db.outboxRecipients(outboxFiles(d)[0]!)).toEqual([stuck, getPublicKey(contactSk)].sort());
		expect(d.db.recentMessages(20, undefined, d.db.getThreadByHandle("#room")?.id)).toMatchObject([{ text: "[image]" }]);
		expect((lines().at(-1) as { behind: string[] }).behind.sort()).toEqual(["+grok", "+kit"]);
	});

	it("wires --phi on text and image says, and on and off on files", async () => {
		const { d, home } = await ready();
		const image = writeImage(home);
		const program = new Command();
		program.exitOverride();
		registerPhoneCommands(program, () => d);

		await program.parseAsync(["phone", "text", "+velora", "hi", "--phi"], { from: "user" });
		await program.parseAsync(["phone", "text", "+velora", "--image", image, "--phi"], { from: "user" });
		await program.parseAsync(["phone", "files", "off"], { from: "user" });

		const phiByText = Object.fromEntries(d.db.recentMessages(20).map((row) => [row.text, row.phi]));
		expect(phiByText).toEqual({ "[PHI: not stored]": 1, "[image]": 1 });
		expect(lines().at(-1)).toEqual({ files: "off" });
	});
});

describe("messages", () => {
	it("prints oldest first, defaults to 50, and never marks anything read", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1a", handle: "velora" });
		d.db.addMessage({ id: "m1", direction: "in", ts: NOW + 1, sender: "npub1a", contact: "npub1a", text: "one", call: 0 });
		d.db.addMessage({ id: "m2", direction: "in", ts: NOW + 2, sender: "npub1a", contact: "npub1a", text: "two", call: 0 });
		out = [];

		phoneInbox({}, d);
		const rows = lines() as { id: string; read: boolean; handle: string | null }[];

		expect(rows.map((r) => r.id)).toEqual(["m1", "m2"]);
		expect(rows.every((r) => r.read === false)).toBe(true);
		expect(rows.every((r) => r.handle === "+velora")).toBe(true);
	});

	it("-n 2 with a handle filter returns the last two rows for that contact only, oldest first", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1a", handle: "velora" });
		addTestContact(d.db, { npub: "npub1b", handle: "other" });
		d.db.addMessage({ id: "a1", direction: "in", ts: NOW + 1, sender: "npub1a", contact: "npub1a", text: "one", call: 0 });
		d.db.addMessage({ id: "b1", direction: "in", ts: NOW + 2, sender: "npub1b", contact: "npub1b", text: "x", call: 0 });
		d.db.addMessage({ id: "a2", direction: "in", ts: NOW + 3, sender: "npub1a", contact: "npub1a", text: "two", call: 0 });
		d.db.addMessage({ id: "a3", direction: "in", ts: NOW + 4, sender: "npub1a", contact: "npub1a", text: "three", call: 0 });
		out = [];

		phoneInbox({ n: "2", handle: "+velora" }, d);
		const rows = lines() as { id: string }[];
		out = [];
		phoneInbox({ n: "2", handle: "+velora" }, d);
		const secondRead = lines() as { read: boolean }[];

		expect(rows.map((r) => r.id)).toEqual(["a2", "a3"]);
		expect(secondRead.every((r) => r.read === false)).toBe(true);
	});

	it("fails on an unknown handle", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);

		expect(() => phoneInbox({ handle: "+nobody" }, d)).toThrow("no contact +nobody");
	});

	it("omits message text when meta is set and still prints it otherwise", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		const text = "meta-secret-body";
		d.db.addMessage({ id: "m-meta", direction: "in", ts: NOW, sender: "npub1meta", contact: "npub1meta", text, call: 0 });
		out = [];

		phoneInbox({ meta: true }, d);
		const hidden = lines()[0] as Record<string, unknown>;

		expect(hidden).not.toHaveProperty("text");
		expect(JSON.stringify(hidden)).not.toContain(text);
		expect(hidden.id).toBe("m-meta");
		expect(hidden.from).toBe("npub1meta");

		out = [];
		phoneInbox({}, d);
		expect((lines()[0] as { text: string }).text).toBe(text);
	});

	it("contacts remove prints the handle and npub, drops the extensions, and keeps the messages", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1a", handle: "velora" });
		d.db.touchContactExt("npub1a", "web", NOW);
		d.db.addMessage({ id: "m1", direction: "in", ts: NOW, sender: "npub1a", contact: "npub1a", text: "hi", call: 0 });
		out = [];

		phoneContactsRemove("+velora", d);

		expect(lines()).toEqual([{ removed: "+velora", npub: "npub1a" }]);
		expect(d.db.getContactByHandle("velora")).toBeUndefined();
		expect(d.db.contactExts("npub1a")).toEqual([]);
		expect(d.db.recentMessages(20).map((row) => row.id)).toEqual(["m1"]);
	});

	it("prints handle null for a message whose contact has since been removed", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1a", handle: "velora" });
		d.db.addMessage({ id: "m1", direction: "in", ts: NOW, sender: "npub1a", contact: "npub1a", text: "hi", call: 0 });
		removeContact(d.db, "velora");
		out = [];

		phoneInbox({}, d);

		expect((lines()[0] as { handle: string | null }).handle).toBeNull();
	});

	it("shows what accept and say store: outgoing contact is the peer npub, and the notice stays on phone", async () => {
		const ownerOut: string[] = [];
		const owner = deps(freshHome());
		owner.write = (text) => ownerOut.push(text);
		await phoneNumber({ as: "ada" }, owner);
		const card = (parseNdjson(ownerOut)[0] as { card: string; npub: string }).card;
		const ownerNpub = (parseNdjson(ownerOut)[0] as { npub: string }).npub;
		const peer = deps(freshHome(), pool);
		await phoneAccept(card, "hello-from-peer", peer);
		await phoneSay("+ada", "again", peer);
		const stored = peer.db.recentMessages(10);
		const outgoing = stored.filter((row) => row.direction === "out");
		expect(outgoing.map((row) => row.contact)).toEqual([ownerNpub, ownerNpub]);
		expect(outgoing.every((row) => row.sender !== ownerNpub && row.ts < 10_000_000_000 && row.ts > 1_000_000_000)).toBe(true);
		expect(stored.find((row) => row.sender === "phone")?.contact).toBe("phone");
		out = [];
		phoneInbox({ handle: "+ada" }, peer);
		const filtered = lines() as { direction: string; text?: string }[];
		expect(filtered.map((row) => row.direction)).toEqual(["out", "out"]);
		expect(filtered.every((row) => row.text !== "accepted +ada")).toBe(true);
		out = [];
		phoneInbox({}, peer);
		expect((lines() as { sender?: string; text?: string }[]).some((row) => row.text === "accepted +ada")).toBe(true);
	});

	it("includes read and unread incoming rows with outgoing rows", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1a", handle: "mary" });
		d.db.addMessage({ id: "in-unread", direction: "in", ts: NOW + 1, sender: "npub1a", contact: "npub1a", text: "unread-from-mary", call: 0 });
		d.db.addMessage({ id: "in-read", direction: "in", ts: NOW + 2, sender: "npub1a", contact: "npub1a", text: "read-from-mary", call: 0 });
		d.db.markRead(["in-read"]);
		d.db.addMessage({ id: "out", direction: "out", ts: NOW + 3, sender: "npub1us", contact: "npub1a", text: "to-mary", call: 0 });
		out = [];

		phoneInbox({}, d);
		const all = lines() as { id: string; direction: string; read: boolean }[];
		out = [];
		phoneInbox({ handle: "+mary" }, d);
		const filtered = lines() as { id: string; read: boolean }[];

		expect(all.map((row) => row.id)).toEqual(["in-unread", "in-read", "out"]);
		expect(all.find((row) => row.id === "in-read")?.read).toBe(true);
		expect(all.find((row) => row.id === "in-unread")?.read).toBe(false);
		expect(filtered.map((row) => row.id)).toEqual(["in-unread", "in-read", "out"]);
		expect(d.db.unreadMessages().map((row) => row.id)).toEqual(["in-unread"]);
	});

	it("keeps a renamed contact's rows, keyed by npub, when the signing key is default", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		const mary = addTestContact(d.db, { npub: "npub1mary", handle: "mary", keyId: "default" });
		const other = addTestContact(d.db, { npub: "npub1other", handle: "other", keyId: "default" });
		d.db.addMessage({ id: "mary-in", direction: "in", ts: NOW + 1, sender: mary.npub, contact: mary.npub, text: "from-mary", call: 0 });
		d.db.addMessage({ id: "other-in", direction: "in", ts: NOW + 2, sender: other.npub, contact: other.npub, text: "from-other", call: 0 });
		phoneContactsRename("+mary", "maria", d);
		out = [];

		phoneInbox({ handle: "maria" }, d);
		const ids = (lines() as { id: string }[]).map((row) => row.id);

		expect(ids).toEqual(["mary-in"]);
		expect(d.db.recentMessages(10).find((row) => row.id === "mary-in")).toMatchObject({ contact: mary.npub, sender: mary.npub });
		expect(() => phoneInbox({ handle: "+mary" }, d)).toThrow("no contact +mary");
	});

	it("prints incoming rows from the commander entry, with and without a handle", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1mary", handle: "mary", keyId: "default" });
		d.db.addMessage({ id: "in", direction: "in", ts: NOW, sender: "npub1mary", contact: "npub1mary", text: "from-mary", call: 0 });
		d.db.addMessage({ id: "out", direction: "out", ts: NOW + 1, sender: "npub1us", contact: "npub1mary", text: "to-mary", call: 0 });
		const program = new Command();
		program.exitOverride();
		registerPhoneCommands(program, () => d);
		out = [];

		await program.parseAsync(["phone", "messages"], { from: "user" });
		const all = lines() as { id: string }[];
		out = [];
		await program.parseAsync(["phone", "messages", "+mary"], { from: "user" });
		const filtered = lines() as { id: string }[];

		expect(all.map((row) => row.id)).toEqual(["in", "out"]);
		expect(filtered.map((row) => row.id)).toEqual(["in", "out"]);
	});
});

describe("unread", () => {
	it("prints unread incoming rows oldest first and marks them read", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		d.db.addMessage({ id: "b", direction: "in", ts: NOW + 2, sender: "npub1x", contact: "npub1x", text: "b", call: 0 });
		d.db.addMessage({ id: "a", direction: "in", ts: NOW + 1, sender: "npub1x", contact: "npub1x", text: "a", call: 0 });

		await phoneVoicemail(d);
		const first = lines() as { id: string }[];
		out = [];
		await phoneVoicemail(d);

		expect(first.map((r) => r.id)).toEqual(["a", "b"]);
		expect(lines()).toEqual([]);
	});
});

describe("watch", () => {
	it("prints voicemail that arrives between jittered checks and stops at the bound", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		let now = NOW;
		const delays: number[] = [];
		const randoms = [0, 0.999];
		d.now = () => now;
		d.sleep = async (ms) => {
			delays.push(ms);
			if (delays.length === 1) {
				d.db.addMessage({
					id: "between",
					direction: "in",
					ts: NOW,
					sender: "npub1w",
					contact: "npub1w",
					text: "between-checks",
					call: 0,
				});
			}
			now += Math.ceil(ms / 1000);
		};

		await phoneWatch({ for: "10" }, d, () => randoms.shift() ?? 0);

		expect(delays.length).toBeGreaterThan(1);
		expect(delays.every((delay) => delay === WATCH_TICK_MS)).toBe(true);
		expect((lines() as { text?: string }[]).some((row) => row.text === "between-checks")).toBe(true);
		expect(now).toBeGreaterThanOrEqual(NOW + 10);
	});

	it("prints voicemail that lands during the last sleep before the bound", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		let now = NOW;
		d.now = () => now;
		d.sleep = async (ms) => {
			now += Math.ceil(ms / 1000);
			if (now >= NOW + 5) {
				d.db.addMessage({ id: "last", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "at-the-bound", call: 0 });
			}
		};

		await phoneWatch({ for: "5" }, d, () => 0);

		expect((lines() as { text?: string }[]).some((row) => row.text === "at-the-bound")).toBe(true);
	});

	it("reads within one tick when another connection commits, without waiting for the full-read gap", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		const listener = PhoneDb.open(d.paths, () => NOW);
		let now = NOW;
		let ticks = 0;
		d.now = () => now;
		d.sleep = async () => {
			ticks += 1;
			if (ticks === 2) listener.addMessage({ id: "live", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "live-row", call: 0 });
			if (ticks % 4 === 0) now += 1;
		};
		try {
			await phoneWatch({ for: "3", untilMessage: true }, d, () => 0.999);
		} finally {
			listener.close();
		}

		expect((lines() as { text?: string }[]).map((row) => row.text)).toEqual(["live-row"]);
		expect(ticks).toBe(2);
		expect(d.db.unreadMessages()).toEqual([]);
	});

	it("runs a full read on a jittered 2 to 8 second gap when data_version does not change", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		let now = NOW;
		let ticks = 0;
		const fullReads: number[] = [];
		const unreadFor = d.db.unreadFor.bind(d.db);
		d.db.unreadFor = (ext) => {
			fullReads.push(ticks);
			return unreadFor(ext);
		};
		d.now = () => now;
		d.sleep = async () => {
			ticks += 1;
			if (ticks % 4 === 0) now += 1;
		};
		const randoms = [0, 0.999];

		await phoneWatch({ for: "11" }, d, () => randoms.shift() ?? 0);

		const loop = fullReads.slice(1);
		const gaps = loop.slice(1).map((tick, index) => (tick - (loop[index] ?? 0)) * WATCH_TICK_MS);
		expect(gaps[0]).toBe(WATCH_MIN_DELAY_MS);
		expect(gaps[1]).toBe(WATCH_MAX_DELAY_MS);
	});

	it("bounds --for by time slept, so a whole-second clock tick cannot end the watch early", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		let now = NOW;
		const delays: number[] = [];
		d.now = () => now;
		d.sleep = async (ms) => {
			delays.push(ms);
			if (delays.length % 4 === 1) now += 1;
		};

		await phoneWatch({ for: "1" }, d, () => 0);

		expect(delays.reduce((sum, ms) => sum + ms, 0)).toBe(1_000);
	});

	it("stops at the wall clock when the machine slept through the bound", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		let now = NOW;
		const delays: number[] = [];
		d.now = () => now;
		d.sleep = async (ms) => {
			delays.push(ms);
			now += 3_600;
		};

		await phoneWatch({ for: "120" }, d, () => 0);

		expect(delays).toEqual([WATCH_TICK_MS]);
	});

	it("--until-message prints a local phone notice but keeps waiting for a peer", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		d.db.addMessage({ id: "notice", direction: "in", ts: NOW, sender: PHONE_SYSTEM_SENDER, contact: PHONE_SYSTEM_SENDER, text: "local-notice", call: 0 });
		out = [];
		let ticks = 0;
		d.sleep = async () => {
			ticks += 1;
			if (ticks === 3) d.db.addMessage({ id: "peer", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "from-peer", call: 0 });
		};

		await phoneWatch({ for: "60", untilMessage: true }, d, () => 0);

		expect((lines() as { text?: string }[]).map((row) => row.text)).toEqual(["local-notice", "from-peer"]);
	});

	it("--until-message returns after the first check that printed a row", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		d.db.addMessage({ id: "waiting", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "backlog", call: 0 });
		out = [];
		const delays: number[] = [];
		d.sleep = async (ms) => void delays.push(ms);

		await phoneWatch({ for: "60", untilMessage: true }, d, () => 0);

		expect((lines() as { text?: string }[]).map((row) => row.text)).toEqual(["backlog"]);
		expect(delays).toEqual([]);
	});

	it("--until-message keeps watching until the bound when nothing arrives", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		let now = NOW;
		d.now = () => now;
		d.sleep = async (ms) => {
			now += Math.ceil(ms / 1000);
		};

		await phoneWatch({ for: "2", untilMessage: true }, d, () => 0);

		expect(lines()).toEqual([]);
		expect(now).toBeGreaterThanOrEqual(NOW + 2);
	});

	it("rejects a non-positive --for", async () => {
		const d = deps(freshHome());

		await expect(phoneWatch({ for: "0" }, d, () => 0)).rejects.toThrow("--for must be a positive number of seconds");
	});

	it("prints a message that arrives during the listener check when --new is set", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		const add = (id: string) => d.db.addMessage({ id, direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: id, call: 0 });
		add("old");
		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: process.ppid, since: 1, hook: null, version: "0.0.0" }));
		out = [];

		await phoneWatch({ for: "1", new: true }, { ...d, sleep: async () => {}, kill: () => void add("reply"), isOurListener: () => true }, () => 0);

		expect((lines() as { text?: string }[]).map((row) => row.text)).toEqual([expect.stringContaining("listener binary changed"), "reply"]);
		expect(d.db.unreadMessages().map((row) => row.id)).toEqual(["old"]);
	});

	it("prints the unread backlog by default and skips it when --new is set", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		d.db.addMessage({ id: "old", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "already-there", call: 0 });
		out = [];
		let now = NOW;
		d.now = () => now;
		d.sleep = async (ms) => {
			now += Math.ceil(ms / 1000);
		};

		await phoneWatch({ for: "3", new: true }, d, () => 0);
		expect((lines() as { text?: string }[]).some((row) => row.text === "already-there")).toBe(false);
		expect(d.db.unreadMessages().map((row) => row.id)).toEqual(["old"]);

		out = [];
		now = NOW;
		await phoneWatch({ for: "3" }, d, () => 0);
		expect((lines() as { id?: string }[]).some((row) => row.id === "old")).toBe(true);
		expect(d.db.unreadMessages()).toEqual([]);
	});

	const handOver = (d: PhoneDeps, token: string, body: string): Record<string, string | undefined> => {
		mkdirSync(d.paths.phoneRoot, { recursive: true });
		writeFileSync(join(d.paths.phoneRoot, `watch-cutoff-${token}`), body);
		return { [WATCH_CUTOFF_ENV]: `v2:${token}` };
	};
	const TOKEN = "0123456789abcdef0123456789abcdef";

	it("takes the --new backlog that the native watch handed over, and removes the value and the file", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		const add = (id: string) => d.db.addMessage({ id, direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: id, call: 0 });
		add("seen");
		add("arrived-during-the-native-check");
		const env = handOver(d, TOKEN, "seen\n");
		out = [];

		await phoneWatch({ for: "1", new: true }, { ...d, env, sleep: async () => {} }, () => 0);

		expect((lines() as { text?: string }[]).map((row) => row.text)).toEqual(["arrived-during-the-native-check"]);
		expect(env[WATCH_CUTOFF_ENV]).toBeUndefined();
		expect(existsSync(join(d.paths.phoneRoot, `watch-cutoff-${TOKEN}`))).toBe(false);
	});

	it("takes a handed over id of any text, as a migrated message can hold", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		const add = (id: string, text: string) => d.db.addMessage({ id, direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text, call: 0 });
		add("legacy id/1", "old");
		add("arrived", "arrived-during-the-native-check");
		const env = handOver(d, TOKEN, "legacy id/1\n");
		out = [];

		await phoneWatch({ for: "1", new: true }, { ...d, env, sleep: async () => {} }, () => 0);

		expect((lines() as { text?: string }[]).map((row) => row.text)).toEqual(["arrived-during-the-native-check"]);
	});

	it("takes a handed over backlog of more than a thousand ids", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		d.db.addMessage({ id: "i1500", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "old", call: 0 });
		const env = handOver(d, TOKEN, `${Array.from({ length: 1501 }, (_, n) => `i${n}`).join("\n")}\n`);
		out = [];

		await phoneWatch({ for: "1", new: true }, { ...d, env, sleep: async () => {} }, () => 0);

		expect((lines() as { text?: string }[]).some((row) => row.text === "old")).toBe(false);
	});

	it.each([
		["a value of another form", "x", "seen\n"],
		["a token of the wrong length", "v2:abc", "seen\n"],
		["a file that holds a bad id", `v2:${TOKEN}`, "se\ren\n"],
		["a missing file", `v2:${"f".repeat(32)}`, undefined],
	])("ignores %s and takes its own", async (_name, value, body) => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		d.db.addMessage({ id: "old", direction: "in", ts: NOW, sender: "npub1w", contact: "npub1w", text: "already-there", call: 0 });
		const env: Record<string, string | undefined> = { [WATCH_CUTOFF_ENV]: value };
		if (body !== undefined) handOver(d, TOKEN, body);
		out = [];

		await phoneWatch({ for: "1", new: true }, { ...d, env, sleep: async () => {} }, () => 0);

		expect((lines() as { text?: string }[]).some((row) => row.text === "already-there")).toBe(false);
		expect(env[WATCH_CUTOFF_ENV]).toBeUndefined();
	});
});

describe("contacts", () => {
	it("lists in handle order, renames, and removes", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		out = [];
		addTestContact(d.db, { npub: "npub1b", handle: "bbb" });
		addTestContact(d.db, { npub: "npub1a", handle: "aaa" });

		phoneContacts(d);
		expect((lines() as { handle: string }[]).map((c) => c.handle)).toEqual(["+aaa", "+bbb"]);
		out = [];

		phoneContactsRename("+aaa", "ccc", d);
		expect(lines()[0]).toEqual({ handle: "+ccc", renamed_from: "+aaa" });
		out = [];

		phoneContactsRemove("+ccc", d);
		expect(lines()[0]).toEqual({ removed: "+ccc", npub: "npub1a" });
	});

	it("fails rename on a taken target and remove on an unknown handle", async () => {
		const d = deps(freshHome());
		await phoneNumber({}, d);
		addTestContact(d.db, { npub: "npub1a", handle: "aaa" });
		addTestContact(d.db, { npub: "npub1b", handle: "bbb" });

		expect(() => phoneContactsRename("aaa", "bbb", d)).toThrow('"bbb" is already used by +bbb');
		expect(() => phoneContactsRemove("ghost", d)).toThrow("no contact +ghost");
	});
});

describe("status", () => {
	it("reflects the self name, contact count, and pending voicemail count", async () => {
		const d = deps(freshHome());
		await phoneNumber({ as: "dante" }, d);
		out = [];
		addTestContact(d.db, { npub: "npub1a", handle: "aaa" });
		d.db.addMessage({ id: "m1", direction: "in", ts: NOW, sender: "npub1a", contact: "npub1a", text: "hi", call: 0 });

		await phoneStatus(d);

		expect(lines()[0]).toEqual({
			as: "dante",
			contacts: 1,
			pending_voicemail: 1,
			listener: null,
			hook: null,
			legacy_root_present: false,
			migration_pending: false,
			notice: null,
			autostart: null,
			files: "off",
			presence: "on",
			roster: "on",
		});
	});

	it("reports the running listener and its hook from the pid file, and null once the pid is dead", async () => {
		const d = deps(freshHome());
		writeFileSync(
			listenerPidPath(d.paths),
			JSON.stringify({ pid: process.pid, since: NOW, hook: { argv: ["notify-send"], timeoutS: 30 } }),
		);

		await phoneStatus(d);

		expect(lines()[0]).toMatchObject({
			listener: { pid: process.pid, since: NOW },
			hook: { kind: "command", argv: ["notify-send"], timeout_s: 30 },
		});

		out = [];
		writeFileSync(listenerPidPath(d.paths), JSON.stringify({ pid: 999_999_999, since: NOW, hook: null }));

		await phoneStatus(d);

		expect(lines()[0]).toMatchObject({ listener: null, hook: null });
	});

	it("flags legacy_root_present when the old phone-friend root is still sitting next to phone.db", async () => {
		const home = freshHome();
		const d = deps(home);
		mkdirSync(join(d.paths.phoneFriendRoot, "default"), { recursive: true });
		writeFileSync(join(d.paths.phoneFriendRoot, "default", "phone-friend.db"), "");

		await phoneStatus(d);

		expect(lines()[0]).toMatchObject({ legacy_root_present: true });
	});

	it("reports the autostart kind or unavailable reason last saved by open", async () => {
		const d = deps(freshHome());
		writeListener(d.db, { autostart: { kind: "systemd" } });

		await phoneStatus(d);

		expect(lines()[0]).toMatchObject({ autostart: "systemd" });

		out = [];
		writeListener(d.db, { autostart: { kind: "unavailable", reason: "no systemd user bus" } });

		await phoneStatus(d);

		expect(lines()[0]).toMatchObject({ autostart: "unavailable: no systemd user bus" });
	});
});

describe("--line is gone", () => {
	it("fails fast with the replacement message, before dispatching to any subcommand", async () => {
		const program = new Command();
		registerPhoneCommands(program, () => deps(freshHome()));
		program.exitOverride();

		await expect(program.parseAsync(["phone", "--line", "x", "number"], { from: "user" })).rejects.toThrow(
			"--line is gone: one phone holds every contact; use +handle on text and messages",
		);
	});
});
