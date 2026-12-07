import { spawnSync } from "node:child_process";
import { programCommand } from "@dg/common/node/program";
import { lastLine, stderrText } from "./phone-listener";

const AUTOSTART_TIMEOUT_MS = 60_000;
const MANUAL_COMMAND = "dg autostart install";

export type DaemonAutostartOptions = {
	enabled?: boolean;
	env?: NodeJS.ProcessEnv;
	spawn?: typeof spawnSync;
	log?: (line: string) => void;
};

/** Opt-out comes from the `--no-autostart` flag or from `DG_AUTOSTART=0`, so a bootstrap run can set it without a flag. */
export function autostartEnabled(enabled: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
	return enabled !== false && env.DG_AUTOSTART !== "0";
}

function failureReason(result: ReturnType<typeof spawnSync>): string {
	const stderr = lastLine(stderrText(result.stderr)).replace(/^autostart install: /, "");
	return stderr || result.error?.message || `exit ${result.status}`;
}

/**
 * Registers the login unit of the daemon for this OS and starts it, by running `dg autostart install`.
 * A failure never fails the install: it reports `autostart: unavailable: <reason>` and names the manual command.
 */
export function ensureDaemonAutostart(options: DaemonAutostartOptions = {}): void {
	const { env = process.env, spawn = spawnSync, log = console.log } = options;
	if (!autostartEnabled(options.enabled, env)) {
		log("autostart: skipped; run dg autostart install to start the dg daemon at login");
		return;
	}
	let result: ReturnType<typeof spawnSync>;
	try {
		const [command, ...args] = programCommand("dg-daemon", ["autostart", "install"]);
		result = spawn(command, args, {
			stdio: ["ignore", "pipe", "pipe"],
			encoding: "utf8",
			timeout: AUTOSTART_TIMEOUT_MS,
		});
	} catch (err) {
		result = { error: err instanceof Error ? err : new Error(String(err)) } as ReturnType<typeof spawnSync>;
	}
	const failed = Boolean(result.error) || result.status === null || (typeof result.status === "number" && result.status !== 0);
	if (failed) {
		log(`autostart: unavailable: ${failureReason(result)}; run ${MANUAL_COMMAND} to retry`);
		return;
	}
	const stdout = typeof result.stdout === "string" ? result.stdout : "";
	for (const line of stdout.split("\n").filter((entry) => entry.trim())) log(line);
}
