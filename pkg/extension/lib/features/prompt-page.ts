import type { ApprovalRequest } from "@/lib/background/approval";
import { escapeControlChars, REASON_MAX_CHARS, denyReasonSuffix, siteDenyText } from "@/lib/background/deny-reason";
import { type AnswerDuration, type AnswerScope, type GrantAnswer, REMEMBER_MS } from "@/lib/background/grant-store";
import type { DgSiteRequest, PromptRequest, SiteAllowRequest } from "@/lib/background/site-allow-prompt";
import { PHI_ALLOWANCE_LABELS } from "@/lib/phi-allowance-messages";
import { button, element } from "./dom";

type CardChoice = GrantAnswer["choice"];
type Card = { choice: CardChoice; title: string; hint: string };

export type PromptView = {
	title: string;
	subject: string;
	intro?: string;
	lines: string[];
	cards: readonly Card[];
	durations: boolean;
	groupAvailable: boolean;
	denyText?: string;
	where?: string;
	/** The addresses where an allowance lets agents read a PHI page. */
	readable?: readonly string[];
	sessionEnd: string;
	/** False hides the reason box, because the agent gets a fixed refusal. */
	reasons?: false;
	/** The one line that says what Confirm does; it replaces the scope and remember text. */
	rule?: string;
	/** A box that only the person can tick; it travels as `always` on Confirm. */
	always?: string;
};

const ALLOW_CARD: Card = { choice: "allow", title: "Allow", hint: "Full access to this site." };
const READ_CARD: Card = {
	choice: "read",
	title: "Allow read-only",
	hint: "Open pages and read them. No clicks, typing, uploads, eval or fetch. The agent can open each address on this site with your sign-in.",
};
const PHI_CARD: Card = {
	choice: "phi",
	title: "Allow (PHI: no page reads)",
	hint: "Open, click and type. No snapshots, screenshots, selection, console, count, network, storage, fetch, call, tools or eval.",
};

const EVERYTHING = `"${PHI_ALLOWANCE_LABELS.all}"`;

const phiCard = (readable: readonly string[]): Card =>
	readable.length === 0
		? PHI_CARD
		: { choice: "phi", title: "Allow (PHI)", hint: `Open, click and type. ${EVERYTHING} is on in the DeeGee popup for ${readable.join(", ")}, so agents can read the page there until it ends. No page reads on the rest of the site.` };

const CHIPS = ["Wrong account", "Ask me first", "Not this site"] as const;
const ARGS_PREFIX = "Args: ";
const ARGS_COLLAPSED_ROWS = 3;
const FIELD_LINE = /^([A-Z][A-Za-z ]{0,24}): (.+)$/;

export function siteAllowView(request: SiteAllowRequest): PromptView {
	const named = request.named ?? request.siteKey;
	const readable = request.readable ?? [];
	return {
		title: "Allow the agent on this site?",
		subject: named,
		intro:
			request.marked === true
				? "You flagged this site as PHI. To let agents read it, use the DeeGee popup. The agent opens and uses pages on this site in its tab group in the active window."
				: "The agent opens and uses pages on this site in its tab group in the active window.",
		lines: [],
		cards: [
			...(request.marked === true ? [] : [ALLOW_CARD, ...(request.need === "full" ? [] : [READ_CARD])]),
			phiCard(readable),
			{ choice: "deny", title: "Deny", hint: "The agent gets an error that names this site." },
		],
		durations: true,
		groupAvailable: request.groupAvailable === true,
		denyText: siteDenyText(named),
		where: named,
		readable,
		sessionEnd: "this dg session",
	};
}

const askerLines = (request: DgSiteRequest): string[] => [`Agent: ${request.agent}`, `Browser session: ${request.browserSession}`];

const DG_BROWSER_LINE = "This is for the browser that dg opens.";

export function dgSiteView(request: DgSiteRequest): PromptView {
	const deny: Card = { choice: "deny", title: "No", hint: "Nothing changes. The agent gets a fixed refusal." };
	if (request.kind === "login") {
		const site = request.site ?? request.siteKey;
		return {
			title: "Use a shared login in the browser that dg opens?",
			subject: site,
			intro: `${DG_BROWSER_LINE} ${site} shares a login with ${request.siteKey}, a site on your PHI list. Use it here? The browser ("${request.browserSession}") can send that login to ${site} only, not to any other site below the same parent domain. Agents do not get its value from dg, but a script on an allowed or approved page can read a login cookie that has no HttpOnly mark. The Yes is for this agent; while another agent in this browser has its own Yes for ${site}, a Stop of one agent leaves the login in the browser for the other. Default: No.`,
			lines: askerLines(request),
			cards: [deny, { choice: "allow", title: "Yes, use the login", hint: "It works on that site only, until the browser closes or opens again, or you click Stop. If a listed site is open in this browser, the browser opens again and that closes its tabs." }],
			durations: false,
			groupAvailable: false,
			sessionEnd: "the browser closes",
			reasons: false,
			rule: `The login of ${request.siteKey} is used on ${site} only, until the browser closes or opens again, or you click Stop.`,
			always: "Always allow shared logins in the browser that dg opens. You can turn this off in the extension options.",
		};
	}
	return {
		title: "Allow this site in the browser that dg opens?",
		subject: `${request.siteKey} and all its subdomains and ports`,
		intro: `${DG_BROWSER_LINE} The site is on your PHI list. Every agent that uses this browser ("${request.browserSession}") can read the pages of this site, and the browser keeps a sign-in in its profile on this computer. A sign-in that this site shares with its parent domain works on this site only, until the access ends. Sister sites of this site (other sites below the same parent domain) stay closed in this browser until the access ends, so a sign-in that needs one of them does not work without your Yes for it. Allowing opens the browser again, and that closes the tabs of every agent that uses it.`,
		lines: askerLines(request),
		cards: [deny, { choice: "allow", title: "Allow", hint: "Agents can open and read this site in this browser until it closes or you click Stop." }],
		durations: false,
		groupAvailable: false,
		sessionEnd: "the browser closes",
		reasons: false,
		rule: `Allowed on ${request.siteKey} in this browser until it closes or you click Stop.`,
	};
}

export const promptViewOf = (request: PromptRequest): PromptView => ("browser" in request ? dgSiteView(request) : siteAllowView(request));

export function approvalView(request: ApprovalRequest): PromptView {
	return {
		title: request.title,
		subject: request.origin,
		lines: request.lines,
		cards: [
			{ choice: "allow", title: "Allow", hint: "The agent can go ahead." },
			{ choice: "deny", title: "Deny", hint: "The agent gets an error." },
		],
		durations: request.durations === true,
		groupAvailable: request.groupAvailable === true,
		...(request.denyText === undefined ? {} : { denyText: request.denyText }),
		sessionEnd: "the MCP session",
	};
}

function argsBlock(doc: Document, text: string): HTMLElement {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = undefined;
	}
	const fields =
		typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? Object.entries(parsed) : undefined;
	const block = element(doc, "div", "args");
	const head = element(doc, "div", "args-h");
	const label = element(doc, "span");
	label.append(element(doc, "b", "", "Args"));
	label.append(` · ${fields === undefined ? "text" : `${fields.length} ${fields.length === 1 ? "field" : "fields"}`}`);
	head.append(label);
	const list = element(doc, "dl", "akv");
	if (fields === undefined) {
		const row = element(doc, "div");
		row.append(element(doc, "dd", "", text));
		list.append(row);
	} else
		for (const [key, value] of fields) {
			const row = element(doc, "div");
			row.append(
				element(doc, "dt", "", escapeControlChars(key)),
				element(doc, "dd", "", escapeControlChars(typeof value === "string" ? value : (JSON.stringify(value) ?? ""))),
			);
			list.append(row);
		}
	const rows = fields?.length ?? 1;
	const toggle = button(doc, "lnk", "Show all", () => {
		const open = block.classList.toggle("open");
		toggle.textContent = open ? "Show less" : "Show all";
		toggle.setAttribute("aria-expanded", String(open));
	});
	toggle.setAttribute("aria-expanded", "false");
	if (rows > ARGS_COLLAPSED_ROWS || text.length > 80) head.append(toggle);
	block.append(head, list);
	return block;
}

function detailsBlock(doc: Document, lines: readonly string[]): HTMLElement[] {
	const nodes: HTMLElement[] = [];
	const fields = element(doc, "dl", "kv");
	for (const line of lines) {
		if (line.startsWith(ARGS_PREFIX)) {
			nodes.push(argsBlock(doc, line.slice(ARGS_PREFIX.length)));
			continue;
		}
		const match = FIELD_LINE.exec(line);
		if (match) {
			const row = element(doc, "div");
			row.append(element(doc, "dt", "", match[1] ?? ""), element(doc, "dd", "", match[2] ?? ""));
			fields.append(row);
		} else nodes.push(element(doc, "p", "note", line));
	}
	return fields.childElementCount > 0 ? [fields, ...nodes] : nodes;
}

/** The one builder for the site and approval prompt pages; onAnswer gets exactly the answer the background parses. */
export function buildPromptPage(
	doc: Document,
	view: PromptView,
	onAnswer: (answer: GrantAnswer) => void,
	now: () => number = Date.now,
): HTMLElement {
	let choice: CardChoice = view.cards[0]?.choice ?? "allow";
	let scope: AnswerScope = "session";
	let remember: AnswerDuration = "session";
	let sent = false;

	const root = element(doc, "div", "prompt");
	const scroll = element(doc, "div", "scroll");
	const pin = element(doc, "div", "pin");
	root.append(scroll, pin);

	scroll.append(element(doc, "h1", "sec-h", view.title), element(doc, "div", "site-big", view.subject));
	if (view.intro !== undefined) scroll.append(element(doc, "p", "note", view.intro));
	scroll.append(...detailsBlock(doc, view.lines));

	const group = element(doc, "div", "cards");
	group.setAttribute("role", "radiogroup");
	group.setAttribute("aria-label", "Answer");
	const labels = new Map<CardChoice, HTMLLabelElement>();
	for (const card of view.cards) {
		const label = element(doc, "label", card.choice === "deny" ? "optcard deny" : "optcard");
		const radio = element(doc, "input");
		radio.type = "radio";
		radio.name = "choice";
		radio.value = card.choice;
		radio.checked = card.choice === choice;
		radio.addEventListener("change", () => {
			choice = card.choice;
			render();
		});
		const text = element(doc, "div");
		text.append(element(doc, "b", "", card.title), element(doc, "span", "hint", card.hint));
		label.append(radio, text);
		labels.set(card.choice, label);
		group.append(label);
	}
	scroll.append(group);

	const reasonBox = element(doc, "div", "reason");
	const preview = element(doc, "div", "agent-err");
	const reasonLabel = element(doc, "label", "note", "Reason for the agent (optional)");
	reasonLabel.htmlFor = "prompt-reason";
	const reason = element(doc, "textarea", "field w-full");
	reason.id = "prompt-reason";
	reason.rows = 2;
	reason.maxLength = REASON_MAX_CHARS;
	const showPreview = () => {
		preview.textContent = `${view.denyText ?? ""}${denyReasonSuffix(reason.value)}`;
	};
	reason.addEventListener("input", showPreview);
	const chips = element(doc, "div", "chips");
	for (const text of CHIPS)
		chips.append(
			button(doc, "chip", text, () => {
				reason.value = text;
				showPreview();
			}),
		);
	if (view.denyText !== undefined) reasonBox.append(preview);
	reasonBox.append(reasonLabel, reason, chips);
	scroll.append(reasonBox);

	const choices = element(doc, "div", "rem");
	const scopeSelect = element(doc, "select", "dsel");
	scopeSelect.id = "prompt-scope";
	const rememberSelect = element(doc, "select", "dsel");
	rememberSelect.id = "prompt-remember";
	const addOptions = (select: HTMLSelectElement, options: readonly (readonly [string, string])[]) => {
		for (const [value, text] of options) {
			const option = element(doc, "option", "", text);
			option.value = value;
			select.append(option);
		}
	};
	addOptions(scopeSelect, [
		["session", "This session only (default)"],
		["all", "All agent sessions"],
	]);
	addOptions(rememberSelect, [
		["session", "Until this session ends (default)"],
		["30d", "30 days"],
	]);
	const field = (id: string, text: string, select: HTMLSelectElement) => {
		const wrap = element(doc, "div");
		const label = element(doc, "label", "selbox", text);
		label.htmlFor = id;
		wrap.append(label, select);
		return wrap;
	};
	const twoCol = element(doc, "div", "twocol");
	twoCol.append(field("prompt-scope", "Scope", scopeSelect), field("prompt-remember", "Remember", rememberSelect));
	const rule = element(doc, "p", "rule");
	choices.append(twoCol, rule);

	const confirm = button(doc, "btn act act-ok", "Confirm", () => {
		if (choice !== "deny") send(choice);
	});
	const deny = button(doc, "btn act act-deny", "Deny", () => send("deny"));
	const alwaysBox = element(doc, "label", "note");
	const alwaysInput = element(doc, "input");
	alwaysInput.type = "checkbox";
	alwaysInput.id = "prompt-always";
	alwaysBox.htmlFor = "prompt-always";
	alwaysBox.append(alwaysInput, ` ${view.always ?? ""}`);
	alwaysBox.hidden = true;
	pin.append(choices, ...(view.always === undefined ? [] : [alwaysBox]), confirm, deny);

	const keptOnlyForGroup = () => choice !== "read" && scope === "session" && remember === "30d" && !view.groupAvailable;

	function ruleText(): string {
		if (view.rule !== undefined) return view.rule;
		const readOnly = choice === "read";
		const open = view.readable ?? [];
		const reads = open.length === 0 ? "" : `, except on ${open.join(", ")} while ${EVERYTHING} is on there,`;
		const verb = choice === "phi" ? `Allowed with no page reads${reads}` : readOnly ? "Allowed read-only" : "Allowed";
		const target = view.where === undefined ? "" : ` on ${view.where}`;
		const who = scope === "all" && !readOnly ? "all agent sessions" : "this agent session";
		const until =
			remember === "30d" && !readOnly
				? `until ${new Date(now() + REMEMBER_MS).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
				: `until ${view.sessionEnd} ends`;
		const notes = readOnly
			? []
			: [
					scope === "session" && remember === "30d" ? "The same folder keeps it after a restart." : "",
					scope === "all" && remember === "session" ? "Sessions that start before then get it too." : "",
					scope === "all" && view.where !== undefined ? "The PHI choice carries over." : "",
				].filter((note) => note !== "");
		return [`${verb}${target} for ${who} ${until}.`, ...notes].join(" ");
	}

	function render() {
		const denying = choice === "deny";
		root.dataset["choice"] = choice;
		for (const [value, label] of labels) {
			label.classList.toggle("sel", value === choice);
			const radio = label.querySelector("input");
			if (radio) radio.checked = value === choice;
		}
		reasonBox.hidden = !denying || view.reasons === false;
		alwaysBox.hidden = denying || view.always === undefined;
		choices.hidden = denying || (!view.durations && view.rule === undefined);
		twoCol.hidden = !view.durations;
		confirm.hidden = denying;
		deny.hidden = !denying;
		const thirty = rememberSelect.options[1];
		if (thirty) {
			thirty.disabled = scope === "session" && !view.groupAvailable;
			thirty.title = thirty.disabled ? "Needs an agent tab group. Pick All agent sessions to keep it." : "";
		}
		const readOnly = choice === "read";
		rememberSelect.value = readOnly ? "session" : remember;
		scopeSelect.value = readOnly ? "session" : scope;
		scopeSelect.disabled = readOnly;
		rememberSelect.disabled = readOnly;
		confirm.disabled = keptOnlyForGroup();
		rule.textContent = ruleText();
		showPreview();
	}

	scopeSelect.addEventListener("change", () => {
		scope = scopeSelect.value === "all" ? "all" : "session";
		if (keptOnlyForGroup()) remember = "session";
		render();
	});
	rememberSelect.addEventListener("change", () => {
		remember = rememberSelect.value === "30d" ? "30d" : "session";
		render();
	});

	function send(given: CardChoice) {
		if (sent) return;
		if (given !== "deny" && keptOnlyForGroup()) return;
		sent = true;
		confirm.disabled = true;
		deny.disabled = true;
		const kept = given !== "deny" && given !== "read" && view.durations;
		const note = given === "deny" ? reason.value.trim() : "";
		onAnswer({
			choice: given,
			scope: kept ? scope : "session",
			remember: kept ? remember : "session",
			...(note === "" ? {} : { reason: note }),
			...(given === "allow" && view.always !== undefined && alwaysInput.checked ? { always: true as const } : {}),
		});
	}

	render();
	return root;
}
