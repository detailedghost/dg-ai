const RULE = /^([^()]+)(?:\((.*)\))?$/s;

export interface ShellRuleDialect {
	tools: readonly string[];
	/** Qwen Code reading: a bare pattern is a prefix, `:*` works anywhere, and each ` *` can match nothing. */
	prefixStyle: boolean;
	/** The app replaces `$NAME` in its settings, so the rule can become another one. */
	expandsVariables: boolean;
}

/** One character of a command, or a run of one or more characters. */
export interface CommandStep {
	chars: RegExp;
	repeats: boolean;
}

const STAR = "*";
const TAIL = " *";
const UNCLEAR =
	/\\|^\s*\w+\s*:(?!\*$)|^\s*(?:timeout|description|run_in_background|dangerouslyDisableSandbox)\s*:/;

export const literalSteps = (text: string): CommandStep[] =>
	[...text].map((char) => ({ chars: new RegExp(`^${RegExp.escape(char)}$`), repeats: false }));

/** Reads all places of the shape at the same time, so many wildcards cannot make it slow. */
function matches(parts: readonly string[], shape: readonly CommandStep[]): boolean {
	const read = (at: ReadonlySet<number>, char: string) =>
		new Set(
			[...at].flatMap((index) => {
				const step = shape[index];
				if (!step?.chars.test(char)) return [];
				return step.repeats ? [index, index + 1] : [index + 1];
			}),
		);
	const places = [...shape.keys(), shape.length];
	const readAny = (at: ReadonlySet<number>) => {
		const first = Math.min(...at);
		return new Set(places.filter((index) => index >= first));
	};
	let at: ReadonlySet<number> = new Set([0]);
	for (const part of parts) {
		if (part === STAR) at = readAny(at);
		else if (part === TAIL) at = new Set([...at, ...readAny(read(at, " "))]);
		else for (const char of part) at = read(at, char);
		if (at.size === 0) return false;
	}
	return at.has(shape.length);
}

const toolOf = (rule: unknown): string | undefined =>
	typeof rule === "string" ? RULE.exec(rule.trim())?.[1]?.trimEnd() : undefined;

/** True when a permission rule of an agent app names the shell tool, with or without a pattern. */
export function namesShellTool(rule: unknown, { tools }: ShellRuleDialect): boolean {
	const tool = toolOf(rule);
	return tool !== undefined && tools.some((name) => matches(tool.split(/(\*)/), literalSteps(name)));
}

/** The pattern of a shell rule in literal and wildcard parts; undefined for a rule of another tool. */
function shellParts(rule: unknown, dialect: ShellRuleDialect): string[] | undefined {
	if (typeof rule !== "string" || !namesShellTool(rule, dialect)) return undefined;
	const { prefixStyle } = dialect;
	const pattern = RULE.exec(rule.trim())?.[2]
		?.trim()
		.replace(prefixStyle ? /:\*/g : /:\*$/, TAIL);
	if (!pattern) return [STAR];
	const star = pattern.indexOf(STAR);
	if (star < 0) return prefixStyle ? [pattern, TAIL] : [pattern];
	return pattern.split(prefixStyle || star === pattern.length - 1 ? /( ?\*)/ : /(\*)/);
}

/** True when a permission rule covers at least one command of the given shape. */
export function shellRuleCanCover(
	rule: unknown,
	shape: readonly CommandStep[],
	dialect: ShellRuleDialect,
): boolean {
	const parts = shellParts(rule, dialect);
	return parts !== undefined && matches(parts, shape);
}

/** True when a permission rule of an agent app covers a shell command. */
export const shellRuleCovers = (
	rule: unknown,
	command: string,
	dialect: ShellRuleDialect,
): boolean => shellRuleCanCover(rule, literalSteps(command), dialect);

/** True when dg cannot tell what a rule matches: a broken rule, an escape, a `param:value` pattern, or a variable. */
export function shellRuleIsUnclear(rule: unknown, dialect: ShellRuleDialect): boolean {
	const tool = toolOf(rule);
	if (typeof rule !== "string" || tool === undefined) return true;
	if (dialect.expandsVariables && rule.includes("$")) return true;
	const pattern = RULE.exec(rule.trim())?.[2] ?? "";
	if (namesShellTool(rule, dialect)) return UNCLEAR.test(pattern);
	return dialect.tools.some((name) => name.toLowerCase() === tool.toLowerCase());
}
