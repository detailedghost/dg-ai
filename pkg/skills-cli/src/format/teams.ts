import type { Token, Tokens } from "marked";
import { isInlineBlock, listMarkerStart, parseBlocks } from "./blocks";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const SAFE_HREF = /^(?:https?:|mailto:)/i;

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);

function inline(tokens: Token[] | undefined): string {
	return (tokens ?? []).map(span).join("");
}

function span(token: Token): string {
	const nested = "tokens" in token ? (token.tokens as Token[] | undefined) : undefined;
	switch (token.type) {
		case "strong":
			return `<b>${inline(nested)}</b>`;
		case "em":
			return `<i>${inline(nested)}</i>`;
		case "del":
			return `<s>${inline(nested)}</s>`;
		case "codespan":
			return `<code>${escapeHtml((token as Tokens.Codespan).text)}</code>`;
		case "link": {
			const { href } = token as Tokens.Link;
			const label = inline(nested);
			return SAFE_HREF.test(href) ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
		}
		case "br":
			return "<br>";
		default:
			return nested ? inline(nested) : escapeHtml((token as Tokens.Text).text ?? token.raw);
	}
}

function list(token: Tokens.List): string {
	const tag = token.ordered ? "ol" : "ul";
	const start = listMarkerStart(token);
	const attr = token.ordered && start !== 1 ? ` start="${start}"` : "";
	const items = token.items.map((item) => {
		const body = item.tokens
			.map((child) => (child.type === "list" ? list(child as Tokens.List) : isInlineBlock(child) ? inline(child.tokens) : block(child)))
			.join("");
		return `<li>${body}</li>`;
	});
	return `<${tag}${attr}>${items.join("")}</${tag}>`;
}

function block(token: Token): string {
	switch (token.type) {
		case "heading": {
			const { depth, tokens } = token as Tokens.Heading;
			return `<h${depth}>${inline(tokens)}</h${depth}>`;
		}
		case "paragraph":
			return `<p>${inline((token as Tokens.Paragraph).tokens)}</p>`;
		case "list":
			return list(token as Tokens.List);
		case "code":
			return `<pre><code>${escapeHtml((token as Tokens.Code).text)}</code></pre>`;
		case "blockquote":
			return `<blockquote>${(token as Tokens.Blockquote).tokens.map(block).join("")}</blockquote>`;
		case "hr":
			return "<hr>";
		default:
			return `<p>${escapeHtml(token.raw.trim())}</p>`;
	}
}

/** Converts Markdown to an escaped HTML fragment for Teams. */
export function toTeamsHtml(source: string): string {
	return parseBlocks(source).map(block).join("\n");
}
