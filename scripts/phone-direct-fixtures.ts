import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { getPublicKey, nip17, nip44 } from "nostr-tools";

const BASE_AT = 1_800_000_000;
const SEAL_KIND = 13;
const WRAP_KIND = 1059;
const EPHEMERAL_WRAP_KIND = 21059;
const OFFER_KIND = 25019;
const TAG = "dg-direct";

type Tags = string[][];
type Candidate = { tr: string; k: string; a: string };
type Body = { v: number; op: string; sid: string; exp: number; fp: string; t0?: number; cand: Candidate[] };
type Event = { kind: number; content: string; created_at: number; tags: Tags; pubkey: string; id: string; sig: string };
type Party = { secret: string; pub: string };

const seed = (label: string): string => bytesToHex(sha256(utf8ToBytes(label)));
const party = (name: string): Party => {
	const secret = seed(`phone:direct:party:${name}`);
	return { secret, pub: getPublicKey(hexToBytes(secret)) };
};
const ALICE = party("alice");
const BOB = party("bob");
const MALLORY = party("mallory");

const hashOf = (event: { pubkey: string; created_at: number; kind: number; tags: Tags; content: string }): string =>
	bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]))));

function signed(template: { kind: number; content: string; created_at: number; tags: Tags }, secret: string, aux: string): Event {
	const event = { ...template, pubkey: getPublicKey(hexToBytes(secret)) };
	const id = hashOf(event);
	return { ...event, id, sig: bytesToHex(schnorr.sign(hexToBytes(id), hexToBytes(secret), hexToBytes(aux))) };
}

const encryptTo = (text: string, secret: string, pub: string, nonce: string): string =>
	nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(hexToBytes(secret), pub), hexToBytes(nonce));

const CANDIDATES: Candidate[] = [
	{ tr: "tcp", k: "lan", a: "10.0.0.5:4040" },
	{ tr: "tcp", k: "v6", a: "[2001:db8::5]:4040" },
	{ tr: "tcp", k: "srflx", a: "198.51.100.7:50123" },
	{ tr: "tcp", k: "guess", a: "198.51.100.7:50124" },
	{ tr: "tcp", k: "map", a: "198.51.100.7:4040" },
];
const SID = seed("phone:direct:sid:one").slice(0, 32);
const FP = seed("phone:direct:fp:one");

const bodyOf = (over: Partial<Body>): Body => ({
	v: 1,
	op: "offer",
	sid: SID,
	exp: BASE_AT + 600,
	fp: FP,
	t0: (BASE_AT + 5) * 1000,
	cand: CANDIDATES,
	...over,
});
const text = (body: Body): string => JSON.stringify(body);

type Plan = { name: string; from: Party; body: string; ephemeral?: boolean };

const WRAPS: Plan[] = [
	{ name: "offer", from: ALICE, body: text(bodyOf({ t0: undefined })) },
	{ name: "answer", from: ALICE, body: text(bodyOf({ op: "answer", cand: CANDIDATES.slice(1, 3) })) },
	{ name: "close", from: ALICE, body: text(bodyOf({ op: "close", t0: undefined, cand: [] })) },
	{ name: "offer-again", from: ALICE, body: text(bodyOf({ t0: undefined })) },
	{ name: "offer-ephemeral", from: ALICE, body: text(bodyOf({ t0: undefined })), ephemeral: true },
	{ name: "offer-stranger", from: MALLORY, body: text(bodyOf({ t0: undefined })) },
	{ name: "offer-v2", from: ALICE, body: text(bodyOf({ v: 2, t0: undefined })) },
];

function wrapRow(plan: Plan, index: number) {
	const part = (name: string): string => seed(`phone:direct:wrap:${plan.name}:${name}`);
	const rumorAt = BASE_AT + 100 * index;
	const seeds = {
		wrapSecret: part("wrap-secret"),
		sealNonce: part("seal-nonce"),
		sealAux: part("seal-aux"),
		wrapNonce: part("wrap-nonce"),
		wrapAux: part("wrap-aux"),
		rumorAt,
		sealAt: rumorAt - 40_000 - index,
		wrapAt: plan.ephemeral ? rumorAt : rumorAt - 90_000 - index,
	};
	const rumorTags: Tags = [["p", BOB.pub], [TAG, plan.body]];
	const rumor = { created_at: rumorAt, content: "", tags: rumorTags, kind: OFFER_KIND, pubkey: plan.from.pub, id: "" };
	rumor.id = hashOf(rumor);
	const seal = signed(
		{ kind: SEAL_KIND, content: encryptTo(JSON.stringify(rumor), plan.from.secret, BOB.pub, seeds.sealNonce), created_at: seeds.sealAt, tags: [] },
		plan.from.secret,
		seeds.sealAux,
	);
	const wrap = signed(
		{
			kind: plan.ephemeral ? EPHEMERAL_WRAP_KIND : WRAP_KIND,
			content: encryptTo(JSON.stringify(seal), seeds.wrapSecret, BOB.pub, seeds.wrapNonce),
			created_at: seeds.wrapAt,
			tags: [["p", BOB.pub]],
		},
		seeds.wrapSecret,
		seeds.wrapAux,
	);
	const event = wrap.kind === EPHEMERAL_WRAP_KIND ? { ...wrap, kind: WRAP_KIND } : wrap;
	if (JSON.stringify(nip17.unwrapEvent(event as never, hexToBytes(BOB.secret))) !== JSON.stringify(rumor)) {
		throw new Error(`nostr-tools opened direct row ${plan.name} differently than expected`);
	}
	return {
		name: plan.name,
		senderSecret: plan.from.secret,
		senderPub: plan.from.pub,
		ephemeral: plan.ephemeral === true,
		body: plan.body,
		seeds,
		wrapJson: JSON.stringify(wrap),
	};
}

const REFUSED: { name: string; status: string; body: string }[] = [
	{ name: "nine-candidates", status: "too-many-candidates", body: text(bodyOf({ cand: Array.from({ length: 9 }, () => CANDIDATES[0]) })) },
	{ name: "sid-not-hex", status: "bad-sid", body: text(bodyOf({ sid: "zz".repeat(16) })) },
	{ name: "sid-upper-case", status: "bad-sid", body: text(bodyOf({ sid: SID.toUpperCase() })) },
	{ name: "sid-odd-length", status: "bad-sid", body: text(bodyOf({ sid: SID.slice(1) })) },
	{ name: "fp-short", status: "bad-fp", body: text(bodyOf({ fp: FP.slice(2) })) },
	{ name: "fp-not-hex", status: "bad-fp", body: text(bodyOf({ fp: "g".repeat(64) })) },
	{ name: "fp-long", status: "bad-fp", body: text(bodyOf({ fp: `${FP}00` })) },
	{ name: "version-two", status: "unknown-version", body: text(bodyOf({ v: 2 })) },
	{ name: "version-zero", status: "unknown-version", body: text(bodyOf({ v: 0 })) },
	{ name: "unknown-op", status: "malformed", body: text(bodyOf({ op: "ping" })) },
	{ name: "not-json", status: "malformed", body: "offer" },
	{ name: "array-root", status: "malformed", body: "[]" },
	{ name: "missing-exp", status: "malformed", body: '{"v":1,"op":"offer","sid":"' + SID + '","fp":"' + FP + '","cand":[]}' },
	{ name: "trailing-text", status: "malformed", body: `${text(bodyOf({}))} x` },
	{ name: "duplicate-key", status: "malformed", body: `{"v":1,"v":1,"op":"close","sid":"${SID}","exp":${BASE_AT},"fp":"${FP}"}` },
	{ name: "lone-surrogate-in-name", status: "malformed", body: '{"\\udc00":1}' },
	{ name: "lone-surrogate-in-op", status: "malformed", body: '{"v":1,"op":"\\ud83d"}' },
	{ name: "lone-surrogate-in-sid", status: "malformed", body: `{"v":1,"op":"offer","sid":"\\ud800","exp":${BASE_AT},"fp":"${FP}"}` },
	{ name: "lone-surrogate-in-candidate", status: "malformed", body: `{"v":1,"op":"offer","sid":"${SID}","exp":${BASE_AT},"fp":"${FP}","cand":[{"tr":"\\ud800"}]}` },
	{ name: "too-deep", status: "malformed", body: `{"v":1,"x":${"[".repeat(8)}${"]".repeat(8)}}` },
	{ name: "too-large", status: "too-large", body: text(bodyOf({ cand: [{ tr: "tcp", k: "lan", a: "x".repeat(5000) }] })) },
];

const lan = (a: string): Candidate => ({ tr: "tcp", k: "lan", a });
const v6 = (a: string): Candidate => ({ tr: "tcp", k: "v6", a });
const FILTERED: { name: string; body: string; kept: string[] }[] = [
	{
		name: "local-only-ipv4",
		body: text(bodyOf({ cand: [lan("127.0.0.1:4040"), lan("127.255.255.254:4040"), lan("169.254.10.20:4040"), lan("224.0.0.251:4040"), lan("0.0.0.0:4040"), lan("10.0.0.8:4040")] })),
		kept: ["10.0.0.8:4040"],
	},
	{
		name: "local-only-ipv6",
		body: text(bodyOf({ cand: [v6("[::1]:4040"), v6("[fe80::1]:4040"), v6("[ff02::1]:4040"), v6("[::]:4040"), v6("[::ffff:127.0.0.1]:4040"), v6("[2001:db8::9]:4040")] })),
		kept: ["[2001:db8::9]:4040"],
	},
	{
		name: "embedded-ipv4-and-transition-ipv6",
		body: text(
			bodyOf({
				cand: [
					v6("[::10.0.0.1]:4040"),
					v6("[::ffff:0:10.0.0.1]:4040"),
					v6("[64:ff9b::10.0.0.1]:4040"),
					v6("[64:ff9b:1::5]:4040"),
					v6("[2002:a00:1::1]:4040"),
					v6("[fec0::1]:4040"),
					v6("[feff::1]:4040"),
					v6("[2001:db8::a]:4040"),
				],
			}),
		),
		kept: ["[2001:db8::a]:4040"],
	},
	{
		name: "malformed-addresses-and-unknown-words",
		body: text(
			bodyOf({
				cand: [
					lan("10.0.0.5:0"),
					lan("10.0.0.5:65536"),
					lan("10.0.0.5"),
					lan("peer.example:4040"),
					v6("[fe80::1%25eth0]:4040"),
					{ tr: "udp", k: "lan", a: "10.0.0.6:4040" },
					{ tr: "tcp", k: "relay", a: "10.0.0.7:4040" },
					{ tr: "tcp", k: "srflx", a: "198.51.100.9:4041" },
				],
			}),
		),
		kept: ["198.51.100.9:4041"],
	},
];

export function directFixtureFiles(): Record<string, string> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	return {
		"direct/offer.json": render({
			source: "kind 25019 rumors wrapped with nostr-tools nip44 and noble schnorr using fixed keys, nonces, aux values and timestamps",
			recipient: { id: "default", secretKey: BOB.secret, publicKey: BOB.pub },
			contact: ALICE.pub,
			stranger: MALLORY.pub,
			baseAt: BASE_AT,
			wraps: WRAPS.map(wrapRow),
			refused: REFUSED,
			filtered: FILTERED,
		}),
	};
}
