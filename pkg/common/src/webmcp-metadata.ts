const HEADER = /^[﻿\s]*\/\/\s*==WebMcpScript==[ \t]*\r?\n((?:\/\/.*\r?\n?)*?)\/\/\s*==\/WebMcpScript==/;
const DIRECTIVE = /^\/\/\s*@(\w+)[ \t]+(\S.*?)\s*$/;
const TOOL_NAME = /\bname\s*:\s*(["'`])(dg_[a-z0-9]+_[a-z0-9_]+)\1/g;

export type WebMcpMetadata = { name?: string; matches: string[] };

/** Reads @name and @match lines from a `// ==WebMcpScript==` block at the top of the code. */
export function parseWebMcpMetadata(code: string): WebMcpMetadata {
	const block = HEADER.exec(code)?.[1];
	const metadata: WebMcpMetadata = { matches: [] };
	if (block === undefined) return metadata;
	for (const line of block.split(/\r?\n/)) {
		const directive = DIRECTIVE.exec(line);
		if (directive?.[1] === "name" && metadata.name === undefined) metadata.name = directive[2];
		else if (directive?.[1] === "match") metadata.matches.push(directive[2] as string);
	}
	return metadata;
}

/** The distinct dg_<site>_<verb> names that a script spells out as tool name values. */
export function declaredToolNames(code: string): string[] {
	return [...new Set([...code.matchAll(TOOL_NAME)].map((found) => found[2] as string))];
}
