import { existsSync, statSync } from "node:fs";
import { readDgToml } from "@dg/common/node";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import type { SisterBlock } from "./phi-block";

/** The `[pw] phi_sites` list. A config that cannot be read throws, so a caller never opens a browser without the list. */
export const readPhiSites = (env: NodeJS.ProcessEnv = process.env): readonly string[] => readDgToml(env).pw.phi_sites;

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
};

const MESSAGE_MAX = 200;

const configFile = (): string => resolveDgPaths({ env: process.env }).configTomlPath;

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
	read: () => readonly string[] = () => readDgToml(process.env).pw.phi_sites,
	now: () => number = Date.now,
	exists: () => boolean = () => existsSync(configFile()),
	stamp: () => string | undefined = fileStamp,
): PhiList {
	let sites = read();
	let readAt = now();
	let failure: string | undefined;
	const refresh = (): readonly string[] => {
		try {
			const next = read();
			if (next.length === 0 && sites.length > 0 && !exists()) throw new Error("the file is gone");
			sites = next;
			failure = undefined;
		} catch (error) {
			const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
			failure = `config.toml cannot be read: ${reason.slice(0, MESSAGE_MAX)}`;
		}
		readAt = now();
		return sites;
	};
	return { get: () => (now() - readAt >= READ_TTL_MS ? refresh() : sites), refresh, failure: () => failure, stamp };
}

