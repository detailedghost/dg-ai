import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { validateVerdict } from "@dg/common";
import { resolveSkillAsset } from "../utils/skill-assets";
import { protoScratchPath } from "../utils/proto-paths";
import { assertSavedState, type Flags, parseFlags } from "./args";
import { acceptanceHook, acceptedSummary, refingerprint } from "./accepted";
import {
	assertNotSelftestName,
	protoDir,
	type SentinelPaths,
	sentinelPaths,
} from "./paths";
import {
	awaitDecision,
	confirm,
	type DecisionSnapshot,
	formatDecision,
	liveWaiter,
	printWait,
	readDecision,
	readSource,
	wait,
	waitCommand,
	waitExitCode,
} from "./sentinels";
import { runServe } from "./serve";
import { rememberAccess } from "./signin";
import {
	loadLastSentinelDir,
	loadState,
	openInBrowser,
	runUi,
	stopChain,
	waitSession,
} from "./ui";

/**
 * Non-destructive fallback for `status <name>` when no local sentinel is
 * pending: a `--ext` slug records its verdict in agent scratch, not a
 * sentinel file, so a bare local "pending" can still be hiding an unclaimed
 * `--ext` pick. Never consumes anything — `proto --ext plant` remains the
 * only way to claim and export an `--ext` verdict. A verdict file older than
 * `reloadPath` predates the current local session (`ui` bumps `.reload` on
 * every start and reuse) and is ignored, so a slug reused by a brand-new
 * local prototype can't surface a stale decision from an unrelated earlier
 * run; with no `.reload` yet, there is no session to compare against, so the
 * verdict is trusted as before.
 */
export function extStatus(name: string, reloadPath: string): string | undefined {
	const reloadMs = (() => {
		try {
			return statSync(reloadPath).mtimeMs;
		} catch {
			return undefined;
		}
	})();
	try {
		const path = protoScratchPath(name, "verdict.json");
		if (!existsSync(path)) return undefined;
		if (reloadMs !== undefined && statSync(path).mtimeMs < reloadMs)
			return undefined;
		const verdict = validateVerdict(JSON.parse(readFileSync(path, "utf8")));
		if (verdict.slug !== name) return undefined;
		return verdict.action === "reject"
			? "rejected"
			: `${verdict.action}:${verdict.selectedKey}`;
	} catch {
		return undefined;
	}
}

/**
 * Write a status result, recording who made it when known, and refuse with a
 * non-zero exit when `--require-pending` asked for "pending" and got
 * something else — the hand-over check that catches a stale or self-test
 * pick before the page is reported live, or before anything waits on it.
 */
function reportStatus(
	paths: SentinelPaths,
	resolved: DecisionSnapshot,
	flags: Flags,
	name: string,
	recordDir = paths.dir,
): number {
	if (flags.requirePending && resolved.status !== "pending") {
		process.stderr.write(
			`prototype: status for "${name}" is "${resolved.status}", not "pending" — refusing to report the page as newly live\n`,
		);
		return 1;
	}
	const waiter = liveWaiter(paths);
	if (waiter === undefined)
		process.stderr.write(`waiter: none; run: ${waitCommand(name, flags.light)}\n`);
	if (flags.requireWaiter && waiter === undefined) return 1;
	if (flags.json) {
		const accepted = acceptedSummary(recordDir);
		write(
			`${JSON.stringify({ status: resolved.status, source: readSource(paths) ?? null, decision: resolved.decision, waiter: waiter === undefined ? null : { pid: waiter }, ...(resolved.claimed ? { claimed: resolved.claimed } : {}), ...(accepted ? { accepted } : {}) })}\n`,
		);
	} else {
		write(`${resolved.status}\n`);
	}
	return 0;
}

export function extSnapshot(resolved: string): DecisionSnapshot {
	const action = resolved.split(":")[0];
	return {
		status: resolved,
		decision:
			action === "rejected"
				? "rejected"
				: action === "tweak"
					? "tweak"
					: "approved",
	};
}

export const USAGE = `Usage: prototype <command> [options]

  ui <manifest|plan.json|-> [--chain=NAME] [--series] [--light] [--port=N] [--timeout=SEC] [--no-open]
                    [--sign-in=LOOPBACK_URL] [--state=NAME]
                                                 Render, serve, open, and block for one decision
  serve <html-file> <name> [--light] [--port=PORT] [--idle=SEC] [--dir=PATH]
                                                 Serve a self-contained prototype page
  wait <name> [--timeout=SEC] [--light] [--json] [--sign-in=LOOPBACK_URL] [--state=NAME]
                                                 Block until a variant is selected, rejected, or more versions are asked for.
                                                 --sign-in opens that page first, in the same browser, before the layout read.
                                                 --state loads a saved pw login state. Exit 124 on timeout, 75 when the pick is
                                                 recorded but the layout fingerprint was skipped.
  confirm <name> <variant> [--light] [--notes=TEXT] [--selftest] [--source=TEXT]
                                                 Write the selection sentinel (and optional notes).
                                                 --selftest writes to <name>-selftest instead.
                                                 --source names who decided (default "cli").
  status <name> [--light] [--json] [--require-pending] [--require-waiter]
                                                 Print the selection, "rejected", "more", or "pending".
                                                 Stderr says "waiter: none" with the wait command when no wait
                                                 process is alive; --require-waiter then exits 1.
  sign-in <name> [--sign-in=LOOPBACK_URL] [--state=NAME] [--light]
                                                 Store the sign-in page or saved state in the sandbox's .signin (mode 0600)
                                                 so every later claim and fingerprint reads the layout signed in.
                                                 wait, fingerprint, and ui store their own --sign-in and --state the same way.
  fingerprint <name> --url=LOOPBACK_URL [--light] [--sign-in=LOOPBACK_URL] [--state=NAME]
                                                 Read the accepted layout again from a running page
  stop <name>                                    Stop a ui session's server and drop its state
  path <name> [--light]                          Print the selection sentinel path
  await-decision <name> [--timeout=SEC] [--light] [--json]
                                                 Block until a plan decision is written
  decision-path <name> [--light]                 Print the decision file path
  reload-path <name> [--light]                   Print the reload token file path
  changes-path <name> [--light]                  Print the "what changed" manifest path
  components                                     Print the installed switcher templates directory
  webmcp                                         Print the WebMCP tool definitions as JSON
  open <url|file>                                Open a prototype URL or file in the browser
`;

const NAME_COMMANDS: Record<string, readonly string[]> = {
	wait: ["--timeout", "--light", "--json", "--sign-in", "--state"],
	"sign-in": ["--light", "--sign-in", "--state"],
	confirm: ["--light", "--notes", "--selftest", "--source"],
	status: ["--light", "--json", "--require-pending", "--require-waiter"],
	fingerprint: ["--light", "--url", "--sign-in", "--state"],
	path: ["--light"],
	"await-decision": ["--timeout", "--light", "--json"],
	"decision-path": ["--light"],
	"reload-path": ["--light"],
	"changes-path": ["--light"],
};

const SESSION_COMMANDS = new Set([
	"wait",
	"status",
	"sign-in",
	"path",
	"decision-path",
	"reload-path",
	"changes-path",
	"confirm",
]);

function remember(dir: string, flags: Flags): void {
	rememberAccess(dir, { signIn: flags.signIn, stateName: flags.stateName });
}

function locate(name: string, flags: Flags): SentinelPaths {
	return sentinelPaths(
		protoDir(name, { cwd: process.cwd(), light: flags.light }),
	);
}

function write(text: string): void {
	process.stdout.write(text);
}

async function runNamed(command: string, argv: string[]): Promise<number> {
	const flags = parseFlags(argv, NAME_COMMANDS[command] ?? []);
	assertSavedState(flags);
	const [name, variant] = flags.rest;
	if (!name || (command === "confirm" && !variant)) {
		process.stderr.write(USAGE);
		return 1;
	}
	const session = SESSION_COMMANDS.has(command) ? loadState(name) : undefined;
	if (command === "sign-in") {
		if (!flags.signIn && !flags.stateName) {
			process.stderr.write(USAGE);
			return 1;
		}
		const dir =
			session?.recordDir ??
			protoDir(name, { cwd: process.cwd(), light: flags.light });
		remember(dir, flags);
		write(`recorded ${join(dir, ".signin")}\n`);
		return 0;
	}
	if (command === "wait" && session?.recordDir) remember(session.recordDir, flags);
	if (command === "wait" && session)
		return waitSession(
			{
				...session,
				...(flags.signIn ? { signIn: flags.signIn } : {}),
				...(flags.stateName ? { stateName: flags.stateName } : {}),
			},
			flags.timeoutSec,
		);
	if (command === "status" && session) {
		return reportStatus(
			sentinelPaths(session.sentinelDir),
			readDecision(sentinelPaths(session.sentinelDir)),
			flags,
			name,
			session.recordDir,
		);
	}
	if (command === "fingerprint") {
		const dir = protoDir(name, { cwd: process.cwd(), light: flags.light });
		if (!flags.url) throw new Error("fingerprint requires --url=<loopback-url>");
		const record = await refingerprint(dir, name, flags.url, {}, {
			...(flags.signIn ? { signIn: flags.signIn } : {}),
			...(flags.stateName ? { stateName: flags.stateName } : {}),
		});
		remember(dir, flags);
		write(
			`recorded ${join(dir, "accepted.json")} (${record.fingerprint ? `${record.fingerprint.readings.length} readings` : `skipped: ${record.skipped}`})\n`,
		);
		return record.fingerprint ? 0 : 1;
	}
	if (command === "confirm" && !flags.selftest) assertNotSelftestName(name);
	const targetName = flags.selftest ? `${name}-selftest` : name;
	const stoppedDir =
		command === "status" && !session && !flags.selftest
			? loadLastSentinelDir(name)
			: undefined;
	const paths =
		session && !flags.selftest
			? sentinelPaths(session.sentinelDir)
			: stoppedDir
				? sentinelPaths(stoppedDir)
				: locate(targetName, flags);
	switch (command) {
		case "wait": {
			remember(paths.dir, flags);
			const result = await wait(
				paths,
				flags.timeoutSec,
				acceptanceHook({
					dir: paths.dir,
					name: targetName,
					chain: targetName,
					...(flags.signIn ? { signIn: flags.signIn } : {}),
					...(flags.stateName ? { stateName: flags.stateName } : {}),
				}),
				(claimed) => printWait(claimed, flags.json),
			);
			return waitExitCode(result);
		}
		case "await-decision": {
			const result = await awaitDecision(paths, flags.timeoutSec);
			write(formatDecision(result, flags.json));
			return waitExitCode(result);
		}
		case "confirm":
			confirm(paths, variant as string, flags.notes, flags.source);
			return 0;
		case "status": {
			const local = readDecision(paths);
			const fromExt =
				local.status === "pending" ? extStatus(name, paths.reload) : undefined;
			return reportStatus(
				paths,
				fromExt === undefined ? local : extSnapshot(fromExt),
				flags,
				name,
			);
		}
		case "path":
			write(`${paths.selection}\n`);
			return 0;
		case "decision-path":
			write(`${paths.decision}\n`);
			return 0;
		case "reload-path":
			write(`${paths.reload}\n`);
			return 0;
		default:
			write(`${paths.changes}\n`);
			return 0;
	}
}

/** Entry point for the local prototype commands; resolves to an exit status, and stays pending while a server runs. */
export async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (!command) {
		process.stderr.write(USAGE);
		return 1;
	}
	if (command === "--help" || command === "-h") {
		write(USAGE);
		return 0;
	}
	try {
		if (command === "ui") return await runUi(rest);
		if (command === "serve") return await runServe(rest);
		if (command === "stop" && rest[0]) {
			write(stopChain(rest[0]));
			return 0;
		}
		if (command === "components") {
			write(`${resolveSkillAsset("proto", "assets")}\n`);
			return 0;
		}
		if (command === "webmcp") {
			write(
				readFileSync(
					resolveSkillAsset("proto", join("assets", "webmcp-tools.json")),
					"utf8",
				),
			);
			return 0;
		}
		if (command === "open" && rest[0]) {
			if (await openInBrowser(rest[0])) return 0;
			process.stderr.write(
				`prototype: no browser opener found; visit: ${rest[0]}\n`,
			);
			return 1;
		}
		if (command in NAME_COMMANDS) return await runNamed(command, rest);
		process.stderr.write(USAGE);
		return 1;
	} catch (error) {
		process.stderr.write(
			`prototype: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		return 1;
	}
}
