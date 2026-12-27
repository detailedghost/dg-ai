import { withInstallLock } from "@dg/common/node";

const PROFILE_LOCK = { fileName: ".dg-profile.lock", tries: 5, waitMs: 100 };

/** Holds a profile for one dg process until the returned release runs, so a second start cannot delete the stores of a live browser. */
export async function holdProfile(profileDir: string): Promise<() => Promise<void>> {
	const ended = Promise.withResolvers<void>();
	const held = Promise.withResolvers<void>();
	const lock = withInstallLock(
		profileDir,
		() => {
			held.resolve();
			return ended.promise;
		},
		PROFILE_LOCK,
	);
	lock.catch((error: unknown) => held.reject(new Error(`The browser profile ${profileDir} is in use by another dg command (${error instanceof Error ? error.message : String(error)}). Next: wait until it ends, then run this again.`)));
	await held.promise;
	return () => {
		ended.resolve();
		return lock;
	};
}
