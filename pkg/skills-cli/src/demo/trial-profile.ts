import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensurePrivateDir, withFileLock } from "@dg/common/node";

const MARKER = ".dg-demo-trial";
const LEFT_OUT = /^(?:Singleton.*|(?:Code |GPU|Shader|GrShader|GraphiteDawn|Dawn\w+)?Cache|\w+_crx_cache)$/;

export type HeldProfile = { path: string; end(keep: boolean, move?: typeof renameSync): Promise<void> };

/** Holds a lock beside the profile until the returned release runs. */
async function lockProfile(profile: string): Promise<() => Promise<void>> {
	const held = Promise.withResolvers<void>();
	const ended = Promise.withResolvers<void>();
	const lock = withFileLock(profile, () => {
		held.resolve();
		return ended.promise;
	});
	lock.catch((error: unknown) =>
		held.reject(new Error(`another demo uses the browser profile ${profile}; wait until it ends, then run this again`, { cause: error })),
	);
	await held.promise;
	return () => {
		ended.resolve();
		return lock;
	};
}

/** Holds the profile for one run. A trial run gets a copy, and the profile takes its state only when the run ends with keep. */
export async function holdProfile(given: string, trial: boolean): Promise<HeldProfile> {
	mkdirSync(dirname(given), { recursive: true, mode: 0o700 });
	const profile = existsSync(given) ? realpathSync(given) : given;
	const release = await lockProfile(profile);
	const work = join(dirname(profile), `.${basename(profile)}-trial`);
	const marker = join(work, MARKER);
	const copy = join(work, "copy");
	const old = join(work, "old");
	const clear = (): void => {
		for (const path of [copy, old, work]) rmSync(path, { recursive: true, force: true });
	};
	let made = false;
	try {
		const foreign = existsSync(work) && !existsSync(marker) && readdirSync(work).length > 0;
		if (foreign && trial) throw new Error(`dg did not make the folder ${work}, and it needs that name; move the folder, then run this again`);
		const unplaced = [profile, copy, old].every((path) => existsSync(path));
		if (unplaced && trial) throw new Error(`an earlier run could not put the browser profile back; it is in ${old}. Move it to ${profile}, delete ${work}, then run this again`);
		if (!foreign && !unplaced) {
			if (!existsSync(profile) && existsSync(old)) renameSync(old, profile);
			clear();
		}
		ensurePrivateDir(profile);
		if (trial) {
			made = true;
			ensurePrivateDir(work);
			writeFileSync(marker, "");
			cpSync(profile, copy, { recursive: true, filter: (source) => source === profile || !LEFT_OUT.test(basename(source)) });
			ensurePrivateDir(copy);
		}
	} catch (error) {
		try {
			if (made) clear();
		} catch (left) {
			throw new Error(`could not delete the browser data of this run in ${work}; delete that folder`, { cause: left });
		} finally {
			await release();
		}
		throw error;
	}
	let placed = true;
	const promote = (move: typeof renameSync): void => {
		move(profile, old);
		try {
			move(copy, profile);
		} catch (error) {
			placed = false;
			move(old, profile);
			placed = true;
			throw error;
		}
	};
	return {
		path: trial ? copy : profile,
		async end(keep, move = renameSync) {
			try {
				if (trial && keep) promote(move);
			} catch (error) {
				const where = placed ? "" : `; the profile from before the run is in ${old}`;
				throw new Error(`the browser profile ${profile} keeps nothing of this run: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error });
			} finally {
				try {
					if (trial && placed) clear();
				} catch (error) {
					throw new Error(`could not delete the browser data of this run in ${work}; delete that folder`, { cause: error });
				} finally {
					await release();
				}
			}
		},
	};
}
