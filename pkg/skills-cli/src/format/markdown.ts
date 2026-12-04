import type { Token, Tokens } from "marked";
import { isInlineBlock, itemBlocks, listMarkerStart, parseBlocks } from "./blocks";

const trimLines = (text: string): string =>
	text
		.split("\n")
		.map((line, index, lines) => (index < lines.length - 1 && /\S {2,}$/.test(line) ? `${line.trimEnd()}\\` : line.trimEnd()))
		.join("\n");

function codeLines(code: Tokens.Code): string {
	return code.codeBlockStyle === "indented"
		? code.text.replace(/\n+$/, "").split("\n").map((line) => `    ${line}`.trimEnd()).join("\n")
		: code.raw.replace(/^\n+/, "").trimEnd();
}

function listLines(list: Tokens.List, indent: string): string[] {
	const start = listMarkerStart(list);
	return list.items.flatMap((item, index) => {
		const marker = list.ordered ? `${start + index}.` : "-";
		const childIndent = indent + " ".repeat(list.ordered ? marker.length + 1 : 2);
		const lines: string[] = [];
		let first = true;
		for (const token of itemBlocks(item)) {
			if (token.type === "list") {
				if (first) lines.push(`${indent}${marker}`);
				first = false;
				lines.push(...listLines(token as Tokens.List, childIndent));
				continue;
			}
			if (!first) lines.push("");
			const text = isInlineBlock(token) ? trimLines(token.text.trim()) : token.type === "code" ? codeLines(token as Tokens.Code) : trimLines(token.raw.trim());
			text.split("\n").forEach((line, row) => {
				lines.push(first && row === 0 ? `${indent}${marker} ${line}` : `${childIndent}${line}`);
			});
			first = false;
		}
		return first ? [`${indent}${marker}`, ...lines] : lines;
	});
}

function block(token: Token): string {
	switch (token.type) {
		case "heading":
			return `${"#".repeat((token as Tokens.Heading).depth)} ${(token as Tokens.Heading).text.trim().replace(/\s*\n\s*/g, " ").replace(/#+$/, "\\$&")}`;
		case "paragraph":
			return trimLines((token as Tokens.Paragraph).text.trim());
		case "list":
			return listLines(token as Tokens.List, "").join("\n");
		case "code":
			return token.raw.trimEnd();
		default:
			return trimLines(token.raw.trim());
	}
}

/** Re-emits Markdown with dash bullets, two-space nesting, trimmed lines and one blank line between blocks. */
export function toMarkdown(source: string): string {
	const text = parseBlocks(source).map(block).join("\n\n");
	return text ? `${text}\n` : "";
}
