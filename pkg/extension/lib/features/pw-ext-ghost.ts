/** Message a ghost Stop click sends to the worker. */
export const PW_EXT_STOP_MESSAGE = "dg-pw-ext:stop";

const NAME_MAX_CHARS = 40;
const STEP_MAX_CHARS = 80;
const SESSION_CHARS = 4;

const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();

/** The step as plain text, or empty. */
export function ghostStep(step: string | undefined): string {
	return clean(step ?? "").slice(0, STEP_MAX_CHARS);
}

/** The agent name as plain text, or the short session id. */
export function ghostName({ agentIdentity, sessionId }: { agentIdentity: string; sessionId: string }): string {
	return (clean(agentIdentity) || clean(sessionId).slice(0, SESSION_CHARS)).slice(0, NAME_MAX_CHARS);
}

/** Isolated-world ghost in the bottom-right corner; its bubble shows the agent, its step and Stop. */
export function pwExtGhost(show: boolean, name = "", color = "grey", step = ""): void {
	const KEY = "__dgPwExtGhost";
	const ARGS_KEY = "__dgPwExtGhostArgs";
	const STEP_KEY = "__dgPwExtGhostStep";
	const STOP = "dg-pw-ext:stop";
	const SVG = "http://www.w3.org/2000/svg";
	const COLORS: Record<string, [light: string, dark: string]> = {
		grey: ["#5f6368", "#9aa0a6"],
		blue: ["#1a73e8", "#8ab4f8"],
		red: ["#d93025", "#f28b82"],
		yellow: ["#a16207", "#fdd663"],
		green: ["#188038", "#81c995"],
		pink: ["#d01884", "#ff8bcb"],
		purple: ["#9334e6", "#c58af9"],
		cyan: ["#007b83", "#78d9ec"],
		orange: ["#c2410c", "#fcad70"],
	};
	const swatches = (index: 0 | 1) =>
		Object.entries(COLORS)
			.map(([key, pair]) => `.gc-${key}{--gc:${pair[index]}}`)
			.join("");
	const CSS = `
.gh{all:initial;--panel:#fff;--ink:#0a0a0a;--line:#0a0a0a;--accent:#0891b2;--accent2:#c026d3;--muted:#52525b;--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;position:relative;display:flex;align-items:center;justify-content:flex-end;width:40px;height:40px;outline:none;cursor:default;color:var(--ink);font:13px/1.35 var(--sans)}
@media (prefers-color-scheme:dark){.gh{--panel:#111;--ink:#e8e8e8;--line:#e8e8e8;--accent:#00f0ff;--accent2:#ff2bd6;--muted:#8a8a8a}}
${swatches(0)}
@media (prefers-color-scheme:dark){${swatches(1)}}
.ghost{width:40px;height:40px;flex:none;overflow:visible;filter:drop-shadow(0 2px 3px rgba(0,0,0,.25))}
.gh:focus-visible .ghost{outline:2px solid var(--accent);outline-offset:3px}
.g-body,.g-eyes,.g-pupils,.g-shape{transform-box:fill-box;transform-origin:center}
.g-shape{transform-origin:bottom}
@keyframes float{0%,100%{transform:translateY(0) rotate(0)}50%{transform:translateY(-4px) rotate(-3deg)}}
@keyframes blink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
@keyframes look{0%,100%{transform:none}20%{transform:translate(-2.5px,0)}45%{transform:translate(2.5px,-1px)}70%{transform:translate(0,2px)}}
@keyframes wigglel{0%,100%{transform:rotate(0) scale(1.15)}25%{transform:rotate(-10deg) scale(1.2)}75%{transform:rotate(10deg) scale(1.2)}}
@keyframes hopin{0%{transform:translateY(0) scale(1)}40%{transform:translateY(-14px) scale(1.1,1.2)}70%{transform:translateY(0) scale(1.2,.85)}100%{transform:scale(1.15)}}
@keyframes zoom{0%{opacity:0;transform:translateX(0)}30%{opacity:.8}100%{opacity:0;transform:translateX(-22px)}}
@keyframes squish{0%,100%{transform:scaleX(1)}50%{transform:scaleX(.9)}}
.ghost{animation:float 2s ease-in-out infinite}
.g-eyes{animation:blink 3s infinite}
.g-pupils{animation:look 5s ease-in-out infinite}
.g-shape{animation:squish 1.2s ease-in-out infinite}
.gh:hover .ghost,.gh:focus-within .ghost{animation:hopin .5s ease-out,wigglel .45s ease-in-out .5s infinite}
.gh:hover .g-pupils,.gh:focus-within .g-pupils{animation:look 1s ease-in-out infinite}
.zl{position:absolute;right:44px;bottom:8px;width:24px;height:24px;pointer-events:none}
.zl i{position:absolute;right:0;height:2px;width:12px;background:var(--gc);opacity:0;border-radius:1px}
.zl i:nth-child(1){top:4px}
.zl i:nth-child(2){top:11px;width:16px}
.zl i:nth-child(3){top:18px}
.gh:hover .zl i,.gh:focus-within .zl i{animation:zoom .7s linear infinite}
.gh:hover .zl i:nth-child(2),.gh:focus-within .zl i:nth-child(2){animation-delay:.2s}
.gh:hover .zl i:nth-child(3),.gh:focus-within .zl i:nth-child(3){animation-delay:.4s}
.pop{position:absolute;right:0;bottom:100%;padding-bottom:16px;pointer-events:none;visibility:hidden;opacity:0;transform:translateY(8px) scale(.9);transform-origin:bottom right;transition:opacity .18s,transform .25s cubic-bezier(.3,1.4,.5,1) .1s,visibility 0s .4s}
.gh:hover .pop,.gh:focus-within .pop{pointer-events:auto;visibility:visible;opacity:1;transform:none;transition-delay:0s,.1s,0s}
.bubble{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:6px;box-sizing:border-box;width:200px;max-width:calc(100vw - 48px);padding:8px 10px;background:var(--panel);border:2px solid var(--line);border-radius:10px}
.bubble::after{content:"";position:absolute;right:14px;bottom:-9px;width:12px;height:12px;background:var(--panel);border-right:2px solid var(--line);border-bottom:2px solid var(--line);transform:rotate(45deg)}
.who{overflow-wrap:anywhere}
.step{overflow-wrap:anywhere;font:12px var(--mono);color:var(--muted)}
.stop{cursor:pointer;margin:0;border:2px solid var(--line);border-radius:0;background:transparent;color:var(--ink);text-transform:uppercase;letter-spacing:.06em;font:600 11px var(--sans);padding:2px 10px;min-height:26px}
.stop:hover,.stop:focus-visible{background:var(--accent2);border-color:var(--accent2);color:#000;outline:none}
.stop:focus-visible{box-shadow:0 0 0 2px var(--panel),0 0 0 4px var(--accent2)}
@media (prefers-reduced-motion:reduce){.gh *{animation:none!important;transition:opacity .1s!important}}
`;
	const slot = globalThis as unknown as Record<string, HTMLElement | undefined>;
	const args = globalThis as unknown as Record<string, string | undefined>;
	const setters = globalThis as unknown as Record<string, ((text: string) => void) | undefined>;
	const existing = slot[KEY];
	if (!show) {
		existing?.remove();
		slot[KEY] = undefined;
		return;
	}
	const wanted = JSON.stringify([name, color]);
	if (existing?.isConnected && args[ARGS_KEY] === wanted) {
		setters[STEP_KEY]?.(step);
		return;
	}
	existing?.remove();
	const host = document.createElement("dg-agent-ghost");
	for (const [property, value] of [
		["position", "fixed"],
		["top", "auto"],
		["left", "auto"],
		["right", "18px"],
		["bottom", "18px"],
		["width", "auto"],
		["height", "auto"],
		["z-index", "2147483647"],
		["display", "block"],
		["margin", "0"],
		["padding", "0"],
		["border", "0"],
		["pointer-events", "auto"],
	])
		host.style.setProperty(property, value, "important");
	const root = host.attachShadow({ mode: "closed" });
	const style = document.createElement("style");
	style.textContent = CSS;
	const make = (tag: string, className: string, text = "") => {
		const element = document.createElement(tag);
		element.className = className;
		element.textContent = text;
		return element;
	};
	const svg = (tag: string, attributes: Record<string, string>) => {
		const element = document.createElementNS(SVG, tag);
		for (const [attribute, value] of Object.entries(attributes)) element.setAttribute(attribute, value);
		return element;
	};
	const ghost = svg("svg", { class: "ghost", viewBox: "29 29 70 70", "aria-hidden": "true" });
	const gradient = svg("linearGradient", { id: "fill", x1: "0", y1: "0", x2: "0", y2: "1" });
	gradient.append(
		svg("stop", { offset: "0", "stop-color": "#67e8f9" }),
		svg("stop", { offset: ".55", "stop-color": "#22d3ee" }),
		svg("stop", { offset: "1", "stop-color": "#6366f1" }),
	);
	const defs = svg("defs", {});
	defs.append(gradient);
	const eyes = svg("g", { class: "g-eyes" });
	const pupils = svg("g", { class: "g-pupils" });
	pupils.append(
		svg("circle", { cx: "58", cy: "62", r: "4.6", fill: "#1e1b4b" }),
		svg("circle", { cx: "82", cy: "62", r: "4.6", fill: "#1e1b4b" }),
	);
	eyes.append(
		svg("ellipse", { cx: "54", cy: "60", rx: "9", ry: "11", fill: "#fff" }),
		svg("ellipse", { cx: "78", cy: "60", rx: "9", ry: "11", fill: "#fff" }),
		pupils,
	);
	const body = svg("g", { class: "g-body" });
	body.append(
		svg("path", {
			class: "g-shape",
			d: "M30 98 V64 A34 34 0 0 1 98 64 V98 L89.5 88 L81 98 L72.5 88 L64 98 L55.5 88 L47 98 L38.5 88 Z",
			fill: "url(#fill)",
			stroke: "#0e7490",
			"stroke-width": "2",
			"stroke-linejoin": "round",
		}),
		eyes,
	);
	ghost.append(defs, body);
	const known = Object.hasOwn(COLORS, color) ? color : "grey";
	const wrap = make("div", `gh gc-${known}`);
	wrap.tabIndex = 0;
	wrap.setAttribute("role", "group");
	wrap.setAttribute("aria-label", `${name} is driving this tab`);
	const button = make("button", "stop", "Stop") as HTMLButtonElement;
	button.type = "button";
	button.addEventListener("click", (event) => {
		if (!event.isTrusted) return;
		host.remove();
		slot[KEY] = undefined;
		void chrome.runtime.sendMessage({ type: STOP });
	});
	const who = make("span", "who");
	who.append(make("b", "", name), " is driving");
	const bubble = make("div", "bubble");
	bubble.append(who, button);
	let stepNode: HTMLElement | undefined;
	const showStep = (text: string) => {
		if (!text) {
			stepNode?.remove();
			stepNode = undefined;
			return;
		}
		if (!stepNode) {
			stepNode = make("span", "step");
			who.after(stepNode);
		}
		if (stepNode.textContent !== text) stepNode.textContent = text;
	};
	showStep(step);
	setters[STEP_KEY] = showStep;
	const pop = make("div", "pop");
	pop.append(bubble);
	const lines = make("span", "zl");
	lines.setAttribute("aria-hidden", "true");
	lines.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
	wrap.append(pop, lines, ghost);
	root.append(style, wrap);
	(document.body ?? document.documentElement).append(host);
	slot[KEY] = host;
	args[ARGS_KEY] = wanted;
}
