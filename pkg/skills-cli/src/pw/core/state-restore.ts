import type { SessionRecord } from "./registry";
import { call, type DaemonRequest } from "./socket";
import type { ClientEnv } from "./spec";
import { statePathFor } from "./states";

export type RestoreTarget = Pick<
	SessionRecord,
	"name" | "socketPath" | "scratch" | "fallback"
>;

const LOADED = /^Loaded (\d+) cookies, (\d+) origins with localStorage\.( IndexedDB was not restored\.)?/m;

/** The confirmation for the person, with the counts of the daemon, which leaves out a listed site. */
export function restoreMessage(target: RestoreTarget, name: string, reply: string): string {
	const [, cookies, origins, skippedIndexedDb] = LOADED.exec(reply) ?? [];
	const base = `Loaded ${cookies === undefined ? `state '${name}'` : `${cookies} cookies, ${origins} origins`} into session '${target.name}'.`;
	if (!skippedIndexedDb) return base;
	return target.scratch
		? `${base} IndexedDB was not restored. Start with: pw open --scratch --from=${name}`
		: `${base} IndexedDB restores only into --scratch sessions.`;
}

export async function restoreState(
	target: RestoreTarget,
	name: string,
	env: ClientEnv,
): Promise<number> {
	const request: Extract<DaemonRequest, { params: unknown }> = {
		id: "state-load",
		method: "run",
		params: {
			argv: ["state-load", statePathFor(name)],
			cwd: env.cwd,
			raw: true,
		},
	};
	const response = await call(target, request);
	if ("error" in response) {
		env.err(response.error);
		return 1;
	}
	const { result } = response;
	if (result.notice) env.err(result.notice);
	if (result.exitCode !== 0) {
		env.err(result.text);
		return 1;
	}
	env.out(restoreMessage(target, name, response.result.text));
	return 0;
}
