import { Lexer, type Token, type Tokens } from "marked";

export function parseBlocks(source: string): Token[] {
	return Lexer.lex(source.replace(/\r\n?/g, "\n")).filter((token) => token.type !== "space");
}

export function listMarkerStart(list: Tokens.List): number {
	return typeof list.start === "number" ? list.start : 1;
}

export function isInlineBlock(token: Token): token is Tokens.Text | Tokens.Paragraph {
	return token.type === "text" || token.type === "paragraph";
}

/** Item content without blank tokens; a leading checkbox joins the text that follows it. */
export function itemBlocks(item: Tokens.ListItem): Token[] {
	const [first, second, ...rest] = item.tokens.filter((token) => token.type !== "space");
	if (first?.type === "checkbox" && second && isInlineBlock(second))
		return [{ ...second, text: `${first.raw}${second.text}`, tokens: [first, ...(second.tokens ?? [])] }, ...rest];
	return [first, second, ...rest].filter((token): token is Token => token !== undefined);
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
		if (name.startsWith("#")) {
			const code = name[1]?.toLowerCase() === "x" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
			return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		}
		return NAMED_ENTITIES[name.toLowerCase()] ?? match;
	});
}

export function withoutDefinitions(tokens: Token[]): Token[] {
	return tokens.filter((token) => token.type !== "def");
}
