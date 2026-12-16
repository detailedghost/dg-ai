import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createEmitter } from "../native/tests/fixture-support";

export const DAEMON_FIXTURE_DIR = join(import.meta.dir, "..", "pkg", "common", "fixtures", "daemon");

export type FixtureArea = {
	name: string;
	dirs: readonly string[];
	files(): Promise<Record<string, string>> | Record<string, string>;
};

type AreaEntry =
	| { name: string; load: () => Promise<FixtureArea> }
	| { name: string; run: (root: string, check: boolean) => Promise<number> };

const AREAS: ReadonlyArray<AreaEntry> = [
	{ name: "core", load: async () => (await import("./daemon-core-fixtures")).coreArea },
	{ name: "store", load: async () => (await import("./daemon-store-fixtures")).storeArea },
	{ name: "layout", load: async () => (await import("./daemon-layout-fixtures")).layoutArea },
	{ name: "wire", load: async () => (await import("./daemon-wire-fixtures")).wireArea },
	{ name: "wire-pw-ext", load: async () => (await import("./daemon-wire-fixtures")).wirePwExtArea },
	{ name: "wire-relay", load: async () => (await import("./daemon-wire-fixtures")).wireRelayArea },
	{ name: "wire-url", load: async () => (await import("./daemon-wire-fixtures")).wireUrlArea },
	{ name: "wire-proto-inbox", load: async () => (await import("./daemon-wire-fixtures")).wireProtoInboxArea },
	{ name: "http", load: async () => (await import("./daemon-http-fixtures")).httpArea },
	{ name: "ws", load: async () => (await import("./daemon-ws-fixtures")).wsArea },
	{ name: "cli", load: async () => (await import("./daemon-cli-fixtures")).cliArea },
	{ name: "credentials", load: async () => (await import("./daemon-credentials-fixtures")).credentialsArea },
	{ name: "relay", load: async () => (await import("./daemon-relay-fixtures")).relayArea },
	{ name: "assets", load: async () => (await import("./daemon-assets-fixtures")).assetsArea },
	{ name: "jobs", load: async () => (await import("./daemon-jobs-fixtures")).jobsArea },
	{ name: "dispatch-overwatch", load: async () => (await import("./daemon-dispatch-fixtures")).dispatchOverwatchArea },
	{
		name: "help",
		run: async (root, check) =>
			(await import("./daemon-help-fixtures")).runHelpFixtures({ check, fixtureDir: join(root, "help") }),
	},
	{
		name: "commands",
		run: async (root, check) =>
			(await import("./daemon-commands-fixtures")).runCommandsFixtures({
				check,
				fixtureDir: join(root, "commands"),
				autostartDir: join(root, "autostart"),
			}),
	},
];

const owned = (name: string): boolean => name.endsWith(".json");

export const AREA_NAMES: readonly string[] = AREAS.map((entry) => entry.name);

export async function runAreas(root: string, check: boolean, only: readonly string[] = []): Promise<number> {
	const unknown = only.filter((name) => !AREA_NAMES.includes(name));
	if (unknown.length > 0) {
		console.error(`unknown fixture area: ${unknown.join(", ")} (known: ${AREA_NAMES.join(", ")})`);
		return 2;
	}
	for (const entry of AREAS) {
		if (only.length > 0 && !only.includes(entry.name)) continue;
		if ("run" in entry) {
			const code = await entry.run(root, check);
			if (code !== 0) return code;
			continue;
		}
		const area = await entry.load();
		const files = await area.files();
		for (const dir of area.dirs) {
			const target = join(root, dir);
			if (!existsSync(target)) {
				if (check) {
					console.error(`stale fixtures: ${dir} (missing); run bun scripts/daemon-fixtures.ts`);
					return 1;
				}
				mkdirSync(target, { recursive: true });
			}
			const emitter = createEmitter(target, check, owned);
			for (const [name, text] of Object.entries(files)) {
				if (dirname(name) === dir) emitter.emit(name.slice(dir.length + 1), text);
			}
			emitter.finish(`run bun scripts/daemon-fixtures.ts (area ${entry.name})`);
		}
		for (const name of Object.keys(files)) {
			if (!area.dirs.includes(dirname(name))) throw new Error(`area ${entry.name} wrote outside its dirs: ${name}`);
		}
	}
	if (check) console.log(only.length > 0 ? `daemon fixtures up to date (area ${only.join(", ")})` : "daemon fixtures up to date");
	return 0;
}

if (import.meta.main) {
	const at = process.argv.indexOf("--dir");
	const root = at >= 0 ? (process.argv[at + 1] ?? DAEMON_FIXTURE_DIR) : DAEMON_FIXTURE_DIR;
	const only = process.argv.flatMap((arg, index) => (arg === "--area" ? [process.argv[index + 1] ?? ""] : []));
	process.exit(await runAreas(root, process.argv.includes("--check"), only));
}
