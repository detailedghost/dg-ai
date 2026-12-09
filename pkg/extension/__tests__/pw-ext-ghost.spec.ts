import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { ghostName, ghostStep, PW_EXT_STOP_MESSAGE, pwExtGhost } from "@/lib/features/pw-ext-ghost";

let window: Window;
const saved = {
	document: Object.getOwnPropertyDescriptor(globalThis, "document"),
	chrome: Object.getOwnPropertyDescriptor(globalThis, "chrome"),
};
let sent: unknown[];

beforeEach(() => {
	window = new Window({ url: "https://app.example.test/" });
	sent = [];
	Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
	Object.defineProperty(globalThis, "chrome", {
		configurable: true,
		value: { runtime: { sendMessage: async (message: unknown) => void sent.push(message) } },
	});
});

afterEach(async () => {
	for (const [key, descriptor] of Object.entries(saved))
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else delete (globalThis as Record<string, unknown>)[key];
	await window.happyDOM.close();
});

const hosts = () => window.document.querySelectorAll("dg-agent-ghost");

function captureShadow(): { root?: ShadowRoot } {
	const opened: { root?: ShadowRoot } = {};
	const attach = window.HTMLElement.prototype.attachShadow;
	window.HTMLElement.prototype.attachShadow = function (this: HTMLElement, init: ShadowRootInit) {
		opened.root = attach.call(this, init) as unknown as ShadowRoot;
		return opened.root as never;
	};
	return opened;
}

function trusted(target: HTMLElement): void {
	const click = new window.MouseEvent("click");
	Object.defineProperty(click, "isTrusted", { value: true });
	target.dispatchEvent(click as never);
}

describe("ghost name", () => {
	it("strips control and format characters, trims, and caps the length", () => {
		expect(ghostName({ agentIdentity: "  claude\u0000-code‮ \n", sessionId: "3f9a1234" })).toBe("claude-code");
		expect(ghostName({ agentIdentity: "x".repeat(80), sessionId: "3f9a" })).toHaveLength(40);
	});

	it("falls back to the short session id when the identity is empty", () => {
		expect(ghostName({ agentIdentity: " ​ ", sessionId: "3f9a1234" })).toBe("3f9a");
	});
});

describe("ghost step", () => {
	it("strips control and format characters, collapses space and caps the length", () => {
		expect(ghostStep("  Clicking\u0000 Sign\u202e   in \n")).toBe("Clicking Sign in");
		expect(ghostStep("x".repeat(200))).toHaveLength(80);
	});

	it("is empty when there is no step", () => {
		expect(ghostStep(undefined)).toBe("");
		expect(ghostStep(" \u200b ")).toBe("");
	});
});

describe("agent ghost", () => {
	it("shows one ghost with no page-readable text or label on the host", () => {
		pwExtGhost(true, "Creepers", "blue");
		pwExtGhost(true, "Creepers", "blue");
		expect(hosts()).toHaveLength(1);
		const host = hosts()[0] as unknown as HTMLElement & { shadowRoot: unknown };
		expect(host.shadowRoot).toBeNull();
		expect(host.textContent).toBe("");
		expect(host.getAttributeNames().filter((name) => name !== "style")).toEqual([]);
	});

	it("floats the host in the bottom-right corner above the page", () => {
		pwExtGhost(true, "Creepers", "blue");
		const host = hosts()[0] as unknown as HTMLElement;
		for (const [name, value] of [
			["position", "fixed"],
			["top", "auto"],
			["left", "auto"],
			["right", "18px"],
			["bottom", "18px"],
			["z-index", "2147483647"],
		]) {
			expect(host.style.getPropertyValue(name)).toBe(value);
			expect(host.style.getPropertyPriority(name)).toBe("important");
		}
	});

	it("leaves the page layout styles untouched while shown and after it hides", () => {
		const html = window.document.documentElement;
		const body = window.document.body;
		html.setAttribute("style", "height: 100vh");
		const before = [html.getAttribute("style"), body.getAttribute("style"), html.className, body.className];
		pwExtGhost(true, "Creepers", "blue");
		expect([html.getAttribute("style"), body.getAttribute("style"), html.className, body.className]).toEqual(before);
		pwExtGhost(false);
		expect([html.getAttribute("style"), body.getAttribute("style"), html.className, body.className]).toEqual(before);
	});

	it("draws the ghost as inline SVG with no external reference and says who drives in the bubble", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue");
		const root = opened.root as ShadowRoot;

		expect(root.querySelector("svg")).not.toBeNull();
		expect(root.querySelector("use")).toBeNull();
		expect(root.querySelector("img")).toBeNull();
		expect(root.querySelector(".bubble b")?.textContent).toBe("Creepers");
		expect(root.querySelector(".bubble")?.textContent).toContain("is driving");
		expect(root.querySelector("[tabindex='0']")?.getAttribute("aria-label")).toBe("Creepers is driving this tab");
	});

	it("moves the ghost with C3: float, blink, breathe, look; and on hover or focus hop, wiggle and speed lines", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue");
		const css = opened.root?.querySelector("style")?.textContent ?? "";

		for (const name of ["float", "blink", "look", "squish", "hopin", "wigglel", "zoom"]) {
			expect(css).toContain(`@keyframes ${name}`);
		}
		expect(css).toMatch(/\.gh:hover \.ghost,\s*\.gh:focus-within \.ghost\{[^}]*hopin[^}]*wigglel/);
		expect(css).toMatch(/\.gh:hover \.zl i,\s*\.gh:focus-within \.zl i\{[^}]*zoom/);
		expect(css).toMatch(/\.gh:hover \.pop,\s*\.gh:focus-within \.pop\{[^}]*visibility:visible/);
	});

	it("stops all motion under prefers-reduced-motion", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue");
		const css = opened.root?.querySelector("style")?.textContent ?? "";

		expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\{[^}]*animation:\s*none\s*!important/);
	});

	it("colors the speed lines from the agent group color, light and dark", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "orange");
		const root = opened.root as ShadowRoot;
		const css = root.querySelector("style")?.textContent ?? "";

		expect(root.querySelector(".gh")?.classList.contains("gc-orange")).toBe(true);
		expect(css).toContain(".gc-orange{--gc:#c2410c}");
		expect(css).toMatch(/prefers-color-scheme:\s*dark\)\{[^@]*\.gc-orange\{--gc:#fcad70\}/);
		expect(css).toMatch(/\.zl i\{[^}]*background:var\(--gc\)/);
	});

	it("falls back to grey for a color it does not know", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "plaid");

		expect(opened.root?.querySelector(".gh")?.classList.contains("gc-grey")).toBe(true);
	});

	it("shows the step under the name, as text inside the shadow root only", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue", "Clicking <b>Sign in</b>");
		const root = opened.root as ShadowRoot;

		expect(root.querySelector(".bubble .step")?.textContent).toBe("Clicking <b>Sign in</b>");
		expect(root.querySelector(".step b")).toBeNull();
		expect(hosts()[0]?.textContent).toBe("");
		const order = [...root.querySelectorAll(".bubble > *")].map((node) => node.className);
		expect(order).toEqual(["who", "step", "stop"]);
	});

	it("omits the step line when there is no step", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue");

		expect(opened.root?.querySelector(".step")).toBeNull();
	});

	it("rebuilds the host only when the name or color changes", () => {
		pwExtGhost(true, "Creepers", "blue", "Opening github.com");
		const first = hosts()[0];
		pwExtGhost(true, "Creepers", "blue", "Reading the page");
		expect(hosts()[0]).toBe(first);
		pwExtGhost(true, "Creepers", "red", "Reading the page");
		expect(hosts()[0]).not.toBe(first);
		expect(hosts()).toHaveLength(1);
	});

	it("keeps the host and the focus while the step is added, changed and removed", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue");
		const host = hosts()[0];
		const root = opened.root as ShadowRoot;
		const ghost = root.querySelector(".gh") as unknown as HTMLElement;
		ghost.focus();
		expect(root.activeElement).toBe(ghost as never);

		pwExtGhost(true, "Creepers", "blue", "Clicking Sign in");
		expect(root.querySelector(".step")?.textContent).toBe("Clicking Sign in");
		pwExtGhost(true, "Creepers", "blue", "Reading the page");
		expect(root.querySelector(".step")?.textContent).toBe("Reading the page");
		expect(root.querySelectorAll(".step")).toHaveLength(1);
		pwExtGhost(true, "Creepers", "blue");
		expect(root.querySelector(".step")).toBeNull();

		expect(hosts()[0]).toBe(host);
		expect(root.activeElement).toBe(ghost as never);
		expect(root.querySelector(".bubble button")).not.toBeNull();
	});

	it("keeps the same ghost, and its hover state, when shown again with the same agent", () => {
		pwExtGhost(true, "Creepers", "blue");
		const first = hosts()[0];
		pwExtGhost(true, "Creepers", "blue");

		expect(hosts()[0]).toBe(first);
	});

	it("shows the new agent when the tab moves to another group or the group changes color", () => {
		const opened = captureShadow();
		pwExtGhost(true, "First", "blue");
		pwExtGhost(true, "Second", "blue");
		expect(hosts()).toHaveLength(1);
		expect(opened.root?.textContent).toContain("Second");
		expect(opened.root?.textContent).not.toContain("First");

		pwExtGhost(true, "Second", "red");
		expect(hosts()).toHaveLength(1);
		expect(opened.root?.querySelector(".gh")?.classList.contains("gc-red")).toBe(true);
	});

	it("renders the agent name as text, never as HTML", () => {
		const opened = captureShadow();
		pwExtGhost(true, '<img src=x onerror="alert(1)"><b>x</b>', "blue");
		const root = opened.root as ShadowRoot;

		expect(root.querySelector("img")).toBeNull();
		expect(root.querySelector(".bubble b")?.textContent).toBe('<img src=x onerror="alert(1)"><b>x</b>');
	});

	it("shows the ghost again after the page removed it", () => {
		pwExtGhost(true, "Creepers", "blue");
		hosts()[0]?.remove();
		pwExtGhost(true, "Creepers", "blue");
		expect(hosts()).toHaveLength(1);
	});

	it("hides the ghost", () => {
		pwExtGhost(true, "Creepers", "blue");
		pwExtGhost(false);
		expect(hosts()).toHaveLength(0);
	});

	it("sends Stop only for a trusted click on the Stop button, then removes the ghost", () => {
		const opened = captureShadow();
		pwExtGhost(true, "Creepers", "blue");
		const button = opened.root?.querySelector("button") as unknown as HTMLButtonElement;

		expect(button.textContent).toBe("Stop");
		button.click();
		expect(sent).toEqual([]);
		trusted(button);
		expect(sent).toEqual([{ type: PW_EXT_STOP_MESSAGE }]);
		expect(hosts()).toHaveLength(0);
	});
});
