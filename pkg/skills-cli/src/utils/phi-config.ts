import { existsSync, statSync } from "node:fs";
import { readPhiSites as readListedSites } from "@dg/common/node";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import type { SisterBlock } from "./phi-block";

/** The `[pw] phi_sites` list. A config that cannot be read throws, so a caller never opens a browser without the list. */
export const readPhiSites = (env: NodeJS.ProcessEnv = process.env): readonly string[] => readListedSites(env);

const READ_TTL_MS = 1_000;

export type PhiList = {
	get(): readonly string[];
	/** The whole configured list, also the entries that the person allowed in this browser. A list with no allowances is its own `all`. */
	all?(): readonly string[];
	refresh(): readonly string[];
	/** The hosts that stay closed because an allowed entry can share a login with them. */
	sisters?(): SisterBlock;
	failure(): string | undefined;
	/** Changes when config.toml is replaced, rewritten or touched, also by an edit that restores the same list. */
	stamp?(): string | undefined;
	/** Counts each read that gave another list or another failure, so a change that is gone again still shows. */
	changes(): number;
	/** Sets the one listener that is called after each such read. */
	onChange(listener: () => void): void;
};

/** The list as it is now. It throws when the list cannot be read, for a caller that must not go on with the last one. */
export function liveSites(list: Pick<PhiList, "refresh" | "failure">): readonly string[] {
	const sites = list.refresh();
	const failure = list.failure();
	if (failure !== undefined) throw new Error(failure);
	return sites;
}

const MESSAGE_MAX = 200;

/** The config.toml whose list this process enforces. */
export const configFile = (): string => resolveDgPaths({ env: process.env }).configTomlPath;

const fileStamp = (): string => {
	try {
		const { mtimeNs, size, ino } = statSync(configFile(), { bigint: true });
		return `${mtimeNs}:${size}:${ino}`;
	} catch {
		return "gone";
	}
};

/** The list from config.toml. A read that fails keeps the last list for the guard and is recorded in `failure`, so a broken file never opens a site and never goes unseen. */
export function configPhiList(
	read: () => readonly string[] = () => readPhiSites(),
	now: () => number = Date.now,
	exists: () => boolean = () => existsSync(configFile()),
	stamp: () => string | undefined = fileStamp,
): PhiList {
	let sites = read();
	let readAt = now();
	let failure: string | undefined;
	let changes = 0;
	let present = exists();
	let listener = (): void => {};
	const refresh = (): readonly string[] => {
		const before = JSON.stringify([sites, failure]);
		try {
			const next = read();
			const here = exists();
			if (!here && (present || (next.length === 0 && sites.length > 0))) throw new Error("the file is gone");
			present = here;
			sites = next;
			failure = undefined;
		} catch (error) {
			const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
			failure = `config.toml cannot be read: ${reason.slice(0, MESSAGE_MAX)}`;
		}
		readAt = now();
		if (JSON.stringify([sites, failure]) !== before) {
			changes++;
			listener();
		}
		return sites;
	};
	return { get: () => (now() - readAt >= READ_TTL_MS ? refresh() : sites), refresh, failure: () => failure, changes: () => changes, onChange: (next) => void (listener = next), stamp };
}

