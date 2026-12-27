const RULE = /^([^()]+?)\s*(?:\((.*)\))?$/s;

export interface ShellRuleDialect {
	tools: readonly string[];
	/** Qwen Code reading: a bare pattern is a prefix, `:*` works anywhere, and each ` *` can match nothing. */
	prefixStyle: boolean;
}

function wildcard(pattern: string, spacedStarIsOptional: boolean): RegExp {
	const source = pattern
		.split(spacedStarIsOptional ? /( ?\*)/ : /(\*)/)
		.map((part) =>
			part === " *" ? "(?: .*)?" : part === "*" ? ".*" : RegExp.escape(part),
		)
		.join("");
	return new RegExp(`^${source}$`, "s");
}

/** True when a permission rule of an agent app names the shell tool, with or without a pattern. */
export function namesShellTool(rule: unknown, { tools }: ShellRuleDialect): boolean {
	const tool = typeof rule === "string" ? RULE.exec(rule.trim())?.[1] : undefined;
	return tool !== undefined && tools.some((name) => wildcard(tool, false).test(name));
}

/** True when a permission rule of an agent app covers a shell command. */
export function shellRuleCovers(
	rule: unknown,
	command: string,
	dialect: ShellRuleDialect,
): boolean {
	if (typeof rule !== "string" || !namesShellTool(rule, dialect)) return false;
	const { prefixStyle } = dialect;
	const pattern = RULE.exec(rule.trim())?.[2]
		?.trim()
		.replace(prefixStyle ? /:\*/g : /:\*$/, " *");
	if (!pattern) return true;
	const star = pattern.indexOf("*");
	if (star >= 0)
		return wildcard(pattern, prefixStyle || star === pattern.length - 1).test(command);
	return command === pattern || (prefixStyle && command.startsWith(`${pattern} `));
}
