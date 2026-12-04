import { decodeHTMLStrict } from "entities";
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

export function decodeEntities(text: string): string {
	return decodeHTMLStrict(text);
}

export function withoutDefinitions(tokens: Token[]): Token[] {
	return tokens.filter((token) => token.type !== "def");
}
