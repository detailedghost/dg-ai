import type { PwExtRequest, PwExtVerb } from "./pw-ext-format";

export const PW_EXT_MAX_STEP_CHARS = 80;

const LABELLED = /^getBy(?:Text|Label|Placeholder|Title|AltText)\(\s*(["'])(.*?)\1/s;

const PHRASES: Record<PwExtVerb, string> = {
	current: "Reading the page address",
	snapshot: "Reading the page",
	screenshot: "Taking a screenshot",
	selection: "Reading the selection",
	console: "Reading the console",
	tools: "Listing page tools",
	tabs: "Listing tabs",
	count: "Counting elements",
	network: "Reading network activity",
	storage: "Reading page storage",
	open: "Opening a page",
	click: "Clicking an element",
	fill: "Filling a field",
	press: "Pressing a key",
	upload: "Uploading a file",
	call: "Calling a page tool",
	new: "Opening a page",
	select: "Switching tab",
	close: "Closing a tab",
	unmask: "Showing hidden values",
	dialog: "Answering a dialog",
	fetch: "Fetching data from the page",
	credential: "Saving a credential",
	"dg-site": "Asking the person",
	groups: "Listing kept tab groups",
	"go-back": "Going back",
	"go-forward": "Going forward",
	reload: "Reloading the page",
	hover: "Hovering over an element",
	dblclick: "Double-clicking an element",
	drag: "Dragging an element",
	mousedown: "Pressing the mouse button",
	mouseup: "Releasing the mouse button",
	mousemove: "Moving the pointer",
	mousewheel: "Scrolling",
	eval: "Running a page check",
	"tab-select": "Switching tab",
	resize: "Resizing the window",
	check: "Ticking a box",
	uncheck: "Clearing a box",
	type: "Typing in a field",
	keydown: "Pressing a key",
	keyup: "Releasing a key",
	"localstorage-set": "Writing page storage",
	"localstorage-delete": "Writing page storage",
	"localstorage-clear": "Clearing page storage",
	"sessionstorage-set": "Writing page storage",
	"sessionstorage-delete": "Writing page storage",
	"sessionstorage-clear": "Clearing page storage",
	trusted: "Turning on real input",
	pick: "Choosing an option",
	"webmcp-tools": "Listing page tools",
	"webmcp-call": "Calling a page tool",
};

const WITH_LABEL: Partial<Record<PwExtVerb, [verb: string, fallback: string]>> = {
	click: ["Clicking", "an element"],
	dblclick: ["Double-clicking", "an element"],
	hover: ["Hovering over", "an element"],
	fill: ["Filling", "a field"],
	type: ["Typing in", "a field"],
	check: ["Ticking", "a box"],
	uncheck: ["Clearing", "a box"],
};

function clean(text: string): string {
	return text.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
}

function hostOf(url: string | undefined): string | undefined {
	try {
		return url === undefined ? undefined : new URL(url).host || undefined;
	} catch {
		return undefined;
	}
}

/** A short plain-English line for a request, never a typed value. */
export function pwExtStep(request: PwExtRequest): string {
	const { verb } = request;
	let step = PHRASES[verb];
	const labelled = WITH_LABEL[verb];
	if (labelled) {
		const [lead, fallback] = labelled;
		const label = clean(LABELLED.exec(request.target ?? "")?.[2] ?? "");
		step = `${lead} ${label || (request.at ? "a point" : fallback)}`;
	} else if (verb === "open" || verb === "new") {
		const host = hostOf(request.url);
		if (host) step = `Opening ${host}`;
	} else if (verb === "close" && request.group) {
		step = "Closing the tab group";
	} else if (verb === "close" && request.keptKey !== undefined) {
		step = "Closing a kept tab group";
	} else if (verb === "close" && request.keptAll) {
		step = "Closing the kept tab groups";
	}
	return step.length > PW_EXT_MAX_STEP_CHARS ? `${step.slice(0, PW_EXT_MAX_STEP_CHARS - 1)}…` : step;
}
