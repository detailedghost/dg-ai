import { PHI_HIDDEN } from "./phi-sites";

const refusedFor = (locators: string): string =>
	`This page is on a PHI site (${PHI_HIDDEN}), so a target here may not search by text, label, name or value. Use a ref${locators} or a CSS selector built from tags, #id, .class, :first-child, :last-child, :nth-child(n) and [id|name|type|role|data-testid=value]. Nothing ran.`;

export const PHI_TARGET_REFUSED = refusedFor(", getByRole('role'), getByTestId('id'),");

/** The refusal for a verb that takes no getBy locator. */
export const PHI_SELECTOR_REFUSED = refusedFor("");

const REF = /^(?:f\d+)?e\d+$/;
const TAG = "[A-Za-z][A-Za-z0-9-]*";
const IDENT = "[A-Za-z_][A-Za-z0-9_-]*";
const ATTRIBUTE = `\\[(?:id|name|type|role|data-testid)=(?:[A-Za-z0-9_-]+|"[^"\\\\\\r\\n\\f\\0]*"|'[^'\\\\\\r\\n\\f\\0]*')\\]`;
const PSEUDO = ":(?:first-child|last-child|first-of-type|last-of-type|nth-child\\([1-9][0-9]{0,3}\\)|nth-of-type\\([1-9][0-9]{0,3}\\))";
const SIMPLE = `(?:#${IDENT}|\\.${IDENT}|${ATTRIBUTE}|${PSEUDO})`;
const COMPOUND = `(?:${TAG}${SIMPLE}*|${SIMPLE}+)`;
const COMPLEX = `${COMPOUND}(?:(?:\\s*[>+~]\\s*|\\s+)${COMPOUND})*`;
const SELECTOR = new RegExp(`^\\s*${COMPLEX}(?:\\s*,\\s*${COMPLEX})*\\s*$`);
const LOCATOR = /^getBy(?:Role|TestId)\(\s*(['"])[A-Za-z0-9_-]+\1\s*\)(?:\.(?:first|last)\(\)|\.nth\(\d+\))?$/;
const MAX_CHARS = 512;

/** True when a target cannot search a page by text or value. */
export function isPhiSafeTarget(target: string): boolean {
	if (target.length === 0 || target.length > MAX_CHARS) return false;
	return REF.test(target) || LOCATOR.test(target) || SELECTOR.test(target);
}

export const PHI_PICK_REFUSED = `pw --ext pick finds an option by its text, so a PHI site (${PHI_HIDDEN}) refuses it. Nothing ran.`;

/** The refusal for a verb with these targets on a PHI page, or undefined. */
export function phiLookupRefusal(targets: readonly (string | undefined)[], { byValue = false, selectorsOnly = false }: { byValue?: boolean; selectorsOnly?: boolean } = {}): string | undefined {
	if (byValue) return PHI_PICK_REFUSED;
	const safe = targets.every((target) => target === undefined || (isPhiSafeTarget(target) && !(selectorsOnly && LOCATOR.test(target))));
	if (safe) return undefined;
	return selectorsOnly ? PHI_SELECTOR_REFUSED : PHI_TARGET_REFUSED;
}

export const PHI_CREDENTIAL_REFUSED = `pw --ext credential save reads a key of the page's own storage, so a PHI site (${PHI_HIDDEN}) refuses the local and session sources. Nothing was saved.`;
