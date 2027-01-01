import { isAbsolute, join } from "node:path";
import type { SettingsWriter } from "../types";
import { hookGroupsWriter } from "./claude";

/** Added to each Qwen Code entry, so that a failed hook blocks the command. */
export const QWEN_ENTRY = { onFailure: "block" } as const;

export const qwenWriter = (home: string, qwenHome?: string): SettingsWriter => {
	const dir = qwenHome && isAbsolute(qwenHome) ? qwenHome : join(home, ".qwen");
	return hookGroupsWriter(dir, join(dir, "settings.json"), (def) => def.matcher, QWEN_ENTRY);
};
