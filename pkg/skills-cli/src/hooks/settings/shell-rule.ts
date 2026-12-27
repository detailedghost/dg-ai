const RULE = /^([^()]+?)\s*(?:\((.*)\))?$/s;

export interface ShellRuleDialect {
	tools: readonly string[];
	/** Qwen Code reading: a bare pattern is a prefix, `:*` works anywhere, and each ` *` can match nothing. */
	prefixStyle: boolean;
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

function wildcard(parts: readonly string[]): RegExp {
	const source = parts
		.map((part) =>
			part === TAIL ? "(?: .*)?" : part === STAR ? ".*" : RegExp.escape(part),
		)
		.join("");
	return new RegExp(`^${source}$`, "s");
}

const toolOf = (rule: unknown): string | undefined =>
	typeof rule === "string" ? RULE.exec(rule.trim())?.[1] : undefined;

/** True when a permission rule of an agent app names the shell tool, with or without a pattern. */
export function namesShellTool(rule: unknown, { tools }: ShellRuleDialect): boolean {
	const tool = toolOf(rule);
	return tool !== undefined && tools.some((name) => wildcard(tool.split(/(\*)/)).test(name));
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

/** True when a permission rule of an agent app covers a shell command. */
export function shellRuleCovers(
	rule: unknown,
	command: string,
	dialect: ShellRuleDialect,
): boolean {
	const parts = shellParts(rule, dialect);
	return parts !== undefined && wildcard(parts).test(command);
}

/** True when a permission rule covers at least one command of the given shape. */
export function shellRuleCanCover(
	rule: unknown,
	shape: readonly CommandStep[],
	dialect: ShellRuleDialect,
): boolean {
	const parts = shellParts(rule, dialect);
	if (!parts) return false;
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
	}
	return at.has(shape.length);
}

/** True when dg cannot tell what a rule matches: a broken rule, an escape, or a `param:value` pattern. */
export function shellRuleIsUnclear(rule: unknown, dialect: ShellRuleDialect): boolean {
	const tool = toolOf(rule);
	if (typeof rule !== "string" || tool === undefined) return true;
	const pattern = RULE.exec(rule.trim())?.[2] ?? "";
	if (namesShellTool(rule, dialect)) return UNCLEAR.test(pattern);
	return dialect.tools.some((name) => name.toLowerCase() === tool.toLowerCase());
}
