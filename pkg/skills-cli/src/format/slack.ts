import type { Token, Tokens } from "marked";
import { isInlineBlock, itemBlocks, listMarkerStart, parseBlocks, withoutDefinitions } from "./blocks";

function inline(tokens: Token[] | undefined, bold = true): string {
	return (tokens ?? []).map((token) => span(token, bold)).join("");
}

function span(token: Token, bold: boolean): string {
	const nested = "tokens" in token ? (token.tokens as Token[] | undefined) : undefined;
	switch (token.type) {
		case "strong":
			return bold ? `*${inline(nested)}*` : inline(nested, false);
		case "em":
			return `_${inline(nested, bold)}_`;
		case "del":
			return `~${inline(nested, bold)}~`;
		case "codespan":
			return `\`${(token as Tokens.Codespan).text}\``;
		case "link": {
			const { href } = token as Tokens.Link;
			const label = inline(nested, bold);
			return label && label !== href ? `<${href}|${label}>` : `<${href}>`;
		}
		case "image": {
			const { href, text } = token as Tokens.Image;
			return text ? `<${href}|${text}>` : `<${href}>`;
		}
		case "br":
			return "\n";
		case "checkbox":
			return (token as Tokens.Checkbox).checked ? "\u2611 " : "\u2610 ";
		case "html":
			return (token as Tokens.HTML).text;
		default:
			return nested ? inline(nested, bold) : ((token as Tokens.Text).text ?? token.raw);
	}
}

function listLines(list: Tokens.List, depth: number): string[] {
	const start = listMarkerStart(list);
	const indent = " ".repeat(4 * depth);
	return list.items.flatMap((item, index) => {
		const marker = list.ordered ? `${start + index}.` : depth === 0 ? "•" : "◦";
		const lines: string[] = [];
		let first = true;
		for (const token of itemBlocks(item)) {
			if (token.type === "list") {
				if (first) lines.push(`${indent}${marker}`);
				first = false;
				lines.push(...listLines(token as Tokens.List, depth + 1));
				continue;
			}
			const text = isInlineBlock(token) ? inline(token.tokens) : block(token);
			text.split("\n").forEach((line, row) => {
				lines.push(first && row === 0 ? `${indent}${marker} ${line}` : `${indent}  ${line}`);
			});
			first = false;
		}
		return first ? [`${indent}${marker}`, ...lines] : lines;
	});
}

function block(token: Token): string {
	switch (token.type) {
		case "heading":
			return `*${inline((token as Tokens.Heading).tokens, false)}*`;
		case "paragraph":
			return inline((token as Tokens.Paragraph).tokens);
		case "list":
			return listLines(token as Tokens.List, 0).join("\n");
		case "code":
			return `\`\`\`\n${(token as Tokens.Code).text.replace(/\n+$/, "")}\n\`\`\``;
		case "blockquote":
			return (token as Tokens.Blockquote).tokens
				.map(block)
				.join("\n")
				.split("\n")
				.map((line) => `> ${line}`)
				.join("\n");
		default:
			return token.raw.trim();
	}
}

/** Converts Markdown to Slack mrkdwn text. */
export function toSlack(source: string): string {
	const text = withoutDefinitions(parseBlocks(source)).map(block).join("\n\n");
	return text ? `${text}\n` : "";
}
