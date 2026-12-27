import type { Subprocess } from "bun";
import { readProcessIdentity } from "@dg/common/node/process-identity";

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

function descendantsOf(root: number): Array<{ pid: number; parent: number }> {
	let text: string;
	try {
		text = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="], { stdout: "pipe", stderr: "ignore" }).stdout.toString();
	} catch {
		return [];
	}
	const children = new Map<number, number[]>();
	for (const line of text.split("\n")) {
		const [pid, parent] = line.trim().split(/\s+/).map(Number);
		if (pid === undefined || parent === undefined || Number.isNaN(pid) || Number.isNaN(parent)) continue;
		children.set(parent, [...(children.get(parent) ?? []), pid]);
	}
	const found: Array<{ pid: number; parent: number }> = [];
	for (const queue = [root]; queue.length > 0; ) {
		const parent = queue.pop() as number;
		for (const child of children.get(parent) ?? []) {
			found.push({ pid: child, parent });
			queue.push(child);
		}
	}
	return found;
}

type Target = { pid: number; startMs: number };

function parentOf(pid: number): number | undefined {
	try {
		const parent = Number(Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim());
		return Number.isInteger(parent) && parent > 0 ? parent : undefined;
	} catch {
		return undefined;
	}
}

function targetsOf(root: number): Target[] {
	return descendantsOf(root).flatMap(({ pid, parent }) => {
		const identity = readProcessIdentity(pid);
		return identity.kind === "found" && parentOf(pid) === parent ? [{ pid, startMs: identity.startMs }] : [];
	});
}

function endTargets(targets: readonly Target[]): void {
	for (const { pid, startMs } of targets) {
		const identity = readProcessIdentity(pid);
		if (identity.kind !== "found" || identity.startMs !== startMs) continue;
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
}

/** Asks each tracked child to stop, kills the stragglers with their descendants, and returns how many were still alive. */
export async function killTrackedChildren(graceMs = REAP_GRACE_MS): Promise<number> {
	const procs = [...live];
	const trees = procs.flatMap((proc) => targetsOf(proc.pid));
	for (const proc of procs) proc.kill("SIGTERM");
	const timer = setTimeout(() => {
		for (const proc of procs) {
			if (proc.exitCode !== null || proc.signalCode !== null) continue;
			endTargets(targetsOf(proc.pid));
			proc.kill("SIGKILL");
		}
	}, graceMs);
	await Promise.all(procs.map((proc) => proc.exited));
	clearTimeout(timer);
	endTargets(trees);
	return procs.length;
}

/** Ends every tracked child within the hook budget and returns how many were still alive after the settle wait. */
export async function reapChildren({ settleMs = REAP_SETTLE_MS, graceMs = REAP_GRACE_MS } = {}): Promise<number> {
	const leaked = await settleChildren(settleMs);
	await killTrackedChildren(graceMs);
	return leaked;
}
