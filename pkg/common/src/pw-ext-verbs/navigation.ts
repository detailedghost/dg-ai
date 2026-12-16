import { fail, requireOneOf, requireRecord } from "../assert";
import { requireTabId } from "../pw-ext-limits";
import data from "../../data/pw-ext-verbs.json" with { type: "json" };

export type NavigationVerb = "go-back" | "go-forward" | "reload";

export const VERBS = data.navigation.verbs as readonly NavigationVerb[];

const ALLOWED_KEYS: Readonly<Record<string, readonly string[]>> = data.navigation.allowedKeys;

export type NavigationRequest = { verb: NavigationVerb; tabId?: number };

export type NavigationResult = { ok: true; data: { text: string } } | { ok: false; error: string };

export function validate(value: unknown): NavigationRequest {
	const path = "pw-ext navigation request";
	requireRecord(value, path);
	requireOneOf(value.verb, `${path}.verb`, VERBS);
	for (const key of Object.keys(value)) if (!(ALLOWED_KEYS[value.verb] ?? []).includes(key)) fail(`${path} has unknown field "${key}"`);
	if (value.tabId === undefined) return { verb: value.verb };
	requireTabId(value.tabId, path);
	return { verb: value.verb, tabId: value.tabId };
}
