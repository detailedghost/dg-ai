import type { Command } from "commander";
import { registerLazyRaw } from "../utils/lazy-command";

export function registerNotify(program: Command): void {
	registerLazyRaw(program, {
		name: "notify",
		description: "Show one desktop notice with a title and a body",
		load: () => import("../notify"),
	});
}
