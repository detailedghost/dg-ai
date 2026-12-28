import { cpSync, existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensurePrivateDir, isAlive } from "@dg/common/node";

const TRIAL = "-trial-";
const LEFT_OUT = /^(?:Singleton.*|.*Cache|.*_cache)$/;

const remove = (path: string): void => rmSync(path, { recursive: true, force: true });

function forgetDeadTrials(profile: string): void {
	const prefix = `${basename(profile)}${TRIAL}`;
	for (const name of readdirSync(dirname(profile))) {
		if (!name.startsWith(prefix) || isAlive(Number(name.slice(prefix.length)))) continue;
		const dead = join(dirname(profile), name);
		if (!existsSync(profile) && existsSync(join(dead, "old"))) renameSync(join(dead, "old"), profile);
		remove(dead);
	}
}

export type TrialProfile = { path: string; end(keep: boolean): void };

/** A copy of the profile for one run. The profile takes its state only when the run ends with keep. */
export function trialProfile(profile: string): TrialProfile {
	ensurePrivateDir(dirname(profile));
	forgetDeadTrials(profile);
	ensurePrivateDir(profile);
	const path = `${profile}${TRIAL}${process.pid}`;
	const old = join(path, "old");
	remove(path);
	ensurePrivateDir(path);
	const copy = join(path, "copy");
	cpSync(profile, copy, { recursive: true, filter: (source) => !LEFT_OUT.test(basename(source)) });
	return {
		path: copy,
		end(keep) {
			try {
				if (!keep || !existsSync(copy)) return;
				renameSync(profile, old);
				try {
					renameSync(copy, profile);
				} catch (error) {
					renameSync(old, profile);
					throw error;
				}
			} finally {
				remove(path);
			}
		},
	};
}
