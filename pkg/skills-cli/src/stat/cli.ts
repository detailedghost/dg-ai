import path from "node:path";
import type { Database } from "bun:sqlite";
import { oneOf, parseFlag, parseOptionalFlag, resolveSession, sanitizeSessionId, wholeNumber } from "@dg/common";
import { ForwardOnlyVersionError, projectRoot } from "@dg/common/node";
import type { Command } from "commander";
import { die, EXIT } from "../utils/legacy-command";
import { runSubtree } from "../utils/lazy-command";
import { listJobs } from "../bg/records";
import {
	addItem,
	answerAsk,
	type AskInput,
	listItems,
	markDone,
	markSeen,
	readSession,
	setAsk,
	setLegacyAsk,
	setPinned,
	setStatus,
	type WriteContext,
} from "./ledger";
import { openLedger } from "./ledger-db";
import { pruneLedger, pruneLine } from "./ledger-prune";
import { migrateChecklist } from "./migrate-checklist";
import {
	ETA_BUCKETS,
	type EtaBucket,
	type Item,
	ITEM_KINDS,
	ITEM_STATUSES,
	type ItemKind,
	type ItemStatus,
	emptyModel,
} from "./model";
import { emptyJson, projectJson, toLegacyModel } from "./project-json";
import { noChecklistLine, renderEmoji, renderLog } from "./render-emoji";
import { renderLong } from "./render-long";
import { renderPlain } from "./render-plain";
import { assembleView, readEvents } from "./view";

const NEWER_DB = "stat: stat.db was written by a newer dg; run dg upgrade";
const LEGACY_ASK = ["blocked-user", "needs-user"] as const;
const STATUS_NAMES = [...ITEM_STATUSES, ...LEGACY_ASK];

function minutes(value: string | undefined, name: string, fallback: number): number {
	return parseOptionalFlag(wholeNumber(0), value, name) ?? fallback;
}

function collectPid(value: string, previous: number[] = []): number[] {
	return [...previous, parseFlag(wholeNumber(2), value, "--pid")];
}

function collect(value: string, previous: string[] = []): string[] {
	return [...previous, value];
}

function parseEta(value: string): EtaBucket {
	return parseFlag(oneOf(ETA_BUCKETS), value, "--eta");
}

function parseStatusName(value: string): ItemStatus | (typeof LEGACY_ASK)[number] {
	return parseFlag(oneOf(STATUS_NAMES), value, "status");
}

function printJson(value: unknown): void {
	console.log(JSON.stringify(value));
}

function noSession(): void {
	printJson({ kind: "no-session" });
	process.stderr.write("stat: no session id; nothing was written\n");
}

function newerDb(): void {
	printJson({ kind: "stat-db-newer" });
	process.stderr.write(`${NEWER_DB}\n`);
}

function sessionArg(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	if (value === "") die("--session requires a session id", EXIT.USAGE);
	return sanitizeSessionId(value);
}

function writeContext(sessionId: string): WriteContext {
	const cwd = process.cwd();
	return { sessionId, now: Date.now(), repo: () => projectRoot(cwd) };
}

function runWrite(
	explicitSession: string | undefined,
	write: (db: Database, ctx: WriteContext) => void,
): void {
	const sessionId = explicitSession ?? resolveSession(process.env)?.id;
	if (!sessionId) return noSession();
	let db: Database;
	try {
		db = openLedger("write");
	} catch (err) {
		if (err instanceof ForwardOnlyVersionError) return newerDb();
		throw err;
	}
	try {
		const ctx = writeContext(sessionId);
		migrateChecklist(ctx.now);
		write(db, ctx);
	} finally {
		db.close();
	}
}

function itemLine(kind: string, item: Item, extra: Record<string, unknown> = {}): void {
	printJson({ kind, ...extra, id: item.seq });
}

function askInput(options: { ask?: string; reply?: string; blocking?: boolean }): AskInput | undefined {
	if (options.ask !== undefined && options.reply === undefined) die("--ask requires --reply", EXIT.USAGE);
	if (options.reply !== undefined && options.ask === undefined) die("--reply requires --ask", EXIT.USAGE);
	if (options.blocking && options.ask === undefined) die("--blocking requires --ask", EXIT.USAGE);
	if (options.ask === undefined || options.reply === undefined) return undefined;
	return { action: options.ask, reply: options.reply, blocking: !!options.blocking };
}

type Opened =
	| { kind: "no-session" }
	| { kind: "newer" }
	| { kind: "ok"; sessionId: string; db: Database | null };

function openForRead(explicit: string | undefined): Opened {
	const sessionId = explicit ?? resolveSession(process.env)?.id;
	if (!sessionId) return { kind: "no-session" };
	try {
		return { kind: "ok", sessionId, db: openLedger("read") };
	} catch (err) {
		if (err instanceof ForwardOnlyVersionError) return { kind: "newer" };
		throw err;
	}
}

/** Registers the per-session ledger that /dg:stat renders by default, plus --long, --plain and --json views. */
export function registerStat(program: Command): void {
	const stat = program
		.command("stat")
		.description(
			"Track this session's ledger of agent and user work, for /dg:stat",
		);

	stat
		.command("checklist")
		.description(
			"Print this session's ledger as board F, --plain for ASCII, --long for a POSIX table, --json for data",
		)
		.option("-l, --long", "print a POSIX tab-separated table instead")
		.option("-p, --plain", "print the board in ASCII instead")
		.option("--json", "print the ledger as JSON instead")
		.option("--session <id>", "show this session instead of the current one")
		.action((options: { long?: boolean; plain?: boolean; json?: boolean; session?: string }) => {
			const picked = [options.long, options.plain, options.json].filter(Boolean).length;
			if (picked > 1) throw new Error("checklist: pass only one of --long, --plain, --json");
			const explicit = sessionArg(options.session);
			const opened = openForRead(explicit);
			if (opened.kind === "no-session") {
				process.stderr.write("stat: no session id; nothing to show\n");
				if (options.json) printJson(emptyJson({ kind: "no-session" }));
				else if (options.long) process.stdout.write(`${renderLong(emptyModel()).split("\n")[0]}\n# stat: no session id; nothing to show\n`);
				return;
			}
			if (opened.kind === "newer") {
				process.stderr.write(`${NEWER_DB}\n`);
				if (options.json) printJson(emptyJson({ kind: "stat-db-newer" }));
				return;
			}
			const { sessionId, db } = opened;
			try {
				const session = db ? readSession(db, sessionId) : null;
				if (explicit !== undefined && !session) throw new Error(`checklist: no session "${sessionId}" in the ledger`);
				const items = db && session ? listItems(db, sessionId) : [];
				if (options.json) {
					printJson(session ? projectJson(session, items) : emptyJson({ sessionId }));
					return;
				}
				if (options.long) {
					process.stdout.write(renderLong(session ? toLegacyModel(items) : emptyModel()));
					return;
				}
				const now = Date.now();
				const cwd = process.cwd();
				const view = db
					? assembleView(db, sessionId, now, listJobs({ session: sessionId }), () => projectRoot(cwd))
					: null;
				const board = { session: explicit };
				const text = view
					? options.plain
						? renderPlain(view, now, board)
						: renderEmoji(view, now, board)
					: `${noChecklistLine()}\n`;
				process.stdout.write(text);
				if (db && session) markSeen(db, sessionId, now);
			} finally {
				db?.close();
			}
		});

	stat
		.command("log")
		.description("Print every event of this session's ledger, oldest first; read-only")
		.option("--session <id>", "show this session instead of the current one")
		.action((options: { session?: string }) => {
			const explicit = sessionArg(options.session);
			const opened = openForRead(explicit);
			if (opened.kind === "no-session") {
				process.stderr.write("stat: no session id; nothing to show\n");
				return;
			}
			if (opened.kind === "newer") {
				process.stderr.write(`${NEWER_DB}\n`);
				return;
			}
			const { sessionId, db } = opened;
			try {
				const session = db ? readSession(db, sessionId) : null;
				if (explicit !== undefined && !session) throw new Error(`log: no session "${sessionId}" in the ledger`);
				const events = db && session ? readEvents(db, sessionId, null) : [];
				process.stdout.write(renderLog(events, Date.now()));
			} finally {
				db?.close();
			}
		});

	stat
		.command("add")
		.description("Add a new item to this session's ledger")
		.argument("<text>", "item text")
		.option("--kind <kind>", `one of ${ITEM_KINDS.join(", ")} (default task)`)
		.option("--ref <id>", "external id of the agent, workflow or job this item tracks")
		.option("--after <ref>", "an item this one waits on (id or text); repeat for more", collect)
		.option("--ask <action>", "what the user must or can do; needs --reply")
		.option("--reply <word>", "the reply word that answers the ask")
		.option("--blocking", "the ask blocks work (YOU MUST); without it the ask is optional (YOU CAN)")
		.option("--eta <bucket>", `one of ${ETA_BUCKETS.join(", ")}`)
		.option("--status <name>", `one of ${STATUS_NAMES.filter((s) => s !== "done").join(", ")} (default queued)`)
		.option("--at <n>", "ignored; kept for one release")
		.option("--under <nOrMatch>", "ignored; kept for one release")
		.action(
			(
				text: string,
				options: {
					kind?: string;
					ref?: string;
					after?: string[];
					ask?: string;
					reply?: string;
					blocking?: boolean;
					eta?: string;
					status?: string;
					at?: string;
					under?: string;
				},
			) => {
				if (options.status === "done") {
					throw new Error('add: use "stat done <ref>" to mark an item done, not --status done');
				}
				const legacy = options.status === "blocked-user" || options.status === "needs-user";
				if (legacy && options.ask !== undefined) {
					die("add: pass only one of --ask or --status blocked-user|needs-user", EXIT.USAGE);
				}
				const ask = askInput(options);
				const kind = options.kind ? (parseFlag(oneOf(ITEM_KINDS), options.kind, "--kind") as ItemKind) : undefined;
				const parsed = options.status ? parseStatusName(options.status) : undefined;
				const eta = options.eta ? parseEta(options.eta) : undefined;
				if (options.at !== undefined) process.stderr.write("stat add: --at is ignored; items keep the order of their ids\n");
				if (options.under !== undefined) process.stderr.write("stat add: --under is ignored; sub-items are gone and this is a plain item\n");
				runWrite(undefined, (db, ctx) => {
					const item = addItem(db, ctx, {
						text,
						kind,
						ref: options.ref,
						eta,
						status: legacy || parsed === undefined ? undefined : (parsed as ItemStatus),
						ask: legacy ? { action: text, reply: null, blocking: options.status === "blocked-user" } : ask,
						after: options.after,
					});
					printJson({ kind: "checklist-item-added", order: String(item.seq), id: item.seq, text: item.text });
				});
			},
		);

	stat
		.command("done")
		.description("Mark one item done")
		.argument("<ref>", "item id (7 or #7) or a case-insensitive substring of its text")
		.option("--session <id>", "act on this session instead of the current one")
		.action((ref: string, options: { session?: string }) => {
			const explicit = sessionArg(options.session);
			runWrite(explicit, (db, ctx) => {
				const item = markDone(db, ctx, ref, { requireSession: explicit !== undefined });
				printJson({ kind: "checklist-item-done", order: String(item.seq), id: item.seq });
			});
		});

	stat
		.command("status")
		.description("Change an item's status (and optionally its ETA); a status other than done reopens a done item")
		.argument("<ref>", "item id (7 or #7) or a case-insensitive substring of its text")
		.argument("<name>", `one of ${STATUS_NAMES.join(", ")}`)
		.option("--eta <bucket>", `one of ${ETA_BUCKETS.join(", ")}`)
		.action((ref: string, name: string, options: { eta?: string }) => {
			const status = parseStatusName(name);
			const eta = options.eta ? parseEta(options.eta) : undefined;
			runWrite(undefined, (db, ctx) => {
				const item =
					status === "blocked-user" || status === "needs-user"
						? setLegacyAsk(db, ctx, ref, status === "blocked-user")
						: setStatus(db, ctx, ref, status, eta);
				printJson({ kind: "checklist-item-status", order: String(item.seq), id: item.seq, status });
			});
		});

	stat
		.command("ask")
		.description("Put an ask to the user on an item: --blocking for YOU MUST, else YOU CAN")
		.argument("<ref>", "item id (7 or #7) or a case-insensitive substring of its text")
		.option("--ask <action>", "what the user must or can do")
		.option("--reply <word>", "the reply word that answers the ask")
		.option("--blocking", "the ask blocks work")
		.action((ref: string, options: { ask?: string; reply?: string; blocking?: boolean }) => {
			if (options.ask === undefined) die("ask: --ask <action> is required", EXIT.USAGE);
			const ask = askInput(options) as AskInput;
			runWrite(undefined, (db, ctx) => {
				const item = setAsk(db, ctx, ref, ask);
				itemLine("checklist-item-asked", item, { blocking: ask.blocking });
			});
		});

	stat
		.command("answer")
		.description("Clear the open ask of an item once the user has acted")
		.argument("<ref>", "item id (7 or #7) or a case-insensitive substring of its text")
		.option("--session <id>", "act on this session instead of the current one")
		.action((ref: string, options: { session?: string }) => {
			const explicit = sessionArg(options.session);
			runWrite(explicit, (db, ctx) => {
				itemLine("checklist-item-answered", answerAsk(db, ctx, ref, { requireSession: explicit !== undefined }));
			});
		});

	for (const [verb, pinned] of [["pin", true], ["unpin", false]] as const) {
		stat
			.command(verb)
			.description(pinned ? "Star an item (only on the user's word)" : "Remove the star from an item")
			.argument("<ref>", "item id (7 or #7) or a case-insensitive substring of its text")
			.action((ref: string) => {
				runWrite(undefined, (db, ctx) => {
					itemLine(`checklist-item-${verb}ned`, setPinned(db, ctx, ref, pinned));
				});
			});
	}

	stat
		.command("prune")
		.description("Delete ledger data older than 30 days: idle sessions whole, old done items and events")
		.option("--dry-run", "report what would be removed and remove nothing")
		.option("--json", "print the report as JSON")
		.action((options: { dryRun?: boolean; json?: boolean }) => {
			const dryRun = !!options.dryRun;
			let db: Database | null;
			try {
				db = openLedger("read");
			} catch (err) {
				if (!(err instanceof ForwardOnlyVersionError)) throw err;
				process.stderr.write(`${NEWER_DB}\n`);
				if (options.json) printJson({ kind: "stat-db-newer" });
				else console.log("stat prune: skipped; stat.db was written by a newer dg");
				return;
			}
			const counts = db
				? (() => {
						try {
							return pruneLedger(db, Date.now(), dryRun);
						} finally {
							db.close();
						}
					})()
				: { sessions: 0, events: 0, items: 0 };
			if (options.json) printJson({ kind: "stat-prune", dryRun, ...counts });
			else console.log(pruneLine(counts, dryRun));
		});

	stat
		.command("archive")
		.description("Does nothing; kept for one release")
		.option("--dry-run", "ignored")
		.option("--json", "print the report as JSON")
		.action((options: { json?: boolean }) => {
			process.stderr.write("stat archive: nothing to do; the ledger drops old rows after 30 days\n");
			if (options.json) printJson({ kind: "checklist-archive", moved: 0, openChildren: 0, archive: null });
		});

	registerReap(stat);
	registerLoops(stat);
}

function registerReap(stat: Command): void {
	stat
		.command("reap")
		.description(
			"Stop leftover agent processes: orphaned watchers and test runs of this repo, and stuck pgrep wait loops of this session",
		)
		.option("--dry-run", "print what would be stopped and stop nothing")
		.option("--json", "print the report as JSON")
		.option("--cwd <dir>", "repo whose worktrees scope the orphan check (default: the current directory)")
		.option("--min-age <minutes>", "skip orphans younger than this (default 10)")
		.option("--loop-min-age <minutes>", "skip wait loops younger than this (default 60)")
		.option("--session-pid <pid>", "PID of this agent session (default: the nearest claude or codex ancestor)")
		.option("--other-sessions", "also stop stuck wait loops of other live sessions")
		.option("--pid <pid>", "stop only this process if it still qualifies, with its loop members when it is a stuck loop; also stops a dev daemon from a live worktree; repeat for more", collectPid)
		.action(
			async (options: {
				dryRun?: boolean;
				json?: boolean;
				cwd?: string;
				minAge?: string;
				loopMinAge?: string;
				sessionPid?: string;
				otherSessions?: boolean;
				pid?: number[];
			}) => {
				if (process.platform === "win32") {
					console.log(options.json ? JSON.stringify({ supported: false }) : "stat reap: not supported on Windows");
					return;
				}
				const { renderReap, runReap } = await import("./reap-run");
				const report = await runReap({
					cwd: options.cwd ?? process.cwd(),
					dryRun: !!options.dryRun,
					minAgeMinutes: minutes(options.minAge, "--min-age", 10),
					loopMinAgeMinutes: minutes(options.loopMinAge, "--loop-min-age", 60),
					sessionPid: parseOptionalFlag(wholeNumber(2), options.sessionPid, "--session-pid"),
					otherSessions: !!options.otherSessions,
					pids: options.pid ?? [],
				});
				if (options.json) console.log(JSON.stringify(report));
				else process.stdout.write(renderReap(report));
				if (report.failed.length > 0) process.exitCode = 1;
			},
		);
}

function registerLoops(stat: Command): void {
	stat
		.command("loops")
		.description("List running dg bg jobs whose log stopped growing or that ran too long")
		.option("--json", "print the stalled jobs as JSON")
		.option("--cwd <dir>", "only jobs started in this directory or below (default: the current directory)")
		.option("--stall <minutes>", "flag a job whose log has not grown for this long (default 20)")
		.option("--max-age <minutes>", "flag a job running longer than this (default 180)")
		.action(async (options: { json?: boolean; cwd?: string; stall?: string; maxAge?: string }) => {
			const [{ listJobs }, { fileMtime, findStalled, lastLogLine }] = await Promise.all([import("../bg/jobs"), import("./loops")]);
			const stalled = findStalled(listJobs(), {
				cwd: path.resolve(options.cwd ?? process.cwd()),
				now: Date.now(),
				stallMinutes: minutes(options.stall, "--stall", 20),
				maxAgeMinutes: minutes(options.maxAge, "--max-age", 180),
				logMtime: fileMtime,
				lastLine: lastLogLine,
			});
			if (options.json) {
				console.log(JSON.stringify({ stalled }));
				return;
			}
			if (stalled.length === 0) {
				console.log("No stalled bg jobs.");
				return;
			}
			for (const job of stalled)
				console.log(
					`stalled ${job.id} (${job.reason}, idle ${job.idleMinutes}m, age ${job.ageMinutes}m) log ${job.logFile}\n  last: ${job.lastLine}`,
				);
		});
}

export function main(argv: string[]): Promise<void> {
	return runSubtree("stat", registerStat, argv);
}
