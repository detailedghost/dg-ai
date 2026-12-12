import { resolveDgPaths, type DgPaths } from "@dg/common/node";
import {
	AgeError,
	createBackups,
	createIdentityStore,
	ensureAgeKey,
	listBackups,
	pruneBackups,
	restoreBackup,
	spawnAge,
	verifyBackup,
	type AgeRunner,
	type IdentityStore,
} from "@dg/dg-daemon/dgdb";

export type BackupDeps = {
	paths?: DgPaths;
	run?: AgeRunner;
	store?: IdentityStore;
	out?: (line: string) => void;
	err?: (line: string) => void;
	now?: () => Date;
};

const say = (line: string): void => void process.stdout.write(line + "\n");
const warn = (line: string): void => void process.stderr.write(line + "\n");

/** Runs one `dg backup` verb and returns the exit code. Errors print one line and return 1. */
export async function runBackup(verb: string, args: string[], options: Record<string, unknown>, deps: BackupDeps = {}): Promise<number> {
	const paths = deps.paths ?? resolveDgPaths();
	const run = deps.run ?? spawnAge;
	const store = deps.store ?? createIdentityStore(paths);
	const out = deps.out ?? say;
	const err = deps.err ?? warn;
	try {
		switch (verb) {
			case "init": {
				const result = await ensureAgeKey(run, paths, store);
				out((result.created ? "created an age post-quantum key; identity in the " : "age key already set up; identity in the ") + result.source);
				out("recipient file: " + paths.configDir + "/age-recipients.txt");
				return 0;
			}
			case "create": {
				const made = await createBackups(run, paths, deps.now?.());
				for (const file of made) out(file.file);
				if (made.length === 0) err("nothing to back up");
				return made.length === 0 ? 1 : 0;
			}
			case "list": {
				const files = listBackups(paths);
				if (options.json === true) out(JSON.stringify(files));
				else for (const file of files) out(file.stamp + "  " + file.name + "  " + file.bytes + "  " + file.file);
				return 0;
			}
			case "verify": {
				const file = args[0] ?? listBackups(paths)[0]?.file;
				if (!file) throw new AgeError("no backup to verify");
				const identity = options.full === true ? (await store.read())?.identity : undefined;
				if (options.full === true && identity === undefined) throw new AgeError("no age identity to decrypt with");
				await verifyBackup(run, file, identity);
				out("ok " + file);
				return 0;
			}
			case "prune": {
				const removed = pruneBackups(paths, Number(options.keep ?? 14));
				for (const file of removed) out("removed " + file);
				return 0;
			}
			case "restore": {
				const identity = (await store.read())?.identity;
				if (identity === undefined) throw new AgeError("no age identity to decrypt with");
				await restoreBackup(run, paths, args[0] as string, String(options.out), identity);
				out("restored to " + String(options.out));
				return 0;
			}
			default:
				err("unknown backup verb " + verb);
				return 1;
		}
	} catch (error) {
		err("dg backup: " + (error instanceof Error ? error.message : String(error)));
		return 1;
	}
}
