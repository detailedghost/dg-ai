import type { Subprocess } from "bun";

export const REAP_GRACE_MS = 3000;
export const REAP_SETTLE_MS = 5000;
export const REAP_HOOK_MS = REAP_SETTLE_MS + REAP_GRACE_MS + 10_000;
const live = new Set<Subprocess>();

/** Registers a child so the file-end guard and `killTrackedChildren` can find it. */
export function trackChild<T extends Subprocess>(proc: T): T {
	live.add(proc);
	void proc.exited.then(() => live.delete(proc));
	return proc;
}

/** Gives children already told to stop time to exit, then returns how many still run. */
export async function settleChildren(waitMs = REAP_SETTLE_MS): Promise<number> {
	const deadline = Date.now() + waitMs;
	while (live.size > 0 && Date.now() < deadline) await Bun.sleep(50);
	return live.size;
}

/** Asks each tracked child to stop, kills the stragglers, and returns how many were still alive. */
export async function killTrackedChildren(graceMs = REAP_GRACE_MS): Promise<number> {
	const procs = [...live];
	for (const proc of procs) proc.kill("SIGTERM");
	const timer = setTimeout(() => {
		for (const proc of procs) proc.kill("SIGKILL");
	}, graceMs);
	await Promise.all(procs.map((proc) => proc.exited));
	clearTimeout(timer);
	return procs.length;
}

/** Ends every tracked child within the hook budget and returns how many were still alive after the settle wait. */
export async function reapChildren({ settleMs = REAP_SETTLE_MS, graceMs = REAP_GRACE_MS } = {}): Promise<number> {
	const leaked = await settleChildren(settleMs);
	await killTrackedChildren(graceMs);
	return leaked;
}
