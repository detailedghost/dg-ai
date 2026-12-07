import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { exitAfterDrain } from "@dg/common/async";
import type { SentinelPaths } from "./paths";

export const EXIT_PROTOTYPE_TIMEOUT = 124;
export const EXIT_FINGERPRINT_SKIPPED = 75;
export const EXIT_SUPERSEDED = 125;

export type WaitResult =
	| { status: "ok"; variant: string; notes: string; fingerprintSkipped?: string }
	| { status: "rejected"; notes: string }
	| { status: "more"; notes: string }
	| { status: "timeout" }
	| { status: "superseded" };

export type DecisionResult =
	| { status: "ok"; contents: string; decision: string }
	| { status: "timeout" };

export interface ApprovedClaim {
	variant: string;
	notes: string;
	source: string;
	url?: string;
}

/** Resolves to the reason the layout fingerprint was skipped, or undefined when it was recorded. */
export type ApproveHook = (claim: ApprovedClaim) => Promise<string | undefined>;

interface Claimed {
	result: WaitResult;
	approved?: ApprovedClaim;
}

const POLL_MS = 200;

function readTrimmed(path: string): string {
	return readFileSync(path, "utf8").replace(/\n+$/, "");
}

export function writeSentinel(path: string, contents: string): void {
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, contents);
	renameSync(temp, path);
}

function readOptional(path: string): string | undefined {
	try {
		const value = readTrimmed(path);
		return value.length > 0 ? value : undefined;
	} catch {
		return undefined;
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Remove consumed sentinel files; a failed removal warns on stderr instead of failing the claim. */
export function removeSentinels(...paths: string[]): void {
	let failed = false;
	for (const path of paths) {
		if (!existsSync(path)) continue;
		try {
			rmSync(path, { force: true });
		} catch {
			failed = true;
		}
	}
	if (failed)
		process.stderr.write(
			"prototype: warning: could not remove consumed sentinel file(s); rerun with sufficient permissions to clear stale state\n",
		);
}

function claim(paths: SentinelPaths): Claimed | undefined {
	try {
		return claimExisting(paths);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

function claimExisting(paths: SentinelPaths): Claimed | undefined {
	if (existsSync(paths.selection)) {
		const variant = (
			readFileSync(paths.selection, "utf8").split("\n")[0] ?? ""
		).replace(/[\r\s]/g, "");
		const notes = existsSync(paths.notes) ? readTrimmed(paths.notes) : "";
		const source = readSource(paths) ?? "cli";
		const url = readOptional(paths.url);
		removeSentinels(paths.selection, paths.notes, paths.source, paths.url);
		return {
			result: { status: "ok", variant, notes },
			approved: { variant, notes, source, ...(url ? { url } : {}) },
		};
	}
	if (existsSync(paths.reject)) {
		const notes = readTrimmed(paths.reject);
		removeSentinels(paths.reject, paths.notes, paths.source, paths.url);
		return { result: { status: "rejected", notes } };
	}
	if (existsSync(paths.more)) {
		const notes = readTrimmed(paths.more);
		removeSentinels(paths.more, paths.notes, paths.source, paths.url);
		return { result: { status: "more", notes } };
	}
	return undefined;
}

/**
 * Who recorded the pending decision: `browser` from a real page click, `cli`
 * from a direct `prototype confirm`, or whatever `--source=` named.
 */
export function readSource(paths: SentinelPaths): string | undefined {
	return readOptional(paths.source);
}

async function poll<T>(
	timeoutSec: number,
	attempt: () => T | undefined,
): Promise<T | undefined> {
	const deadline = Date.now() + timeoutSec * 1000;
	while (true) {
		const found = attempt();
		if (found !== undefined) return found;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return undefined;
		await sleep(Math.min(POLL_MS, remaining));
	}
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** The pid of the process blocked on this sandbox's decision, or undefined when none is alive. */
export function liveWaiter(paths: SentinelPaths): number | undefined {
	const raw = readOptional(paths.waiter);
	if (!raw || !/^\d+$/.test(raw)) return undefined;
	const pid = Number(raw);
	return pid > 0 && pidAlive(pid) ? pid : undefined;
}

/** The command that arms a waiter for a prototype name or chain key. */
export function waitCommand(name: string, light = false): string {
	return `dg prototype wait ${name}${light ? " --light" : ""} --json`;
}

async function asWaiter<T>(paths: SentinelPaths, block: () => Promise<T>): Promise<T> {
	const own = String(process.pid);
	const outer = liveWaiter(paths);
	try {
		mkdirSync(paths.dir, { recursive: true });
		writeSentinel(paths.waiter, `${own}\n`);
	} catch {
		process.stderr.write(
			`prototype: warning: could not write ${paths.waiter}; status will report no waiter\n`,
		);
		return block();
	}
	const release = () => {
		try {
			if (readOptional(paths.waiter) !== own) return;
			const stillOuter = outer !== undefined && outer !== process.pid && pidAlive(outer);
			if (stillOuter) writeSentinel(paths.waiter, `${outer}\n`);
			else rmSync(paths.waiter, { force: true });
		} catch {
			return;
		}
	};
	const onSignal = (signal: NodeJS.Signals) => {
		release();
		void exitAfterDrain(signal === "SIGINT" ? 130 : 143);
	};
	process.on("exit", release);
	process.once("SIGINT", onSignal);
	process.once("SIGTERM", onSignal);
	try {
		return await block();
	} finally {
		process.off("exit", release);
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		release();
	}
}

/** Record a variant selection, with optional notes, exactly as the served page would. */
export function confirm(
	paths: SentinelPaths,
	variant: string,
	notes = "",
	source = "cli",
): void {
	mkdirSync(paths.dir, { recursive: true });
	if (notes) writeSentinel(paths.notes, notes);
	writeSentinel(paths.source, `${source}\n`);
	writeSentinel(paths.selection, `${variant}\n`);
}

/** Report the selected variant, "rejected", "more", or "pending" without consuming anything. */
export function status(paths: SentinelPaths): string {
	return readDecision(paths).status;
}

export type DecisionKind =
	| "approved"
	| "rejected"
	| "more"
	| "tweak"
	| "pending";

export interface ClaimedDecision {
	status: string;
	variant?: string;
	notes: string;
	round: number;
	claimedAt: string;
}

export interface DecisionSnapshot {
	status: string;
	decision: DecisionKind;
	claimed?: ClaimedDecision;
}

export interface WaitOwnership {
	superseded?: () => boolean;
	round?: number;
}

/** Read the stored decision once, so its status text and kind always agree. */
export function readDecision(paths: SentinelPaths): DecisionSnapshot {
	if (existsSync(paths.selection))
		return {
			status: readFileSync(paths.selection, "utf8").replace(/[\r\n\s]/g, ""),
			decision: "approved",
		};
	if (existsSync(paths.reject)) return { status: "rejected", decision: "rejected" };
	if (existsSync(paths.more)) return { status: "more", decision: "more" };
	const claimed = readClaimed(paths);
	if (claimed)
		return {
			status: claimed.status === "ok" ? (claimed.variant ?? "") : claimed.status,
			decision:
				claimed.status === "ok"
					? "approved"
					: claimed.status === "rejected"
						? "rejected"
						: "more",
			claimed,
		};
	return { status: "pending", decision: "pending" };
}

function readClaimed(paths: SentinelPaths): ClaimedDecision | undefined {
	try {
		const parsed = JSON.parse(readFileSync(paths.claimed, "utf8")) as ClaimedDecision;
		return typeof parsed.status === "string" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function recordClaim(paths: SentinelPaths, result: WaitResult, round: number): void {
	if (result.status !== "ok" && result.status !== "rejected" && result.status !== "more") return;
	const claimed: ClaimedDecision = {
		status: result.status,
		...(result.status === "ok" ? { variant: result.variant } : {}),
		notes: result.notes,
		round,
		claimedAt: new Date().toISOString(),
	};
	try {
		writeSentinel(paths.claimed, `${JSON.stringify(claimed)}\n`);
	} catch {
		process.stderr.write(`prototype: warning: could not write ${paths.claimed}\n`);
	}
}

/** Block until a selection or rejection exists, consume it, and report it; `announce` gets the outcome before the approve hook runs, and `superseded` ends the wait without claiming once a newer round owns the chain. */
export async function wait(
	paths: SentinelPaths,
	timeoutSec: number,
	onApprove?: ApproveHook,
	announce?: (result: WaitResult) => void,
	{ superseded, round }: WaitOwnership = {},
): Promise<WaitResult> {
	let handedOver = false;
	const claimed = await asWaiter(paths, () =>
		poll(timeoutSec, () => {
			if (superseded?.()) {
				handedOver = true;
				return { result: { status: "superseded" } satisfies WaitResult };
			}
			return claim(paths);
		}),
	);
	if (!claimed) {
		announce?.({ status: "timeout" });
		return { status: "timeout" };
	}
	if (handedOver) {
		announce?.(claimed.result);
		return claimed.result;
	}
	if (round !== undefined) recordClaim(paths, claimed.result, round);
	announce?.(claimed.result);
	if (claimed.approved && onApprove && claimed.result.status === "ok") {
		const fingerprintSkipped = await onApprove(claimed.approved);
		if (fingerprintSkipped !== undefined)
			return { ...claimed.result, fingerprintSkipped };
	}
	return claimed.result;
}

/** Block until a plan-walkthrough decision file exists, consume it, and report it. */
export async function awaitDecision(
	paths: SentinelPaths,
	timeoutSec: number,
): Promise<DecisionResult> {
	const found = await asWaiter(paths, () =>
		poll(timeoutSec, () => {
			if (!existsSync(paths.decision)) return undefined;
			const contents = readTrimmed(paths.decision);
			removeSentinels(paths.decision);
			return contents;
		}),
	);
	if (found === undefined) return { status: "timeout" };
	let decision = "";
	try {
		const parsed: unknown = JSON.parse(found);
		if (parsed && typeof parsed === "object" && "decision" in parsed)
			decision = String(parsed.decision);
	} catch {
		decision = "";
	}
	return { status: "ok", contents: found, decision };
}

export function waitExitCode(result: WaitResult | DecisionResult): number {
	if (result.status === "timeout") return EXIT_PROTOTYPE_TIMEOUT;
	if (result.status === "superseded") return EXIT_SUPERSEDED;
	return "fingerprintSkipped" in result && result.fingerprintSkipped !== undefined
		? EXIT_FINGERPRINT_SKIPPED
		: 0;
}

const TIMEOUT_TEXT = "timeout, still pending\n";

/** Write a wait outcome to stdout synchronously, so it reaches the caller even if a later step hangs. */
export function printWait(result: WaitResult, json: boolean): void {
	const bytes = Buffer.from(formatWait(result, json));
	let offset = 0;
	try {
		while (offset < bytes.length) offset += writeSync(1, bytes, offset);
	} catch {
		process.stdout.write(bytes.subarray(offset));
	}
}

export function formatWait(result: WaitResult, json: boolean): string {
	if (result.status === "timeout")
		return json ? `${JSON.stringify({ ...result, pending: true })}\n` : TIMEOUT_TEXT;
	if (result.status === "superseded")
		return json ? `${JSON.stringify(result)}\n` : "superseded by a newer round\n";
	if (json) {
		if (result.status !== "ok") return `${JSON.stringify(result)}\n`;
		const { fingerprintSkipped: _skipped, ...printed } = result;
		return `${JSON.stringify(printed)}\n`;
	}
	const head = result.status === "ok" ? result.variant : result.status === "rejected" ? "rejected" : "more versions";
	return result.notes ? `${head}\n${result.notes}\n` : `${head}\n`;
}

export function formatDecision(result: DecisionResult, json: boolean): string {
	if (result.status === "timeout")
		return json ? `${JSON.stringify({ ...result, pending: true })}\n` : TIMEOUT_TEXT;
	return json ? `${result.contents}\n` : `${result.decision}\n`;
}
