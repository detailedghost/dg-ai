import { readFileSync } from "node:fs";
import { join } from "node:path";

export type SmapsRollup = { pssKb: number; anonKb: number };

/** PSS and anonymous memory of a Linux process in kilobytes; undefined when /proc does not report them. */
export function readSmapsRollup(pid: number, proc = "/proc"): SmapsRollup | undefined {
	try {
		const text = readFileSync(join(proc, String(pid), "smaps_rollup"), "utf8");
		const pssKb = Number(text.match(/^Pss:\s+(\d+)/m)?.[1]);
		const anonKb = Number(text.match(/^Anonymous:\s+(\d+)/m)?.[1]);
		return Number.isFinite(pssKb) && Number.isFinite(anonKb) ? { pssKb, anonKb } : undefined;
	} catch {
		return undefined;
	}
}
