const RULE = /^([^()]+?)\s*(?:\((.*)\))?$/s;

export interface ShellRuleDialect {
	tools: readonly string[];
	/** A pattern with no wildcard also matches the command with more arguments. */
	bareIsPrefix: boolean;
}

const globMatches = (glob: string, text: string): boolean =>
	new RegExp(`^${glob.split("*").map(RegExp.escape).join(".*")}$`, "s").test(text);

/** True when a permission rule of an agent app covers a shell command. */
export function shellRuleCovers(
	rule: unknown,
	command: string,
	{ tools, bareIsPrefix }: ShellRuleDialect,
): boolean {
	const match = typeof rule === "string" ? RULE.exec(rule.trim()) : null;
	const tool = match?.[1];
	if (tool === undefined || !tools.some((name) => globMatches(tool, name))) return false;
	const pattern = match?.[2]?.trim();
	if (!pattern) return true;
	if (pattern.endsWith(":*")) return command.startsWith(pattern.slice(0, -2));
	if (pattern.includes("*")) return globMatches(pattern, command);
	return command === pattern || (bareIsPrefix && command.startsWith(`${pattern} `));
}
