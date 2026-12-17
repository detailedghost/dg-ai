import { redactText } from "@dg/common";
import { type OwaItem, type OwaService, owaErrorCode, owaSucceeded } from "./service";

export const MAX_IDS = 50;
export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 25;
export const BODY_MAX = 50_000;
export const HTML_MAX = 20 * BODY_MAX;
export const OUTPUT_MAX = 45_000;
export const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const ADDRESS = /^[^\s@<>]+@[^\s@<>]+$/;

export type Args = Record<string, unknown>;
export type FolderRef = { __type: string; Id: string };
export type Outcome = { ids: string[]; errors: Array<{ id: string; error: string }> };

export const record = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function codePoint(code: number): string {
	return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

export function dropHidden(html: string): string {
	const open = /<!--|<(head|script|style|title)\b/gi;
	let out = "";
	let from = 0;
	for (let match = open.exec(html); match; match = open.exec(html)) {
		out += html.slice(from, match.index);
		const close = match[1] ? new RegExp(`<\\/${match[1]}\\s*>`, "gi") : /-->/g;
		close.lastIndex = open.lastIndex;
		if (!close.exec(html)) return out;
		from = open.lastIndex = close.lastIndex;
	}
	return out + html.slice(from);
}

export const TAG_START = /<[A-Za-z/!?]/g;

/** The index just past the > that ends the tag at open, skipping a > inside a quoted attribute; -1 when the tag never ends. */
export function tagEnd(html: string, open: number): number {
	let quote = "";
	for (let at = open + 1; at < html.length; at += 1) {
		const char = html[at];
		if (quote) {
			if (char === quote) quote = "";
		} else if (char === '"' || char === "'") quote = char;
		else if (char === ">") return at + 1;
	}
	return -1;
}

export function dropTags(html: string): string {
	let out = "";
	let from = 0;
	TAG_START.lastIndex = 0;
	for (let match = TAG_START.exec(html); match; match = TAG_START.exec(html)) {
		const end = tagEnd(html, match.index);
		if (end === -1) break;
		out += html.slice(from, match.index);
		from = TAG_START.lastIndex = end;
	}
	return out + html.slice(from);
}

function decodeMailEntities(value: string): string {
	return value.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (entity, name: string) => {
		if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? entity;
		return codePoint(name[1]?.toLowerCase() === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)));
	});
}

/** Plain text of an OWA HTML body in linear time, built with string rules so it works under Trusted Types; capped at 50,000 characters. */
export function htmlToText(html: string, decode = decodeMailEntities): string {
	const visible = dropTags(
		dropHidden(html.slice(0, HTML_MAX))
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table|ul|ol)\s*>/gi, "\n"),
	);
	return decode(visible)
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.slice(0, BODY_MAX);
}

/** Shortens the body until the serialized output, measured after the address mask, fits under the transport cap. */
export function fitBody(build: (body: string, truncated: boolean) => string, body: string): string {
	let kept = body;
	let output = build(kept, false);
	for (let size = redactText(output).length; size > OUTPUT_MAX && kept.length > 0; size = redactText(output).length) {
		kept = kept.slice(0, Math.max(0, kept.length - (size - OUTPUT_MAX)));
		output = build(kept, true);
	}
	return output;
}

export function escapeHtml(plain: string): string {
	return plain
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;")
		.replace(/\r?\n/g, "<br>");
}

export function requireText(args: Args, name: string, { nonEmpty = false } = {}): string {
	const value = args[name];
	if (typeof value !== "string" || (nonEmpty && value.trim() === ""))
		throw new Error(nonEmpty ? `${name} must be a non-empty string.` : `${name} must be a string.`);
	return value;
}

export function optionalFlag(args: Args, name: string, fallback: boolean): boolean {
	const value = args[name] ?? fallback;
	if (typeof value !== "boolean") throw new Error(`${name} must be true or false.`);
	return value;
}

export function limitOf(args: Args): number {
	const value = args.limit ?? DEFAULT_LIMIT;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT)
		throw new Error(`limit must be an integer from 1 to ${MAX_LIMIT}.`);
	return value;
}

export function idsOf(args: Args): string[] {
	const value = args.ids;
	if (
		!Array.isArray(value) ||
		value.length < 1 ||
		value.length > MAX_IDS ||
		!value.every((id) => typeof id === "string" && id.trim() !== "")
	)
		throw new Error(`ids must hold 1 to ${MAX_IDS} item ids.`);
	return value as string[];
}

export const itemIds = (ids: string[]) => ids.map((Id) => ({ __type: "ItemId:#Exchange", Id }));
export const distinguished = (Id: string): FolderRef => ({ __type: "DistinguishedFolderId:#Exchange", Id });
export const field = (FieldURI: string) => ({ __type: "PropertyUri:#Exchange", FieldURI });
export const htmlBody = (plain: string) => ({ __type: "BodyContentType:#Exchange", BodyType: "HTML", Value: escapeHtml(plain) });

/** Splits the per-id response messages into the ids that succeeded and a code-only error per id that failed. */
export function outcome(items: OwaItem[], ids: string[], idOf: (item: OwaItem, id: string) => string = (_item, id) => id): Outcome {
	const result: Outcome = { ids: [], errors: [] };
	ids.forEach((id, index) => {
		const item = items[index];
		if (item && owaSucceeded(item)) result.ids.push(idOf(item, id));
		else result.errors.push({ id, error: owaErrorCode(item) });
	});
	return result;
}

export const newId = (item: OwaItem, id: string) => text(record(record(list(item.Items)[0]).ItemId).Id) || id;
export const errorsOf = ({ errors }: Outcome) => (errors.length ? { errors } : {});

export const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
	type: "object",
	properties,
	...(required.length ? { required } : {}),
	additionalProperties: false,
});

const FOLDER_PAGE = 1000;

/** The one folder under the mailbox root with this exact display name; refuses no match and an ambiguous match. */
export async function findNamedFolder(
	service: OwaService,
	name: string,
	noun: string,
	remedy: string,
	signal?: AbortSignal,
	folderClass?: string,
): Promise<FolderRef> {
	const [response] = await service.call(
		"FindFolder",
		{
			__type: "FindFolderRequest:#Exchange",
			FolderShape: { __type: "FolderResponseShape:#Exchange", BaseShape: "Default", AdditionalProperties: [field("FolderClass")] },
			ParentFolderIds: [distinguished("msgfolderroot")],
			Traversal: "Deep",
			Paging: { __type: "IndexedPageView:#Exchange", BasePoint: "Beginning", Offset: 0, MaxEntriesReturned: FOLDER_PAGE },
		},
		signal,
	);
	const root = record(record(response).RootFolder);
	if (root.IncludesLastItemInRange === false)
		throw new Error(`The mailbox has more than ${FOLDER_PAGE} folders, so the ${noun} name cannot be checked.`);
	const found = list(root.Folders).filter(
		(folder) =>
			record(folder).DisplayName === name &&
			(folderClass === undefined || text(record(folder).FolderClass).startsWith(folderClass)),
	);
	if (found.length === 0) throw new Error(`No ${noun} has that name.`);
	if (found.length > 1) throw new Error(`Several ${noun}s have that name; ${remedy}.`);
	return { __type: "FolderId:#Exchange", Id: text(record(record(found[0]).FolderId).Id) };
}
