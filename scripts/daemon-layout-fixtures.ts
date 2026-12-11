import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { destOf, type MoveEntry, moveEntries, placeOf, sourcesOf } from "../pkg/common/src/node/layout";
import type { FixtureArea } from "./daemon-fixtures";

const ROOT = "/fixture";

const CASES = [
	{
		mode: "dg-home-set",
		env: {
			HOME: `${ROOT}/home`,
			DG_HOME: `${ROOT}/dg`,
			XDG_CONFIG_HOME: `${ROOT}/xdg/config`,
			XDG_DATA_HOME: `${ROOT}/xdg/data`,
			XDG_STATE_HOME: `${ROOT}/xdg/state`,
			XDG_CACHE_HOME: `${ROOT}/xdg/cache`,
		},
	},
	{
		mode: "dg-home-unset",
		env: {
			HOME: `${ROOT}/home`,
			XDG_CONFIG_HOME: `${ROOT}/xdg/config`,
			XDG_DATA_HOME: `${ROOT}/xdg/data`,
			XDG_STATE_HOME: `${ROOT}/xdg/state`,
			XDG_CACHE_HOME: `${ROOT}/xdg/cache`,
		},
	},
] as const;

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

export function layoutFixtureFiles(entries: readonly MoveEntry[] = moveEntries): Record<string, string> {
	const cases = CASES.map(({ mode, env }) => {
		const paths = resolveDgPaths({ env, platform: "linux", homeDir: env.HOME });
		return {
			mode,
			env,
			legacyHome: paths.legacyHome,
			entries: entries.map((entry) => ({
				name: entry.name,
				sources: sourcesOf(entry, paths.legacyHome),
				target: placeOf(entry, destOf(entry, paths, {})),
			})),
		};
	});
	return { "layout/entries.json": render({ root: ROOT, cases }) };
}

export const layoutArea: FixtureArea = {
	name: "layout",
	dirs: ["layout"],
	files: () => layoutFixtureFiles(),
};
