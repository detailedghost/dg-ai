import { fail, requireRecord, requireString } from "../assert";
import { PW_EXT_MAX_TARGET_BYTES, requireTabId } from "../pw-ext-limits";

export const VERBS = ["hover", "dblclick", "drag", "mousedown", "mouseup", "mousemove", "mousewheel"] as const;
export type PointerVerb = (typeof VERBS)[number];

export const POINTER_BUTTONS = ["left", "middle", "right"] as const;
export type PointerButton = (typeof POINTER_BUTTONS)[number];

export const POINTER_MAX_COORD = 100_000;

type Base = { tabId?: number };
type Trusted = { trusted?: true };
export type PointerRequest =
	| (Base & Trusted & { verb: "hover" | "dblclick"; target?: string; at?: [number, number] })
	| (Base & { verb: "drag"; target: string; to: string })
	| (Base & { verb: "mousemove"; x: number; y: number })
	| (Base & { verb: "mousedown" | "mouseup"; button?: PointerButton })
	| (Base & Trusted & { verb: "mousewheel"; dx: number; dy: number; target?: string; at?: [number, number] });

export type PointerResult = { detail: string } | { error: string };

const KEYS: Record<PointerVerb, readonly string[]> = {
	hover: ["verb", "tabId", "target", "trusted", "at"],
	dblclick: ["verb", "tabId", "target", "trusted", "at"],
	drag: ["verb", "tabId", "target", "to"],
	mousemove: ["verb", "tabId", "x", "y"],
	mousedown: ["verb", "tabId", "button"],
	mouseup: ["verb", "tabId", "button"],
	mousewheel: ["verb", "tabId", "dx", "dy", "target", "trusted", "at"],
};

function requireTarget(value: unknown, path: string): void {
	requireString(value, path, { nonEmpty: true });
	if (new TextEncoder().encode(value).length > PW_EXT_MAX_TARGET_BYTES)
		fail(`${path} exceeds ${PW_EXT_MAX_TARGET_BYTES} bytes`);
}

function requireCoord(value: unknown, path: string, min: number): void {
	if (!Number.isFinite(value) || (value as number) < min || (value as number) > POINTER_MAX_COORD)
		fail(`${path} must be a number from ${min} to ${POINTER_MAX_COORD}`);
}

/** Validates a position in CSS pixels of the top viewport; it is aimed at with trusted input and replaces the target. */
export function requireAt(request: Record<string, unknown>, path: string): void {
	if (request.at === undefined) return;
	if (request.trusted !== true) fail(`${path}.at needs trusted`);
	if (request.target !== undefined) fail(`${path}.at takes no target`);
	const at = request.at;
	if (!Array.isArray(at) || at.length !== 2 || at.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > POINTER_MAX_COORD))
		fail(`${path}.at must be two numbers from 0 to ${POINTER_MAX_COORD}`);
}

export function validate(request: unknown): PointerRequest {
	requireRecord(request, "request");
	const verb = request.verb;
	if (!(VERBS as readonly unknown[]).includes(verb)) fail(`request.verb must be one of ${VERBS.join(", ")}`);
	const allowed = KEYS[verb as PointerVerb];
	for (const key of Object.keys(request)) if (!allowed.includes(key)) fail(`request.${key} is not used by ${String(verb)}`);
	if (request.tabId !== undefined) requireTabId(request.tabId, "request");
	if (request.trusted !== undefined && request.trusted !== true) fail("request.trusted must be true when set");
	requireAt(request, "request");
	switch (verb as PointerVerb) {
		case "hover":
		case "dblclick":
			if (request.at === undefined) requireTarget(request.target, "request.target");
			break;
		case "drag":
			requireTarget(request.target, "request.target");
			requireTarget(request.to, "request.to");
			break;
		case "mousemove":
			requireCoord(request.x, "request.x", 0);
			requireCoord(request.y, "request.y", 0);
			break;
		case "mousedown":
		case "mouseup":
			if (request.button !== undefined && !(POINTER_BUTTONS as readonly unknown[]).includes(request.button))
				fail(`request.button must be one of ${POINTER_BUTTONS.join(", ")}`);
			break;
		case "mousewheel":
			requireCoord(request.dx, "request.dx", -POINTER_MAX_COORD);
			requireCoord(request.dy, "request.dy", -POINTER_MAX_COORD);
			if (request.target !== undefined) requireTarget(request.target, "request.target");
			break;
	}
	return request as PointerRequest;
}
