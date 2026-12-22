import type { Command } from "commander";
import { registerLazyRaw } from "../utils/lazy-command";

/** Registers `dg track`. The native front door runs the real command. */
export function registerTrack(program: Command): void {
	registerLazyRaw(program, {
		name: "track",
		description: "Watch RSS and Atom feeds and notify a bot of new entries",
		load: () => import("../track/main"),
	});
}
