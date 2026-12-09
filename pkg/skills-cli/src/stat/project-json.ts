import {
	type ChecklistItem,
	type ChecklistModel,
	type EtaBucket,
	isEtaBucket,
	type Item,
	ownerFor,
	type Owner,
	type Session,
	type Status,
} from "./model";

export interface JsonAsk {
	action: string;
	reply: string | null;
	blocking: boolean;
}

export interface JsonItem {
	order: string;
	owner: Owner | null;
	status: Status;
	text: string;
	eta: EtaBucket | null;
	children: [];
	id: number;
	kind: Item["kind"];
	ref: string | null;
	ask: JsonAsk | null;
	pinned: boolean;
	after: number[];
	createdAt: string | null;
	updatedAt: string | null;
	doneAt: string | null;
}

export interface JsonSession {
	id: string;
	repo: string | null;
	startedAt: string | null;
	lastSeenAt: string | null;
}

export interface LedgerJson {
	kind?: string;
	open: JsonItem[];
	done: JsonItem[];
	total: null;
	session: JsonSession | null;
}

export function hasOpenAsk(item: Item): boolean {
	return item.ask !== null && item.status !== "done";
}

export function legacyStatus(item: Item): Status {
	if (hasOpenAsk(item)) return item.ask?.blocking ? "blocked-user" : "needs-user";
	return item.status;
}

function legacyEta(item: Item): EtaBucket | undefined {
	return item.eta && isEtaBucket(item.eta) ? item.eta : undefined;
}

const iso = (ms: number | null): string | null =>
	ms === null ? null : new Date(ms).toISOString();

function splitItems(items: readonly Item[]): { open: Item[]; done: Item[] } {
	const open = items.filter((item) => item.status !== "done").sort((a, b) => a.seq - b.seq);
	const done = items
		.filter((item) => item.status === "done")
		.sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0) || a.seq - b.seq);
	return { open, done };
}

export function toLegacyModel(items: readonly Item[]): ChecklistModel {
	const { open, done } = splitItems(items);
	const legacy = (item: Item): ChecklistItem => {
		const eta = legacyEta(item);
		return {
			seq: item.seq,
			text: item.text,
			status: legacyStatus(item),
			...(eta ? { eta } : {}),
			children: [],
		};
	};
	return { open: open.map(legacy), done: done.map(legacy) };
}

function jsonItem(item: Item): JsonItem {
	const status = legacyStatus(item);
	return {
		order: String(item.seq),
		owner: ownerFor(status),
		status,
		text: item.text,
		eta: item.status === "done" ? null : (legacyEta(item) ?? null),
		children: [],
		id: item.seq,
		kind: item.kind,
		ref: item.ref,
		ask: item.ask
			? { action: item.ask.action, reply: item.ask.reply, blocking: item.ask.blocking }
			: null,
		pinned: item.pinned,
		after: [...item.after],
		createdAt: iso(item.createdAt),
		updatedAt: iso(item.updatedAt),
		doneAt: iso(item.doneAt),
	};
}

export function projectJson(session: Session, items: readonly Item[]): LedgerJson {
	const { open, done } = splitItems(items);
	return {
		open: open.map(jsonItem),
		done: done.map(jsonItem),
		total: null,
		session: {
			id: session.id,
			repo: session.repo,
			startedAt: iso(session.startedAt),
			lastSeenAt: iso(session.lastSeenAt),
		},
	};
}

export function emptyJson(opts: { kind?: string; sessionId?: string } = {}): LedgerJson {
	return {
		...(opts.kind ? { kind: opts.kind } : {}),
		open: [],
		done: [],
		total: null,
		session: opts.sessionId
			? { id: opts.sessionId, repo: null, startedAt: null, lastSeenAt: null }
			: null,
	};
}
