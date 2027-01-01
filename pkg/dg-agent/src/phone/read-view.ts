import { DgCliError } from "@dg/common";

/** Row filters for `dg phone messages`; every set field must match. */
export type MessageFilter = {
	sender?: string;
	peerExt?: string;
	direction?: "in" | "out";
	since?: number;
	grep?: string;
};

export type FilterOpts = { from?: string; in?: boolean; out?: boolean; since?: string; grep?: string };

const DURATION = /^(\d{1,9})([smhd])$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;
const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400 };
const MIN_YEAR = 1970;
const MAX_OFFSET_MINUTES = 14 * 60;

const sinceError = (text: string): DgCliError =>
	new DgCliError(`--since must be an ISO time like 2026-12-30T09:00Z or a duration like 30m, 2h or 1d, got "${text}"`);

/** Unix seconds for `--since`: a duration back from `now`, or an ISO time, UTC when it has no zone. */
export function parseSince(text: string, now: number): number {
	const duration = DURATION.exec(text);
	if (duration) return now - Number(duration[1]) * (UNIT_SECONDS[duration[2] ?? ""] ?? 0);
	const parts = ISO_TIME.exec(text);
	if (!parts) throw sinceError(text);
	const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, fraction = 0, offsetHours = 0, offsetMinutes = 0] = [1, 2, 3, 4, 5, 6, 7, 10, 11].map((index) =>
		Number(parts[index] ?? 0),
	);
	if (year < MIN_YEAR || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 || offsetMinutes > 59) throw sinceError(text);
	if (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) throw sinceError(text);
	const offset = (parts[9] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes);
	if (Math.abs(offset) > MAX_OFFSET_MINUTES) throw sinceError(text);
	return Date.UTC(year, month - 1, day, hour, minute, second) / 1000 - offset * 60 + (fraction > 0 ? 1 : 0);
}

/** The direction, time and text filters; `--from` resolves its contact later. */
export function readFilter(opts: FilterOpts, now: number): MessageFilter {
	if (opts.in === true && opts.out === true) throw new DgCliError("use --in or --out, not both");
	if (opts.from !== undefined && opts.out === true) throw new DgCliError("--from picks incoming messages; drop --out");
	return {
		...(opts.in === true || opts.from !== undefined ? { direction: "in" as const } : opts.out === true ? { direction: "out" as const } : {}),
		...(opts.since !== undefined ? { since: parseSince(opts.since, now) } : {}),
		...(opts.grep !== undefined ? { grep: opts.grep } : {}),
	};
}

const asciiLower = (text: string): string => text.replace(/[A-Z]+/g, (run) => run.toLowerCase());

/** The SQL filter, in memory, for legacy line rows. */
export function matchesFilter(row: { direction: string; ts: number; text: string }, filter: MessageFilter): boolean {
	if (filter.direction !== undefined && row.direction !== filter.direction) return false;
	if (filter.since !== undefined && row.ts < filter.since) return false;
	return filter.grep === undefined || asciiLower(row.text).includes(asciiLower(filter.grep));
}

const UNSAFE = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
const BREAK = /\r\n|[\n\r\u2028\u2029]/;
const BODY_INDENT = "  ";
const MAX_TIME = 253_402_300_799;

const clean = (text: string): string => text.replace(UNSAFE, " ");

/** UTC time, or the raw number for a stored time outside 1970 to 9999. */
function utcTime(ts: number): string {
	if (ts < 0 || ts > MAX_TIME) return String(ts);
	return new Date(ts * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** The printed fields of one stored row, as the JSON line carries them. */
export type TextRow = {
	ts: number;
	direction?: unknown;
	thread?: unknown;
	handle?: unknown;
	from?: unknown;
	text?: unknown;
	file?: unknown;
	call?: unknown;
	system?: unknown;
};

/** One readable block per row; `peer` names a one-to-one row that has no contact. */
export function textBlock(row: TextRow, peer?: string): string {
	const who = typeof row.thread === "string" ? `${row.thread} ${String(row.handle)}` : String(row.handle ?? peer ?? row.from);
	const tags = [row.call === true ? "(call)" : "", row.system === true ? "(system)" : ""].filter((tag) => tag !== "");
	const header = [utcTime(row.ts), String(row.direction), who, ...tags].join(" ");
	const body = typeof row.text === "string" ? row.text.split(BREAK) : [];
	const file = row.file as { path?: string; type?: string } | undefined;
	if (file?.path !== undefined) body.push(`file: ${file.path} (${file.type}, untrusted)`);
	return `${[clean(header), ...body.map((line) => BODY_INDENT + clean(line))].join("\n")}\n\n`;
}
