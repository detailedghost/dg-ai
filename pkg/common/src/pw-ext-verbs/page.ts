import { fail, requireOneOf, requireRecord, requireString } from "../assert";
import { requireTabId } from "../pw-ext-limits";
import data from "../../data/pw-ext-verbs.json" with { type: "json" };

export type PageVerb = "eval" | "tab-select" | "resize";

export const VERBS = data.page.verbs as readonly PageVerb[];

export const EVAL_MAX_BYTES: number = data.page.constants.EVAL_MAX_BYTES;
export const RESIZE_MIN: number = data.page.constants.RESIZE_MIN;
export const RESIZE_MAX: number = data.page.constants.RESIZE_MAX;

export type PageRequest =
	| { verb: "eval"; expression: string; tabId?: number }
	| { verb: "tab-select"; tabId: number }
	| { verb: "resize"; width: number; height: number; tabId?: number };

export type PageResult = { ok: true; data: { text: string } } | { ok: false; error: string };

const FIELDS: Readonly<Record<string, readonly string[]>> = data.page.allowedKeys;

function requireSize(value: unknown, path: string): asserts value is number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < RESIZE_MIN || value > RESIZE_MAX)
		fail(`${path} must be a whole number between ${RESIZE_MIN} and ${RESIZE_MAX}`);
}

export function validate(value: unknown): PageRequest {
	const path = "pw-ext page request";
	requireRecord(value, path);
	requireOneOf(value.verb, `${path}.verb`, VERBS);
	const verb = value.verb;
	for (const key of Object.keys(value))
		if (!(FIELDS[verb] ?? []).includes(key)) fail(`${path} has unknown field "${key}"`);
	if (verb === "tab-select") {
		requireTabId(value.tabId, path);
		return { verb, tabId: value.tabId };
	}
	if (value.tabId !== undefined) requireTabId(value.tabId, path);
	const tab = value.tabId === undefined ? {} : { tabId: value.tabId };
	if (verb === "eval") {
		requireString(value.expression, `${path}.expression`, { nonEmpty: true });
		if (new TextEncoder().encode(value.expression).length > EVAL_MAX_BYTES)
			fail(`${path}.expression is too long`);
		return { verb, expression: value.expression, ...tab };
	}
	requireSize(value.width, `${path}.width`);
	requireSize(value.height, `${path}.height`);
	return { verb, width: value.width, height: value.height, ...tab };
}
