import { SimplePool } from "nostr-tools/pool";
import type { Filter } from "nostr-tools/filter";
import { type NostrEvent, verifyEvent } from "nostr-tools/pure";
import { isCardRelays } from "./card";
import { newestEvents, type PhonePool, type RelayAnswer } from "./chat";
import type { PhoneDb } from "./db";
import { readInboxRelayCache, writeInboxRelayCache } from "./store";

/** Floor for the configurable OK wait. Below this, nos.lol's OK still loses to the old 4.4s library timeout. */
export const MIN_PUBLISH_CONFIRM_MS = 5_000;
/** Default OK wait. Covers relays that answer in about 5 to 7 seconds. */
export const DEFAULT_PUBLISH_CONFIRM_MS = 10_000;
/** Cap so a bad setting cannot pin a send for a minute per relay. */
export const MAX_PUBLISH_CONFIRM_MS = 60_000;
/** Overrides the `publish_confirm_ms` setting when set to a number. */
export const PUBLISH_CONFIRM_ENV = "DG_PHONE_PUBLISH_CONFIRM_MS";

/** NIP-17 relay list. The `relay` tags are where that pubkey reads gift wraps. */
export const INBOX_RELAY_KIND = 10050;
/** How long a successful kind 10050 lookup is reused. `now` for this cache is unix seconds. */
export const INBOX_RELAY_CACHE_SECONDS = 10 * 60;
/** How long a list is reused when not every relay answered, so a newer list on a slow relay is found soon. */
export const INBOX_RELAY_PARTIAL_CACHE_SECONDS = 60;
/** Bound for one kind 10050 query. A miss still sends on the card relays and our relays. */
export const INBOX_RELAY_LOOKUP_MS = 2_000;
/** `text` and `accept` never publish to more relays than this. Inbox relays are kept first. */
export const MAX_PUBLISH_RELAYS = 10;

/** What `SimplePool` needs so a half-open socket is noticed and dialed again. */
export const PHONE_POOL_OPTIONS = { enablePing: true, enableReconnect: true } as const;

/**
 * Resolves the OK wait. The environment variable wins over the database setting.
 * An empty or non-numeric value uses the default. A number outside the floor and cap is clamped.
 */
export function resolvePublishConfirmMs(envValue: string | undefined, setting: number | undefined): number {
	const raw = envValue !== undefined && envValue.trim() !== "" ? envValue : setting !== undefined ? String(setting) : undefined;
	if (raw === undefined) return DEFAULT_PUBLISH_CONFIRM_MS;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed)) return DEFAULT_PUBLISH_CONFIRM_MS;
	return Math.min(MAX_PUBLISH_CONFIRM_MS, Math.max(MIN_PUBLISH_CONFIRM_MS, Math.round(parsed)));
}

/** One canonical `wss://` URL, or undefined when the string cannot be published to. */
export function canonicalRelay(url: string): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "wss:") return undefined;
	// `URL` already lowercases the host and drops the default 443 port.
	parsed.hash = "";
	if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) parsed.pathname = parsed.pathname.slice(0, -1);
	const canonical = parsed.pathname === "/" && parsed.search === "" ? parsed.origin : parsed.toString();
	return isCardRelays([canonical]) ? canonical : undefined;
}

function canonicalList(urls: string[]): string[] {
	const out: string[] = [];
	for (const url of urls) {
		const canonical = canonicalRelay(url);
		if (!canonical) continue;
		out.push(canonical);
	}
	return out;
}

/**
 * Union of the recipient's kind 10050 relays, the contact card relays, and our relays.
 * Duplicates collapse. The list stops at {@link MAX_PUBLISH_RELAYS}. Inbox relays come first,
 * but one card relay and one of our relays are kept even when the inbox list would fill the cap.
 */
export function publishRelaySet(input: { inbox: string[]; card: string[]; own: string[] }): string[] {
	const inbox = canonicalList(input.inbox);
	const card = canonicalList(input.card);
	const own = canonicalList(input.own);
	const keepCard = card[0];
	const keepOwn = own.find((url) => url !== keepCard);
	const protectedRelays = [keepCard, keepOwn].filter((url): url is string => url !== undefined);
	const inboxCap = MAX_PUBLISH_RELAYS - protectedRelays.length;
	const ordered = [
		...inbox.slice(0, Math.max(0, inboxCap)),
		...protectedRelays,
		...card,
		...own,
	];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const url of ordered) {
		if (seen.has(url)) continue;
		seen.add(url);
		out.push(url);
		if (out.length >= MAX_PUBLISH_RELAYS) break;
	}
	return out;
}

/** Every relay the recipient reads: its inbox list and its card, before any cap. */
export function recipientRelaySet(input: { inbox: string[]; card: string[] }): Set<string> {
	return new Set([...canonicalList(input.inbox), ...canonicalList(input.card)]);
}

/** An outdated list only fills the places that the card and our own relays leave free. */
export function addOutdatedRelays(relays: string[], outdated: string[]): string[] {
	return [...new Set([...relays, ...canonicalList(outdated)])].slice(0, MAX_PUBLISH_RELAYS);
}

/** Relay URLs from one kind 10050 event. Tags other than `relay` are ignored. */
export function relaysFromInboxEvent(event: NostrEvent): string[] {
	const relays: string[] = [];
	for (const tag of event.tags) {
		if (tag[0] !== "relay" || typeof tag[1] !== "string") continue;
		const canonical = canonicalRelay(tag[1]);
		if (canonical && !relays.includes(canonical)) relays.push(canonical);
	}
	return relays;
}

export type InboxLookupCache = {
	read: () => string[] | undefined;
	write: (relays: string[], complete: boolean) => void;
	/** The last list of any age, for a lookup that no relay answered. */
	last?: () => string[] | undefined;
};

/** The lookup cache of one recipient in `phone.db`. */
export function inboxLookupCache(db: PhoneDb, pubkey: string, now: () => number): InboxLookupCache {
	return {
		read: () => readInboxRelayCache(db, pubkey, now(), INBOX_RELAY_CACHE_SECONDS),
		write: (relays, complete) =>
			writeInboxRelayCache(db, pubkey, relays, complete ? now() : now() - INBOX_RELAY_CACHE_SECONDS + INBOX_RELAY_PARTIAL_CACHE_SECONDS),
		last: () => readInboxRelayCache(db, pubkey, now(), Number.POSITIVE_INFINITY),
	};
}

/** The cache only helps a send, so a database fault counts as no entry. */
function tryReadCache(read: (() => string[] | undefined) | undefined): string[] | undefined {
	try {
		return read?.();
	} catch {
		return undefined;
	}
}

/** `current` is false for a list past its cache time, which the recipient may no longer read. */
export type InboxLookup = { relays: string[]; current: boolean };

/** Time a pool gets past the lookup bound to hand over what it has. */
const LOOKUP_HANDOVER_MS = 250;

async function queryInbox(pool: PhonePool, relays: string[], pubkey: string, timeoutMs: number): Promise<RelayAnswer> {
	const filter = { kinds: [INBOX_RELAY_KIND], authors: [pubkey], limit: 5 };
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			pool.queryAnswered
				? pool.queryAnswered(relays, filter, timeoutMs)
				: pool.querySync(relays, filter, { maxWait: timeoutMs }).then((events) => ({ events, complete: true })),
			new Promise<RelayAnswer>((resolve) => {
				timer = setTimeout(() => resolve({ events: [], complete: false }), pool.queryAnswered ? timeoutMs + LOOKUP_HANDOVER_MS : timeoutMs);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The recipient's published NIP-17 inbox relays. A cache hit skips the query.
 * A list from some of the relays is used and cached for a short time. An empty list is cached only when every relay answered.
 * With no signed list and a relay that did not answer, the last known list is used. A signed list that names no relay is a real answer.
 */
export async function lookupInboxRelays(
	pool: PhonePool,
	relays: string[],
	pubkey: string,
	cache: InboxLookupCache,
	timeoutMs = INBOX_RELAY_LOOKUP_MS,
): Promise<InboxLookup> {
	const cached = tryReadCache(cache.read);
	if (cached) return { relays: cached, current: true };
	if (relays.length === 0 || pubkey.length === 0) return { relays: [], current: true };
	const lastKnown = () => ({ relays: tryReadCache(cache.last) ?? [], current: false });
	try {
		const { events, complete } = await queryInbox(pool, relays, pubkey, timeoutMs);
		const trusted = events.filter((event) => event.kind === INBOX_RELAY_KIND && event.pubkey === pubkey && verifyEvent(event));
		const newest = [...trusted].sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))[0];
		const found = newest ? relaysFromInboxEvent(newest) : [];
		if (!newest && !complete) return lastKnown();
		try {
			cache.write(found, complete);
		} catch {}
		return { relays: found, current: true };
	} catch {
		return lastKnown();
	}
}

type PoolRelay = Awaited<ReturnType<SimplePool["ensureRelay"]>>;

/** Adds `event`, and drops the oldest once twice `limit` are held, so a relay that ignores the limit cannot fill memory. */
function holdNewest(found: Map<string, NostrEvent>, event: NostrEvent, limit = Number.POSITIVE_INFINITY): void {
	found.set(event.id, event);
	if (found.size < limit * 2) return;
	const kept = newestEvents([...found.values()], limit);
	found.clear();
	for (const held of kept) found.set(held.id, held);
}

/** Asks one relay within `maxWait`, the connection included; true when the relay ended its answer. */
async function askRelay(
	connect: () => Promise<PoolRelay>,
	filter: Filter,
	maxWait: number,
	found: Map<string, NostrEvent>,
): Promise<boolean> {
	let subscription: ReturnType<PoolRelay["subscribe"]> | undefined;
	let closed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise<boolean>((resolve) => {
			let ended = false;
			const end = (answered: boolean) => {
				ended = true;
				resolve(answered);
			};
			timer = setTimeout(() => end(false), maxWait);
			connect().then(
				(relay) => {
					if (ended) return;
					subscription = relay.subscribe([filter], {
						alreadyHaveEvent: (id) => found.has(id),
						onevent: (event) => holdNewest(found, event, filter.limit),
						oneose: () => end(true),
						onclose: () => {
							closed = true;
							end(false);
						},
						eoseTimeout: maxWait + LOOKUP_HANDOVER_MS,
					});
				},
				() => end(false),
			);
		});
	} finally {
		clearTimeout(timer);
		subscription?.receivedEose();
		if (!closed) subscription?.close();
	}
}

/** The listener pool. Ping closes a socket that stays open but is dead. Reconnect dials it again. */
export function createPhonePool(): PhonePool & { close(relays: string[]): void; destroy(): void; enablePing: boolean | undefined; enableReconnect: boolean } {
	const pool = new SimplePool({ ...PHONE_POOL_OPTIONS });
	return Object.assign(pool, {
		async queryAnswered(relays: string[], filter: Filter, maxWait: number): Promise<RelayAnswer> {
			const found = new Map<string, NostrEvent>();
			const answers = await Promise.all(
				[...new Set(relays)].map((url) =>
					askRelay(() => pool.ensureRelay(url, { connectionTimeout: maxWait }), filter, maxWait, found),
				),
			);
			return { events: newestEvents([...found.values()], filter.limit ?? found.size), complete: answers.every(Boolean), isSilent: !answers.some(Boolean) };
		},
		async armPublishTimeout(relays: string[], confirmMs: number): Promise<void> {
			await Promise.all(
				relays.map(async (url) => {
					try {
						const relay = await pool.ensureRelay(url, { connectionTimeout: pool.maxWaitForConnection });
						relay.publishTimeout = confirmMs;
					} catch {
						// `publish` reports the connection failure for this URL.
					}
				}),
			);
		},
	});
}
