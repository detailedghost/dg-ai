import { spawnSync } from "node:child_process";
import { lastLine, spawnFailed, stderrText } from "@dg/common/node";
import { programCommand } from "@dg/common/node/program";

const AUTOSTART_TIMEOUT_MS = 60_000;
const MANUAL_COMMAND = "dg autostart install";

export type DaemonAutostartOptions = {
	enabled?: boolean;
	env?: NodeJS.ProcessEnv;
	spawn?: typeof spawnSync;
	log?: (line: string) => void;
};

/** Opt-out comes from the `--no-autostart` flag or `DG_AUTOSTART=0`. */
export function autostartEnabled(enabled: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
	return enabled !== false && env.DG_AUTOSTART !== "0";
}

type AutostartRun = { ok: true; stdout: string } | { ok: false; reason: string };

function runAutostartInstall(spawn: typeof spawnSync): AutostartRun {
	try {
		const [command, ...args] = programCommand("dg-daemon", ["autostart", "install"]);
		const result = spawn(command, args, {
			stdio: ["ignore", "pipe", "pipe"],
			encoding: "utf8",
			timeout: AUTOSTART_TIMEOUT_MS,
		});
		if (spawnFailed(result)) {
			const reason = lastLine(stderrText(result.stderr)).replace(/^autostart install: /, "");
			return { ok: false, reason: reason || result.error?.message || `exit ${result.status}` };
		}
		return { ok: true, stdout: typeof result.stdout === "string" ? result.stdout : "" };
	} catch (err) {
		return { ok: false, reason: err instanceof Error ? err.message : String(err) };
	}
}

/** Runs `dg autostart install`; a failure is a log line, never an install failure. */
export function ensureDaemonAutostart(options: DaemonAutostartOptions = {}): void {
	const { env = process.env, spawn = spawnSync, log = console.log } = options;
	if (!autostartEnabled(options.enabled, env)) {
		log(`autostart: skipped; run ${MANUAL_COMMAND} to start the dg daemon at login`);
		return;
	}
	const run = runAutostartInstall(spawn);
	if (!run.ok) {
		log(`autostart: unavailable: ${run.reason}; run ${MANUAL_COMMAND} to retry`);
		return;
	}
	for (const line of run.stdout.split("\n").filter((entry) => entry.trim())) log(line);
}
