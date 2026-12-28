import { cpSync, existsSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensurePrivateDir, withFileLock } from "@dg/common/node";

const LEFT_OUT = /^(?:Singleton.*|.*Cache|.*_cache)$/;

const remove = (path: string): void => rmSync(path, { recursive: true, force: true });

export type HeldProfile = { path: string; end(keep: boolean): Promise<void> };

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
export async function holdProfile(profile: string, trial: boolean): Promise<HeldProfile> {
	ensurePrivateDir(dirname(profile));
	const release = await lockProfile(profile);
	const work = join(dirname(profile), `.${basename(profile)}-trial`);
	const copy = join(work, "copy");
	const old = join(work, "old");
	try {
		if (!existsSync(profile) && existsSync(old)) renameSync(old, profile);
		remove(work);
		ensurePrivateDir(profile);
		if (trial) {
			ensurePrivateDir(work);
			cpSync(profile, copy, { recursive: true, filter: (source) => source === profile || !LEFT_OUT.test(basename(source)) });
		}
	} catch (error) {
		await release();
		throw error;
	}
	const promote = (): void => {
		renameSync(profile, old);
		try {
			renameSync(copy, profile);
		} catch (error) {
			renameSync(old, profile);
			throw error;
		}
	};
	return {
		path: trial ? copy : profile,
		async end(keep) {
			try {
				if (trial && keep) promote();
			} finally {
				if (trial) remove(work);
				await release();
			}
		},
	};
}
