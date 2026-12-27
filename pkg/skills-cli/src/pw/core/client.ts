import { readDgToml } from "@dg/common/node";
import { type Leave, leaveBlood } from "./blood-fallback";
import { GUARD_VERSION, remove, resolve, type SessionRecord } from "./registry";
import { call, type DaemonRequest } from "./socket";
import type { ClientEnv, ParsedArgs } from "./spec";

export const VERSION = "0.1.0";

/** What every pw verb prints when the session's browser is not running. */
export const notOpenMessage = (session: string): string =>
	`Browser '${session}' is not open. Run: pw open`;

export function defaultEnv(): ClientEnv {
	const line = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);
	return {
		cwd: process.cwd(),
		out: (text) => void (text === "" || process.stdout.write(line(text))),
		err: (text) => void process.stderr.write(line(text)),
	};
}

export const OLD_DAEMON_ERROR = (session: string): string =>
	`Browser '${session}' was opened by a dg that could not yet keep a browser off the sites in [pw] phi_sites, and the list is not empty or cannot be read, so pw runs nothing in it. Next: run pw -s=${session} close, then pw open again.`;

/** The refusal for a session whose daemon has no PHI guard, or undefined when the list is empty or the daemon has the guard. */
export function guardRefusal(
	record: Pick<SessionRecord, "name" | "guard">,
	read: () => readonly string[] = () => readDgToml(process.env).pw.phi_sites,
): string | undefined {
	if ((record.guard ?? 0) >= GUARD_VERSION) return undefined;
	try {
		return read().length > 0 ? OLD_DAEMON_ERROR(record.name) : undefined;
	} catch {
		return OLD_DAEMON_ERROR(record.name);
	}
}

function envSnapshotDepth(): number | undefined {
	const value = process.env["PW_SNAPSHOT_DEPTH"];
	return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}

function isConnectionFailure(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ECONNREFUSED";
}

export async function forward(
	parsed: ParsedArgs,
	method: Extract<DaemonRequest, { params: unknown }>["method"],
	argv: string[],
	env: ClientEnv,
	leave: Leave = leaveBlood,
): Promise<number> {
	const record = resolve(parsed.session);
	if (!record) {
		env.err(notOpenMessage(parsed.session));
		return 1;
	}
	const old = guardRefusal(record);
	if (old) {
		env.err(old);
		return 1;
	}
	const request: Extract<DaemonRequest, { params: unknown }> = {
		id: String(process.pid),
		method,
		params: {
			argv,
			cwd: env.cwd,
			raw: parsed.raw,
			snapshotDepth: envSnapshotDepth(),
		},
	};
	let response: Awaited<ReturnType<typeof call>>;
	try {
		response = await call(record, request);
	} catch (error) {
		if (!isConnectionFailure(error)) throw error;
		remove(record.key);
		env.err(notOpenMessage(parsed.session));
		return 1;
	}
	if ("error" in response) {
		env.err(response.error);
		return 1;
	}
	const result = response.result.fallback ? await leave(record, request, response.result, env) : response.result;
	(result.exitCode === 0 ? env.out : env.err)(result.text);
	return result.exitCode;
}
