import { spawnSync } from "node:child_process";
import { programCommand } from "@dg/common/node/program";

/** Long enough for `phone refresh` to stop a listener and start its replacement. */
const REFRESH_TIMEOUT_MS = 8_000;

export function stderrText(stderr: unknown): string {
	if (typeof stderr === "string") return stderr;
	if (stderr instanceof Uint8Array) return new TextDecoder().decode(stderr);
	return "";
}

export function lastLine(text: string): string {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.at(-1) ?? "";
}

/** A spawn that did not exit 0. An empty test double is not a failure. */
function refreshFailed(result: { error?: Error; status?: number | null }): boolean {
	if (result.error) return true;
	if (result.status === null) return true;
	return typeof result.status === "number" && result.status !== 0;
}

function runListenerVerb(verb: string, label: string, spawn: typeof spawnSync): void {
	try {
		const [command, ...args] = programCommand("dg-agent", ["phone", verb]);
		const result = spawn(command, args, {
			stdio: ["ignore", "ignore", "pipe"],
			encoding: "utf8",
			timeout: REFRESH_TIMEOUT_MS,
		});
		if (!refreshFailed(result)) return;
		const detail = lastLine(stderrText(result.stderr)) || result.error?.message || `exit ${result.status}`;
		console.warn(`warning: phone listener was not ${label}: ${detail}`);
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		console.warn(`warning: phone listener was not ${label}: ${detail}`);
	}
}

/** Restarts a drifted phone listener. A failed refresh is a warning. */
export function refreshPhoneListener(spawn: typeof spawnSync = spawnSync): void {
	runListenerVerb("refresh", "refreshed", spawn);
}

/** Starts the listener that the layout move stopped; install's `phone refresh` child finds no moved phone and no running listener. */
export function restartPhoneListener(spawn: typeof spawnSync = spawnSync): void {
	runListenerVerb("open", "restarted", spawn);
}
