import { timingSafeEqual } from "node:crypto";
import type { Filter } from "nostr-tools/filter";
import * as nip17 from "nostr-tools/nip17";
import * as nip19 from "nostr-tools/nip19";
import * as nip44 from "nostr-tools/nip44";
import * as nip59 from "nostr-tools/nip59";
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, type NostrEvent } from "nostr-tools/pure";
import type { AbstractSimplePool, SubCloser } from "nostr-tools/pool";
import { LOOKBACK_SECONDS, MESSAGE_TTL_SECONDS } from "./db";
import { admitInPasses } from "./admit-pass";
import { relaySince } from "./since";
import type { ImageOffer } from "./image";
import {
	classifyThreadRumor,
	FILE_MESSAGE_KIND,
	FUTURE_SKEW_SECONDS,
	heldFrom,
	type HeldThread,
	PHI_TAG,
	rumorBody,
	sortByTime,
	threadMessageFields,
	type ThreadMeta,
} from "./thread";

export type { HeldThread, ThreadMeta };
export { LOOKBACK_SECONDS, PHI_TAG };

// Stryker disable all
/** An admitted message; `image` carries a kind 15 offer and the key its wrap was addressed to. */
export type Message = {
	id: string;
	ts: number;
	from: string;
	text: string;
	call?: true;
	thread?: ThreadMeta;
	image?: { offer: ImageOffer; keyId: string };
	phi?: true;
	/** The agent on this machine a direct message is for; never set on a group message. */
	ext?: string;
	/** The sending agent's claimed extension. */
	fromExt?: string;
};
/** The admission-time view of a contact: just enough for the gate to recognize a sender again. */
export type Contact = { npub: string; handle: string; keyId?: string };
/** The admission-time view of a live invite: just enough for the gate to match and name a new caller, with its own relays when it has them. */
export type Invite = { secret: string; expiresAt: number; name?: string; relays?: string[] };
export type Seen = { cursor: number; ids: string[] };
/** An opened control rumor (file request, receipt, or presence): `from` is the seal signer, `keyId` the key the wrap was addressed to. */
export type ControlRumor = { id: string; wrapId: string; kind: number; from: string; keyId: string; createdAt: number; tags: string[][] };
/** One of our own keys, as fetchNew/subscribe need it: which pubkey a wrap may address, and the sk to open it. */
export type KeyEntry = { id: string; pub: string; sk: Uint8Array };

/** Who may get through: any saved contact, the reusable number secret, or a live one-time invite secret. */
export type Gate = {
	contacts: Map<string, Contact>;
	secrets: { number: string; invites: Invite[] };
};

export type NewContact = {
	pubkeyHex: string;
	npub: string;
	keyId: string;
	via: "number" | "invite";
	suggestedHandle: string;
	inviteSecret?: string;
	numberSecret?: string;
	/** The matched invite's own relays; unset for a number-secret admission, which uses the default relays. */
	relays?: string[];
};
export type Reaccept = { npub: string; keyId: string };

export type Admitted = { message: Message; gate: Gate; newContact?: NewContact; reaccept?: Reaccept };

export type PhonePool = Pick<AbstractSimplePool, "publish" | "querySync" | "subscribe"> & {
	/** Sets the OK wait on each relay before `publish`. The real pool does this; fakes omit it. */
	armPublishTimeout?(relays: string[], confirmMs: number): Promise<void>;
	/** Returns within `maxWait` with the events that arrived. The real pool does this; fakes omit it. */
	queryAnswered?(relays: string[], filter: Filter, maxWait: number): Promise<RelayAnswer>;
};

/** Query events, and if every relay ended its answer. `isSilent` is true when none did. */
export type RelayAnswer = { events: NostrEvent[]; complete: boolean; isSilent?: boolean };

export const GIFT_WRAP_KIND = 1059;
/** Ephemeral gift wrap: the same seal and encryption as kind 1059, but relays forward it without storing it. Carries presence beats only. */
export const EPHEMERAL_GIFT_WRAP_KIND = 21059;
const CHAT_MESSAGE_KIND = 14;
/** Rumor kind of a dg file fetch request, receiver to sender, always inside a gift wrap. Unregistered in the NIP kind list as of 2026-11-04. */
export const FILE_REQUEST_KIND = 25015;
/** Rumor kind of a delivery receipt; each `e` tag names a stored message id. Unregistered as of 2026-11-04. */
export const RECEIPT_KIND = 25016;
/** Rumor kind of a presence beat or a `phone ping` check. Unregistered as of 2026-11-04. */
export const PRESENCE_KIND = 25017;
/** Rumor kind of a machine roster. Unregistered. Older peers do not list it, so they drop it and keep kind 14 mail. */
export const ROSTER_KIND = 25018;
/** On a presence rumor, asks the listener to answer with a receipt naming the wrap id. */
export const ACK_TAG = "dg-ack";
/** On a receipt, says the ping was rate limited and the sender should try later. */
export const BUSY_TAG = "dg-busy";
const CONTROL_KINDS: ReadonlySet<number> = new Set([FILE_REQUEST_KIND, RECEIPT_KIND, PRESENCE_KIND, ROSTER_KIND]);
export const CALL_TAG = "dg-call";
/** Carries the caller's self-reported name, so a fresh admit can name the new contact after it. */
export const SELF_NAME_TAG = "dg-as";
/** Handle a new contact gets when neither an invite name nor a `dg-as` tag supplies one. */
export const UNKNOWN_CALLER_HANDLE = "dg";
/** Topic tag on a listener liveness rumor. It sits inside the seal, so a restart can still tell a probe from mail. */
export const PROBE_TOPIC = "dg-probe";
const QUERY_MAX_WAIT_MS = 8000;
/** Wraps that one catch-up query reads at most. An older one waits for the next page. */
export const CATCH_UP_LIMIT = 5000;
/** Caps the live subscription's non-admitted id cache so relay spam cannot grow it without bound. */
export const STRANGER_ID_LIMIT = 10000;

export function wrap(text: string, sk: Uint8Array, contactPub: string): NostrEvent {
	return nip17.wrapEvent(sk, { publicKey: contactPub }, text);
}

/** A NIP-17 message to one contact whose rumor carries `tags` after `p`; kind 14 unless `kind` says otherwise. */
export function wrapTagged(
	rumor: { kind?: number; content: string; tags: string[][] },
	sk: Uint8Array,
	contactPub: string,
): NostrEvent {
	return nip59.wrapEvent(
		{ kind: rumor.kind ?? CHAT_MESSAGE_KIND, content: rumor.content, tags: [["p", contactPub], ...rumor.tags] },
		sk,
		contactPub,
	);
}

/** A NIP-59 wrap of kind 21059 around a normal seal; `created_at` is now, since nothing is stored to hide it in. */
export function wrapEphemeral(rumor: { kind: number; content: string; tags: string[][] }, sk: Uint8Array, toPub: string): NostrEvent {
	const seal = nip59.createSeal(
		nip59.createRumor({ kind: rumor.kind, content: rumor.content, tags: [["p", toPub], ...rumor.tags] }, sk),
		sk,
		toPub,
	);
	const wrapKey = generateSecretKey();
	return finalizeEvent(
		{
			kind: EPHEMERAL_GIFT_WRAP_KIND,
			content: nip44.encrypt(JSON.stringify(seal), nip44.getConversationKey(wrapKey, toPub)),
			created_at: Math.floor(Date.now() / 1000),
			tags: [["p", toPub]],
		},
		wrapKey,
	);
}

/** A gift wrap whose rumor is tagged as a liveness probe. The tag is inside the seal. */
export function wrapProbe(sk: Uint8Array, toPub: string): NostrEvent {
	return nip59.wrapEvent(
		{
			kind: CHAT_MESSAGE_KIND,
			content: PROBE_TOPIC,
			tags: [["p", toPub], ["t", PROBE_TOPIC]],
		},
		sk,
		toPub,
	);
}

/** True when this rumor is one of our own liveness probes. A contact cannot hide a message by adding the tag. */
export function isSelfProbe(rumor: { pubkey: string; tags: string[][] }, ownPubs: readonly string[]): boolean {
	if (!ownPubs.includes(rumor.pubkey)) return false;
	return rumor.tags.some((tag) => tag[0] === "t" && tag[1] === PROBE_TOPIC);
}

export function ring(text: string, sk: Uint8Array, toPub: string, secret: string, selfName: string): NostrEvent {
	return nip59.wrapEvent(
		{
			kind: CHAT_MESSAGE_KIND,
			content: text,
			tags: [["p", toPub], [CALL_TAG, secret], [SELF_NAME_TAG, selfName]],
		},
		sk,
		toPub,
	);
}

type Rumor = ReturnType<typeof nip17.unwrapEvent>;

/** Picks the key this wrap addresses, by its `p` tag, before any decrypt is attempted. */
export function pickKey(event: NostrEvent, keys: KeyEntry[]): KeyEntry | undefined {
	const addressedTo = event.tags.find((tag) => tag[0] === "p")?.[1];
	return keys.find((key) => key.pub === addressedTo);
}

function holdsSecret(rumor: Rumor, secret: string): boolean {
	if (!secret) return false;
	const expected = Buffer.from(secret);
	return rumor.tags.some((tag) => {
		if (tag[0] !== CALL_TAG || typeof tag[1] !== "string") return false;
		const given = Buffer.from(tag[1]);
		return given.length === expected.length && timingSafeEqual(given, expected);
	});
}

function selfNameOf(rumor: Rumor): string | undefined {
	const value = rumor.tags.find((tag) => tag[0] === SELF_NAME_TAG)?.[1];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * A rumor older than `MESSAGE_TTL_SECONDS` is rejected outright, before any secret or contact check.
 * A known sender is always admitted; a ring that also carries the number secret is a silent
 * re-accept (the contact's `key_id` moves to whichever key the wrap was addressed to). An unknown
 * sender is admitted only by the number secret or a live invite secret, and always flagged `call`
 * so the caller announces the new contact. An invite match consumes that one invite.
 */
type AdmitDecision =
	| { ok: true; admitted: Admitted }
	| { ok: false; reason: "older than the message window" | "no matching contact or invite" | "ahead of the clock"; pubkeyPrefix: string };

function admit(event: NostrEvent, rumor: Rumor, keyId: string, gate: Gate, now: number): AdmitDecision {
	const pubkeyPrefix = shortPubkey(rumor.pubkey);
	if (rumor.created_at < now - MESSAGE_TTL_SECONDS) return { ok: false, reason: "older than the message window", pubkeyPrefix };
	if (rumor.created_at > now + FUTURE_SKEW_SECONDS) return { ok: false, reason: "ahead of the clock", pubkeyPrefix };
	const npub = nip19.npubEncode(rumor.pubkey);
	const body = rumorBody(rumor);
	const message: Message = {
		id: event.id,
		ts: rumor.created_at,
		from: npub,
		text: body.text,
		...(body.offer ? { image: { offer: body.offer, keyId } } : {}),
		...(body.phi ? { phi: body.phi } : {}),
		...(body.ext ? { ext: body.ext } : {}),
		...(body.fromExt ? { fromExt: body.fromExt } : {}),
	};
	const existing = gate.contacts.get(rumor.pubkey);
	const isChat = rumor.kind === CHAT_MESSAGE_KIND;
	if (existing) {
		if (isChat && holdsSecret(rumor, gate.secrets.number)) {
			return { ok: true, admitted: { message, gate, reaccept: { npub: existing.npub, keyId } } };
		}
		return { ok: true, admitted: { message, gate } };
	}
	if (!isChat) return { ok: false, reason: "no matching contact or invite", pubkeyPrefix };
	if (holdsSecret(rumor, gate.secrets.number)) {
		const handle = selfNameOf(rumor) ?? UNKNOWN_CALLER_HANDLE;
		const contacts = new Map(gate.contacts);
		contacts.set(rumor.pubkey, { npub, handle, keyId });
		return {
			ok: true,
			admitted: {
				message: { ...message, call: true },
				gate: { ...gate, contacts },
				newContact: { pubkeyHex: rumor.pubkey, npub, keyId, via: "number", suggestedHandle: handle, numberSecret: gate.secrets.number },
			},
		};
	}
	const invite = gate.secrets.invites.find((candidate) => candidate.expiresAt > now && holdsSecret(rumor, candidate.secret));
	if (invite) {
		const handle = invite.name ?? selfNameOf(rumor) ?? UNKNOWN_CALLER_HANDLE;
		const contacts = new Map(gate.contacts);
		contacts.set(rumor.pubkey, { npub, handle, keyId });
		return {
			ok: true,
			admitted: {
				message: { ...message, call: true },
				gate: {
					contacts,
					secrets: { number: gate.secrets.number, invites: gate.secrets.invites.filter((live) => live.secret !== invite.secret) },
				},
				newContact: {
					pubkeyHex: rumor.pubkey,
					npub,
					keyId,
					via: "invite",
					suggestedHandle: handle,
					inviteSecret: invite.secret,
					relays: invite.relays,
				},
			},
		};
	}
	return { ok: false, reason: "no matching contact or invite", pubkeyPrefix };
}

/** Returns null for a sender no held key can open or the gate does not admit; never throws. */
export function unwrapIncoming(event: NostrEvent, keys: KeyEntry[], gate: Gate, now: number): Admitted | null {
	const result = classifyIncoming(event, keys, gate, now);
	return "admitted" in result ? result.admitted : null;
}

/** How long `publish` waits for a relay OK when the caller does not pass `confirmMs`. The CLI passes `resolvePublishConfirmMs` instead. */
const DEFAULT_PUBLISH_CONFIRM_MS = 10_000;
/** REQ-by-id wait for a relay that did not OK in time. Capped by the confirm window. */
export const DEFAULT_PUBLISH_REQ_MS = 2_000;
/** How long `text` keeps listening for other relays after the first OK. A relay still silent then is reported unconfirmed. */
export const FIRST_OK_GRACE_MS = 750;

export type RelayResult =
	| { relay: string; status: "ok" }
	| { relay: string; status: "rejected"; reason: string }
	| { relay: string; status: "unconfirmed"; reason: string };

export type RelayFailure = { relay: string; reason: string };

/** Per-relay outcome of one publish. `ok` kept its old meaning: relays that confirmed. */
export type PublishReport = {
	ok: string[];
	unconfirmed: string[];
	failed: RelayFailure[];
	results: RelayResult[];
};

export type PublishOptions = {
	/** Milliseconds to wait for each relay's OK. Defaults to {@link DEFAULT_PUBLISH_CONFIRM_MS}. */
	confirmMs?: number;
	/** After a timeout, REQ the event id. On by default so a late OK that already stored the event still counts. */
	confirmById?: boolean;
	/** Bound for that REQ. Defaults to the shorter of {@link DEFAULT_PUBLISH_REQ_MS} and `confirmMs`. */
	reqTimeoutMs?: number;
	/**
	 * Return this many milliseconds after the first relay OK instead of waiting for the slowest relay.
	 * Relays still silent then are reported unconfirmed (`grace`) and get no REQ-by-id check.
	 * When no relay confirms, `publish` waits the full `confirmMs` as before.
	 */
	firstOkGraceMs?: number;
	/**
	 * With `firstOkGraceMs`, only an OK from one of these relays starts the grace window and skips the REQ-by-id check,
	 * so a fast OK from our own relay cannot end the wait before a relay the recipient reads confirmed.
	 * Absent: any relay counts. Empty: no relay counts, so the send keeps the full wait and the REQ.
	 */
	firstOkFrom?: readonly string[];
};

const RELAY_REASON_LIMIT = 200;

function cleanReason(reason: string): string {
	const flat = reason.replace(/[\u0000-\u001f]+/g, " ").trim();
	if (!flat) return "rejected";
	return flat.length > RELAY_REASON_LIMIT ? flat.slice(0, RELAY_REASON_LIMIT) : flat;
}

function failureReason(err: unknown): string {
	if (err instanceof Error) return err.message;
	if (typeof err === "string") return err;
	return "rejected";
}

/** nostr-tools rejects with `publish timed out` when the OK wait elapses. That is not a relay rejection. */
function isTimeoutReason(reason: string): boolean {
	const text = reason.trim().toLowerCase();
	return text === "publish timed out" || text === "timeout";
}

function reportFrom(results: RelayResult[]): PublishReport {
	return {
		results,
		ok: results.filter((result) => result.status === "ok").map((result) => result.relay),
		unconfirmed: results.filter((result) => result.status === "unconfirmed").map((result) => result.relay),
		failed: results
			.filter((result): result is Extract<RelayResult, { status: "rejected" }> => result.status === "rejected")
			.map((result) => ({ relay: result.relay, reason: result.reason })),
	};
}

async function settleRelay(relay: string, promise: Promise<string>, confirmMs: number, stop?: Promise<void>): Promise<RelayResult> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const outcome = await Promise.race([
		promise.then(
			() => ({ kind: "ok" as const }),
			(err: unknown) => ({ kind: "error" as const, reason: cleanReason(failureReason(err)) }),
		),
		new Promise<{ kind: "timeout" }>((resolve) => {
			timer = setTimeout(() => resolve({ kind: "timeout" }), confirmMs);
		}),
		...(stop ? [stop.then(() => ({ kind: "grace" as const }))] : []),
	]).finally(() => clearTimeout(timer));
	if (outcome.kind === "ok") return { relay, status: "ok" };
	if (outcome.kind === "grace") return { relay, status: "unconfirmed", reason: "grace" };
	if (outcome.kind === "timeout" || isTimeoutReason(outcome.reason)) return { relay, status: "unconfirmed", reason: "timeout" };
	return { relay, status: "rejected", reason: outcome.reason };
}

async function relayHasEvent(pool: PhonePool, relay: string, id: string, timeoutMs: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const events = await Promise.race([
			pool.querySync([relay], { ids: [id] }, { maxWait: timeoutMs }),
			new Promise<NostrEvent[]>((resolve) => {
				timer = setTimeout(() => resolve([]), timeoutMs);
			}),
		]);
		return events.some((event) => event.id === id);
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Publishes one event and reports each relay as ok, rejected(reason), or unconfirmed(timeout).
 * A timeout is not a rejection: the event may already be stored. When `confirmById` is set, a
 * follow-up REQ upgrades that relay to ok if the event is there.
 */
export async function publish(pool: PhonePool, relays: string[], event: NostrEvent, opts: PublishOptions = {}): Promise<PublishReport> {
	const confirmMs = opts.confirmMs ?? DEFAULT_PUBLISH_CONFIRM_MS;
	const confirmById = opts.confirmById ?? true;
	const reqTimeoutMs = opts.reqTimeoutMs ?? Math.min(DEFAULT_PUBLISH_REQ_MS, confirmMs);
	await pool.armPublishTimeout?.(relays, confirmMs);
	const graceMs = opts.firstOkGraceMs;
	let stopWaiting: () => void = () => undefined;
	const stop = graceMs === undefined ? undefined : new Promise<void>((resolve) => (stopWaiting = resolve));
	const pending = pool.publish(relays, event).map((promise, index) => settleRelay(relays[index] ?? "", promise, confirmMs, stop));
	const counts = (result: RelayResult): boolean =>
		result.status === "ok" && (opts.firstOkFrom === undefined || opts.firstOkFrom.includes(result.relay));
	const settled = graceMs === undefined ? await Promise.all(pending) : await settleAfterFirstOk(pending, graceMs, stopWaiting, counts);
	const early = graceMs !== undefined && settled.some(counts);
	if (confirmById && !early) {
		await Promise.all(
			settled.map(async (result, index) => {
				if (result.status !== "unconfirmed") return;
				const relay = relays[index];
				if (!relay) return;
				if (await relayHasEvent(pool, relay, event.id, reqTimeoutMs)) settled[index] = { relay, status: "ok" };
			}),
		);
	}
	return reportFrom(settled);
}

/**
 * Resolves when every relay settled, or `graceMs` after the first OK that `counts`, whichever is first.
 * At that point `stopWaiting` settles the rest as unconfirmed (`grace`) and clears their timers, so no timer outlives the send.
 */
async function settleAfterFirstOk(
	pending: Promise<RelayResult>[],
	graceMs: number,
	stopWaiting: () => void,
	counts: (result: RelayResult) => boolean,
): Promise<RelayResult[]> {
	const all = Promise.all(pending);
	const firstOk = new Promise<void>((resolve) => {
		for (const result of pending) void result.then((settled) => counts(settled) && resolve());
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const grace = firstOk.then(() => new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs))));
	await Promise.race([all, grace]);
	clearTimeout(timer);
	stopWaiting();
	return all;
}

/** True when at least one relay did not explicitly reject. An empty target list does not count. */
export function shouldSaveOutgoing(report: PublishReport): boolean {
	return report.results.some((result) => result.status !== "rejected");
}

// Stryker restore all
function inboxFilter(pubs: string[], cursor: number, now: number) {
	return {
		kinds: [GIFT_WRAP_KIND],
		"#p": pubs,
		since: relaySince(cursor, now, LOOKBACK_SECONDS, MESSAGE_TTL_SECONDS),
	};
}
// Stryker disable all

/** Keeps only the most recent `limit` entries, so a dedup list cannot grow without bound. */
export function capIds(ids: string[], limit: number): string[] {
	return ids.length > limit ? ids.slice(ids.length - limit) : ids;
}

/** Ids that expire after `ttlSeconds`; the oldest is dropped once `limit` is exceeded. */
export function createReplayGuard(ttlSeconds: number, limit: number): { has(key: string, now: number): boolean; add(key: string, now: number): void } {
	const seen = new Map<string, number>();
	return {
		has(key, now) {
			for (const [held, until] of seen) {
				if (until > now) break;
				seen.delete(held);
			}
			return seen.has(key);
		},
		add(key, now) {
			seen.set(key, now + ttlSeconds);
			if (seen.size > limit) seen.delete(seen.keys().next().value as string);
		},
	};
}

/** Adds `value` to `set`, then evicts the oldest entry once `limit` is exceeded. */
export function addBounded<T>(set: Set<T>, value: T, limit: number): void {
	set.add(value);
	if (set.size > limit) set.delete(set.values().next().value as T);
}

function remember(seen: Seen, cursor: number, ids: string[]): Seen {
	return { cursor, ids: capIds([...seen.ids, ...ids], STRANGER_ID_LIMIT) };
}

function nowSeconds(): number {
	return Math.floor(Date.now() / 1000);
}

/** How often catch-up reads one page while some relay does not finish its answer. */
const PAGE_TRIES = 3;
/** Where a catch-up reads on. `readSince` is the start of the read, which becomes the cursor after the last page. */
export type CatchUpPage = { readSince: number; until: number; tries?: number };
/** What catch-up still has to read. Without a `page` it starts again at the newest wrap. */
export type CatchUpBacklog = { relays: string[]; page?: CatchUpPage };

export type FetchResult = {
	/** Absent when this page was the last one. */
	backlog?: CatchUpBacklog;
	messages: Message[];
	seen: Seen;
	gate: Gate;
	newContacts: NewContact[];
	reaccepts: Reaccept[];
	/** Re-accepts keyed by the wrap that carried the number secret, so a later plain message in the same batch does not move the key. */
	reacceptByMessageId: Map<string, Reaccept>;
	/** Thread rumors that were not admitted. The listener holds these and does not store them as mail. */
	held: HeldThread[];
	/** Roster rumors in this batch. They are not mail. */
	controls: ControlRumor[];
};

/** The newest `limit` of `events`, in the order they arrived. At one time the lowest id comes first. */
export function newestEvents(events: NostrEvent[], limit: number): NostrEvent[] {
	if (events.length <= limit) return events;
	const kept = new Set([...events].sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1)).slice(0, limit));
	return events.filter((event) => kept.has(event));
}

async function readPage(pool: PhonePool, relays: string[], filter: Filter): Promise<RelayAnswer> {
	if (pool.queryAnswered) return pool.queryAnswered(relays, filter, QUERY_MAX_WAIT_MS);
	return { events: await pool.querySync(relays, filter, { maxWait: QUERY_MAX_WAIT_MS }), complete: true };
}

function backlogAfter(relays: string[], readSince: number, page: CatchUpPage | undefined, answer: RelayAnswer, addedContact: boolean): CatchUpBacklog | undefined {
	if (page && addedContact) return { relays };
	if (page && !answer.complete && answer.isSilent && answer.events.length === 0) return { relays, page };
	const tries = (page?.tries ?? 0) + 1;
	if (page && !answer.complete && tries < PAGE_TRIES) return { relays, page: { ...page, tries } };
	if (answer.events.length < CATCH_UP_LIMIT) return undefined;
	const oldest = answer.events.reduce((least, event) => Math.min(least, event.created_at), Number.POSITIVE_INFINITY);
	if (oldest !== page?.until) return { relays, page: { readSince, until: oldest } };
	process.stderr.write(`phone: ${CATCH_UP_LIMIT} messages share one second; catch-up continues before it\n`);
	return { relays, page: { readSince, until: oldest - 1 } };
}

/** Opens the whole batch first, then admits in time order, so the earliest valid call wins. */
export async function fetchNew(
	pool: PhonePool,
	relays: string[],
	keys: KeyEntry[],
	gate: Gate,
	seen: Seen & { page?: CatchUpPage },
	now: () => number = nowSeconds,
	onDrop?: (drop: DroppedRing) => void,
): Promise<FetchResult> {
	const startedAt = now();
	const answer = await readPage(pool, relays, {
		...inboxFilter(keys.map((key) => key.pub), seen.cursor, startedAt),
		limit: CATCH_UP_LIMIT,
		...(seen.page ? { until: seen.page.until } : {}),
	});
	const { events } = answer;
	const known = new Set(seen.ids);
	const ownPubs = keys.map((held) => held.pub);
	const opened: { event: NostrEvent; rumor: Rumor; keyId: string }[] = [];
	const skipped: string[] = [];
	const controls: ControlRumor[] = [];
	for (const event of events) {
		if (known.has(event.id)) continue;
		known.add(event.id);
		const key = pickKey(event, keys);
		if (!key) continue;
		const rumor = open(event, key.sk);
		if (!rumor) {
			const classified = classifyIncoming(event, keys, gate, startedAt, ownPubs);
			if ("control" in classified && classified.control.kind === ROSTER_KIND) {
				controls.push(classified.control);
				skipped.push(event.id);
			}
			continue;
		}
		if (isSelfProbe(rumor, ownPubs)) {
			skipped.push(event.id);
			continue;
		}
		opened.push({ event, rumor, keyId: key.id });
	}
	opened.sort((a, b) => a.rumor.created_at - b.rumor.created_at);
	const messages: Message[] = [];
	const newContacts: NewContact[] = [];
	const reaccepts: Reaccept[] = [];
	const reacceptByMessageId = new Map<string, Reaccept>();
	const held: HeldThread[] = [];
	const direct: typeof opened = [];
	const deferredThreads: typeof opened = [];
	const threadContactsOf = (source: Gate) => [...source.contacts.entries()].map(([pub, contact]) => ({ pub, keyId: contact.keyId }));
	const classifyItem = (item: (typeof opened)[number], source: Gate) => {
		const openingPub = keys.find((key) => key.id === item.keyId)?.pub ?? "";
		return classifyThreadRumor(item.rumor, ownPubs, threadContactsOf(source), startedAt, item.keyId, openingPub);
	};
	const keepThread = (item: (typeof opened)[number], view: NonNullable<ReturnType<typeof classifyThreadRumor>>) => {
		if (view.kind === "hold") {
			held.push(heldFrom(view));
			skipped.push(item.event.id);
			return;
		}
		if (view.kind === "message") {
			messages.push(threadMessageFields(view, view.keyId ?? item.keyId));
			skipped.push(item.event.id);
			return;
		}
		onDrop?.({ id: item.event.id, reason: view.reason ?? "older than the message window", pubkeyPrefix: view.pubkeyPrefix });
	};
	for (const item of opened) {
		const view = classifyItem(item, gate);
		if (view === null) {
			direct.push(item);
			continue;
		}
		if (view.kind === "drop" && view.reason === "no matching contact or invite") {
			deferredThreads.push(item);
			continue;
		}
		keepThread(item, view);
	}
	let current = gate;
	// Stryker restore all
	const { admitted, drops } = admitInPasses(direct, (item) => {
		const decided = admit(item.event, item.rumor, item.keyId, current, startedAt);
		if (!decided.ok) {
			return {
				ok: false,
				retry: decided.reason === "no matching contact or invite",
				drop: { id: item.event.id, reason: decided.reason, pubkeyPrefix: decided.pubkeyPrefix },
			};
		}
		current = decided.admitted.gate;
		return { ok: true, value: decided.admitted, grew: decided.admitted.newContact !== undefined };
	});
	for (const drop of drops) onDrop?.(drop);
	for (const item of admitted) {
		messages.push(item.message);
		if (item.newContact) newContacts.push(item.newContact);
		if (item.reaccept) {
			reaccepts.push(item.reaccept);
			reacceptByMessageId.set(item.message.id, item.reaccept);
		}
	}
	for (const item of deferredThreads) {
		const view = classifyItem(item, current);
		if (view === null) continue;
		keepThread(item, view);
	}
	sortByTime(messages);
	const readSince = seen.page?.readSince ?? startedAt;
	const backlog = backlogAfter(relays, readSince, seen.page, answer, newContacts.length > 0);
	return {
		...(backlog ? { backlog } : {}),
		messages,
		seen: remember(seen, backlog ? seen.cursor : readSince, [...messages.map((message) => message.id), ...skipped]),
		gate: current,
		newContacts,
		reaccepts,
		reacceptByMessageId,
		held,
		controls,
	};
}
// Stryker disable all

export type SubscribeExtra = { newContact?: NewContact; reaccept?: Reaccept };

/** First hex chars of a pubkey. Long enough to tell senders apart, short enough to not be the key. */
export const PUBKEY_PREFIX_LEN = 8;

export type DropReason =
	| "not addressed to a loaded key"
	| "could not open the wrap"
	| "not a chat message"
	| "older than the message window"
	| "no matching contact or invite"
	| "thread is too large"
	| "ahead of the clock";

/** Why a wrap was not stored. No secret, invite secret, or message text. */
export type DroppedRing = { id: string; reason: DropReason; pubkeyPrefix?: string };

export function shortPubkey(pub: string): string {
	return pub.slice(0, PUBKEY_PREFIX_LEN);
}

type Opened = { kind: "ok"; rumor: Rumor } | { kind: "control"; rumor: Rumor } | { kind: "undecryptable" } | { kind: "not-chat" };

function isBeat(rumor: Rumor): boolean {
	return rumor.kind === PRESENCE_KIND && !rumor.tags.some((tag) => tag[0] === ACK_TAG);
}

function openDetailed(event: NostrEvent, sk: Uint8Array): Opened {
	try {
		if (event.kind === EPHEMERAL_GIFT_WRAP_KIND) {
			const rumor = nip17.unwrapEvent({ ...event, kind: GIFT_WRAP_KIND }, sk);
			return isBeat(rumor) ? { kind: "control", rumor } : { kind: "not-chat" };
		}
		const rumor = nip17.unwrapEvent(event, sk);
		if (CONTROL_KINDS.has(rumor.kind)) return { kind: "control", rumor };
		return rumor.kind === CHAT_MESSAGE_KIND || rumor.kind === FILE_MESSAGE_KIND ? { kind: "ok", rumor } : { kind: "not-chat" };
	} catch {
		return { kind: "undecryptable" };
	}
}

function open(event: NostrEvent, sk: Uint8Array): Rumor | null {
	const opened = openDetailed(event, sk);
	return opened.kind === "ok" ? opened.rumor : null;
}

/**
 * One look at a wrap: admitted, or a drop reason. `pubkeyPrefix` is set only after the rumor opens.
 */
export function classifyIncoming(
	event: NostrEvent,
	keys: KeyEntry[],
	gate: Gate,
	now: number,
	ownPubs: readonly string[] = keys.map((held) => held.pub),
): { admitted: Admitted } | { drop: DroppedRing } | { probe: true } | { held: HeldThread } | { control: ControlRumor } {
	const key = pickKey(event, keys);
	if (!key) return { drop: { id: event.id, reason: "not addressed to a loaded key" } };
	const opened = openDetailed(event, key.sk);
	if (opened.kind === "undecryptable") return { drop: { id: event.id, reason: "could not open the wrap" } };
	if (opened.kind === "not-chat") return { drop: { id: event.id, reason: "not a chat message" } };
	if (opened.kind === "control") {
		const { rumor } = opened;
		return {
			control: { id: getEventHash(rumor), wrapId: event.id, kind: rumor.kind, from: rumor.pubkey, keyId: key.id, createdAt: rumor.created_at, tags: rumor.tags },
		};
	}
	if (isSelfProbe(opened.rumor, ownPubs)) return { probe: true };
	const threadContacts = [...gate.contacts.entries()].map(([pub, contact]) => ({ pub, keyId: contact.keyId }));
	const view = classifyThreadRumor(opened.rumor, ownPubs, threadContacts, now, key.id, key.pub);
	if (view?.kind === "drop") {
		return { drop: { id: event.id, reason: view.reason ?? "older than the message window", pubkeyPrefix: view.pubkeyPrefix } };
	}
	if (view?.kind === "hold") return { held: heldFrom(view) };
	if (view?.kind === "message") return { admitted: { message: threadMessageFields(view, view.keyId ?? key.id), gate } };
	const decided = admit(event, opened.rumor, key.id, gate, now);
	if (!decided.ok) return { drop: { id: event.id, reason: decided.reason, pubkeyPrefix: decided.pubkeyPrefix } };
	return { admitted: decided.admitted };
}

export type SubscribeHooks = {
	/** Called once when `gate()` does not admit, before the event is dropped. */
	reread?: () => Gate;
	onDrop?: (drop: DroppedRing) => void;
	/** Called for every event the subscription delivers, before admission. Used by the liveness probe. */
	onEvent?: (id: string) => void;
	/** A thread rumor that was not admitted. The body stays out of the log line the listener prints. */
	onHeld?: (held: HeldThread) => void;
	/** A control rumor; the handler decides, and a refused one leaves no log line. */
	onControl?: (control: ControlRumor) => void;
};

/**
 * Calls `gate()` for every event. On a miss, `reread` runs once and the event is tried again
 * before it is dropped, so an invite saved after this subscription opened can still admit.
 */
export function subscribe(
	pool: PhonePool,
	relays: string[],
	keys: KeyEntry[],
	gate: () => Gate,
	seen: Seen,
	onMessage: (message: Message, seen: Seen, gate: Gate, extra: SubscribeExtra) => void,
	now: () => number = nowSeconds,
	hooks: SubscribeHooks = {},
): SubCloser {
	let state = seen;
	const known = new Set(seen.ids);
	const strangers = new Set<string>();
	const ownPubs = keys.map((held) => held.pub);
	return pool.subscribe(relays, { ...inboxFilter(ownPubs, seen.cursor, now()), kinds: [GIFT_WRAP_KIND, EPHEMERAL_GIFT_WRAP_KIND] }, {
		onevent(event) {
			hooks.onEvent?.(event.id);
			if (known.has(event.id) || strangers.has(event.id)) return;
			let result = classifyIncoming(event, keys, gate(), now(), ownPubs);
			if (!("admitted" in result) && !("probe" in result) && !("control" in result) && hooks.reread) {
				result = classifyIncoming(event, keys, hooks.reread(), now(), ownPubs);
			}
			if ("control" in result) {
				addBounded(known, event.id, STRANGER_ID_LIMIT);
				hooks.onControl?.(result.control);
				return;
			}
			if ("probe" in result) {
				addBounded(known, event.id, STRANGER_ID_LIMIT);
				return;
			}
			if ("held" in result) {
				hooks.onHeld?.(result.held);
				addBounded(known, event.id, STRANGER_ID_LIMIT);
				return;
			}
			if (!("admitted" in result)) {
				hooks.onDrop?.(result.drop);
				addBounded(strangers, event.id, STRANGER_ID_LIMIT);
				return;
			}
			addBounded(known, event.id, STRANGER_ID_LIMIT);
			state = remember(state, now(), [event.id]);
			onMessage(result.admitted.message, state, result.admitted.gate, {
				newContact: result.admitted.newContact,
				reaccept: result.admitted.reaccept,
			});
		},
	});
}

export function npubOf(sk: Uint8Array): string {
	return nip19.npubEncode(getPublicKey(sk));
}
