import path from "node:path";
import { CLI_PATH } from "../doctor/probes";
import { type ItemStatus, sanitizeText } from "./model";
import type { LedgerView, RunningRow, SinceRow } from "./view";

export interface Glyphs {
	dot: string;
	must: string;
	can: string;
	star: string;
	added: string;
	status: Record<ItemStatus, string>;
}

export const EMOJI_GLYPHS: Glyphs = {
	dot: "·",
	must: "👉",
	can: "💬",
	star: "⭐",
	added: "➕",
	status: { queued: "⏳", running: "🔄", parked: "⏸️", failed: "❌", done: "✅" },
};

const pad2 = (n: number) => String(n).padStart(2, "0");

function localDay(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatTime(ms: number, now: number): string {
	const d = new Date(ms);
	const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	return localDay(ms) === localDay(now) ? hm : `${localDay(ms)} ${hm}`;
}

export function formatDuration(ms: number): string {
	const minutes = Math.max(0, Math.floor(ms / 60_000));
	if (minutes < 60) return `${minutes} m`;
	return `${Math.floor(minutes / 60)} h ${pad2(minutes % 60)} m`;
}

export function noChecklistLine(): string {
	return `No checklist yet. Add one with: ${CLI_PATH} stat add "<text>"`;
}

function eventGlyph(kind: string, g: Glyphs): string {
	if (kind === "add") return g.added;
	return g.status[kind as ItemStatus] ?? kind;
}

function sinceLine(row: SinceRow, now: number, g: Glyphs, indent: string): string {
	return `${indent}${formatTime(row.at, now)} ${eventGlyph(row.kind, g)} ${row.seq ?? "-"} ${row.text}`;
}

function runningLine(row: RunningRow, now: number, g: Glyphs, ascii: (s: string) => string): string {
	const glyph = g.status.running;
	if (row.source === "bg") {
		return `  bg ${glyph}    ${"bg".padEnd(10)}${ascii(sanitizeText(row.command)).slice(0, 60)} ${g.dot} ${formatDuration(now - row.since)}`;
	}
	return `  ${row.id} ${glyph} ${row.pinned ? g.star : "  "} ${row.kind.padEnd(10)}${row.text} ${g.dot} ${formatDuration(now - row.since)}`;
}

export interface BoardOptions {
	session?: string;
	ascii?: (text: string) => string;
}

function logHint(opts: BoardOptions): string {
	return `${CLI_PATH} stat log${opts.session ? ` --session ${opts.session}` : ""}`;
}

function olderLine(view: LedgerView): string[] {
	const { count, sessionId } = view.olderAsks;
	if (count === 0 || !sessionId) return [];
	return [
		`Older sessions in this repo: ${count} open ask(s) you must act on · ${CLI_PATH} stat checklist --session ${sessionId} · close with ${CLI_PATH} stat answer <ask id> --session ${sessionId}`,
	];
}

export function renderBoard(view: LedgerView, now: number, g: Glyphs, opts: BoardOptions = {}): string {
	const ascii = opts.ascii ?? ((s: string) => s);
	const older = olderLine(view).map((line) => line.replaceAll("·", g.dot));
	if (view.empty) return `${[noChecklistLine(), ...older].join("\n")}\n`;
	const star = (pinned: boolean) => (pinned ? `${g.star} ` : "");
	const after = (ids: number[]) => (ids.length > 0 ? `   after ${ids.join(", ")}` : "");
	const blocks: string[][] = [];
	const { header } = view;
	blocks.push([
		`This session ${g.dot} ${path.basename(header.repo)} ${g.dot} started ${formatTime(header.startedAt, now)}${
			header.lastSeenAt === null ? "" : ` ${g.dot} you last looked ${formatTime(header.lastSeenAt, now)}`
		}`,
	]);
	if (view.must.length > 0) {
		blocks.push([
			`YOU MUST (${view.must.length}) ${g.dot} work is stopped until you act`,
			...view.must.flatMap((row) => [
				`  ${row.id} ${g.must} ${star(row.pinned)}${row.action}`,
				row.reply === null
					? `        waiting ${formatDuration(now - row.askAt)}`
					: `        then reply "${row.reply}" ${g.dot} waiting ${formatDuration(now - row.askAt)}`,
				...(row.unblocks.length > 0 ? [`        unblocks: ${row.unblocks.join(", ")}`] : []),
			]),
		]);
	}
	if (view.can.length > 0) {
		blocks.push([
			`YOU CAN (${view.can.length}) ${g.dot} nothing waits on these`,
			...view.can.map(
				(row) => `  ${row.id} ${g.can} ${star(row.pinned)}${row.action}${row.reply === null ? "" : ` ${g.dot} reply "${row.reply}"`}`,
			),
		]);
	}
	if (view.next.length > 0) {
		blocks.push([
			"NEXT (agent's plan, in order)",
			...view.next.map((row, i) => `  ${i + 1} ${g.status.queued} ${row.id} ${star(row.pinned)}${row.text}${after(row.after)}`),
		]);
	}
	if (view.stuck.length > 0) {
		blocks.push([
			`STUCK (${view.stuck.length})`,
			...view.stuck.map((row) => `  ${row.id} ${g.status[row.status]} ${star(row.pinned)}${row.text}${after(row.after)}`),
		]);
	}
	if (view.running.length > 0) {
		blocks.push(["RUNNING NOW (this session only)", ...view.running.map((row) => runningLine(row, now, g, ascii))]);
	}
	if (view.since.rows.length > 0) {
		const seen = header.lastSeenAt === null ? "never" : formatTime(header.lastSeenAt, now);
		blocks.push([
			`SINCE YOU LAST LOOKED (${seen})`,
			...(view.since.hidden > 0 ? [`  ...and ${view.since.hidden} earlier`] : []),
			...view.since.rows.map((row) => sinceLine(row, now, g, "  ")),
		]);
	}
	const reply =
		view.replyWords.length > 0
			? `Reply: ${[...view.replyWords, `full day: ${logHint(opts)}`].join(` ${g.dot} `)}`
			: `Full day: ${logHint(opts)}`;
	blocks.push([reply, ...older]);
	return `${blocks.map((block) => block.join("\n")).join("\n\n")}\n`;
}

export function renderEmoji(view: LedgerView, now: number, opts: BoardOptions = {}): string {
	return renderBoard(view, now, EMOJI_GLYPHS, opts);
}

export function renderLog(events: readonly SinceRow[], now: number): string {
	if (events.length === 0) return "No events yet.\n";
	return `${events.map((row) => sinceLine(row, now, EMOJI_GLYPHS, "")).join("\n")}\n`;
}
