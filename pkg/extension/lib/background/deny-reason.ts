export const REASON_MAX_CHARS = 300;

/** Shows control and format characters as \uXXXX escapes so they cannot hide or reorder text. */
export const escapeControlChars = (text: string): string =>
	text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** The sentence that adds the person's typed reason to a refusal; empty with no reason. */
export function denyReasonSuffix(reason: string | undefined): string {
	const text = escapeControlChars([...(reason?.trim() ?? "")].slice(0, REASON_MAX_CHARS).join(""));
	return text === "" ? "" : ` Reason from the user: "${text}"`;
}

/** What the agent is told when the person denies a site, before any reason. */
export const siteDenyText = (named: string): string =>
	`The user clicked Deny in the browser; the agent may not use ${named}. Nothing ran.`;
