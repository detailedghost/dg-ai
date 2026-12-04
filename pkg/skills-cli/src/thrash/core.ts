import path from "node:path";
import { z } from "zod";
import {
	NIT_LADDER,
	parseOptionalFlag,
	SPICE_DEFAULT,
	SPICE_MAX,
	SPICE_MIN,
	THRASH_REVIEW_HEADING_PREFIX,
	TIER_EMOJI,
	VERDICT_LIMITS,
	wholeNumber,
} from "@dg/common";
import {
	isFileComment,
	type PostedReview,
	type PostReviewInput,
	type PullRequest,
	type ReviewCommentInput,
	type ReviewSummary,
	type ReviewThread,
	type ReviewVerdict,
} from "../provider/types";
import {
	CLASS_HINT_MIN_PRS,
	THRASH_CLASSES_MARKER_PREFIX,
	THRASH_FINDING_MARKER_PREFIX,
	THRASH_REVIEW_MARKER,
	THRASH_CLEARED_MARKER_PREFIX,
	THRASH_UNPOSTED_MARKER_PREFIX,
	TIERS,
	type Tier,
} from "./constants";
import { type ReviewPolicy, selectPhase } from "./policy";
import { pickSass } from "./sass";

export { THRASH_REVIEW_MARKER, TIERS, type Tier };

export const TIER_LABEL: Record<Tier, string> = {
	critical: "Critical",
	high: "High",
	medium: "Medium",
	low: "Low",
	nit: "Nit",
};

export { NIT_LADDER, SPICE_DEFAULT, SPICE_MAX, SPICE_MIN, TIER_EMOJI, VERDICT_LIMITS } from "@dg/common";

/** Changed lines per review chunk; a diff above this is split. */
export const LARGE_DIFF_LINES = 3000;

/** Parallel review chunks per run; a larger plan merges neighboring chunks to fit. */
export const MAX_CHUNKS = 8;

const ADDRESS_SEVERITY: Record<Tier, "high" | "medium" | "low"> = {
	critical: "high",
	high: "high",
	medium: "medium",
	low: "low",
	nit: "low",
};

export type Side = "new" | "old";

export interface Evidence {
	path: string;
	line: number | null;
	note: string;
}

export interface Finding {
	id?: string;
	path: string;
	line: number | null;
	side: Side;
	tier: Tier;
	title: string;
	body: string;
	class?: string;
	otherPlaces?: string[];
	preExisting?: boolean;
	tag?: string;
	kind?: "improvement";
	evidence?: Evidence[];
	/** Class or title of the finding as first reported; prior-thread matching and the thread key use it over `class` and `title`. */
	matchKey?: string;
}

export interface RejectedFinding extends Finding {
	reason: string;
}

export interface RejectedEntry {
	id: string;
	tier: Tier;
	title: string;
	reason: string;
}

export interface AgentOutput {
	changed: string;
	strengths: string[];
	opportunities: string[];
	findings: Finding[];
}

export interface DiffLine {
	kind: "context" | "add" | "del";
	oldLine?: number;
	newLine?: number;
	text: string;
}

export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "binary";

export interface DiffFile {
	path: string;
	oldPath: string;
	status: FileStatus;
	hunkHeaders: string[];
	hunkStarts: number[];
	lines: DiffLine[];
}

export interface DiffStats {
	files: number;
	added: number;
	deleted: number;
	changed: number;
}

export interface Anchor {
	path: string;
	oldPath?: string;
	newLine?: number;
	oldLine?: number;
}

export type DropReason = "duplicate" | "settled" | "below-min-tier" | "nit-ladder" | "max-comments" | "max-improvements";

export interface DroppedFinding {
	finding: Finding;
	reason: DropReason;
}

export interface CompiledComment extends ReviewCommentInput {
	tier: Tier;
	title: string;
	kind?: "improvement";
}

export interface CompileOptions {
	spice: number;
	minTier?: Tier;
	commentOnly: boolean;
	existing: ReviewThread[];
	trigger?: ReviewTrigger;
	model?: string;
	botPrefix?: string;
	heading?: string;
	round?: number;
	policy?: ReviewPolicy;
	maxComments?: number;
	maxEvent?: ReviewVerdict;
	sassSeed?: number;
	/** Login whose threads count as this reviewer's own; unset treats every tier-marked thread as thrash's. */
	reviewer?: string;
	improvements?: boolean;
	maxImprovements?: number;
	reReview?: ReReview;
	/** Adds the "Reviewed from the diff only" item to the Review limits section. */
	diffOnly?: boolean;
	cleared?: Cleared;
	headSha?: string;
	classHistory?: Readonly<Record<string, number>>;
	/** The full PR diff, when `files` is only a delta; publication anchors map onto it. */
	prFiles?: DiffFile[];
	/** Thread ids an earlier review cleared; they stay out of the open tally and are written forward. */
	clearedThreads?: string[];
	/** Findings the verifier rejected: never posted or counted, but each still holds the prior thread it matches. */
	rejected?: RejectedFinding[];
	unverified?: number;
}

const DIFF_ONLY_LIMIT = "Reviewed from the diff only: the code checkout was not available.";

export interface ReReview {
	sha: string;
	files: number;
	lines: number;
}

export interface Cleared {
	fixed: number;
	sha?: string;
	answered: number;
}

export interface BugClass {
	name: string;
	places: string[];
}

const DEFAULT_RECONSIDER_AFTER = 3;
const DEFAULT_MAX_IMPROVEMENTS = 3;
const IMPROVEMENT_EMOJI = "💡";
const PRE_EXISTING_MARKER = "`Pre-existing`";

export type ReviewTrigger = "daemon" | "action" | "manual";

/** Reads the review origin from THRASH_EXECUTION_CONTEXT; anything unreadable is manual. */
export function reviewTrigger(context: string | undefined): ReviewTrigger {
	try {
		const origin = (JSON.parse(context ?? "") as { origin?: unknown }).origin;
		return origin === "daemon" || origin === "action" ? origin : "manual";
	} catch {
		return "manual";
	}
}

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

/** Reads the orchestrator model from THRASH_EXECUTION_CONTEXT; a missing or unsafe name is undefined. */
export function reviewModel(context: string | undefined): string | undefined {
	try {
		const model = (JSON.parse(context ?? "") as { model?: unknown }).model;
		return typeof model === "string" && MODEL_NAME.test(model) ? model : undefined;
	} catch {
		return undefined;
	}
}

export const BOT_PREFIX_DEFAULT = "🤖 ";

/** Reads a THRASH_BOT_PREFIX override, for example "[bot] " where emoji do not show; anything unusable is undefined. */
export function botPrefix(value: string | undefined): string | undefined {
	return value !== undefined && value.trim() !== "" && value.length <= 16 && !/[\r\n]/.test(value)
		? value
		: undefined;
}

function triggerLine(review: Omit<CompiledReview, "body">): string {
	const prefix = review.trigger === "manual" ? "" : (review.botPrefix ?? BOT_PREFIX_DEFAULT);
	const model = review.model === undefined ? "" : ` · orchestrator model \`${review.model}\``;
	return `**Trigger:** ${prefix}${TRIGGER_LABEL[review.trigger]}${model}`;
}

const TRIGGER_LABEL: Record<ReviewTrigger, string> = {
	daemon: "Automatic (daemon)",
	action: "Automatic (CI)",
	manual: "Manual (CLI)",
};

export interface CompiledReview {
	verdict: ReviewVerdict;
	reason: string;
	spice: number;
	tally: Record<Tier, number>;
	changed: string;
	strengths: string[];
	opportunities: string[];
	comments: CompiledComment[];
	unanchored: Finding[];
	dropped: DroppedFinding[];
	preExisting: Finding[];
	classes: BugClass[];
	improvements?: number;
	rejected?: RejectedEntry[];
	trigger: ReviewTrigger;
	model?: string;
	botPrefix?: string;
	heading?: string;
	round?: number;
	phase?: string;
	sass?: string;
	body: string;
}

export function tierRank(tier: Tier): number {
	return TIERS.indexOf(tier);
}

export function isTier(value: unknown): value is Tier {
	return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

export function parseSpice(raw: string | undefined): number {
	return parseOptionalFlag(wholeNumber(SPICE_MIN, SPICE_MAX), raw, "--spice") ?? SPICE_DEFAULT;
}

export function parseTier(raw: string): Tier {
	const value = raw.toLowerCase();
	if (!isTier(value)) throw new Error(`unknown tier "${raw}" (expected one of ${TIERS.join(", ")})`);
	return value;
}

const QUOTED_PATH = '"(?:[^"\\\\]|\\\\.)*"';
const DIFF_HEADER_RE = new RegExp(`^diff --git (${QUOTED_PATH}|a/.+?) (${QUOTED_PATH}|b/.+)$`);
const GIT_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

function unquoteGitPath(raw: string): string {
	if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
	const bytes: number[] = [];
	const body = raw.slice(1, -1);
	for (let i = 0; i < body.length; i++) {
		const ch = body[i];
		if (ch !== "\\") {
			bytes.push(...new TextEncoder().encode(ch));
			continue;
		}
		const octal = /^[0-7]{1,3}/.exec(body.slice(i + 1))?.[0];
		if (octal) {
			bytes.push(Number.parseInt(octal, 8));
			i += octal.length;
		} else {
			bytes.push(GIT_ESCAPES[body[i + 1]] ?? body.charCodeAt(i + 1));
			i += 1;
		}
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripPathPrefix(raw: string): string {
	const trimmed = unquoteGitPath(raw.replace(/\t.*$/, "").trim());
	if (trimmed === "/dev/null") return trimmed;
	return trimmed.replace(/^[ab]\//, "");
}

function newDiffFile(path: string, oldPath: string): DiffFile {
	return { path, oldPath, status: "modified", hunkHeaders: [], hunkStarts: [], lines: [] };
}

export function parseUnifiedDiff(text: string): DiffFile[] {
	const files: DiffFile[] = [];
	let current: DiffFile | null = null;
	let oldCursor = 0;
	let newCursor = 0;
	let inHunk = false;

	for (const rawLine of text.replace(/\n$/, "").split("\n")) {
		const header = DIFF_HEADER_RE.exec(rawLine);
		if (header) {
			current = newDiffFile(stripPathPrefix(header[2]), stripPathPrefix(header[1]));
			files.push(current);
			inHunk = false;
			continue;
		}
		if (!current) continue;

		if (!inHunk) {
			if (rawLine.startsWith("--- ")) {
				const oldPath = stripPathPrefix(rawLine.slice(4));
				if (oldPath === "/dev/null") current.status = "added";
				else current.oldPath = oldPath;
				continue;
			}
			if (rawLine.startsWith("+++ ")) {
				const newPath = stripPathPrefix(rawLine.slice(4));
				if (newPath === "/dev/null") {
					current.status = "deleted";
					current.path = current.oldPath;
				} else {
					current.path = newPath;
				}
				continue;
			}
			if (rawLine.startsWith("rename from ") || rawLine.startsWith("rename to ")) {
				current.status = "renamed";
				continue;
			}
			if (rawLine.startsWith("Binary files ")) {
				current.status = "binary";
				continue;
			}
		}

		const hunk = HUNK_RE.exec(rawLine);
		if (hunk) {
			inHunk = true;
			oldCursor = Number(hunk[1]);
			newCursor = Number(hunk[3]);
			current.hunkHeaders.push(rawLine);
			current.hunkStarts.push(current.lines.length);
			continue;
		}
		if (!inHunk) continue;

		if (rawLine.startsWith("\\")) continue;
		if (rawLine.startsWith("+")) {
			current.lines.push({ kind: "add", newLine: newCursor, text: rawLine.slice(1) });
			newCursor += 1;
		} else if (rawLine.startsWith("-")) {
			current.lines.push({ kind: "del", oldLine: oldCursor, text: rawLine.slice(1) });
			oldCursor += 1;
		} else if (rawLine.startsWith(" ") || rawLine === "") {
			if (rawLine === "" && current.lines.length === 0) continue;
			current.lines.push({ kind: "context", oldLine: oldCursor, newLine: newCursor, text: rawLine.slice(1) });
			oldCursor += 1;
			newCursor += 1;
		}
	}
	return files;
}

const MARKER: Record<DiffLine["kind"], string> = { context: " ", add: "+", del: "-" };

function citation(side: Side, value: number | undefined): string {
	return `${side}:${value ?? "-"}`;
}

/** Renders each diff line with labeled old and new file line numbers so a reader never has to count from a hunk header. */
export function annotateDiff(files: DiffFile[]): string {
	const out: string[] = [];
	for (const file of files) {
		const rename = file.status === "renamed" ? ` (renamed from ${file.oldPath})` : "";
		out.push(`=== ${file.path} [${file.status}]${rename}`);
		if (file.status === "binary") {
			out.push("    binary file, no text diff");
			continue;
		}
		for (const line of file.lines) {
			out.push(
				`${citation("old", line.oldLine)} ${citation("new", line.newLine)} ${MARKER[line.kind]} ${line.text}`,
			);
		}
		out.push("");
	}
	return out.join("\n");
}

export function diffStats(files: DiffFile[]): DiffStats {
	let added = 0;
	let deleted = 0;
	for (const file of files) {
		for (const line of file.lines) {
			if (line.kind === "add") added += 1;
			else if (line.kind === "del") deleted += 1;
		}
	}
	return { files: files.length, added, deleted, changed: added + deleted };
}

/**
 * Resolve a path stored in a thrash plan.json against the folder that holds the plan.
 * Plans store paths relative to that folder, so a copied scratch folder reads its own files.
 * An absolute path (older plans) is accepted only inside the folder. Anything that escapes it throws.
 */
export function resolvePlanPath(root: string, stored: string): string {
	const base = path.resolve(root);
	const resolved = path.resolve(base, stored);
	const rel = path.relative(base, resolved);
	if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		throw new Error(
			path.isAbsolute(stored)
				? `plan path ${stored} is outside the plan folder ${base}; the plan predates relative paths or was copied, so run thrash diff again`
				: `plan path ${stored} escapes the plan folder ${base}`,
		);
	}
	return resolved;
}

/** Store a scratch path relative to the plan folder; refuses a path outside it. */
export function relativePlanPath(root: string, absolute: string): string {
	const rel = path.relative(path.resolve(root), path.resolve(absolute));
	resolvePlanPath(root, rel);
	return rel;
}

export interface ChunkBundle {
	files: string[];
	symbols: string[];
	dependents: string[];
	tests: string[];
	related: string[];
}

export interface PlanChunk {
	id: number;
	label: string;
	files: string[];
	changed: number;
	bundle?: ChunkBundle;
	contextPath?: string;
}

export interface Coverage {
	chunks: PlanChunk[];
	skipped: string[];
}

export interface DiffChunk extends Omit<PlanChunk, "files"> {
	files: DiffFile[];
}

export interface ChunkPlan {
	chunks: DiffChunk[];
	skipped: string[];
}

type ChunkCategory = "source" | "test" | "docs" | "generated";

const CATEGORY_ORDER: readonly ChunkCategory[] = ["source", "test", "docs", "generated"];

const GENERATED_RE =
	/(^|\/)(node_modules|vendor|dist|build|generated|__generated__|third_party)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|packages\.lock\.json|\.terraform\.lock\.hcl)$|\.(min\.(js|css)|map|snap|lock)$|\.(g|designer|generated)\.[^/]+$/;
const TEST_RE =
	/(^|\/)(__tests__|tests?|specs?)\/|(^|\/)[^/]*\.Tests?\/|\.(test|spec)\.[^/]+$|Tests?\.cs$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;
const DOCS_RE = /\.(md|mdx|rst|txt|adoc)$|(^|\/)docs?\//;

function categoryOf(filePath: string): ChunkCategory {
	if (GENERATED_RE.test(filePath)) return "generated";
	if (TEST_RE.test(filePath)) return "test";
	if (DOCS_RE.test(filePath)) return "docs";
	return "source";
}

function countChanged(lines: DiffLine[]): number {
	return lines.filter((l) => l.kind !== "context").length;
}

function fileChanged(file: DiffFile): number {
	return countChanged(file.lines);
}

function sumChanged(files: DiffFile[]): number {
	return files.reduce((total, f) => total + fileChanged(f), 0);
}

function cutSegment(segment: DiffLine[], limit: number): DiffLine[][] {
	const pieces: DiffLine[][] = [];
	let current: DiffLine[] = [];
	let weight = 0;
	for (const line of segment) {
		const cost = line.kind === "context" ? 0 : 1;
		if (weight + cost > limit) {
			pieces.push(current);
			current = [];
			weight = 0;
		}
		current.push(line);
		weight += cost;
	}
	if (current.length > 0) pieces.push(current);
	return pieces;
}

function splitFileByHunks(file: DiffFile, limit: number): DiffFile[] {
	const starts = file.hunkStarts.length > 0 ? file.hunkStarts : [0];
	const segments = starts.map((start, i) => file.lines.slice(start, starts[i + 1]));
	const pieces = segments.flatMap((segment) =>
		countChanged(segment) > limit ? cutSegment(segment, limit) : [segment],
	);
	const parts: DiffLine[][] = [];
	let current: DiffLine[] = [];
	let weight = 0;
	for (const piece of pieces) {
		const cost = countChanged(piece);
		if (current.length > 0 && weight + cost > limit) {
			parts.push(current);
			current = [];
			weight = 0;
		}
		current.push(...piece);
		weight += cost;
	}
	if (current.length > 0) parts.push(current);
	return parts.map((lines) => ({ ...file, hunkHeaders: [], hunkStarts: [], lines }));
}

function directoryAt(filePath: string, depth: number): string | null {
	const parts = filePath.split("/");
	return parts.length - 1 > depth ? parts[depth] : null;
}

function groupUnits(files: DiffFile[], limit: number, depth = 0): DiffFile[][] {
	if (sumChanged(files) <= limit) return [files];
	const groups = new Map<string | null, DiffFile[]>();
	for (const file of files) {
		const key = directoryAt(file.path, depth);
		groups.set(key, [...(groups.get(key) ?? []), file]);
	}
	const units: DiffFile[][] = [];
	for (const [key, group] of groups) {
		if (key === null) units.push(...group.map((f) => [f]));
		else units.push(...groupUnits(group, limit, depth + 1));
	}
	return units;
}

function packUnits(units: DiffFile[][], limit: number): DiffFile[][] {
	const chunks: DiffFile[][] = [];
	let current: DiffFile[] = [];
	let weight = 0;
	for (const unit of units) {
		const cost = sumChanged(unit);
		if (current.length > 0 && weight + cost > limit) {
			chunks.push(current);
			current = [];
			weight = 0;
		}
		current.push(...unit);
		weight += cost;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

function commonDirectory(files: DiffFile[]): string {
	const dirs = files.map((f) => f.path.split("/").slice(0, -1));
	const first = dirs[0] ?? [];
	let shared = first.length;
	for (const dir of dirs) {
		let i = 0;
		while (i < shared && dir[i] === first[i]) i += 1;
		shared = i;
	}
	return first.slice(0, shared).join("/") || ".";
}

function byPath(a: DiffFile, b: DiffFile): number {
	if (a.path === b.path) return 0;
	return a.path < b.path ? -1 : 1;
}

function splitIntoChunks(files: DiffFile[], limit: number): DiffFile[][] {
	const units = groupUnits(files, limit).flatMap((unit) =>
		unit.length === 1 && fileChanged(unit[0]) > limit ? splitFileByHunks(unit[0], limit).map((part) => [part]) : [unit],
	);
	return packUnits(units, limit);
}

function mergeNeighbors(groups: Array<{ category: ChunkCategory; files: DiffFile[] }>, cap: number) {
	const merged = [...groups];
	while (merged.length > cap) {
		let best = 0;
		let bestKey: [number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
		for (let i = 0; i < merged.length - 1; i++) {
			const key: [number, number] = [
				merged[i].category === merged[i + 1].category ? 0 : 1,
				sumChanged(merged[i].files) + sumChanged(merged[i + 1].files),
			];
			if (key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
				best = i;
				bestKey = key;
			}
		}
		const [left, right] = [merged[best], merged[best + 1]];
		merged.splice(best, 2, { category: left.category, files: [...left.files, ...right.files] });
	}
	return merged;
}

/** Splits a diff into chunks of at most `limit` changed lines, source first, merging neighbors to fit `cap`. */
export function planChunks(files: DiffFile[], limit = LARGE_DIFF_LINES, cap = MAX_CHUNKS): ChunkPlan {
	if (files.length === 0) return { chunks: [], skipped: [] };
	if (sumChanged(files) <= limit) {
		return { chunks: [{ id: 1, label: "whole diff", files, changed: sumChanged(files) }], skipped: [] };
	}
	const sorted = [...files].sort(byPath);
	const skipped: string[] = [];
	const ordered: Array<{ category: ChunkCategory; files: DiffFile[] }> = [];
	for (const category of CATEGORY_ORDER) {
		const members = sorted.filter((f) => categoryOf(f.path) === category);
		let groups: DiffFile[][];
		if (category === "generated") {
			const kept: DiffFile[] = [];
			let weight = 0;
			for (const file of members) {
				const cost = fileChanged(file);
				if (weight + cost > limit) skipped.push(file.path);
				else {
					kept.push(file);
					weight += cost;
				}
			}
			groups = kept.length > 0 ? [kept] : [];
		} else {
			groups = splitIntoChunks(members, limit);
		}
		for (const group of groups) ordered.push({ category, files: group });
	}
	const chunks = mergeNeighbors(ordered, cap).map(({ files: group }, i) => {
		const categories = new Set(group.map((f) => categoryOf(f.path)));
		const label = categories.size === 1 ? [...categories][0] : "mixed";
		return { id: i + 1, label: `${label}: ${commonDirectory(group)}`, files: group, changed: sumChanged(group) };
	});
	return { chunks, skipped };
}

export { byPath, CATEGORY_ORDER, categoryOf, type ChunkCategory, commonDirectory, mergeNeighbors, splitIntoChunks, sumChanged };

export function chunkSummary(chunk: DiffChunk): PlanChunk {
	return { ...chunk, files: [...new Set(chunk.files.map((f) => f.path))] };
}

function normalizeBody(body: string): string {
	return body.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Joins chunk outputs into one, dropping a finding another chunk already reported on the same path, line, side, and body. */
export function mergeOutputs(outputs: AgentOutput[]): AgentOutput {
	const seen = new Map<string, Finding>();
	for (const output of outputs) {
		for (const finding of output.findings) {
			const key = [finding.path, finding.line, finding.side, normalizeBody(finding.body)].join("\u0000");
			const kept = seen.get(key);
			if (!kept || tierRank(finding.tier) < tierRank(kept.tier)) seen.set(key, finding);
		}
	}
	const changes = outputs.map((o, i) => (o.changed ? `Chunk ${i + 1}: ${o.changed}` : ""));
	return {
		changed: outputs.length === 1 ? outputs[0].changed : changes.filter(Boolean).join(" "),
		strengths: uniqueItems(outputs.flatMap((o) => o.strengths)),
		opportunities: uniqueItems(outputs.flatMap((o) => o.opportunities)),
		findings: [...seen.values()],
	};
}

function uniqueItems(items: string[]): string[] {
	const seen = new Map<string, string>();
	for (const item of items) if (!seen.has(normalizeBody(item))) seen.set(normalizeBody(item), item);
	return [...seen.values()];
}

function findFile(files: DiffFile[], finding: Finding): DiffFile | undefined {
	return files.find((f) => f.path === finding.path) ?? files.find((f) => f.oldPath === finding.path);
}

/** Maps a finding onto a line the diff actually contains, or null when no such line exists on that side. */
export function resolveAnchor(files: DiffFile[], finding: Finding): Anchor | null {
	if (finding.line === null) return null;
	const file = findFile(files, finding);
	if (!file || file.status === "binary") return null;
	const oldPath = file.oldPath !== file.path ? file.oldPath : undefined;
	if (finding.side === "old") {
		const hit = file.lines.find((l) => l.oldLine === finding.line && l.kind !== "add");
		if (!hit) return null;
		return { path: file.path, oldPath, oldLine: hit.oldLine, newLine: hit.newLine };
	}
	const hit = file.lines.find((l) => l.newLine === finding.line && l.kind !== "del");
	if (!hit) return null;
	return { path: file.path, oldPath, newLine: hit.newLine, oldLine: hit.oldLine };
}

/** Maps a finding with no usable line onto its whole file, or null when the diff does not contain that file. */
export function resolveFileAnchor(files: DiffFile[], finding: Finding): Anchor | null {
	const file = findFile(files, finding);
	if (!file || file.status === "binary") return null;
	return { path: file.path, oldPath: file.oldPath !== file.path ? file.oldPath : undefined };
}

/** Anchor in the reviewed diff, remapped onto the full PR diff when that differs: providers read line numbers against the PR. */
function publicationAnchor(files: DiffFile[], prFiles: DiffFile[] | undefined, finding: Finding): Anchor | null {
	const reviewed = resolveAnchor(files, finding);
	const own = reviewed ?? resolveFileAnchor(files, finding);
	if (!own || !prFiles) return own;
	const target = prFiles.find((f) => f.path === own.path);
	if (!target || target.status === "binary") return null;
	const newLine = reviewed?.newLine;
	const hit = newLine === undefined ? undefined : target.lines.find((l) => l.newLine === newLine && l.kind !== "del");
	const fileAnchor: Anchor = { path: target.path, oldPath: target.oldPath !== target.path ? target.oldPath : undefined };
	return hit ? { ...fileAnchor, newLine: hit.newLine, oldLine: hit.oldLine } : fileAnchor;
}

const FENCED_JSON_RE = /```(?:json)?\s*\n([\s\S]*?)\n```/g;

export function extractJsonText(text: string): string {
	const blocks = [...text.matchAll(FENCED_JSON_RE)].map((m) => m[1]);
	if (blocks.length > 0) return blocks[blocks.length - 1];
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start === -1 || end <= start) throw new Error("agent output contains no JSON object");
	return text.slice(start, end + 1);
}

const TIER_ALIASES: Record<string, Tier> = {
	crit: "critical",
	blocker: "critical",
	med: "medium",
	minor: "low",
	nitpick: "nit",
	nits: "nit",
	nitpicky: "nit",
};

function coerceTier(raw: unknown, index: number): Tier {
	const value = String(raw ?? "").toLowerCase();
	if (isTier(value)) return value;
	const alias = TIER_ALIASES[value];
	if (alias) return alias;
	throw new Error(`finding ${index}: unknown tier "${String(raw)}"`);
}

function coerceLine(raw: unknown, index: number): number | null {
	if (raw === null || raw === undefined) return null;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1)
		throw new Error(`finding ${index}: line must be a positive integer or null`);
	return value;
}

export function parseAgentOutput(text: string): AgentOutput {
	const parsed = JSON.parse(extractJsonText(text));
	if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.findings)) {
		throw new Error('agent output must be an object with a "findings" array');
	}
	const findings = parsed.findings.map(parseFinding);
	return {
		changed: typeof parsed.changed === "string" ? parsed.changed.trim() : "",
		strengths: stringList(parsed.strengths),
		opportunities: stringList(parsed.opportunities),
		findings,
	};
}

export function parseFinding(raw: Record<string, unknown>, index: number): Finding {
	const path = typeof raw.path === "string" ? raw.path.trim() : "";
	const body = typeof raw.body === "string" ? raw.body.trim() : "";
	if (!body) throw new Error(`finding ${index}: body is required`);
	const improvement = raw.kind === "improvement";
	return {
		path,
		line: coerceLine(raw.line, index),
		side: raw.side === "old" ? "old" : "new",
		tier: improvement && raw.tier === undefined ? "nit" : coerceTier(raw.tier, index),
		title: typeof raw.title === "string" ? raw.title.trim() : "",
		body,
		...optionalFields(raw, improvement),
	};
}

function optionalFields(raw: Record<string, unknown>, improvement: boolean): Partial<Finding> {
	const bugClass = typeof raw.class === "string" ? raw.class.trim() : "";
	const tag = typeof raw.tag === "string" ? raw.tag.trim() : "";
	const otherPlaces = stringList(raw.otherPlaces);
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	const evidence = parseEvidence(raw.evidence);
	return {
		...(id && { id }),
		...(evidence.length > 0 && { evidence }),
		...(bugClass && { class: bugClass }),
		...(bugClass && otherPlaces.length > 0 && { otherPlaces }),
		...(raw.preExisting === true && { preExisting: true }),
		...(tag && { tag }),
		...(improvement && { kind: "improvement" as const }),
	};
}

const EVIDENCE_NOTE_MAX = 200;

function evidenceLine(raw: unknown): number | null {
	try {
		return coerceLine(raw, 0);
	} catch {
		return null;
	}
}

/** Entries with no path or no note are dropped; a bad line becomes null. */
export function parseEvidence(raw: unknown): Evidence[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((entry: unknown) => {
		if (typeof entry !== "object" || entry === null) return [];
		const { path, line, note } = entry as Record<string, unknown>;
		const cleanPath = typeof path === "string" ? path.replaceAll("`", "").trim() : "";
		const cleanNote = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, EVIDENCE_NOTE_MAX) : "";
		return cleanPath && cleanNote ? [{ path: cleanPath, line: evidenceLine(line), note: cleanNote }] : [];
	});
}

export function stringList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
}

export function emptyTally(): Record<Tier, number> {
	return { critical: 0, high: 0, medium: 0, low: 0, nit: 0 };
}

export function tallyFindings(findings: Finding[]): Record<Tier, number> {
	const tally = emptyTally();
	for (const f of findings) tally[f.tier] += 1;
	return tally;
}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

type Verdict = { verdict: ReviewVerdict; reason: string };

function verdictWithin(
	tally: Record<Tier, number>,
	limits: Partial<Record<Tier, number>>,
	commentOnly: boolean,
	scope: string,
): Verdict {
	const counts = `${plural(tally.critical, "critical")}, ${plural(tally.high, "high")}`;
	if (commentOnly) return { verdict: "comment", reason: `comment only requested (${counts})` };
	for (const tier of TIERS) {
		const limit = limits[tier];
		if (limit === undefined || tally[tier] <= limit) continue;
		const open = `${plural(tally[tier], `${tier} finding`)} ${tally[tier] === 1 ? "is" : "are"} open`;
		return {
			verdict: "request_changes",
			reason: limit === 0 ? open : `${open}, limit is ${limit} ${scope}`,
		};
	}
	return { verdict: "approve", reason: counts };
}

export function decideVerdict(tally: Record<Tier, number>, spice: number, commentOnly: boolean): Verdict {
	return verdictWithin(tally, VERDICT_LIMITS[spice] ?? VERDICT_LIMITS[SPICE_DEFAULT], commentOnly, `at spice ${spice}`);
}

const ALLOWED_EVENTS: Record<ReviewVerdict, readonly ReviewVerdict[]> = {
	approve: ["approve", "comment"],
	request_changes: ["request_changes", "comment"],
	comment: ["comment"],
};

/** Posts a verdict the caller's highest allowed event does not cover as a comment, and says why. */
export function capVerdict(decided: Verdict, maxEvent: ReviewVerdict | undefined): Verdict {
	if (maxEvent === undefined || ALLOWED_EVENTS[maxEvent].includes(decided.verdict)) return decided;
	return {
		verdict: "comment",
		reason: `${decided.reason}; ${verdictLabel(decided.verdict).toLowerCase()} is turned off, so this posts as a comment`,
	};
}

const EVIDENCE_SHOWN = 3;

function renderEvidence(evidence: Evidence[] | undefined): string {
	if (!evidence?.length) return "";
	const shown = evidence.slice(0, EVIDENCE_SHOWN).map((e) => `\`${placeOf(e)}\` ${e.note}`);
	const more = evidence.length > EVIDENCE_SHOWN ? ` (+${evidence.length - EVIDENCE_SHOWN} more)` : "";
	return `\n\nEvidence: ${shown.join("; ")}${more}`;
}

export function renderComment(finding: Finding): string {
	const tag = finding.tag ? ` \`${finding.tag}\`` : "";
	if (finding.kind === "improvement") {
		return `${IMPROVEMENT_EMOJI} **Improvement**${tag} ${finding.body}\n\nOptional. This does not count toward the verdict, and you do not need to reply.`;
	}
	const preExisting = finding.preExisting ? ` ${PRE_EXISTING_MARKER}` : "";
	const note = finding.preExisting ? " This PR did not add it, and it does not block." : "";
	const evidence = renderEvidence(finding.evidence);
	const sameClass = finding.otherPlaces?.length
		? `\n\nSame class (${finding.class}) at: ${finding.otherPlaces.join(", ")}`
		: "";
	return `${TIER_EMOJI[finding.tier]} **${TIER_LABEL[finding.tier]}**${tag}${preExisting} ${finding.body}${note}${evidence}${sameClass}`;
}

/** Escapes `>` so no hidden value can close its own HTML comment. */
function hiddenJson(value: unknown): string {
	return JSON.stringify(value).replace(/>/g, "\\u003e");
}

/** The posted inline body: the comment plus a hidden key, and every place of a grouped class, that a later round reads back. */
export function renderInlineBody(finding: Finding): string {
	const key = findingKey(finding);
	if (!key) return renderComment(finding);
	const places = [...new Set([placeOf(finding), ...(finding.otherPlaces ?? [])])];
	const marker = places.length > 1 ? { key, places } : key;
	return `${renderComment(finding)}\n\n${THRASH_FINDING_MARKER_PREFIX}${hiddenJson(marker)} -->`;
}

/** The class key when a class is set, else the title key; empty when the finding names neither. */
function findingKey(finding: Finding): string {
	if (finding.matchKey !== undefined) return classKey(finding.matchKey);
	return classKey(finding.class ?? "") || classKey(finding.title);
}

const FindingMarkerSchema = z.union([
	z.string().transform((key) => ({ key, places: [] as string[] })),
	z.strictObject({ key: z.string(), places: z.array(z.string()) }),
]);

function threadMarker(thread: ReviewThread): z.output<typeof FindingMarkerSchema> | undefined {
	const body = thread.comments[0]?.body ?? "";
	const start = body.indexOf(THRASH_FINDING_MARKER_PREFIX);
	if (start === -1) return undefined;
	const end = body.indexOf(" -->", start);
	try {
		const parsed = FindingMarkerSchema.safeParse(JSON.parse(body.slice(start + THRASH_FINDING_MARKER_PREFIX.length, end)));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

function threadKey(thread: ReviewThread): string | undefined {
	return threadMarker(thread)?.key;
}

function placeFile(place: string): string {
	return place.replace(/:\d+(?:-\d+)?$/, "");
}

function inDiff(files: DiffFile[], file: string): boolean {
	return files.some((f) => f.path === file || f.oldPath === file);
}

/** Every file a grouped thread recorded is part of the diff under review; a thread with one place has nothing more to prove. */
function placesReviewed(thread: ReviewThread, files: DiffFile[]): boolean {
	return (threadMarker(thread)?.places ?? []).every((place) => inDiff(files, placeFile(place)));
}

function recordsPlaces(thread: ReviewThread): boolean {
	return (threadMarker(thread)?.places.length ?? 0) > 0;
}

function recordedFiles(thread: ReviewThread): string[] {
	const places = threadMarker(thread)?.places ?? [];
	return places.length > 0 ? places.map(placeFile) : [thread.path];
}

function findingFiles(finding: Finding): string[] {
	return [finding.path, ...(finding.otherPlaces ?? []).map(placeFile)];
}

/** Same key, and the finding sits in a file the thread recorded. A thread with no key cannot be judged, so it never matches. */
function isSameFinding(thread: ReviewThread, finding: Finding): boolean {
	const marker = threadMarker(thread);
	if (!marker || marker.key !== findingKey(finding)) return false;
	const threadFiles = recordedFiles(thread);
	return findingFiles(finding).some((file) => threadFiles.includes(file));
}

/** Every file of the finding is one the thread recorded; clearing the thread only ever checks those files. */
function recordsAllPlaces(thread: ReviewThread, finding: Finding): boolean {
	const threadFiles = recordedFiles(thread);
	return findingFiles(finding).every((file) => threadFiles.includes(file));
}

const THRASH_MARKERS = Object.values(TIER_EMOJI);

function sameLogin(a: string, b: string): boolean {
	const norm = (login: string) => login.trim().toLowerCase().replace(/\[bot\]$/, "");
	return norm(a) === norm(b);
}

function threadTier(thread: ReviewThread): Tier | undefined {
	const first = thread.comments[0]?.body ?? "";
	if (first.includes(PRE_EXISTING_MARKER)) return undefined;
	return TIERS.find((tier) => first.startsWith(TIER_EMOJI[tier]));
}

function isThrashThread(thread: ReviewThread, reviewer?: string, markers: readonly string[] = THRASH_MARKERS): boolean {
	const first = thread.comments[0];
	if (!first || (reviewer !== undefined && !sameLogin(first.author, reviewer))) return false;
	return markers.some((m) => first.body.startsWith(m));
}

/** Someone other than the thread's opener replied in it. */
export function isAnswered(thread: ReviewThread): boolean {
	const opener = thread.comments[0]?.author ?? "";
	return thread.comments.slice(1).some((c) => !sameLogin(c.author, opener));
}

function isOutdatedThread(thread: ReviewThread): boolean {
	return thread.outdated ?? (thread.line === null && thread.originalLine != null);
}

function anchorSide(anchor: Anchor): "LEFT" | "RIGHT" {
	return anchor.newLine === undefined ? "LEFT" : "RIGHT";
}

function threadAtAnchor(thread: ReviewThread, anchor: Anchor): boolean {
	const line = anchor.newLine ?? anchor.oldLine ?? null;
	return (
		!isOutdatedThread(thread) &&
		thread.path === anchor.path &&
		thread.line === line &&
		(thread.side === undefined || thread.side === anchorSide(anchor))
	);
}

function priorThreadAt(anchor: Anchor, existing: ReviewThread[], reviewer?: string): "unresolved" | "resolved" | null {
	const prior = existing.filter((t) => threadAtAnchor(t, anchor) && isThrashThread(t, reviewer));
	if (prior.some((t) => !t.resolved)) return "unresolved";
	return prior.length > 0 ? "resolved" : null;
}

function improvementThreadAt(anchor: Anchor, existing: ReviewThread[], reviewer?: string): boolean {
	return existing.some((t) => threadAtAnchor(t, anchor) && isThrashThread(t, reviewer, [IMPROVEMENT_EMOJI]));
}

/** Tiers of this reviewer's earlier findings that are neither resolved nor answered. */
export function openPriorTally(existing: ReviewThread[], reviewer?: string): Record<Tier, number> {
	const tally = emptyTally();
	for (const thread of existing) {
		const tier = threadTier(thread);
		if (tier && !thread.resolved && !isAnswered(thread) && isThrashThread(thread, reviewer)) tally[tier] += 1;
	}
	return tally;
}

function sortKey(f: Finding): string {
	return `${f.path}\u0000${String(f.line ?? 0).padStart(8, "0")}`;
}

function ordinal(a: string, b: string): number {
	if (a === b) return 0;
	return a < b ? -1 : 1;
}

/** Peppers for the spice level, hollow circles for the levels above it. */
export function spiceLabel(spice: number): string {
	return "🌶️".repeat(spice) + "○".repeat(SPICE_MAX - spice);
}

function titled(text: string, title: string): string {
	return `<span title="${title}">${text}</span>`;
}

function tableCell(text: string): string {
	return text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

interface AlertSection {
	heading: string;
	items: string[];
}

function renderAlert(kind: string, sections: AlertSection[]): string[] {
	const filled = sections.filter((section) => section.items.length > 0);
	if (filled.length === 0) return [];
	const body = filled.flatMap(({ heading, items }, i) => [
		...(i > 0 ? [">"] : []),
		`> **${heading}**`,
		">",
		...items.map((item) => `> - ${item}`),
	]);
	return [`> [!${kind}]`, ...body, ""];
}

function verdictLabel(verdict: ReviewVerdict): string {
	if (verdict === "approve") return "Approve";
	if (verdict === "request_changes") return "Request changes";
	return "Comment";
}

function commentCounts(comments: CompiledComment[]): string {
	const files = comments.filter(isFileComment).length;
	return `${plural(comments.length - files, "line comment")}, ${plural(files, "file comment")}`;
}

export function classKey(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function placeOf(finding: Pick<Finding, "path" | "line">): string {
	return finding.line === null ? finding.path : `${finding.path}:${finding.line}`;
}

function groupClasses(findings: Finding[]): BugClass[] {
	const groups = new Map<string, BugClass>();
	for (const finding of findings) {
		const key = classKey(finding.class ?? "");
		if (!key) continue;
		const group = groups.get(key) ?? { name: finding.class as string, places: [] };
		for (const place of [placeOf(finding), ...(finding.otherPlaces ?? [])]) {
			if (!group.places.includes(place)) group.places.push(place);
		}
		groups.set(key, group);
	}
	return [...groups.values()];
}

function classNote({ name, places }: BugClass): string {
	const label = name.charAt(0).toUpperCase() + name.slice(1);
	return `${label} in ${plural(places.length, "place")}: ${places.map((place) => `\`${place}\``).join(", ")}`;
}

function shortSha(sha: string): string {
	return sha.slice(0, 7);
}

function clearedText({ fixed, sha, answered }: Cleared): string {
	const parts = [
		...(fixed > 0 ? [`${fixed} fixed${sha ? ` in \`${shortSha(sha)}\`` : ""}`] : []),
		...(answered > 0 ? [`${answered} answered`] : []),
	];
	return parts.length > 0 ? `${parts.join(", ")}.` : "";
}

interface BodySlots {
	reconsider: boolean;
	reReview?: ReReview;
	reviewLimits: string[];
	cleared?: Cleared;
	hints: Array<{ name: string; text: string }>;
	unposted: string[];
	clearedThreads: string[];
}

function renderBody(review: Omit<CompiledReview, "body">, slots: BodySlots): string {
	const folded = review.dropped.filter((d) => d.reason === "nit-ladder");
	const duplicates = review.dropped.filter((d) => d.reason === "duplicate").length;
	const settled = review.dropped.filter((d) => d.reason === "settled").length;
	const overCap = review.dropped.filter((d) => d.reason === "max-comments");
	const counts = TIERS.map((t) => {
		const count = t === "nit" && folded.length > 0 ? `${review.tally.nit} (${folded.length} folded)` : review.tally[t];
		return `${titled(TIER_EMOJI[t], TIER_LABEL[t])} ${count}`;
	});
	const suggestions =
		review.improvements === undefined ? [] : [`${titled(IMPROVEMENT_EMOJI, "Improvement")} ${review.improvements}`];
	const spice = titled(spiceLabel(review.spice), `Spice ${review.spice} of ${SPICE_MAX}`);
	const round =
		review.round === undefined ? [] : [`**Round:** ${review.round}${review.phase ? `, ${review.phase}` : ""}`];
	const cleared = slots.cleared ? clearedText(slots.cleared) : "";
	const lines: string[] = [
		review.heading ? `## ${review.heading}` : `${THRASH_REVIEW_HEADING_PREFIX}${spice}`,
		"",
		[
			...counts,
			...suggestions,
			...round,
			`**Verdict:** ${verdictLabel(review.verdict)}. ${review.reason}.`,
			commentCounts(review.comments),
		].join(" · "),
		...(review.sass ? ["", `_${review.sass}_`] : []),
		"",
		...(slots.reconsider
			? renderAlert("IMPORTANT", [
					{
						heading: `Round ${review.round}, and a blocker is still open.`,
						items: ["Try a new approach, or ask a person to review."],
					},
				])
			: []),
		...renderAlert("NOTE", [
			{ heading: "What changed", items: review.changed ? [review.changed] : [] },
			{
				heading: "Re-review",
				items: slots.reReview
					? [
							`Only the diff since \`${shortSha(slots.reReview.sha)}\`: ${plural(slots.reReview.files, "file")}, ${plural(slots.reReview.lines, "line")}.`,
						]
					: [],
			},
			{ heading: "Review limits", items: slots.reviewLimits },
		]),
		...renderAlert("TIP", [{ heading: "Strengths", items: review.strengths }]),
		...renderAlert("WARNING", [
			{
				heading: "Opportunities",
				items: [...review.opportunities, ...review.classes.filter((c) => c.places.length > 1).map(classNote)],
			},
		]),
	];
	const bullets = [
		...(cleared ? [`- **Cleared:** ${cleared}`] : []),
		...slots.hints.map(({ name, text }) => `- **${name.charAt(0).toUpperCase()}${name.slice(1)}:** ${text}`),
		...(review.preExisting.length > 0
			? [
					`- **Pre-existing:** ${review.preExisting.length}, not counted.`,
					...review.preExisting.map(
						(finding) => `  - ${TIER_EMOJI[finding.tier]} \`${placeOf(finding)}\` ${finding.title}`,
					),
				]
			: []),
	];
	if (bullets.length > 0) lines.push(...bullets, "");
	lines.push(triggerLine(review));
	if (duplicates > 0) {
		lines.push("", `${plural(duplicates, "finding")} already flagged on an open thread and not reposted.`);
	}
	if (settled > 0) {
		lines.push("", `${plural(settled, "finding")} on a line with a resolved thread and not reposted.`);
	}
	if (overCap.length > 0) {
		lines.push("", `${plural(overCap.length, "finding")} over the comment cap and not posted inline:`);
		for (const { finding } of overCap) {
			const where = finding.line === null ? finding.path : `${finding.path}:${finding.line}`;
			lines.push(`- ${TIER_EMOJI[finding.tier]} **${TIER_LABEL[finding.tier]}** \`${where}\` ${finding.title}`);
		}
	}
	if (review.unanchored.length > 0) {
		const count = review.unanchored.length;
		lines.push("", `${plural(count, "finding")} named no file in this diff and ${count === 1 ? "was" : "were"} not posted:`);
		for (const finding of review.unanchored) {
			lines.push(`- ${TIER_EMOJI[finding.tier]} ${finding.title}`);
		}
	}
	if (review.classes.length > 0) {
		lines.push("", `${THRASH_CLASSES_MARKER_PREFIX}${hiddenJson(review.classes.map((c) => classKey(c.name)))} -->`);
	}
	if (slots.unposted.length > 0) lines.push("", `${THRASH_UNPOSTED_MARKER_PREFIX}${hiddenJson(slots.unposted)} -->`);
	if (slots.clearedThreads.length > 0) {
		lines.push("", `${THRASH_CLEARED_MARKER_PREFIX}${hiddenJson(slots.clearedThreads)} -->`);
	}
	lines.push("", THRASH_REVIEW_MARKER);
	return lines.join("\n");
}

interface Holder {
	thread: ReviewThread;
	tier: Tier;
}

interface Reconciled {
	tally: Record<Tier, number>;
	prior: Record<Tier, number>;
	cleared: string[];
	holders: Map<Finding, Holder>;
}

type AnchorOf = (finding: Finding) => Anchor | null;

interface Open {
	thread: ReviewThread;
	tier: Tier;
}

/** Index of the open thread a finding holds: the thread at its anchor first, else the same finding recorded in an outdated or grouped thread. */
function matchThread(unmatched: Open[], finding: Finding, anchor: Anchor | null): number {
	const index = anchor ? unmatched.findIndex(({ thread }) => threadAtAnchor(thread, anchor)) : -1;
	if (index !== -1) return index;
	return unmatched.findIndex(
		({ thread }) => (isOutdatedThread(thread) || recordsPlaces(thread)) && isSameFinding(thread, finding),
	);
}

function reconcileThreads(files: DiffFile[], anchorOf: AnchorOf, findings: Finding[], opts: CompileOptions): Reconciled {
	const alreadyCleared = new Set(opts.clearedThreads);
	const open = opts.existing.filter((thread) => !alreadyCleared.has(thread.threadId));
	const prior = openPriorTally(open, opts.reviewer);
	const tally = { ...prior };
	const holders = new Map<Finding, Holder>();
	const unmatched = open.flatMap((thread) => {
		const tier = threadTier(thread);
		return tier && !thread.resolved && !isAnswered(thread) && isThrashThread(thread, opts.reviewer)
			? [{ thread, tier }] : [];
	}).sort((a, b) => tierRank(a.tier) - tierRank(b.tier));
	const consume = (index: number, finding: Finding) => {
		const [holder] = unmatched.splice(index, 1);
		const { tier } = holder;
		holders.set(finding, holder);
		if (tierRank(finding.tier) < tierRank(tier)) {
			tally[tier] -= 1;
			tally[finding.tier] += 1;
		}
	};
	for (const finding of [...findings].sort((a, b) => tierRank(a.tier) - tierRank(b.tier))) {
		const anchor = anchorOf(finding);
		const matched = matchThread(unmatched, finding, anchor);
		if (matched !== -1) {
			consume(matched, finding);
		} else if (!anchor || priorThreadAt(anchor, opts.existing, opts.reviewer) !== "resolved" || tierRank(finding.tier) <= tierRank("high")) {
			tally[finding.tier] += 1;
		}
	}
	for (const finding of [...(opts.rejected ?? [])].sort((a, b) => tierRank(a.tier) - tierRank(b.tier))) {
		const matched = matchThread(unmatched, finding, anchorOf(finding));
		if (matched !== -1) unmatched.splice(matched, 1);
	}
	const cleared: string[] = [];
	for (const { thread, tier } of unmatched) {
		if (!isOutdatedThread(thread) || threadKey(thread) === undefined || !placesReviewed(thread, files)) continue;
		tally[tier] -= 1;
		prior[tier] -= 1;
		cleared.push(thread.threadId);
	}
	return { tally, prior, cleared, holders };
}

function answeredThreads(existing: ReviewThread[], reviewer?: string): number {
	return existing.filter(
		(thread) => threadTier(thread) && !thread.resolved && isAnswered(thread) && isThrashThread(thread, reviewer),
	).length;
}

const classHint = (count: number) =>
	`This class came up in ${count} recent PRs. Consider a rule in docs/code_review.md or a lint check.`;

function isThrashReview(review: ReviewSummary, reviewer?: string): boolean {
	return (
		review.state !== "PENDING" &&
		review.body.includes(THRASH_REVIEW_MARKER) &&
		(reviewer === undefined || sameLogin(review.author, reviewer))
	);
}

function latestThrashReview(reviews: ReviewSummary[], reviewer?: string): ReviewSummary | undefined {
	return reviews.filter((r) => isThrashReview(r, reviewer) && r.commitId).at(-1);
}

/** Commit of the latest submitted thrash review, so the next round can review only what came after it. */
export function lastReviewedSha(reviews: ReviewSummary[], reviewer?: string): string | undefined {
	return latestThrashReview(reviews, reviewer)?.commitId;
}

function parseKeyList(body: string, prefix: string): string[] {
	const start = body.indexOf(prefix);
	if (start === -1) return [];
	const end = body.indexOf(" -->", start);
	try {
		const keys: unknown = JSON.parse(body.slice(start + prefix.length, end));
		return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
	} catch {
		return [];
	}
}

/** Class keys written into a review body by the hidden class marker; empty when absent or unreadable. */
export function parseClassMarker(body: string): string[] {
	return parseKeyList(body, THRASH_CLASSES_MARKER_PREFIX);
}

/** Keys written into a review body by the hidden unposted marker; empty when absent or unreadable. */
export function parseUnpostedMarker(body: string): string[] {
	return parseKeyList(body, THRASH_UNPOSTED_MARKER_PREFIX);
}

/** Thread ids written into a review body by the hidden cleared marker; empty when absent or unreadable. */
export function parseClearedMarker(body: string): string[] {
	return parseKeyList(body, THRASH_CLEARED_MARKER_PREFIX);
}

/** Ids of the threads the latest thrash review cleared, which stay out of the open tally in later rounds. */
export function clearedThreadIds(reviews: ReviewSummary[], reviewer?: string): string[] {
	const latest = latestThrashReview(reviews, reviewer);
	return latest ? parseClearedMarker(latest.body) : [];
}

/** Keys of blocking findings the latest thrash review did not post inline, so no thread holds them open. */
export function unpostedBlockers(reviews: ReviewSummary[], reviewer?: string): string[] {
	const latest = latestThrashReview(reviews, reviewer);
	return latest ? parseUnpostedMarker(latest.body) : [];
}

/** For each class key, how many of the given PRs have a thrash review that names it. */
export function classPrCounts(reviewsByPr: ReviewSummary[][], reviewer?: string): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const reviews of reviewsByPr) {
		const keys = new Set(reviews.filter((r) => isThrashReview(r, reviewer)).flatMap((r) => parseClassMarker(r.body)));
		for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
	}
	return counts;
}

function byPlace(a: Finding, b: Finding): number {
	return ordinal(sortKey(a), sortKey(b));
}

function mergeClass(members: Finding[]): Finding {
	if (members.length === 1) return members[0];
	const [lead] = [...members].sort(byPlace);
	const tier = members.reduce((best, member) => (tierRank(member.tier) < tierRank(best) ? member.tier : best), lead.tier);
	const places = members.flatMap((member) => [placeOf(member), ...(member.otherPlaces ?? [])]);
	const { otherPlaces: _listed, ...rest } = lead;
	const otherPlaces = [...new Set(places)].filter((place) => place !== placeOf(lead));
	return { ...rest, tier, ...(otherPlaces.length > 0 && { otherPlaces }) };
}

/** One finding per bug class, at its highest tier, with every place listed; a pre-existing finding never joins a counted one. */
function coalesceClasses(findings: Finding[]): Finding[] {
	const groups = new Map<string, Finding[]>();
	const loose: Finding[] = [];
	for (const finding of findings) {
		const key = classKey(finding.class ?? "");
		if (!key) {
			loose.push(finding);
			continue;
		}
		const group = `${key}\u0000${finding.preExisting === true}`;
		groups.set(group, [...(groups.get(group) ?? []), finding]);
	}
	return [...loose, ...[...groups.values()].map(mergeClass)].sort(byPlace);
}

const UNPOSTED_REASONS: readonly DropReason[] = ["below-min-tier", "nit-ladder", "max-comments"];

export function compileReview(files: DiffFile[], output: AgentOutput, opts: CompileOptions): CompiledReview {
	const sorted = [...output.findings].sort(byPlace);
	const findings = coalesceClasses(sorted.filter((f) => f.kind !== "improvement"));
	const improvementsOn = opts.improvements ?? opts.policy?.improvements ?? false;
	const suggestions = improvementsOn ? sorted.filter((f) => f.kind === "improvement") : [];
	const maxImprovements = opts.maxImprovements ?? opts.policy?.maxImprovements ?? DEFAULT_MAX_IMPROVEMENTS;
	const anchorOf: AnchorOf = (finding) => publicationAnchor(files, opts.prFiles, finding);
	const counted = findings.filter((f) => !f.preExisting);
	const reconciled = reconcileThreads(files, anchorOf, counted, opts);
	const phase = opts.policy ? selectPhase(opts.policy, opts.round ?? 1, reconciled.prior) : undefined;
	const phaseFloor: Tier | undefined = phase && !phase.nits ? "low" : undefined;
	const minTier =
		opts.minTier !== undefined && phaseFloor !== undefined && tierRank(opts.minTier) > tierRank(phaseFloor)
			? phaseFloor
			: (opts.minTier ?? phaseFloor);
	const maxComments = opts.maxComments ?? opts.policy?.maxComments;

	const posted: Array<{ finding: Finding; comment: CompiledComment }> = [];
	const unanchored: Finding[] = [];
	const dropped: DroppedFinding[] = [];
	const nitCap = minTier === undefined ? (NIT_LADDER[opts.spice] ?? 0) : Number.POSITIVE_INFINITY;
	let nitsKept = 0;

	for (const finding of findings) {
		if (minTier !== undefined && tierRank(finding.tier) > tierRank(minTier)) {
			dropped.push({ finding, reason: "below-min-tier" });
			continue;
		}
		if (finding.tier === "nit" && nitsKept >= nitCap) {
			dropped.push({ finding, reason: "nit-ladder" });
			continue;
		}
		if (reconciled.holders.has(finding)) {
			dropped.push({ finding, reason: "duplicate" });
			continue;
		}
		const anchor = anchorOf(finding);
		if (!anchor) {
			unanchored.push(finding);
			continue;
		}
		const prior = priorThreadAt(anchor, opts.existing, opts.reviewer);
		if (prior === "unresolved") {
			dropped.push({ finding, reason: "duplicate" });
			continue;
		}
		if (prior === "resolved" && tierRank(finding.tier) > tierRank("high")) {
			dropped.push({ finding, reason: "settled" });
			continue;
		}
		if (finding.tier === "nit") nitsKept += 1;
		posted.push({
			finding,
			comment: { ...anchor, tier: finding.tier, title: finding.title, body: renderInlineBody(finding) },
		});
	}

	let kept = posted;
	if (maxComments !== undefined && posted.length > maxComments) {
		const ranked = [...posted].sort((a, b) => tierRank(a.finding.tier) - tierRank(b.finding.tier));
		const keep = new Set(ranked.slice(0, maxComments));
		kept = posted.filter((p) => keep.has(p));
		for (const p of posted) if (!keep.has(p)) dropped.push({ finding: p.finding, reason: "max-comments" });
	}
	const suggestionComments: CompiledComment[] = [];
	for (const finding of suggestions) {
		const anchor = anchorOf(finding);
		if (!anchor || improvementThreadAt(anchor, opts.existing, opts.reviewer)) continue;
		if (suggestionComments.length >= maxImprovements) {
			dropped.push({ finding, reason: "max-improvements" });
			continue;
		}
		suggestionComments.push({
			...anchor,
			tier: finding.tier,
			title: finding.title,
			kind: "improvement",
			body: renderComment(finding),
		});
	}
	const rejected = opts.rejected ?? [];
	const tally = (phase || opts.reReview) ? reconciled.tally : tallyFindings(counted);
	const decided = phase
		? verdictWithin(tally, phase.block, opts.commentOnly, phase.name ? `in a ${phase.name} round` : "by policy")
		: decideVerdict(tally, opts.spice, opts.commentOnly);
	const limits = phase ? phase.block : (VERDICT_LIMITS[opts.spice] ?? VERDICT_LIMITS[SPICE_DEFAULT]);
	const isHeld = (finding: Finding) => {
		const holder = reconciled.holders.get(finding);
		return (
			holder !== undefined &&
			tierRank(holder.tier) <= tierRank(finding.tier) &&
			recordsAllPlaces(holder.thread, finding)
		);
	};
	const unposted = [
		...new Set(
			[
				...unanchored,
				...dropped
					.filter((d) => UNPOSTED_REASONS.includes(d.reason) || (d.reason === "duplicate" && !isHeld(d.finding)))
					.map((d) => d.finding),
			]
				.filter((f) => !f.preExisting && limits[f.tier] !== undefined)
				.map((f) => findingKey(f) || placeOf(f)),
		),
	];
	const { verdict, reason } = capVerdict(decided, opts.maxEvent);

	const compiled = {
		verdict,
		reason,
		spice: opts.spice,
		tally,
		changed: output.changed,
		strengths: output.strengths,
		opportunities: output.opportunities,
		comments: [...kept.map((p) => p.comment), ...suggestionComments],
		unanchored,
		dropped,
		preExisting: kept.filter((p) => p.finding.preExisting).map((p) => p.finding),
		classes: groupClasses(kept.filter((p) => !p.finding.preExisting).map((p) => p.finding)),
		improvements: improvementsOn ? suggestionComments.length : undefined,
		...(rejected.length > 0 && {
			rejected: rejected.map(({ id, tier, title, reason }) => ({ id: id ?? "", tier, title, reason })),
		}),
		trigger: opts.trigger ?? "manual",
		model: opts.model,
		botPrefix: opts.botPrefix,
		heading: opts.heading,
		round: opts.round,
		phase: phase?.name || undefined,
		sass: opts.sassSeed === undefined ? undefined : pickSass(verdict, tally, opts.sassSeed),
	};
	const answered = answeredThreads(opts.existing, opts.reviewer);
	const fixed = reconciled.cleared.length;
	const cleared = opts.cleared ?? (fixed + answered > 0 ? { fixed, sha: opts.headSha, answered } : undefined);
	const clearedThreads = [...new Set([...(opts.clearedThreads ?? []), ...reconciled.cleared])];
	const hints = compiled.classes.flatMap(({ name }) => {
		const count = opts.classHistory?.[classKey(name)] ?? 0;
		return count >= CLASS_HINT_MIN_PRS ? [{ name, text: classHint(count) }] : [];
	});
	const reviewLimits = [
		...(opts.diffOnly ? [DIFF_ONLY_LIMIT] : []),
		...(opts.unverified ? [`${plural(opts.unverified, "finding")} not verified.`] : []),
		...(rejected.length > 0 ? [`${plural(rejected.length, "finding")} rejected on verification.`] : []),
	];
	const reconsider =
		decided.verdict === "request_changes" &&
		opts.round !== undefined &&
		opts.round > (opts.policy?.reconsiderAfter ?? DEFAULT_RECONSIDER_AFTER);
	return {
		...compiled,
		body: renderBody(compiled, { reconsider, reReview: opts.reReview, reviewLimits, cleared, hints, unposted, clearedThreads }),
	};
}

export function toPostReviewInput(review: CompiledReview): PostReviewInput {
	return {
		verdict: review.verdict,
		body: review.body,
		comments: review.comments.map(({ path, oldPath, newLine, oldLine, body }) => ({
			path,
			oldPath,
			newLine,
			oldLine,
			body,
		})),
	};
}

function previewLine(c: CompiledComment): string {
	if (isFileComment(c)) return "file";
	if (c.newLine !== undefined) return `${c.newLine} (new)`;
	return `${c.oldLine} (old)`;
}

export function renderPreview(review: CompiledReview, target: string): string {
	const folded = review.dropped.filter((d) => d.reason === "nit-ladder").length;
	const duplicates = review.dropped.filter((d) => d.reason === "duplicate").length;
	const belowMin = review.dropped.filter((d) => d.reason === "below-min-tier").length;
	const t = review.tally;
	const lines: string[] = [
		`Thrash preview · ${spiceLabel(review.spice)} (${review.spice}/${SPICE_MAX}) · ${target}`,
		`Verdict: ${verdictLabel(review.verdict).toUpperCase()} (${review.reason})`,
		[
			...TIERS.map((tier) => `${TIER_EMOJI[tier]} ${t[tier]}`),
			...(review.improvements === undefined ? [] : [`${IMPROVEMENT_EMOJI} ${review.improvements}`]),
		].join("  "),
		`Posting ${commentCounts(review.comments)}; ` +
			`${folded} folded, ${duplicates} duplicate, ${belowMin} below min tier, ` +
			`${review.unanchored.length} unanchored.`,
		"",
	];
	if (review.rejected?.length) {
		lines.push("Rejected on verification:");
		for (const r of review.rejected) lines.push(`  ${TIER_EMOJI[r.tier]} ${r.id} ${r.title}: ${r.reason}`);
		lines.push("");
	}
	for (const c of review.comments) {
		lines.push(`${c.path}:${previewLine(c)}`, `  ${c.body}`, "");
	}
	if (review.unanchored.length > 0) {
		lines.push("Unanchored:");
		for (const f of review.unanchored) lines.push(`  ${f.path || "(no path)"} ${renderComment(f)}`);
		lines.push("");
	}
	return lines.join("\n");
}

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

/** Matches the `YYYY-MM-DD-HHMMSS-NNN.md` glob that /address Phase 1c reads. */
export function addressFileName(now: Date, sequence: number): string {
	const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
	const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
	return `${date}-${time}-${String(sequence).padStart(3, "0")}.md`;
}

type StackLink = Pick<PullRequest, "number" | "headRefName" | "baseRefName"> & { state?: PullRequest["state"] };

/** Open PRs sort last so they own a reused branch name; older PRs sort before newer ones. */
function stackOrder(a: StackLink, b: StackLink): number {
	const openA = a.state === undefined || a.state === "OPEN" ? 1 : 0;
	const openB = b.state === undefined || b.state === "OPEN" ? 1 : 0;
	return openA - openB || a.number - b.number;
}

/**
 * Every PR joined to `number` through head and base branches, root first, each parent before its children.
 * Merged and closed PRs may appear; when a branch name was reused, the open PR, else the newest, owns it.
 */
export function stackFor<T extends StackLink>(prs: T[], number: number): T[] {
	const start = prs.find((pr) => pr.number === number);
	if (!start) throw new Error(`#${number} is not in the list of pull requests`);
	const byHead = new Map<string, T>();
	const childrenOf = new Map<string, T[]>();
	for (const pr of [...prs].sort(stackOrder)) {
		byHead.set(pr.headRefName, pr);
		const siblings = childrenOf.get(pr.baseRefName);
		if (siblings) siblings.push(pr);
		else childrenOf.set(pr.baseRefName, [pr]);
	}
	for (const children of childrenOf.values()) children.sort((a, b) => a.number - b.number);
	let root = start;
	const climbed = new Set<number>([root.number]);
	for (let parent = byHead.get(root.baseRefName); parent && !climbed.has(parent.number); ) {
		climbed.add(parent.number);
		root = parent;
		parent = byHead.get(root.baseRefName);
	}
	const ordered: T[] = [];
	const seen = new Set<number>();
	const pending: T[] = [root];
	while (pending.length > 0) {
		const pr = pending.pop() as T;
		if (seen.has(pr.number)) continue;
		seen.add(pr.number);
		ordered.push(pr);
		const children = childrenOf.get(pr.headRefName) ?? [];
		for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
	}
	return ordered;
}

export interface TallyRow {
	target: string;
	review: CompiledReview;
	posted?: PostedReview;
}

/** A stack member that thrash does not review: merged (context only) or closed without merging. */
export interface StackStatusRow {
	target: string;
	stackState: "merged" | "closed";
}

export const STACK_STATE_LABEL: Record<StackStatusRow["stackState"], string> = {
	merged: "merged (context only, not reviewed)",
	closed: "closed without merging (not reviewed)",
};

export function isStackStatusRow(row: TallyRow | StackStatusRow): row is StackStatusRow {
	return "stackState" in row;
}

function tallyPrCell(target: string): string {
	const match = /\/(?:pull|merge_requests)\/(\d+)/.exec(target);
	return match ? `#${match[1]}` : target;
}

function tallyVerdictCell(row: TallyRow): string {
	if (!row.posted) return `${verdictLabel(row.review.verdict)} (not posted)`;
	const label = verdictLabel(row.posted.verdict);
	return row.posted.degraded ? `${label} (${verdictLabel(row.review.verdict).toLowerCase()} refused)` : label;
}

/** Markdown summary of one or more reviews: PR, link, findings per tier, comment count, verdict. */
export function renderTallyTable(rows: Array<TallyRow | StackStatusRow>): string {
	const header = `| PR | Link | ${TIERS.map((t) => TIER_EMOJI[t]).join(" | ")} | Comments | Verdict |`;
	const lines = [header, `|${" --- |".repeat(TIERS.length + 4)}`];
	for (const row of rows) {
		if (isStackStatusRow(row)) {
			const blanks = TIERS.map(() => "-").join(" | ");
			lines.push(`| ${tallyPrCell(row.target)} | [PR](${row.target}) | ${blanks} | - | ${STACK_STATE_LABEL[row.stackState]} |`);
			continue;
		}
		const link = row.posted ? `[review](${row.posted.url})` : `[PR](${row.target})`;
		const counts = TIERS.map((t) => row.review.tally[t]).join(" | ");
		const inline = row.posted?.commentCount ?? row.review.comments.length;
		lines.push(`| ${tallyPrCell(row.target)} | ${link} | ${counts} | ${inline} | ${tallyVerdictCell(row)} |`);
	}
	return `${lines.join("\n")}\n`;
}

/** One `## path:line` or `## path (whole file)` section per posted comment, for /address to parse. */
export function renderAddressFile(review: CompiledReview): string {
	const sections = review.comments.filter((c) => c.kind !== "improvement").map((c) => {
		const where = isFileComment(c) ? `${c.path} (whole file)` : `${c.path}:${c.newLine ?? c.oldLine}`;
		return `## ${where}\n\nseverity: ${ADDRESS_SEVERITY[c.tier]}\n\n${c.body}\n`;
	});
	return sections.join("\n");
}
