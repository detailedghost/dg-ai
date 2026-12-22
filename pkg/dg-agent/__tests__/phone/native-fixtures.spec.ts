import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPublicKey, nip17, nip19, type NostrEvent, verifyEvent } from "nostr-tools";
import { classifyIncoming, EPHEMERAL_GIFT_WRAP_KIND, GIFT_WRAP_KIND, type Gate, type KeyEntry, pickKey } from "../../src/phone/chat";

const WRAPS = join(import.meta.dir, "..", "..", "..", "common", "fixtures", "phone", "wraps");

type Tags = string[][];
type Rumor = { id?: string; pubkey: string; created_at: number; kind: number; tags: Tags; content: string };
type KeyRow = { id: string; secretKey: string; publicKey: string };
type UnwrapFixture = {
	keys: KeyRow[];
	senders: { alice: string; mallory: string };
	valid: { name: string; keyId: string; outcome: string; wrap: NostrEvent; rumor: Rumor }[];
	reject: { name: string; cause: string; dropReason: string; wrap: NostrEvent }[];
};
type BuildFixture = {
	rows: {
		name: string;
		senderSecret: string;
		recipientSecret: string;
		recipientPub: string;
		ephemeral: boolean;
		draft: { kind: number; content: string; tags: Tags };
		seeds: { rumorAt: number; sealAt: number; wrapAt: number };
		wrapJson: string;
	}[];
};

const load = <T>(name: string): T => JSON.parse(readFileSync(join(WRAPS, name), "utf8")) as T;
const bytes = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex, "hex"));
const relabel = (wrap: NostrEvent): NostrEvent => (wrap.kind === EPHEMERAL_GIFT_WRAP_KIND ? { ...wrap, kind: GIFT_WRAP_KIND } : wrap);

const unwrapFixture = load<UnwrapFixture>("unwrap.json");
const buildFixture = load<BuildFixture>("build.json");
const keys: KeyEntry[] = unwrapFixture.keys.map((row) => ({ id: row.id, pub: row.publicKey, sk: bytes(row.secretKey) }));
const gate = (): Gate => ({
	contacts: new Map([[unwrapFixture.senders.alice, { npub: nip19.npubEncode(unwrapFixture.senders.alice), handle: "alice" }]]),
	secrets: { number: "", invites: [] },
});

function outcomeOf(result: ReturnType<typeof classifyIncoming>): string {
	if ("admitted" in result) return "admitted";
	if ("control" in result) return "control";
	if ("probe" in result) return "probe";
	if ("held" in result) return "held";
	return `drop: ${result.drop.reason}`;
}

describe("native wrap fixtures: valid rows", () => {
	for (const row of unwrapFixture.valid) {
		it(`${row.name} opens in nostr-tools and is classified as ${row.outcome}`, () => {
			const key = pickKey(row.wrap, keys);

			expect(key?.id).toBe(row.keyId);
			expect(nip17.unwrapEvent(relabel(row.wrap), key!.sk)).toEqual(row.rumor as never);
			expect(outcomeOf(classifyIncoming(row.wrap, keys, gate(), row.rumor.created_at))).toBe(row.outcome);
		});
	}
});

describe("native wrap fixtures: reject rows", () => {
	for (const row of unwrapFixture.reject) {
		it(`${row.name} is dropped as "${row.dropReason}"`, () => {
			const result = classifyIncoming(row.wrap, keys, gate(), 1_800_000_000);

			expect(result).toMatchObject({ drop: { id: row.wrap.id, reason: row.dropReason } });
		});
	}

	it("lists every cause the C# unwrapper names", () => {
		const causes = new Set(unwrapFixture.reject.map((row) => row.cause));

		expect([...causes].sort()).toEqual([
			"no-matching-key",
			"not-presence-beat",
			"rumor-malformed",
			"rumor-pubkey",
			"seal-decrypt",
			"seal-kind",
			"seal-malformed",
			"seal-signature",
			"wrap-decrypt",
			"wrap-kind",
		]);
	});
});

describe("native wrap fixtures: wraps built with fixed entropy", () => {
	for (const row of buildFixture.rows) {
		it(`${row.name} is a valid wrap that nostr-tools opens to the drafted rumor`, () => {
			const wrap = JSON.parse(row.wrapJson) as NostrEvent;
			const senderPub = getPublicKey(bytes(row.senderSecret));

			const rumor = nip17.unwrapEvent(relabel(wrap), bytes(row.recipientSecret));

			expect(verifyEvent(wrap)).toBe(true);
			expect(wrap.kind).toBe(row.ephemeral ? EPHEMERAL_GIFT_WRAP_KIND : GIFT_WRAP_KIND);
			expect(wrap.tags).toEqual([["p", row.recipientPub]]);
			expect(wrap.created_at).toBe(row.ephemeral ? row.seeds.rumorAt : row.seeds.wrapAt);
			expect(rumor.pubkey).toBe(senderPub);
			expect(rumor.created_at).toBe(row.seeds.rumorAt);
			expect(rumor.kind).toBe(row.draft.kind);
			expect(rumor.content).toBe(row.draft.content);
			expect(rumor.tags).toEqual([["p", row.recipientPub], ...row.draft.tags]);
		});
	}
});

type DirectFixture = {
	recipient: KeyRow & { publicKey: string };
	contact: string;
	baseAt: number;
	wraps: { name: string; senderPub: string; ephemeral: boolean; body: string; seeds: { rumorAt: number }; wrapJson: string }[];
};

const directFixture = load<DirectFixture>("../direct/offer.json");
const directKeys: KeyEntry[] = [{ id: directFixture.recipient.id, pub: directFixture.recipient.publicKey, sk: bytes(directFixture.recipient.secretKey) }];
const directGate = (): Gate => ({
	contacts: new Map([[directFixture.contact, { npub: nip19.npubEncode(directFixture.contact), handle: "alice" }]]),
	secrets: { number: "", invites: [] },
});

describe("native direct offer fixtures", () => {
	for (const row of directFixture.wraps) {
		const wrap = JSON.parse(row.wrapJson) as NostrEvent;

		it(`${row.name} opens in nostr-tools and holds the golden body in the dg-direct tag`, () => {
			const rumor = nip17.unwrapEvent(relabel(wrap), directKeys[0].sk);

			expect(verifyEvent(wrap)).toBe(true);
			expect(wrap.kind).toBe(row.ephemeral ? EPHEMERAL_GIFT_WRAP_KIND : GIFT_WRAP_KIND);
			expect(rumor.kind).toBe(25019);
			expect(rumor.pubkey).toBe(row.senderPub);
			expect(rumor.created_at).toBe(row.seeds.rumorAt);
			expect(rumor.tags).toEqual([["p", directFixture.recipient.publicKey], ["dg-direct", row.body]]);
			expect(rumor.content).toBe("");
		});

		it(`${row.name} is dropped by classifyIncoming with no row`, () => {
			const result = classifyIncoming(wrap, directKeys, directGate(), row.seeds.rumorAt);

			expect(result).toEqual({ drop: { id: wrap.id, reason: "not a chat message" } });
		});
	}
});
