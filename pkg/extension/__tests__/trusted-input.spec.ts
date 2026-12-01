import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import {
	keySequence,
	mouseSequence,
	pwExtFocusedFrame,
	pwExtHitTest,
	pwExtHitTestIframe,
	pwExtIframeRect,
	pwExtPointInfo,
	releaseOf,
	pwExtTrustedProbe,
	topPoint,
	typeSequence,
	withinViewport,
} from "@/lib/background/trusted-input";

describe("mouseSequence", () => {
	const at = { x: 120.5, y: 80 };

	it("moves, presses and releases once for a click", () => {
		expect(mouseSequence("click", at)).toEqual([
			{ method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 120.5, y: 80, button: "none", buttons: 0, pointerType: "mouse" } },
			{ method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 120.5, y: 80, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" } },
			{ method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: 120.5, y: 80, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" } },
		]);
	});

	it("counts to two for a double click", () => {
		const types = mouseSequence("dblclick", at).map((step) => [step.params.type, step.params.clickCount]);
		expect(types).toEqual([
			["mouseMoved", undefined],
			["mousePressed", 1],
			["mouseReleased", 1],
			["mousePressed", 2],
			["mouseReleased", 2],
		]);
	});

	it("only moves for a hover", () => {
		expect(mouseSequence("hover", at).map((step) => step.params.type)).toEqual(["mouseMoved"]);
	});
});

describe("topPoint and withinViewport", () => {
	it("adds every frame offset from the frame up to the top document", () => {
		expect(topPoint({ x: 10, y: 20 }, [{ left: 100, top: 50 }, { left: 7, top: 3 }])).toEqual({ x: 117, y: 73 });
	});

	it("keeps a point inside the viewport and refuses one outside or empty", () => {
		expect(withinViewport({ x: 10, y: 10 }, { vw: 100, vh: 100 })).toBe(true);
		expect(withinViewport({ x: 100, y: 10 }, { vw: 100, vh: 100 })).toBe(false);
		expect(withinViewport({ x: -1, y: 10 }, { vw: 100, vh: 100 })).toBe(false);
		expect(withinViewport({ x: 10, y: 101 }, { vw: 100, vh: 100 })).toBe(false);
	});
});

describe("keySequence and typeSequence", () => {
	it("sends keyDown with text and keyUp for one character", () => {
		expect(keySequence("a")).toEqual([
			{ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 0, text: "a" } },
			{ method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 0 } },
		]);
	});

	it("presses Enter with its carriage return text", () => {
		const down = keySequence("Enter")[0]?.params;
		expect(down).toMatchObject({ type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
	});

	it("wraps a chord in its modifier keys and sets the modifier bits, with no text", () => {
		const steps = keySequence("Control+Shift+a").map((step) => [step.params.type, step.params.key, step.params.modifiers]);
		expect(steps).toEqual([
			["keyDown", "Control", 2],
			["keyDown", "Shift", 10],
			["keyDown", "a", 10],
			["keyUp", "a", 10],
			["keyUp", "Shift", 10],
			["keyUp", "Control", 2],
		]);
		expect(keySequence("Control+a")[1]?.params.text).toBeUndefined();
	});

	it("resolves ControlOrMeta to Meta on a Mac and Control elsewhere", () => {
		const keys = (mac: boolean) => keySequence("ControlOrMeta+a", mac).map((step) => [step.params.type, step.params.key, step.params.modifiers]);

		expect(keys(true)).toEqual([["keyDown", "Meta", 4], ["keyDown", "a", 4], ["keyUp", "a", 4], ["keyUp", "Meta", 4]]);
		expect(keys(false)).toEqual([["keyDown", "Control", 2], ["keyDown", "a", 2], ["keyUp", "a", 2], ["keyUp", "Control", 2]]);
	});

	it("inserts text in one command", () => {
		expect(typeSequence("héllo")).toEqual([{ method: "Input.insertText", params: { text: "héllo" } }]);
	});

	it("refuses a chord it does not know", () => {
		expect(() => keySequence("Hyper+q")).toThrow();
	});
});

describe("the page functions", () => {
	let window: Window;
	const originals = ["document", "window", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home", width: 800, height: 600 });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	function box(selector: string, rect: { left: number; top: number; width: number; height: number }): void {
		(window.document.querySelector(selector) as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () =>
			({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top }) as DOMRect;
	}

	it("reports the center and viewport of a visible element", () => {
		window.document.body.innerHTML = '<button id="go">Go</button>';
		box("#go", { left: 100, top: 40, width: 60, height: 20 });

		expect(pwExtTrustedProbe("#go", "https://app.example.test/home")).toMatchObject({ x: 130, y: 50, w: 60, h: 20, vw: 800, vh: 600, label: "<button>" });
	});

	it("refuses an element with no size, one outside the viewport, a disabled one and a wrong page", () => {
		window.document.body.innerHTML = '<button id="a">A</button><button id="b">B</button><button id="c" disabled>C</button>';
		box("#a", { left: 0, top: 0, width: 0, height: 0 });
		box("#b", { left: 5000, top: 40, width: 60, height: 20 });
		box("#c", { left: 10, top: 10, width: 60, height: 20 });

		expect(pwExtTrustedProbe("#a", null)).toMatchObject({ error: expect.stringContaining("not visible") });
		expect(pwExtTrustedProbe("#b", null)).toMatchObject({ error: expect.stringContaining("not visible") });
		expect(pwExtTrustedProbe("#c", null)).toMatchObject({ error: expect.stringContaining("disabled") });
		expect(pwExtTrustedProbe("#a", "https://other.test/")).toMatchObject({ error: expect.stringContaining("changed") });
	});

	it("finds an element behind a ref, in a shadow root too", () => {
		window.document.body.innerHTML = '<div id="host"></div>';
		const root = (window.document.querySelector("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<button id="in">Save</button>';
		(root.querySelector("#in") as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () =>
			({ left: 10, top: 10, width: 20, height: 20, right: 30, bottom: 30, x: 10, y: 10 }) as DOMRect;
		const refs = new Map([["e1", root.querySelector("#in") as Element]]);
		(window as unknown as Record<symbol, unknown>)[Symbol.for("dg.pwExt.refs")] = refs;

		expect(pwExtTrustedProbe("e1", null)).toMatchObject({ x: 20, y: 20 });
	});

	it("refuses a selector that matches one element in the light DOM and one in an open shadow root", () => {
		window.document.body.innerHTML = '<button class="go">A</button><div id="host"></div>';
		const root = (window.document.querySelector("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<button class="go">B</button>';

		expect(pwExtTrustedProbe(".go", null)).toEqual({ error: expect.stringContaining("matches 2 elements") });
	});

	it("gives the content origin of the Nth iframe, border and padding included", () => {
		window.document.body.innerHTML = '<iframe id="a"></iframe><iframe id="b"></iframe>';
		const frame = window.document.querySelector("#b") as unknown as {
			getBoundingClientRect(): unknown;
			clientLeft: number;
			clientTop: number;
			style: { paddingLeft: string; paddingTop: string };
		};
		frame.getBoundingClientRect = () => ({ left: 200, top: 120, width: 300, height: 400 }) as DOMRect;
		Object.defineProperty(frame, "clientLeft", { value: 2 });
		Object.defineProperty(frame, "clientTop", { value: 3 });
		frame.style.paddingLeft = "10px";
		frame.style.paddingTop = "6px";

		expect(pwExtIframeRect(1, null)).toEqual({ left: 212, top: 129, vw: 800, vh: 600 });
		expect(pwExtIframeRect(5, null)).toBeNull();
	});

	it("refuses a frame that is scaled or rotated, itself or through an ancestor, and accepts a plain translation", () => {
		window.document.body.innerHTML = '<div id="wrap"><iframe id="a"></iframe></div>';
		const frame = window.document.querySelector("#a") as unknown as { getBoundingClientRect(): unknown };
		frame.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 100 }) as DOMRect;
		const wrap = window.document.querySelector("#wrap") as unknown as { style: { transform: string } };

		for (const transform of ["scale(0.5)", "rotate(10deg)", "matrix(0.5, 0, 0, 0.5, 0, 0)"]) {
			wrap.style.transform = transform;
			expect(pwExtIframeRect(0, null)).toEqual({ error: expect.stringContaining("transform") });
		}
		wrap.style.transform = "translate(20px, 30px)";
		expect(pwExtIframeRect(0, null)).toMatchObject({ left: 10, top: 10 });
		wrap.style.transform = "";
		(window.document.querySelector("#a") as unknown as { style: { transform: string } }).style.transform = "scale(2)";
		expect(pwExtIframeRect(0, null)).toEqual({ error: expect.stringContaining("transform") });
	});
});

describe("pwExtIframeRect zoom", () => {
	let window: Window;
	const originals = ["document", "window", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home", width: 800, height: 600 });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	it("refuses a frame with CSS zoom, itself or through an ancestor, and accepts zoom 1", () => {
		window.document.body.innerHTML = '<div id="wrap"><iframe id="a"></iframe></div>';
		(window.document.querySelector("#a") as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () =>
			({ left: 10, top: 10, width: 100, height: 100 }) as DOMRect;
		const wrap = window.document.querySelector("#wrap") as unknown as { style: { zoom: string } };
		const frame = window.document.querySelector("#a") as unknown as { style: { zoom: string } };

		wrap.style.zoom = "1";
		expect(pwExtIframeRect(0, null)).toMatchObject({ left: 10, top: 10 });
		wrap.style.zoom = "1.5";
		expect(pwExtIframeRect(0, null)).toEqual({ error: expect.stringContaining("zoom") });
		wrap.style.zoom = "";
		frame.style.zoom = "50%";
		expect(pwExtIframeRect(0, null)).toEqual({ error: expect.stringContaining("zoom") });
	});
});

describe("pwExtHitTest", () => {
	let window: Window;
	const originals = ["document", "window", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home" });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	const hitAt = (hit: unknown) => {
		(window.document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => hit as Element | null;
	};

	it("accepts the target itself and a descendant of it", () => {
		window.document.body.innerHTML = '<button id="go"><span id="label">Go</span></button><div id="cover"></div>';
		hitAt(window.document.querySelector("#go"));
		expect(pwExtHitTest("#go", 5, 5, null)).toEqual({ ok: true });
		hitAt(window.document.querySelector("#label"));
		expect(pwExtHitTest("#go", 5, 5, null)).toEqual({ ok: true });
	});

	it("refuses when something else is at the point", () => {
		window.document.body.innerHTML = '<button id="go">Go</button><div id="cover"></div>';
		hitAt(window.document.querySelector("#cover"));

		expect(pwExtHitTest("#go", 5, 5, null)).toEqual({ error: expect.stringContaining("something covers the target") });
	});

	it.each(["iframe", "frame", "object", "embed"])("refuses a point that lands on a %s, even when it is the target", (tag) => {
		window.document.body.innerHTML = `<div id="wrap"><${tag} id="in"></${tag}></div>`;
		hitAt(window.document.querySelector("#in"));

		expect(pwExtHitTest("#in", 5, 5, null)).toEqual({ error: expect.stringContaining("embedded document") });
		expect(pwExtHitTest("#wrap", 5, 5, null)).toEqual({ error: expect.stringContaining("embedded document") });
	});

	it("looks through an open shadow root to the element under the point", () => {
		window.document.body.innerHTML = '<div id="host"></div>';
		const host = window.document.querySelector("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot };
		const root = host.attachShadow({ mode: "open" });
		root.innerHTML = '<button id="in">Save</button><div id="over"></div>';
		const refs = new Map([["e1", root.querySelector("#in") as Element]]);
		(window as unknown as Record<symbol, unknown>)[Symbol.for("dg.pwExt.refs")] = refs;
		hitAt(window.document.querySelector("#host"));
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => root.querySelector("#in");

		expect(pwExtHitTest("e1", 5, 5, null)).toEqual({ ok: true });
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => root.querySelector("#over");
		expect(pwExtHitTest("e1", 5, 5, null)).toEqual({ error: expect.stringContaining("something covers the target") });
	});
});

describe("pwExtHitTestIframe", () => {
	let window: Window;
	const originals = ["document", "window", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home" });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	it("accepts the expected iframe at the point and refuses another element", () => {
		window.document.body.innerHTML = '<iframe id="a"></iframe><iframe id="b"></iframe><div id="cover"></div>';
		const at = (el: unknown) => {
			(window.document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => el as Element | null;
		};
		at(window.document.querySelector("#b"));
		expect(pwExtHitTestIframe(1, 5, 5, null)).toEqual({ ok: true });
		expect(pwExtHitTestIframe(0, 5, 5, null)).toEqual({ error: expect.stringContaining("something covers") });
		at(window.document.querySelector("#cover"));
		expect(pwExtHitTestIframe(1, 5, 5, null)).toEqual({ error: expect.stringContaining("something covers") });
	});
});

describe("pwExtPointInfo", () => {
	let window: Window;
	const originals = ["document", "window", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home", width: 800, height: 600 });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	const hitAt = (hit: unknown) => {
		(window.document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => hit as Element | null;
	};

	it("names the element at the point by tag, id, role and label, never its text", () => {
		window.document.body.innerHTML = '<div id="addMenuButtonCustom" role="button" aria-label="Add">secret text</div>';
		hitAt(window.document.querySelector("#addMenuButtonCustom"));

		const info = pwExtPointInfo(10, 20, null);

		expect(info).toEqual({ vw: 800, vh: 600, desc: 'div#addMenuButtonCustom[role=button] "Add"', overFrame: false });
		expect(JSON.stringify(info)).not.toContain("secret text");
	});

	it("flags an iframe at the point, and sees through an open shadow root", () => {
		window.document.body.innerHTML = '<iframe id="f"></iframe><div id="host"></div>';
		hitAt(window.document.querySelector("#f"));
		expect(pwExtPointInfo(1, 1, null)).toMatchObject({ overFrame: true });

		const root = (window.document.querySelector("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<button id="in">Go</button>';
		hitAt(window.document.querySelector("#host"));
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => root.querySelector("#in");
		expect(pwExtPointInfo(1, 1, null)).toMatchObject({ desc: "button#in", overFrame: false });
	});

	it.each(["object", "embed", "frame"])("flags a %s at the point as a frame", (tag) => {
		window.document.body.innerHTML = `<${tag} id="f"></${tag}>`;
		hitAt(window.document.querySelector("#f"));

		expect(pwExtPointInfo(1, 1, null)).toMatchObject({ overFrame: true });
	});

	it("refuses a changed page", () => {
		expect(pwExtPointInfo(1, 1, "https://other.test/")).toEqual({ error: expect.stringContaining("changed") });
	});
});

describe("pwExtFocusedFrame", () => {
	let window: Window;
	const originals = ["document", "window", "location"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home" });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	const focused = (el: unknown) => {
		Object.defineProperty(window.document, "activeElement", { configurable: true, value: el });
	};

	it("says the frame itself holds focus when a plain element is focused", () => {
		window.document.body.innerHTML = '<input id="a"><iframe></iframe>';
		focused(window.document.querySelector("#a"));

		expect(pwExtFocusedFrame(null)).toEqual({ inner: null });
	});

	it("names the Nth iframe element when an iframe holds focus", () => {
		window.document.body.innerHTML = '<iframe id="a"></iframe><iframe id="b"></iframe>';
		focused(window.document.querySelector("#b"));

		expect(pwExtFocusedFrame(null)).toEqual({ inner: 1 });
	});

	it("refuses when focus is in an object or embed, or the page changed", () => {
		window.document.body.innerHTML = '<object id="o"></object>';
		focused(window.document.querySelector("#o"));

		expect(pwExtFocusedFrame(null)).toEqual({ error: expect.stringContaining("object or embed") });
		expect(pwExtFocusedFrame("https://other.test/")).toEqual({ error: expect.stringContaining("changed") });
	});
});

describe("closed shadow roots", () => {
	let window: Window;
	const originals = ["document", "window", "location", "chrome"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

	beforeEach(() => {
		window = new Window({ url: "https://app.example.test/home" });
		for (const [name, value] of [["document", window.document], ["window", window], ["location", window.location]] as const)
			Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	});

	afterEach(async () => {
		for (const [name, original] of originals) {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		}
		await window.happyDOM.close();
	});

	function closedHost(inner: string): { host: Element; root: ShadowRoot } {
		window.document.body.innerHTML = '<x-host id="host"></x-host>';
		const host = window.document.querySelector("#host") as unknown as Element & { attachShadow(init: { mode: "closed" }): ShadowRoot };
		const root = host.attachShadow({ mode: "closed" });
		root.innerHTML = inner;
		return { host, root };
	}

	const withDom = (host: Element, root: ShadowRoot) => {
		Object.defineProperty(globalThis, "chrome", { configurable: true, writable: true, value: { dom: { openOrClosedShadowRoot: (el: Element) => (el === host ? root : null) } } });
	};

	it("finds a focused iframe inside a closed root when the browser opens it, and refuses when it cannot", () => {
		const { host, root } = closedHost("<iframe id='f'></iframe>");
		Object.defineProperty(window.document, "activeElement", { configurable: true, value: host });
		Object.defineProperty(root, "activeElement", { configurable: true, value: root.querySelector("#f") });

		expect(pwExtFocusedFrame(null)).toEqual({ error: expect.stringContaining("hides its content") });
		withDom(host, root);
		expect(pwExtFocusedFrame(null)).toEqual({ inner: 0 });
	});

	it("sees an iframe under the point inside a closed root, and refuses a host it cannot read", () => {
		const { host, root } = closedHost("<iframe id='f'></iframe>");
		(window.document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => host;
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => root.querySelector("#f");

		expect(pwExtPointInfo(1, 1, null)).toEqual({ error: expect.stringContaining("hides its content") });
		expect(pwExtHitTest(".nothing", 1, 1, null)).toEqual({ error: expect.stringContaining("gone") });
		withDom(host, root);
		expect(pwExtPointInfo(1, 1, null)).toMatchObject({ overFrame: true });
	});
});

describe("releaseOf", () => {
	it("pairs a mouse press with its release by click count, and a key down with its key up", () => {
		const dbl = mouseSequence("dblclick", { x: 1, y: 2 });
		expect(releaseOf(dbl, 1)).toBe(dbl[2]);
		expect(releaseOf(dbl, 3)).toBe(dbl[4]);
		expect(releaseOf(dbl, 0)).toBeUndefined();
		const keys = keySequence("Control+a");
		expect(releaseOf(keys, 0)).toBe(keys[3]);
		expect(releaseOf(keys, 1)).toBe(keys[2]);
	});
});
