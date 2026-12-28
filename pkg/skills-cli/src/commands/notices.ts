import type { Command } from "commander";
import { registerLazyRaw } from "../utils/lazy-command";

export function registerNotices(program: Command): void {
	registerLazyRaw(program, {
		name: "notices",
		description: "Print the third-party license notices",
		load: () => import("../notices"),
	});
}
