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
