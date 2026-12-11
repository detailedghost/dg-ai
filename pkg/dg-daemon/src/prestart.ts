import { dirname, join } from "node:path";
import { CURRENT_SCHEMA_VERSION } from "@dg/common/daemon-db";
import {
	type AutostartDeps,
	defaultAutostartDeps,
	type DgPaths,
	ensurePrivateDir,
	resolveDgPaths,
	writeFileAtomic,
} from "@dg/common/node";
import { assertNotBlocked, ensureLayout, type LayoutHooks } from "@dg/common/node/layout";
import { describeError } from "@dg/common";
import { rewriteDaemonAutostart } from "./commands/autostart";
import { type DaemonLayoutDeps, daemonLayoutHooks } from "./layout-hooks";
import { migrateJobsConfig } from "./server/bootstrap";
import { createLogger } from "./server/log";
import { type SingleInstanceSeams, stopOtherDaemon } from "./server/single-instance";
import { DG_DAEMON_PACKAGE_VERSION } from "./server/status";
import { ChatStore, type StoreSeams } from "./store";
import { CredentialStore } from "./store/credentials-store";

export const NATIVE_PRESTART_FILE = "native-prestart.json";

const STAMP_MODE = 0o600;

export type PrestartSeams = {
	paths?: DgPaths;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	store?: StoreSeams;
	single?: SingleInstanceSeams;
	autostart?: AutostartDeps;
	hooks?: Partial<DaemonLayoutDeps>;
	warn?: (line: string) => void;
};

export const prestartStampPath = (paths: DgPaths): string => join(paths.daemonDir, NATIVE_PRESTART_FILE);

const hookDeps = (seams: PrestartSeams): Partial<DaemonLayoutDeps> => ({
	platform: seams.platform,
	env: seams.env,
	...seams.hooks,
});

function layoutHooks(seams: PrestartSeams, log: (line: string) => void): LayoutHooks {
	const deps = hookDeps(seams);
	const hooks: LayoutHooks = {
		log,
		load: async () => {
			Object.assign(hooks, daemonLayoutHooks(deps));
		},
	};
	return hooks;
}

async function migrateStores(paths: DgPaths, seams: PrestartSeams): Promise<void> {
	const logger = createLogger(paths);
	const store = await ChatStore.open(paths, seams.store);
	try {
		const credentials = await CredentialStore.open(paths, store.cryptoMeta(), seams.store);
		credentials.close();
		migrateJobsConfig(paths, store, logger);
	} finally {
		store.close();
	}
	await rewriteDaemonAutostart(seams.autostart ?? defaultAutostartDeps(), paths).then(
		(result) => {
			if (result.status === "rewritten") {
				logger.info(`autostart unit ${result.path} now runs the compiled dg; backup ${result.backup}`);
			}
		},
		(err: unknown) =>
			logger.warn(`${describeError(err)}; the autostart unit was not rewritten, run dg autostart install`),
	);
	await logger.flush();
}

async function layOut(paths: DgPaths, seams: PrestartSeams): Promise<void> {
	const lines: string[] = [];
	let refusal: unknown;
	try {
		await ensureLayout(paths, layoutHooks(seams, (line) => void lines.push(line)));
		assertNotBlocked(paths, "daemon");
	} catch (err) {
		refusal = err;
		throw err;
	} finally {
		const repeated = refusal instanceof Error ? refusal.message : undefined;
		for (const line of lines) if (line !== repeated) process.stderr.write(`${line}\n`);
	}
}

/** Runs the Bun start steps that the native daemon leaves to dg-core, then writes the stamp. */
export async function runPrestart(seams: PrestartSeams = {}): Promise<number> {
	const paths = seams.paths ?? resolveDgPaths();
	await layOut(paths, seams);
	await daemonLayoutHooks(hookDeps(seams)).keychainMove(paths);
	await migrateStores(paths, seams);
	await stopOtherDaemon(paths, { warn: seams.warn, ...seams.single });
	ensurePrivateDir(dirname(prestartStampPath(paths)));
	writeFileAtomic(
		prestartStampPath(paths),
		JSON.stringify({ version: DG_DAEMON_PACKAGE_VERSION, schema: CURRENT_SCHEMA_VERSION }),
		STAMP_MODE,
	);
	return 0;
}
