import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { connect } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { withInstallLock } from "@dg/common/node";
import { alive } from "./stored-pages";

const PROFILE_LOCK = { fileName: ".dg-profile.lock", tries: 5, waitMs: 100 };

const WINDOWS_LOCK = "lockfile";

const SOCKET_MS = 1_000;

const answers = (socketPath: string): Promise<boolean> =>
	new Promise((resolve) => {
		const socket = connect({ path: socketPath });
		const end = (live: boolean) => () => {
			socket.destroy();
			resolve(live);
		};
		socket.once("connect", end(true));
		socket.once("error", end(false));
		socket.setTimeout(SOCKET_MS, end(true));
	});

function runsBrowser(pid: number): boolean {
	if (!alive(pid)) return false;
	try {
		return /chrom|edge|brave|vivaldi|opera/i.test(readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0] ?? "");
	} catch {
		return true;
	}
}

/** True when a browser that dg did not start uses the profile. Chromium names its host and pid in the `SingletonLock` link, and a crash leaves that link behind. On Windows it holds a file open that goes when the browser ends. */
async function openInBrowser(profileDir: string): Promise<boolean> {
	let owner: string;
	try {
		owner = readlinkSync(join(profileDir, "SingletonLock"));
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ENOENT" || existsSync(join(profileDir, WINDOWS_LOCK));
	}
	const split = owner.lastIndexOf("-");
	if (owner.slice(0, split) !== hostname()) return true;
	return runsBrowser(Number(owner.slice(split + 1))) || (await answers(join(profileDir, "SingletonSocket")));
}

/** Holds a profile for one dg process until the returned release runs, so a second start cannot delete the stores of a live browser. It also refuses a profile that another browser has open. */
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
	const release = (): Promise<void> => {
		ended.resolve();
		return lock;
	};
	if (await openInBrowser(profileDir)) {
		await release();
		throw new Error(`The browser profile ${profileDir} is open in another browser. Next: close that browser, then run this again.`);
	}
	return release;
}
