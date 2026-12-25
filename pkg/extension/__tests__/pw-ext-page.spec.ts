import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { looksLikeOpaqueId } from "@dg/common";
import { pwExtPageAction } from "@/lib/features/pw-ext-page";

let window: Window;
const original = Object.getOwnPropertyDescriptor(globalThis, "document");

beforeEach(() => {
	window = new Window({ url: "https://app.example.test/home" });
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: window.document,
	});
});

afterEach(async () => {
	if (original) Object.defineProperty(globalThis, "document", original);
	else delete (globalThis as { document?: unknown }).document;
	await window.happyDOM.close();
});

function page(html: string): void {
	window.document.title = "Home";
	window.document.body.innerHTML = html;
}

function el<T>(selector: string): T {
	return window.document.querySelector(selector) as unknown as T;
}

describe("snapshot of iframes the walk would not reach", () => {
	it("lists a visible iframe inside an element whose role keeps the walk out", () => {
		page('<div role="tab"><iframe id="panel" title="Add password"></iframe></div><button>Top</button>');
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree).toContain('- iframe "Add password" [frame=0]');
	});

	it("lists a visible iframe after the node cap, ahead of the capped tree", () => {
		page(`${"<button>b</button>".repeat(2100)}<iframe title="Late panel"></iframe>`);
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree.split("\n")[0]).toBe('- iframe "Late panel" [frame=0]');
		expect(result.tree).toContain("[truncated");
	});

	it("reaches an iframe, and elements with refs, inside an open shadow root", () => {
		page('<div id="host"></div><button>Top</button>');
		const root = (el<HTMLElement>("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<input aria-label="Name"><button>Save</button><iframe title="Inside"></iframe>';
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree).toContain('- textbox "Name"');
		expect(result.tree).toContain('- button "Save" [ref=');
		expect(result.tree).toContain('- iframe "Inside" [frame=0]');
		const save = /- button "Save" \[ref=(e\d+)\]/.exec(result.tree)?.[1] as string;
		expect(pwExtPageAction({ kind: "click", target: save })).toEqual({ detail: 'clicked button "Save"' });
	});
});

describe("snapshot frame numbers with closed shadow roots", () => {
	it("counts an iframe in a closed root, so a later visible iframe keeps the number the frame probe gives it", () => {
		page('<div id="host"></div><iframe title="Visible"></iframe>');
		const host = el<HTMLElement>("#host") as unknown as { attachShadow(init: { mode: "closed" }): ShadowRoot };
		const root = host.attachShadow({ mode: "closed" });
		root.innerHTML = '<iframe title="Hidden away"></iframe>';
		Object.defineProperty(globalThis, "chrome", {
			configurable: true,
			writable: true,
			value: { dom: { openOrClosedShadowRoot: (node: Element) => (node === (host as unknown as Element) ? root : null) } },
		});
		try {
			const result = pwExtPageAction({ kind: "snapshot" });
			if (!("tree" in result)) throw new Error(JSON.stringify(result));
			expect(result.tree).toContain('- iframe "Visible" [frame=1]');
		} finally {
			Reflect.deleteProperty(globalThis, "chrome");
		}
	});

	it("skips SVG elements, which chrome.dom.openOrClosedShadowRoot refuses with a TypeError", () => {
		page('<svg><path d="M0 0"></path></svg><button>Save</button>');
		Object.defineProperty(globalThis, "chrome", {
			configurable: true,
			writable: true,
			value: {
				dom: {
					openOrClosedShadowRoot: (node: Element) => {
						if (node.namespaceURI !== "http://www.w3.org/1999/xhtml") throw new TypeError("Error in invocation of dom.openOrClosedShadowRoot(HTMLElement element): ");
						return null;
					},
				},
			},
		});
		try {
			const result = pwExtPageAction({ kind: "snapshot" });
			if (!("tree" in result)) throw new Error(JSON.stringify(result));
			expect(result.tree).toContain('- button "Save" [ref=');
		} finally {
			Reflect.deleteProperty(globalThis, "chrome");
		}
	});
});

describe("snapshot of iframes", () => {
	it("marks each visible iframe by its place among all frames and skips hidden ones", () => {
		page(`
			<iframe title="Ads" hidden></iframe>
			<iframe title="Add password" src="https://panel.example.test/"></iframe>
			<button>Top</button>
		`);
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree).toBe('- iframe "Add password" [frame=1]\n- button "Top" [ref=e1]');
	});

	it("prefixes refs for a frame and keeps the stored key local", () => {
		page("<button>Save</button>");
		const result = pwExtPageAction({ kind: "snapshot", refPrefix: "f2" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree).toBe('- button "Save" [ref=f2e1]');
		expect(pwExtPageAction({ kind: "click", target: "e1" })).toEqual({ detail: 'clicked button "Save"' });
	});
});

describe("snapshot", () => {
	it("lists roles, names and refs, and redacts secret field values", () => {
		page(`
			<h1>Welcome</h1>
			<nav><a href="/a">Docs</a></nav>
			<label for="email">Email</label><input id="email" value="me@example.test">
			<label>Password <input type="password" value="hunter2-secret"></label>
			<input name="api_token" value="abc123">
			<input type="checkbox" aria-label="Remember" checked>
			<button>Sign in</button>
			<div hidden><button>Ghost</button></div>
			<p>Some visible text</p>
		`);
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree).toContain('- heading "Welcome" [level=1]');
		expect(result.tree).toContain("- navigation");
		expect(result.tree).toContain('  - link "Docs" [ref=e1]');
		expect(result.tree).toContain('- textbox "Email" [ref=e2]: [redacted]');
		expect(result.tree).toContain('- textbox "Password" [ref=e3]: [redacted]');
		expect(result.tree).toContain("[redacted]");
		expect(result.tree).not.toContain("hunter2");
		expect(result.tree).not.toContain("abc123");
		expect(result.tree).toContain('- checkbox "Remember" [checked] [ref=e5]');
		expect(result.tree).toContain('- button "Sign in" [ref=e6]');
		expect(result.tree).not.toContain("Ghost");
		expect(result.text).toContain("Some visible text");
		expect(result.text).not.toContain("hunter2");
	});

	it("caps the tree size", () => {
		page(Array.from({ length: 3000 }, (_, i) => `<button>b${i}</button>`).join(""));
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error("no tree");
		expect(result.tree).toContain("[truncated");
		expect(result.tree.length).toBeLessThan(70_000);
	});
});

describe("click dispatches a full pointer sequence", () => {
	const TYPES = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove", "pointerdown", "mousedown", "pointerup", "mouseup", "click"];

	function record(target: Element): string[] {
		const seen: string[] = [];
		for (const type of TYPES) target.addEventListener(type, () => seen.push(type));
		return seen;
	}

	it("fires pointer and mouse events in the order a browser does, then click", () => {
		page('<button id="go">Go</button>');
		const seen = record(el("#go"));

		expect(pwExtPageAction({ kind: "click", target: "#go" })).toEqual({ detail: 'clicked button "Go"' });

		expect(seen).toEqual(TYPES);
	});

	it("gives the events the element's center, button and buttons", () => {
		page('<button id="go">Go</button>');
		const seen: { type: string; button: number; buttons: number; x: number; y: number }[] = [];
		for (const type of ["mousedown", "mouseup", "click"])
			el<HTMLElement>("#go").addEventListener(type, (event) => {
				const e = event as MouseEvent;
				seen.push({ type, button: e.button, buttons: e.buttons, x: e.clientX, y: e.clientY });
			});

		pwExtPageAction({ kind: "click", target: "#go" });

		expect(seen.map((entry) => [entry.type, entry.button, entry.buttons])).toEqual([
			["mousedown", 0, 1],
			["mouseup", 0, 0],
			["click", 0, 0],
		]);
		expect(new Set(seen.map((entry) => `${entry.x},${entry.y}`)).size).toBe(1);
	});

	it("focuses a focusable target on mousedown unless the page prevents it", () => {
		page('<input id="a"><input id="b">');
		el<HTMLElement>("#b").addEventListener("mousedown", (event) => event.preventDefault());

		pwExtPageAction({ kind: "click", target: "#a" });
		expect(window.document.activeElement?.id).toBe("a");

		pwExtPageAction({ kind: "click", target: "#b" });
		expect(window.document.activeElement?.id).toBe("a");
	});

	it("reaches a button inside an open shadow root", () => {
		page('<div id="host"></div>');
		const root = (el<HTMLElement>("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<button id="in">Save</button>';
		const inner = root.querySelector("#in") as HTMLElement;
		const seen = record(inner);
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		const ref = /- button "Save" \[ref=(e\d+)\]/.exec(result.tree)?.[1] as string;

		pwExtPageAction({ kind: "click", target: ref });

		expect(seen).toContain("mousedown");
		expect(seen.at(-1)).toBe("click");
	});
});

describe("click", () => {
	it("clicks a snapshot ref", () => {
		page(`<button id="go">Go</button>`);
		let clicks = 0;
		el<HTMLElement>("#go").addEventListener("click", () => clicks++);
		pwExtPageAction({ kind: "snapshot" });
		expect(pwExtPageAction({ kind: "click", target: "e1" })).toEqual({
			detail: 'clicked button "Go"',
		});
		expect(clicks).toBe(1);
	});

	it("clicks one CSS match and refuses none or several", () => {
		page(`<button class="a">One</button><button class="b">Two</button><button class="b">Three</button>`);
		expect(pwExtPageAction({ kind: "click", target: ".a" })).toEqual({
			detail: 'clicked button "One"',
		});
		expect(pwExtPageAction({ kind: "click", target: ".b" })).toEqual({
			error: expect.stringContaining("matches 2 elements"),
		});
		expect(pwExtPageAction({ kind: "click", target: ".none" })).toEqual({
			error: expect.stringContaining("No element"),
		});
		expect(pwExtPageAction({ kind: "click", target: "[[" })).toEqual({
			error: expect.stringContaining("not a valid"),
		});
	});

	it("counts matches and lists each one without touching the page", () => {
		page(`
			<input type="file" id="file-banner" name="banner">
			<input type="file" id="file-picture" name="picture">
			<input type="file" id="file-mark">
		`);
		let changed = 0;
		for (const input of window.document.querySelectorAll("input"))
			input.addEventListener("change", () => changed++);
		const result = pwExtPageAction({ kind: "count", target: "input[type=file]" }) as { detail: string };
		expect(result.detail.split("\n")).toEqual([
			"input[type=file] matches 3 elements",
			'1. <input type="file" id="file-banner" name="banner"> button',
			'2. <input type="file" id="file-picture" name="picture"> button',
			'3. <input type="file" id="file-mark"> button',
		]);
		expect(changed).toBe(0);
	});

	it("masks an id or name that looks like a generated id when counting, and keeps readable ones", () => {
		page(`
			<div role="option" id="AAMkADU3ZmFrZWZha2VmYWtl" name="fake%2Fid%3D%3D0"></div>
			<div role="option" id="message-row" name="row"></div>
		`);
		const result = pwExtPageAction({ kind: "count", target: "[role=option]" }) as { detail: string };
		expect(result.detail).toContain('<div id="[redacted]" name="[redacted]">');
		expect(result.detail).toContain('<div id="message-row" name="row">');
		expect(result.detail).not.toContain("AAMkAD");
	});

	it.each([
		"AAMkADU3ZmFrZWZha2VmYWtl",
		"3f2c9a1e-0b7d-4c55-9e21-7a0f00c0ffee",
		"x7Kq2mPz9Lw4Rt6Yv8Nb1Hc3",
		"QWERTYuiopASDFGhjklZXCVbnm",
		"1234567",
		"conversationlistview",
		"FindConversationResponseMessage",
		"message-row",
		"fake%2Fid%3D%3D0",
		"ab cd 1234567890 xyz",
	])("masks %s in count exactly when the shared id rule does", (id) => {
		page(`<div id="${id}"></div>`);
		const result = pwExtPageAction({ kind: "count", target: "div" }) as { detail: string };
		expect(result.detail.includes('id="[redacted]"')).toBe(looksLikeOpaqueId(id));
	});

	it("counts zero matches as a result, not an error", () => {
		page("<p>none</p>");
		expect(pwExtPageAction({ kind: "count", target: "input[type=file]" })).toEqual({
			detail: "input[type=file] matches 0 elements",
		});
	});

	it("caps the listed matches", () => {
		page("<button>x</button>".repeat(25));
		const lines = (pwExtPageAction({ kind: "count", target: "button" }) as { detail: string }).detail.split("\n");
		expect(lines[0]).toBe("button matches 25 elements");
		expect(lines).toHaveLength(22);
		expect(lines.at(-1)).toBe("… 5 more");
	});

	it("redacts matches inside a secret field when counting", () => {
		page(`<div contenteditable="true" id="api_token"><span>private-field-value</span></div><span>public</span>`);
		const result = pwExtPageAction({ kind: "count", target: "span" }) as { detail: string };
		expect(result.detail.split("\n")).toEqual([
			"span matches 2 elements",
			"1. <span> [redacted]",
			'2. <span> span "public"',
		]);
	});

	it("refuses an invalid selector when counting", () => {
		page("<p>x</p>");
		expect(pwExtPageAction({ kind: "count", target: "[[" })).toEqual({
			error: "[[ is not a valid CSS selector or ref.",
		});
	});

	it("asks for a new snapshot when a ref is unknown", () => {
		page(`<button>Go</button>`);
		expect(pwExtPageAction({ kind: "click", target: "e9" })).toEqual({
			error: expect.stringContaining("snapshot"),
		});
	});
});

describe("fill", () => {
	it("sets the value, fires input and change, and never echoes the value", () => {
		page(`<input id="q" aria-label="Search">`);
		const events: string[] = [];
		const input = el<HTMLInputElement>("#q");
		input.addEventListener("input", () => events.push("input"));
		input.addEventListener("change", () => events.push("change"));
		const result = pwExtPageAction({ kind: "fill", target: "#q", value: "kittens" });
		expect(result).toEqual({ detail: 'filled textbox "Search"' });
		expect(input.value).toBe("kittens");
		expect(events).toEqual([...Array(7).fill("input"), "change"]);
	});

	it("types each character with key, beforeinput and input events", () => {
		page(`<input id="q" aria-label="Search">`);
		const input = el<HTMLInputElement>("#q");
		const events: string[] = [];
		for (const kind of ["keydown", "keypress", "keyup"])
			input.addEventListener(kind, (event) => events.push(`${kind}:${(event as KeyboardEvent).key}`));
		for (const kind of ["beforeinput", "input"])
			input.addEventListener(kind, (event) => {
				const typed = event as InputEvent;
				const shape = (event as unknown) instanceof window.InputEvent ? `${typed.inputType}:${typed.data}` : "plain";
				events.push(`${kind}:${shape}:${input.value}`);
			});
		input.addEventListener("change", () => events.push("change"));
		pwExtPageAction({ kind: "fill", target: "#q", value: "ab" });
		expect(events).toEqual([
			"keydown:a",
			"keypress:a",
			"beforeinput:insertText:a:",
			"input:insertText:a:a",
			"keyup:a",
			"keydown:b",
			"keypress:b",
			"beforeinput:insertText:b:a",
			"input:insertText:b:ab",
			"keyup:b",
			"change",
		]);
	});

	it("drives a React-like controlled input and its Enter handler", () => {
		page(`<form id="f"><input id="q" aria-label="Search" role="combobox"></form>`);
		const input = el<HTMLInputElement>("#q");
		const native = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value") as PropertyDescriptor;
		let tracked = "";
		Object.defineProperty(input, "value", {
			configurable: true,
			get: () => native.get?.call(input),
			set: (next: string) => {
				tracked = next;
				native.set?.call(input, next);
			},
		});
		let state = "";
		const searches: string[] = [];
		const suggestions: string[] = [];
		input.addEventListener("input", (event) => {
			const current = native.get?.call(input) as string;
			if (current === tracked) return;
			tracked = current;
			state = current;
			if ((event as unknown) instanceof window.InputEvent && (event as InputEvent).inputType === "insertText") suggestions.push(state);
		});
		input.addEventListener("keydown", (event) => {
			if ((event as KeyboardEvent).key === "Enter") searches.push(state);
		});
		pwExtPageAction({ kind: "fill", target: "#q", value: "dglive" });
		pwExtPageAction({ kind: "press", chord: "Enter", key: "Enter", modifiers: [] });
		expect(state).toBe("dglive");
		expect(suggestions).toEqual(["d", "dg", "dgl", "dgli", "dgliv", "dglive"]);
		expect(searches).toEqual(["dglive"]);
	});

	it("replaces an existing value", () => {
		page(`<input id="t" aria-label="T" value="old">`);
		pwExtPageAction({ kind: "fill", target: "#t", value: "new" });
		expect(el<HTMLInputElement>("#t").value).toBe("new");
	});

	it("sets an email field in one step so whitespace inside the list survives", () => {
		page(`<input id="e" type="email" multiple aria-label="E" value="old@example.test">`);
		pwExtPageAction({ kind: "fill", target: "#e", value: "ada@example.test, bo@example.test" });
		expect(el<HTMLInputElement>("#e").value).not.toBe("ada@example.test,");
		expect(el<HTMLInputElement>("#e").value).toContain("bo@example.test");
	});

	it("clears the field for an empty value", () => {
		page(`<input id="t" aria-label="T" value="old">`);
		const input = el<HTMLInputElement>("#t");
		const kinds: string[] = [];
		input.addEventListener("input", (event) => kinds.push((event as InputEvent).inputType));
		expect(pwExtPageAction({ kind: "fill", target: "#t", value: "" })).toEqual({ detail: 'filled textbox "T"' });
		expect(input.value).toBe("");
		expect(kinds).toEqual(["deleteContentBackward"]);
	});

	it("reports a clear the page cancels", () => {
		page(`<input id="t" aria-label="T" value="old">`);
		const input = el<HTMLInputElement>("#t");
		input.addEventListener("beforeinput", (event) => event.preventDefault());
		expect(pwExtPageAction({ kind: "fill", target: "#t", value: "" })).toEqual({ error: 'textbox "T" kept its old value.' });
		expect(input.value).toBe("old");
	});

	it("keeps CRLF lines in a textarea and drops line breaks in an input", () => {
		page(`<textarea id="a" aria-label="A"></textarea><input id="t" aria-label="T">`);
		pwExtPageAction({ kind: "fill", target: "#a", value: "first\r\nsecond" });
		pwExtPageAction({ kind: "fill", target: "#t", value: "one\ntwo" });
		expect(el<HTMLTextAreaElement>("#a").value).toBe("first\nsecond");
		expect(el<HTMLInputElement>("#t").value).toBe("onetwo");
	});

	it("types at the caret a page handler leaves", () => {
		page(`<input id="t" aria-label="T">`);
		const input = el<HTMLInputElement>("#t");
		input.addEventListener("input", () => {
			if (input.value.includes(")")) return;
			input.value += ")";
			input.setSelectionRange(input.value.length - 1, input.value.length - 1);
		});
		pwExtPageAction({ kind: "fill", target: "#t", value: "ab" });
		expect(input.value).toBe("ab)");
	});

	it("follows a caret a keydown handler moves", () => {
		page(`<input id="t" aria-label="T">`);
		const input = el<HTMLInputElement>("#t");
		input.addEventListener("keydown", (event) => {
			if ((event as KeyboardEvent).key === "b") input.setSelectionRange(0, 0);
		});
		pwExtPageAction({ kind: "fill", target: "#t", value: "ab" });
		expect(input.value).toBe("ba");
	});

	it("sends legacy character codes a keypress filter reads", () => {
		const Native = window.KeyboardEvent;
		class Legacy extends Native {
			constructor(type: string, init: { charCode?: number; keyCode?: number }) {
				super(type, init as never);
				Object.defineProperty(this, "charCode", { value: init.charCode ?? 0 });
				Object.defineProperty(this, "keyCode", { value: init.keyCode ?? 0 });
			}
		}
		(window as unknown as { KeyboardEvent: unknown }).KeyboardEvent = Legacy;
		page(`<input id="t" aria-label="T">`);
		const input = el<HTMLInputElement>("#t");
		const downs: number[] = [];
		input.addEventListener("keydown", (event) => downs.push((event as KeyboardEvent).keyCode));
		input.addEventListener("keypress", (event) => {
			const code = (event as KeyboardEvent).charCode;
			if (code < 48 || code > 57) event.preventDefault();
		});
		expect(pwExtPageAction({ kind: "fill", target: "#t", value: "1a2" })).toEqual({ error: 'textbox "T" took 1 of 3 characters.' });
		expect(input.value).toBe("1");
		expect(downs).toEqual([49, 65]);
	});

	it("inserts textarea line breaks without an Enter key", () => {
		page(`<textarea id="a" aria-label="A"></textarea>`);
		const area = el<HTMLTextAreaElement>("#a");
		const sent: string[] = [];
		const kinds: string[] = [];
		area.addEventListener("keydown", (event) => {
			if ((event as KeyboardEvent).key !== "Enter") return;
			sent.push(area.value);
			event.preventDefault();
		});
		area.addEventListener("input", (event) => kinds.push((event as InputEvent).inputType));
		expect(pwExtPageAction({ kind: "fill", target: "#a", value: "one\ntwo" })).toEqual({ detail: expect.stringContaining("filled") });
		expect(area.value).toBe("one\ntwo");
		expect(sent).toEqual([]);
		expect(kinds[3]).toBe("insertLineBreak");
	});

	it("stops typing when the page locks the field", () => {
		page(`<input id="t" aria-label="T">`);
		const input = el<HTMLInputElement>("#t");
		input.addEventListener("input", () => {
			input.readOnly = true;
		});
		expect(pwExtPageAction({ kind: "fill", target: "#t", value: "abc" })).toEqual({ error: 'textbox "T" took 1 of 3 characters.' });
		expect(input.value).toBe("a");
	});

	it("stops at maxlength and reports the count without the text", () => {
		page(`<input id="t" aria-label="T" maxlength="3">`);
		const result = pwExtPageAction({ kind: "fill", target: "#t", value: "abcde" });
		expect(result).toEqual({ error: 'textbox "T" took 3 of 5 characters.' });
		expect(el<HTMLInputElement>("#t").value).toBe("abc");
	});

	it("skips a character whose keydown the page cancels", () => {
		page(`<input id="t" aria-label="T">`);
		const input = el<HTMLInputElement>("#t");
		input.addEventListener("keydown", (event) => event.preventDefault());
		expect(pwExtPageAction({ kind: "fill", target: "#t", value: "ab" })).toEqual({ error: 'textbox "T" took 0 of 2 characters.' });
		expect(input.value).toBe("");
	});

	it("sets a number field in one step", () => {
		page(`<input id="n" type="number" aria-label="N">`);
		expect(pwExtPageAction({ kind: "fill", target: "#n", value: "-1e3" })).toEqual({ detail: expect.stringContaining("filled") });
		expect(el<HTMLInputElement>("#n").value).toBe("-1e3");
	});

	it("lets press continue typing after fill", () => {
		page(`<input id="q" aria-label="Q">`);
		pwExtPageAction({ kind: "fill", target: "#q", value: "ab" });
		pwExtPageAction({ kind: "press", chord: "c", key: "c", modifiers: [] });
		expect(el<HTMLInputElement>("#q").value).toBe("abc");
	});

	it.each([
		`<input id="t" type="password">`,
		`<input id="t" autocomplete="one-time-code">`,
		`<input id="t" name="client_secret">`,
	])("refuses a secret field: %s", (html) => {
		page(html);
		expect(pwExtPageAction({ kind: "fill", target: "#t", value: "x" })).toEqual({
			error: expect.stringContaining("password or secret"),
		});
		expect(el<HTMLInputElement>("#t").value).toBe("");
	});

	describe("select", () => {
		const SELECT = `<label>Doctor <select id="s"><option value="">Select rank</option><option value="1">Dr. Ada Lane</option><option value="2">Dr. Bo Park</option></select></label>`;

		it.each([
			["2", "2"],
			["Dr. Ada Lane", "1"],
			["dr. bo park", "2"],
		])("picks the option %s and fires input and change", (value, picked) => {
			page(SELECT);
			const select = el<HTMLSelectElement>("#s");
			const events: string[] = [];
			select.addEventListener("input", () => events.push("input"));
			select.addEventListener("change", () => events.push("change"));
			expect(pwExtPageAction({ kind: "fill", target: "#s", value })).toEqual({
				detail: expect.stringContaining("selected"),
			});
			expect(select.value).toBe(picked);
			expect(events).toEqual(["input", "change"]);
		});

		it("names the options when nothing matches, and changes nothing", () => {
			page(SELECT);
			const result = pwExtPageAction({ kind: "fill", target: "#s", value: "Dr. Nobody" });
			expect(result).toEqual({ error: expect.stringContaining('no option "Dr. Nobody"') });
			expect((result as { error: string }).error).toContain("Dr. Ada Lane");
			expect(el<HTMLSelectElement>("#s").value).toBe("");
		});

		it.each([
			`<select id="s" aria-label="Rank"><option value="1">One</option><option value="2" disabled>Two</option></select>`,
			`<select id="s" aria-label="Rank"><option value="1">One</option><optgroup label="G" disabled><option value="2">Two</option></optgroup></select>`,
		])("refuses a disabled option and changes nothing: %s", (html) => {
			page(html);
			expect(pwExtPageAction({ kind: "fill", target: "#s", value: "Two" })).toEqual({
				error: expect.stringContaining("disabled"),
			});
			expect(el<HTMLSelectElement>("#s").value).toBe("1");
		});

		it("matches an option by its label attribute, as the browser shows it", () => {
			page(`<select id="s" aria-label="Doctor"><option value="">-</option><option value="1" label="Dr. Ada">fallback</option></select>`);
			expect(pwExtPageAction({ kind: "fill", target: "#s", value: "Dr. Ada" })).toEqual({
				detail: expect.stringContaining("Dr. Ada"),
			});
			expect(el<HTMLSelectElement>("#s").value).toBe("1");
		});

		it("refuses a secret value for a field that is not secret", () => {
			page(SELECT);
			const secret = "x".repeat(60);
			const result = pwExtPageAction({ kind: "fill", target: "#s", value: secret, secret: true }, undefined, true);
			expect(result).toEqual({ error: expect.stringContaining("only a password or secret field") });
			expect(JSON.stringify(result)).not.toContain("xxxx");
		});

		it("refuses a secret fill once the unmask deadline passed", () => {
			page(`<input id="p" type="password" aria-label="Password">`);
			const result = pwExtPageAction(
				{ kind: "fill", target: "#p", value: "orchid-maple", secret: true, until: Date.now() - 1 },
				undefined,
				true,
			);
			expect(result).toEqual({ error: expect.stringContaining("only during an unmask grant") });
			expect(el<HTMLInputElement>("#p").value).toBe("");
		});

		it("refuses a multiple select", () => {
			page(`<select id="s" multiple aria-label="Tags"><option>a</option></select>`);
			expect(pwExtPageAction({ kind: "fill", target: "#s", value: "a" })).toEqual({
				error: expect.stringContaining("multiple"),
			});
		});
	});

	describe("date and time", () => {
		it.each([
			["date", "2026-11-20"],
			["time", "09:30"],
			["datetime-local", "2026-11-20T09:30"],
			["time", "09:30:00"],
		])("sets a %s input", (type, value) => {
			page(`<input id="d" type="${type}" aria-label="When">`);
			expect(pwExtPageAction({ kind: "fill", target: "#d", value })).toEqual({
				detail: expect.stringContaining("filled"),
			});
			expect(el<HTMLInputElement>("#d").value).not.toBe("");
		});

		it.each([
			["date", "11/20/2026", "YYYY-MM-DD"],
			["time", "9:30 AM", "HH:MM"],
		])("rejects a %s value in the wrong format and names the format", (type, value, format) => {
			page(`<input id="d" type="${type}" aria-label="When">`);
			expect(pwExtPageAction({ kind: "fill", target: "#d", value })).toEqual({
				error: expect.stringContaining(format),
			});
			expect(el<HTMLInputElement>("#d").value).toBe("");
		});
	});

	it("keeps the old date when the browser rejects a new one", () => {
		page(`<input id="d" type="date" aria-label="When" value="2026-11-20">`);
		expect(pwExtPageAction({ kind: "fill", target: "#d", value: "2026-99-99" })).toEqual({
			error: expect.stringContaining("YYYY-MM-DD"),
		});
		expect(el<HTMLInputElement>("#d").value).toBe("2026-11-20");
	});

	it("applies the grant when it reads captured page errors, not when it captures them", () => {
		page(`<p>x</p>`);
		pwExtPageAction({ kind: "console" });
		window.dispatchEvent(new window.ErrorEvent("error", { message: "failed for ada@clinic.test" }));
		expect(JSON.stringify(pwExtPageAction({ kind: "console" }))).not.toContain("ada@clinic.test");
		expect(JSON.stringify(pwExtPageAction({ kind: "console" }, undefined, true))).toContain("ada@clinic.test");
	});

	it("masks a held secret before it shortens page text", () => {
		const secret = "S".repeat(100);
		page(`<h1>${secret}</h1>`);
		const result = pwExtPageAction({ kind: "snapshot" }, undefined, false, [secret]);
		expect(JSON.stringify(result)).not.toContain("SSSS");
	});

	it("keeps masking a token value when a held secret is its label", () => {
		page(`<p>token=opensesame-value</p>`);
		const result = pwExtPageAction({ kind: "snapshot" }, undefined, false, ["token"]);
		expect(JSON.stringify(result)).not.toContain("opensesame");
	});

	it("masks a held secret after the page collapses its whitespace", () => {
		const secret = "orchid  maple  lantern";
		page(`<p>${secret}</p>`);
		const result = pwExtPageAction({ kind: "snapshot" }, undefined, false, [secret]);
		expect(JSON.stringify(result)).not.toContain("maple");
	});

	it("refuses a non-editable target", () => {
		page(`<button id="b">B</button><input id="r" readonly>`);
		for (const target of ["#b", "#r"])
			expect(pwExtPageAction({ kind: "fill", target, value: "x" })).toEqual({
				error: expect.stringContaining("cannot be filled"),
			});
	});
});

describe("selection", () => {
	it("returns selected page text", () => {
		page(`<p id="p">Hello world</p>`);
		const range = window.document.createRange();
		range.selectNodeContents(el<Node>("#p") as never);
		window.getSelection()?.addRange(range);
		expect(pwExtPageAction({ kind: "selection" })).toEqual({ text: "Hello world" });
	});

	it("returns nothing from a focused password field", () => {
		page(`<input id="pw" type="password" value="secret-value">`);
		const input = el<HTMLInputElement>("#pw");
		input.focus();
		input.setSelectionRange(0, 12);
		expect(pwExtPageAction({ kind: "selection" })).toEqual({ text: "" });
	});
});

describe("console", () => {
	it("starts capture on the first call and reports later errors", () => {
		page("");
		expect(pwExtPageAction({ kind: "console" })).toEqual({
			started: true,
			entries: [],
		});
		const ErrorEventCtor = window.ErrorEvent;
		window.dispatchEvent(
			new ErrorEventCtor("error", {
				message: "Boom",
				filename: "https://app.example.test/a.js",
				lineno: 4,
			}),
		);
		const second = pwExtPageAction({ kind: "console" });
		expect(second).toEqual({
			started: false,
			entries: ["[error] Boom (https://app.example.test/a.js:4)"],
		});
	});
});

describe("review round 1 hardening", () => {
	it("refuses to act when the document URL differs from the tab URL", () => {
		page(`<button id="go">Go</button>`);
		let clicks = 0;
		el<HTMLElement>("#go").addEventListener("click", () => clicks++);
		expect(
			pwExtPageAction({ kind: "click", target: "#go" }, "https://other.example.test/"),
		).toEqual({ error: expect.stringContaining("changed") });
		expect(clicks).toBe(0);
		expect(
			pwExtPageAction({ kind: "click", target: "#go" }, "https://app.example.test/home"),
		).toEqual({ detail: 'clicked button "Go"' });
	});

	it("keeps secret textarea and contenteditable text out of the visible text", () => {
		page(`
			<textarea name="client_secret">unpatterned-credential-123</textarea>
			<div contenteditable="true" id="api_token" role="textbox">second-credential-456</div>
			<p>public words</p>
		`);
		const result = pwExtPageAction({ kind: "snapshot" });
		const text = JSON.stringify(result);
		expect(text).not.toContain("unpatterned-credential-123");
		expect(text).not.toContain("second-credential-456");
		expect(text).toContain("public words");
	});

	it("returns nothing for a selection inside a secret field", () => {
		page(`<div contenteditable="true" id="api_token"><span id="s">second-credential-456</span></div>`);
		const range = window.document.createRange();
		range.selectNodeContents(el<Node>("#s") as never);
		window.getSelection()?.addRange(range);
		expect(pwExtPageAction({ kind: "selection" })).toEqual({ text: "" });
	});

	it("bounds page-controlled strings in its result", () => {
		page(`<button id="b" role="${"x".repeat(5000)}">Go</button>`);
		window.document.title = "t".repeat(1_000_000);
		const snap = pwExtPageAction({ kind: "snapshot" });
		expect(JSON.stringify(snap).length).toBeLessThan(100_000);
		const click = pwExtPageAction({ kind: "click", target: "#b" });
		expect(JSON.stringify(click).length).toBeLessThan(500);
	});
});

describe("review round 2 hardening", () => {
	it("leaves multiline and long secrets out of ancestor names and text", () => {
		const long = "k".repeat(120);
		page(`<div role="group"><div contenteditable="true" id="api_token">correct
horse
battery
staple</div></div>
		<button><span>Save</span><textarea name="client_secret">${long}</textarea></button>`);
		const text = JSON.stringify(pwExtPageAction({ kind: "snapshot" }));
		for (const word of ["correct", "horse", "staple", "kkkkkkkkkk"])
			expect(text).not.toContain(word);
		expect(text).toContain('button \\"Save\\"');
	});

	it("returns nothing when a selection crosses a secret field", () => {
		page(`<p id="a">public</p><div contenteditable="true" id="api_token">hidden-secret</div><p id="b">after</p>`);
		const range = window.document.createRange();
		range.setStart(el<Node>("#a") as never, 0);
		range.setEnd(el<Node>("#b") as never, 1);
		window.getSelection()?.addRange(range);
		expect(pwExtPageAction({ kind: "selection" })).toEqual({ text: "" });
	});

	it("redacts token-like text before it leaves the page", () => {
		page(`<p>Bearer super-secret-access-token and ghp_abcdefghijklmnopqrstu</p>`);
		const text = JSON.stringify(pwExtPageAction({ kind: "snapshot" }));
		expect(text).not.toContain("super-secret-access-token");
		expect(text).not.toContain("ghp_abcdefghijklmnopqrstu");
	});
});

describe("upload", () => {
	it("sets one file on a file input and fires input and change", () => {
		page(`<input id="f" type="file" aria-label="Attach">`);
		const events: string[] = [];
		const input = el<HTMLInputElement>("#f");
		input.addEventListener("input", () => events.push("input"));
		input.addEventListener("change", () => events.push("change"));
		const result = pwExtPageAction({
			kind: "upload",
			target: "#f",
			base64: Buffer.from("hello").toString("base64"),
			fileName: "a.txt",
			fileType: "text/plain",
		});
		expect(result).toEqual({ detail: 'uploaded a.txt to button "Attach"' });
		expect(input.files?.length).toBe(1);
		expect(input.files?.[0]?.name).toBe("a.txt");
		expect(input.files?.[0]?.size).toBe(5);
		expect(events).toEqual(["input", "change"]);
	});

	it.each([`<input id="f" type="file" disabled>`, `<button id="f" disabled>x</button>`])(
		"refuses a disabled target: %s",
		(html) => {
			page(html);
			expect(
				pwExtPageAction({ kind: "upload", target: "#f", base64: "aGk=", fileName: "a.txt", fileType: "text/plain" }),
			).toEqual({ error: expect.stringContaining("disabled") });
		},
	);

	it("drops the file on a target without a file input, so a drop zone around it receives it", () => {
		page(`<div id="zone"><button id="b">Paste, drop, or click to add files</button></div>`);
		const seen: string[] = [];
		let dropped: string | undefined;
		for (const type of ["dragenter", "dragover", "drop"])
			el<HTMLElement>("#zone").addEventListener(type, (event) => {
				seen.push(type);
				if (type === "drop") dropped = (event as DragEvent).dataTransfer?.files[0]?.name;
			});
		const result = pwExtPageAction({
			kind: "upload",
			target: "#b",
			base64: Buffer.from("hello").toString("base64"),
			fileName: "clip.mp4",
			fileType: "video/mp4",
		});
		expect(result).toEqual({ detail: expect.stringContaining("dropped clip.mp4") });
		expect(seen).toEqual(["dragenter", "dragover", "drop"]);
		expect(dropped).toBe("clip.mp4");
	});

	it("pastes the file into a textarea and does not also drop it", () => {
		page(`<textarea id="t" aria-label="Comment"></textarea>`);
		const seen: string[] = [];
		let pasted: string | undefined;
		for (const type of ["dragenter", "dragover", "drop", "paste"])
			el<HTMLElement>("#t").addEventListener(type, (event) => {
				seen.push(type);
				if (type === "paste") pasted = (event as ClipboardEvent).clipboardData?.files[0]?.name;
			});
		const result = pwExtPageAction({
			kind: "upload",
			target: "#t",
			base64: Buffer.from("hello").toString("base64"),
			fileName: "clip.mp4",
			fileType: "video/mp4",
		});
		expect(result).toEqual({ detail: expect.stringContaining("pasted clip.mp4") });
		expect(seen).toEqual(["paste"]);
		expect(pasted).toBe("clip.mp4");
	});

	it("drops the file on an input of type button, not pastes it", () => {
		page(`<div id="zone"><input id="b" type="button" value="Add"></div>`);
		const seen: string[] = [];
		el<HTMLElement>("#zone").addEventListener("drop", () => seen.push("drop"));
		el<HTMLElement>("#zone").addEventListener("paste", () => seen.push("paste"));
		pwExtPageAction({ kind: "upload", target: "#b", base64: "aGk=", fileName: "a.txt", fileType: "text/plain" });
		expect(seen).toEqual(["drop"]);
	});

	it("finds the target of an upload by a getBy locator", () => {
		page(`<div id="zone"><button>Add files</button><button>Other</button></div>`);
		let dropped = false;
		el<HTMLElement>("#zone").addEventListener("drop", () => (dropped = true));
		const result = pwExtPageAction({
			kind: "upload",
			target: "getByRole('button', { name: 'Add files' })",
			base64: "aGk=",
			fileName: "a.txt",
			fileType: "text/plain",
		});
		expect(result).toEqual({ detail: expect.stringContaining("dropped a.txt") });
		expect(dropped).toBe(true);
	});
});

describe("getBy locators", () => {
	const count = (target: string) => pwExtPageAction({ kind: "count", target }) as { detail?: string; error?: string };

	beforeEach(() => {
		page(`
			<label for="e">Email</label><input id="e" placeholder="you@here" data-testid="mail">
			<span title="Close it">x</span><button>Save draft</button>
			<button>Save</button>
			<img alt="Logo mark" src="x.png">
			<p>Hello <b>world</b></p>
		`);
	});

	it("matches by role and name, as a substring unless exact", () => {
		expect(count("getByRole('button', { name: 'Save' })").detail).toContain("matches 2 elements");
		expect(count("getByRole('button', { name: 'Save', exact: true })").detail).toContain("matches 1 element\n");
		expect(count('getByRole("button")').detail).toContain("matches 2 elements");
	});

	it.each([
		["getByLabel('Email')", 1],
		["getByPlaceholder('you@')", 1],
		["getByAltText('logo')", 1],
		["getByTitle('Close')", 1],
		["getByTestId('mail')", 1],
		["getByTestId('mai')", 0],
		["getByText('world')", 1],
		["getByText('Save', { exact: true })", 1],
	])("%s matches %i", (target, matches) => {
		expect(count(target).detail?.split("\n")[0]).toMatch(new RegExp(`matches ${matches} element`));
	});

	it("narrows with first, last and nth", () => {
		expect(count("getByRole('button').first()").detail).toContain("Save draft");
		expect(count("getByRole('button').last()").detail).toContain('button "Save"');
		expect(count("getByRole('button').nth(1)").detail).toContain('button "Save"');
	});

	it("refuses an option it cannot honor, so a constraint is never dropped", () => {
		expect(count("getByRole('button', { name: /Save/ })").error).toContain("not a supported getBy locator");
		expect(count("getByRole('button', { level: 2 })").error).toContain("not a supported getBy locator");
	});

	it("matches a name longer than the 80 characters a snapshot shows", () => {
		const long = "x".repeat(120);
		page(`<button>${long}</button>`);
		expect(count(`getByRole('button', { name: '${long}', exact: true })`).detail).toContain("matches 1 element");
	});

	it("matches a label on the control, not on a span inside the label", () => {
		page("<label><span>Email</span><input></label>");
		expect(count("getByLabel('Email')").detail).toContain("matches 1 element");
	});

	it("matches text split across inline elements", () => {
		page("<button>Up<span>load</span></button>");
		expect(count("getByText('Upload')").detail).toContain("matches 1 element");
	});

	it("names an unsupported locator instead of treating it as CSS", () => {
		expect(count("getByRole(foo)").error).toContain("not a supported getBy locator");
		expect(count("getByNothing('x')").error).toContain("not a supported getBy locator");
	});
});

describe("snapshot failure", () => {
	it("names the page error when the walk throws", () => {
		page("<button>Go</button>");
		Object.defineProperty(window.document.body, "children", {
			get() {
				throw new TypeError("boom");
			},
		});
		expect(pwExtPageAction({ kind: "snapshot" })).toEqual({
			error: expect.stringContaining("TypeError: boom"),
		});
	});

	it("survives a form whose input named id hides the id of the form", () => {
		page(`<form id="f"><input name="id" aria-label="Key"><button>Go</button></form>`);
		Object.defineProperty(el<HTMLElement>("#f"), "id", { value: {} });
		const result = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in result)) throw new Error(JSON.stringify(result));
		expect(result.tree).toContain('- button "Go"');
	});
});

describe("review round 3 hardening", () => {
	it("redacts a long token before shortening a field value", () => {
		const jwt = `eyJ${"A".repeat(40)}.${"B".repeat(300)}.${"C".repeat(40)}`;
		page(`<input aria-label="Data" value="${jwt}"><p>mail me@example.test</p>`);
		const text = JSON.stringify(pwExtPageAction({ kind: "snapshot" }));
		expect(text).not.toContain("eyJAAAA");
		expect(text).not.toContain("me@example.test");
	});
});

describe("unmask grant", () => {
	it("shows email addresses in a snapshot only while unmasked, and keeps tokens masked", () => {
		page(`<label for="e">Email</label><input id="e" value="ada@clinic.test"><p>token=abc123def456 ada@clinic.test</p>`);
		const masked = pwExtPageAction({ kind: "snapshot" }) as { tree: string; text: string };
		expect(`${masked.tree}${masked.text}`).not.toContain("ada@clinic.test");
		const shown = pwExtPageAction({ kind: "snapshot" }, undefined, true) as { tree: string; text: string };
		expect(shown.tree).toContain("ada@clinic.test");
		expect(shown.text).toContain("ada@clinic.test");
		expect(shown.text).not.toContain("abc123def456");
	});

	it("keeps a password field's value out of the snapshot even while unmasked", () => {
		page(`<label>Password <input id="p" type="password" value="Temp-Pass-123"></label>`);
		const shown = pwExtPageAction({ kind: "snapshot" }, undefined, true) as { tree: string; text: string };
		expect(`${shown.tree}${shown.text}`).not.toContain("Temp-Pass-123");
	});

	it("fills a password field only with a grant and a secret value, and never echoes it", () => {
		page(`<label>Password <input id="p" type="password"></label>`);
		const action = { kind: "fill" as const, target: "#p", value: "Temp-Pass-123" };
		expect(pwExtPageAction(action)).toEqual({ error: expect.stringContaining("pw --ext unmask") });
		expect(pwExtPageAction(action, undefined, true)).toEqual({ error: expect.stringContaining("--value-env") });
		expect(el<HTMLInputElement>("#p").value).toBe("");
		const result = pwExtPageAction({ ...action, secret: true }, undefined, true);
		expect(result).toEqual({ detail: expect.stringContaining("filled") });
		expect(JSON.stringify(result)).not.toContain("Temp-Pass-123");
		expect(el<HTMLInputElement>("#p").value).toBe("Temp-Pass-123");
	});

	it("sets a secret in one step so no prefix of it reaches the page", () => {
		page(`<label>Password <input id="p" type="password"></label>`);
		const input = el<HTMLInputElement>("#p");
		const seen: string[] = [];
		input.addEventListener("keydown", () => seen.push("keydown"));
		input.addEventListener("input", () => seen.push(input.value));
		pwExtPageAction({ kind: "fill", target: "#p", value: "Temp-Pass-123", secret: true }, undefined, true);
		expect(seen).toEqual(["Temp-Pass-123"]);
	});
});

describe("page deadline", () => {
	it("does not click when the action reaches the page after its deadline", () => {
		page(`<button id="go">Go</button>`);
		let clicks = 0;
		document.getElementById("go")?.addEventListener("click", () => clicks++);
		expect(pwExtPageAction({ kind: "click", target: "#go" }, undefined, false, [], Date.now() - 1)).toEqual({
			error: expect.stringContaining("too late"),
		});
		expect(clicks).toBe(0);
		expect(pwExtPageAction({ kind: "click", target: "#go" }, undefined, false, [], Date.now() + 60_000)).not.toHaveProperty("error");
		expect(clicks).toBe(1);
	});
});

describe("press", () => {
	const press = (chord: string, key = chord, modifiers: string[] = []) =>
		pwExtPageAction({ kind: "press", chord, key, modifiers });

	function keys(target: { addEventListener(type: string, fn: (event: KeyboardEvent) => void): void }): string[] {
		const seen: string[] = [];
		for (const type of ["keydown", "keypress", "keyup"])
			target.addEventListener(type, (event) => seen.push(`${event.type}:${event.key}:${event.code}`));
		return seen;
	}

	it("submits a search form through its button when the page leaves Enter alone", () => {
		page(`<form id="f"><label for="q">Search</label><input id="q"><button>Go</button></form>`);
		let submitted = 0;
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			submitted++;
		});
		const seen = keys(el<HTMLElement>("#q"));
		el<HTMLInputElement>("#q").focus();
		expect(press("Enter")).toEqual({ detail: 'pressed Enter on textbox "Search"; clicked button "Go" to submit the form' });
		expect(submitted).toBe(1);
		expect(seen).toEqual(["keydown:Enter:Enter", "keypress:Enter:Enter", "keyup:Enter:Enter"]);
	});

	it("submits a form without a button", () => {
		page(`<form id="f"><input id="q" aria-label="Search"></form>`);
		let submitted = 0;
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			submitted++;
		});
		el<HTMLInputElement>("#q").focus();
		expect(press("Enter")).toEqual({ detail: 'pressed Enter on textbox "Search"; submitted the form' });
		expect(submitted).toBe(1);
	});

	it("does not submit when the page handles Enter itself", () => {
		page(`<form id="f"><input id="q" aria-label="Search"></form>`);
		let submitted = 0;
		let handled = 0;
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			submitted++;
		});
		el<HTMLElement>("#q").addEventListener("keydown", (event) => {
			if ((event as KeyboardEvent).key === "Enter") {
				handled++;
				event.preventDefault();
			}
		});
		el<HTMLInputElement>("#q").focus();
		expect(press("Enter")).toEqual({ detail: 'pressed Enter on textbox "Search"' });
		expect(handled).toBe(1);
		expect(submitted).toBe(0);
	});

	it("types a plain character and deletes it with Backspace, firing input each time", () => {
		page(`<input id="q" aria-label="Search" value="ca">`);
		const input = el<HTMLInputElement>("#q");
		const inputs: string[] = [];
		input.addEventListener("input", (event) => inputs.push((event as InputEvent).inputType));
		input.focus();
		input.setSelectionRange(2, 2);
		expect(press("t")).toEqual({ detail: 'pressed t on textbox "Search"' });
		expect(input.value).toBe("cat");
		expect(press("Backspace")).toEqual({ detail: 'pressed Backspace on textbox "Search"' });
		expect(input.value).toBe("ca");
		expect(inputs).toEqual(["insertText", "deleteContentBackward"]);
	});

	it("sends a modifier chord as events only", () => {
		page(`<input id="q" aria-label="Search" value="cat">`);
		const input = el<HTMLInputElement>("#q");
		const chords: string[] = [];
		input.addEventListener("keydown", (event) => {
			const e = event as KeyboardEvent;
			chords.push(`${e.ctrlKey ? "Control+" : ""}${e.shiftKey ? "Shift+" : ""}${e.key}`);
		});
		input.focus();
		expect(press("Control+a", "a", ["Control"])).toEqual({ detail: 'pressed Control+a on textbox "Search"' });
		expect(input.value).toBe("cat");
		expect(chords).toEqual(["Control+a"]);
	});

	it("moves focus with Tab and Shift+Tab", () => {
		page(`<input id="a" aria-label="A"><button id="b">B</button><input id="c" aria-label="C" disabled>`);
		el<HTMLInputElement>("#a").focus();
		expect(press("Tab")).toEqual({ detail: 'pressed Tab on textbox "A"; focus moved to button "B"' });
		expect(window.document.activeElement?.id).toBe("b");
		expect(press("Shift+Tab", "Tab", ["Shift"])).toEqual({ detail: 'pressed Shift+Tab on button "B"; focus moved to textbox "A"' });
		expect(window.document.activeElement?.id).toBe("a");
	});

	it("sends Escape and arrow keys to the focused element without a default action", () => {
		page(`<div id="list" role="listbox" tabindex="0" aria-label="Results"></div>`);
		const list = el<HTMLElement>("#list");
		const seen = keys(list);
		list.focus();
		expect(press("ArrowDown")).toEqual({ detail: 'pressed ArrowDown on listbox "Results"' });
		expect(press("Escape")).toEqual({ detail: 'pressed Escape on listbox "Results"' });
		expect(seen).toEqual(["keydown:ArrowDown:ArrowDown", "keyup:ArrowDown:ArrowDown", "keydown:Escape:Escape", "keyup:Escape:Escape"]);
	});

	it("clicks a focused button on Enter", () => {
		page(`<button id="go">Go</button>`);
		let clicks = 0;
		el<HTMLElement>("#go").addEventListener("click", () => clicks++);
		el<HTMLElement>("#go").focus();
		expect(press("Enter")).toEqual({ detail: 'pressed Enter on button "Go"; clicked button "Go"' });
		expect(clicks).toBe(1);
	});

	it("sends the key to the page when nothing has focus", () => {
		page(`<p>Hi</p>`);
		const seen = keys(window.document.body as unknown as HTMLElement);
		expect(press("Escape")).toEqual({ detail: "pressed Escape on the page" });
		expect(seen).toEqual(["keydown:Escape:Escape", "keyup:Escape:Escape"]);
	});

	it("refuses to type into a password field but still submits it with Enter", () => {
		page(`<form id="f"><input id="pw" type="password" aria-label="Password" value="hunter2-x"></form>`);
		let submitted = 0;
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			submitted++;
		});
		const input = el<HTMLInputElement>("#pw");
		const seen = keys(input);
		input.focus();
		for (const key of ["x", "Backspace", "Delete"])
			expect(press(key)).toEqual({ error: expect.stringContaining("does not type into a password or secret field") });
		expect(input.value).toBe("hunter2-x");
		expect(seen).toEqual([]);
		expect(press("Enter")).toEqual({ detail: 'pressed Enter on textbox "Password"; submitted the form' });
		expect(submitted).toBe(1);
	});
});

describe("press edge cases", () => {
	const press = (key: string) => pwExtPageAction({ kind: "press", chord: key, key, modifiers: [] });

	it("does not submit a buttonless form with two text fields", () => {
		page(`<form id="f"><input id="a" aria-label="A"><input id="b" aria-label="B"></form>`);
		let submitted = 0;
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			submitted++;
		});
		el<HTMLInputElement>("#a").focus();
		expect(press("Enter")).toEqual({ detail: 'pressed Enter on textbox "A"' });
		expect(submitted).toBe(0);
	});

	it("leaves the value alone when beforeinput is canceled", () => {
		page(`<input id="q" aria-label="Q" value="ca">`);
		const input = el<HTMLInputElement>("#q");
		let inputs = 0;
		input.addEventListener("beforeinput", (event) => event.preventDefault());
		input.addEventListener("input", () => inputs++);
		input.focus();
		input.setSelectionRange(2, 2);
		press("t");
		expect(input.value).toBe("ca");
		expect(inputs).toBe(0);
	});

	it("keeps to maxlength", () => {
		page(`<input id="q" aria-label="Q" value="cat" maxlength="3">`);
		const input = el<HTMLInputElement>("#q");
		input.focus();
		input.setSelectionRange(3, 3);
		press("a");
		expect(input.value).toBe("cat");
	});

	it("deletes a whole emoji with Backspace and Delete", () => {
		page(`<input id="q" aria-label="Q" value="a😀b😀">`);
		const input = el<HTMLInputElement>("#q");
		input.focus();
		input.setSelectionRange(3, 3);
		press("Backspace");
		expect(input.value).toBe("ab😀");
		input.setSelectionRange(2, 2);
		press("Delete");
		expect(input.value).toBe("ab");
	});

	it("skips a control disabled through its fieldset on Tab", () => {
		page(`<input id="a" aria-label="A"><fieldset disabled><input id="b" aria-label="B"></fieldset><button id="c">C</button>`);
		el<HTMLInputElement>("#a").focus();
		expect(press("Tab")).toEqual({ detail: 'pressed Tab on textbox "A"; focus moved to button "C"' });
	});
});

describe("press commit and targets", () => {
	const press = (chord: string, key = chord, modifiers: string[] = []) =>
		pwExtPageAction({ kind: "press", chord, key, modifiers });

	it("refuses a newline in a secret textarea", () => {
		page(`<textarea id="s" name="client_secret" aria-label="Secret">abc</textarea>`);
		const area = el<HTMLTextAreaElement>("#s");
		area.focus();
		expect(press("Enter")).toEqual({ error: expect.stringContaining("does not type into a password or secret field") });
		expect(area.value).toBe("abc");
	});

	it("ignores a letter in a number field", () => {
		page(`<input id="n" type="number" aria-label="N" value="12">`);
		const input = el<HTMLInputElement>("#n");
		input.focus();
		press("a");
		expect(input.value).toBe("12");
	});

	it("fires change when Tab leaves an edited field, and keyup on the new focus", () => {
		page(`<input id="a" aria-label="A"><input id="b" aria-label="B">`);
		const a = el<HTMLInputElement>("#a");
		const b = el<HTMLInputElement>("#b");
		const changes: string[] = [];
		a.addEventListener("change", () => changes.push(a.value));
		const keyups: string[] = [];
		a.addEventListener("keyup", () => keyups.push("a"));
		b.addEventListener("keyup", () => keyups.push("b"));
		a.focus();
		press("x");
		press("Tab");
		expect(changes).toEqual(["x"]);
		expect(keyups).toEqual(["a", "b"]);
	});

	it("fires change before it submits on Enter", () => {
		page(`<form id="f"><input id="q" aria-label="Q"></form>`);
		const order: string[] = [];
		el<HTMLElement>("#q").addEventListener("change", () => order.push("change"));
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			order.push("submit");
		});
		el<HTMLInputElement>("#q").focus();
		press("c");
		press("Enter");
		expect(order).toEqual(["change", "submit"]);
	});

	it("uses an image submit button as the form's default button", () => {
		page(`<form id="f"><input id="q" aria-label="Q"><input id="img" type="image" alt="Search"><button id="b">B</button></form>`);
		const clicked: string[] = [];
		for (const id of ["img", "b"]) el<HTMLElement>(`#${id}`).addEventListener("click", (event) => {
			event.preventDefault();
			clicked.push(id);
		});
		el<HTMLInputElement>("#q").focus();
		press("Enter");
		expect(clicked).toEqual(["img"]);
	});
});

describe("press after review round 3", () => {
	const press = (key: string) => pwExtPageAction({ kind: "press", chord: key, key, modifiers: [] });

	it("refuses to edit a number field and keeps its value", () => {
		page(`<input id="n" type="number" aria-label="N" value="12">`);
		const input = el<HTMLInputElement>("#n");
		input.focus();
		expect(press("-")).toEqual({ error: expect.stringContaining("the browser hides its caret") });
		expect(input.value).toBe("12");
	});

	it("fires change once when another verb moves focus away", () => {
		page(`<input id="a" aria-label="A"><input id="b" aria-label="B">`);
		const a = el<HTMLInputElement>("#a");
		let changes = 0;
		a.addEventListener("change", () => changes++);
		a.focus();
		press("x");
		press("y");
		pwExtPageAction({ kind: "fill", target: "#b", value: "z" });
		expect(changes).toBe(1);
	});
});

describe("press after review round 4", () => {
	const press = (chord: string, key = chord, modifiers: string[] = []) =>
		pwExtPageAction({ kind: "press", chord, key, modifiers });

	it("tabs on from a focused control that is out of the tab order", () => {
		page(`<button id="a">A</button><input id="q" aria-label="Q" tabindex="-1"><button id="c">C</button>`);
		el<HTMLInputElement>("#q").focus();
		expect(press("Tab")).toEqual({ detail: 'pressed Tab on textbox "Q"; focus moved to button "C"' });
		el<HTMLInputElement>("#q").focus();
		expect(press("Shift+Tab", "Tab", ["Shift"])).toEqual({ detail: 'pressed Shift+Tab on textbox "Q"; focus moved to button "A"' });
	});

	it("clicks on Space only after an uncanceled keyup", () => {
		page(`<button id="go">Go</button>`);
		const go = el<HTMLElement>("#go");
		const order: string[] = [];
		go.addEventListener("keyup", () => order.push("keyup"));
		go.addEventListener("click", () => order.push("click"));
		go.focus();
		expect(press(" ")).toEqual({ detail: 'pressed   on button "Go"; clicked button "Go"' });
		expect(order).toEqual(["keyup", "click"]);
		go.addEventListener("keyup", (event) => event.preventDefault());
		expect(press(" ")).toEqual({ detail: 'pressed   on button "Go"' });
		expect(order).toEqual(["keyup", "click", "keyup"]);
	});
});

describe("press after review round 5", () => {
	it("tabs into a contenteditable editor without a tabindex", () => {
		page(`<button id="a">A</button><div id="ed" contenteditable="true" role="textbox" aria-label="Editor"></div><button id="c" tabindex="-1">C</button>`);
		el<HTMLElement>("#a").focus();
		expect(pwExtPageAction({ kind: "press", chord: "Tab", key: "Tab", modifiers: [] })).toEqual({
			detail: 'pressed Tab on button "A"; focus moved to textbox "Editor"',
		});
	});
});

describe("press after review round 6", () => {
	const press = (chord: string, key = chord, modifiers: string[] = []) =>
		pwExtPageAction({ kind: "press", chord, key, modifiers });

	it("refuses to edit a field whose caret the browser hides, and leaves Enter alone", () => {
		page(`<form id="f"><input id="m" type="email" aria-label="Email" value="a@b.test"></form>`);
		const input = el<HTMLInputElement>("#m");
		Object.defineProperty(input, "selectionStart", { configurable: true, get: () => null });
		let submitted = 0;
		el<HTMLFormElement>("#f").addEventListener("submit", (event) => {
			event.preventDefault();
			submitted++;
		});
		input.focus();
		for (const key of ["x", "Backspace", "Delete"])
			expect(press(key)).toEqual({ error: expect.stringContaining("the browser hides its caret") });
		expect(input.value).toBe("a@b.test");
		expect(press("Enter")).toMatchObject({ detail: expect.stringContaining("submitted the form") });
		expect(submitted).toBe(1);
	});

	it("fires change when an input handler moves focus away", () => {
		page(`<input id="a" aria-label="A"><input id="b" aria-label="B">`);
		const a = el<HTMLInputElement>("#a");
		let changes = 0;
		a.addEventListener("change", () => changes++);
		a.addEventListener("input", () => el<HTMLInputElement>("#b").focus());
		a.focus();
		press("x");
		expect(changes).toBe(1);
	});

	it("treats a radio group with a checked member as one Tab stop", () => {
		page(`<button id="s">Start</button>
			<input type="radio" name="size" id="r1" aria-label="Small">
			<input type="radio" name="size" id="r2" aria-label="Large" checked>
			<input type="radio" name="size" id="r3" aria-label="Huge">
			<button id="e">End</button>`);
		el<HTMLElement>("#s").focus();
		expect(press("Tab")).toEqual({ detail: 'pressed Tab on button "Start"; focus moved to radio "Large"' });
		expect(press("Tab")).toEqual({ detail: 'pressed Tab on radio "Large"; focus moved to button "End"' });
	});
});

describe("fill on a textarea with a slow input handler", () => {
	it("answers promptly with the whole text, by finishing in one edit once typing is slow", async () => {
		page('<textarea id="notes" aria-label="Notes"></textarea>');
		const area = el<HTMLTextAreaElement>("#notes");
		let inputs = 0;
		area.addEventListener("input", () => {
			inputs++;
			const until = Date.now() + 40;
			while (Date.now() < until);
		});
		const text = "a note about this login ".repeat(12).trim();
		const started = Date.now();

		const result = pwExtPageAction({ kind: "fill", target: "#notes", value: text });

		expect(result).toEqual({ detail: 'filled textbox "Notes"' });
		expect(Date.now() - started).toBeLessThan(4000);
		expect(area.value).toBe(text);
		expect(inputs).toBeLessThan(text.length);
	});

	it("still types a short text one character at a time", () => {
		page('<textarea id="notes" aria-label="Notes"></textarea>');
		const area = el<HTMLTextAreaElement>("#notes");
		let inputs = 0;
		area.addEventListener("input", () => inputs++);

		expect(pwExtPageAction({ kind: "fill", target: "#notes", value: "hello" })).toEqual({ detail: 'filled textbox "Notes"' });

		expect(area.value).toBe("hello");
		expect(inputs).toBe(5);
	});
});

describe("pick on an ARIA combobox", () => {
	function combobox(options: string[]): { committed: () => string | undefined } {
		page(`
			<div id="wrap">
				<input id="folder" role="combobox" aria-label="Folder" aria-controls="lb" aria-expanded="false">
				<button id="toggle" aria-label="Toggle suggestions">v</button>
				<ul id="lb" role="listbox" hidden></ul>
			</div>
		`);
		let committed: string | undefined;
		const lb = el<HTMLElement>("#lb");
		const input = el<HTMLInputElement>("#folder");
		el<HTMLElement>("#toggle").addEventListener("click", () => {
			lb.innerHTML = options.map((name) => `<li role="option">${name}</li>`).join("");
			lb.hidden = false;
			input.setAttribute("aria-expanded", "true");
			for (const option of Array.from(lb.querySelectorAll("li")))
				(option as HTMLElement).addEventListener("click", () => {
					committed = option.textContent ?? undefined;
					lb.hidden = true;
				});
		});
		return { committed: () => committed };
	}

	it("opens the list, finds the option by name and commits it with a click", async () => {
		const state = combobox(["Personal", "Work", "Shared-Team"]);

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "Work" });

		expect(result).toEqual({ detail: expect.stringContaining("picked") });
		expect(state.committed()).toBe("Work");
	});

	it("fill alone sets the text and commits nothing", () => {
		const state = combobox(["Personal", "Work"]);

		pwExtPageAction({ kind: "fill", target: "#folder", value: "Work" });

		expect(state.committed()).toBeUndefined();
	});

	it("falls back to a case-insensitive match", async () => {
		const state = combobox(["Personal", "Work"]);

		await pwExtPageAction({ kind: "pick", target: "#folder", option: "work" });

		expect(state.committed()).toBe("Work");
	});

	it("names the options when none matches", async () => {
		const state = combobox(["Personal", "Work", "Shared"]);

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "Missing" });

		expect(result).toEqual({ error: "no option Missing; options: Personal, Work, Shared" });
		expect(state.committed()).toBeUndefined();
	});

	it("still picks a native select by its label", async () => {
		page('<select id="s" aria-label="Pick"><option value="a">Alpha</option><option value="b">Beta</option></select>');

		expect(await pwExtPageAction({ kind: "pick", target: "#s", option: "Beta" })).toEqual({ detail: expect.stringContaining("Beta") });
		expect(el<HTMLSelectElement>("#s").value).toBe("b");
	});

	it("works inside an open shadow root", async () => {
		page('<div id="host"></div>');
		const root = (el<HTMLElement>("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<input id="f" role="combobox" aria-label="Folder"><button aria-label="Toggle suggestions">v</button><ul role="listbox" hidden></ul>';
		let committed = "";
		const list = root.querySelector("ul") as HTMLElement;
		(root.querySelector("button") as HTMLElement).addEventListener("click", () => {
			list.innerHTML = '<li role="option">Work</li>';
			list.hidden = false;
			(list.firstElementChild as HTMLElement).addEventListener("click", () => (committed = "Work"));
		});
		const snap = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in snap)) throw new Error(JSON.stringify(snap));
		const ref = /- combobox "Folder" \[ref=(e\d+)\]/.exec(snap.tree)?.[1] as string;

		await pwExtPageAction({ kind: "pick", target: ref, option: "Work" });

		expect(committed).toBe("Work");
	});
});

describe("pick: cancel, disabled select and a referenced empty list", () => {
	it("stops when a cancel arrives while it waits for a delayed list, and clicks nothing", async () => {
		page(`
			<input id="folder" role="combobox" aria-label="Folder" aria-controls="lb">
			<button id="toggle" aria-label="Toggle suggestions">v</button>
			<ul id="lb" role="listbox"></ul>
		`);
		let clicked = false;
		el<HTMLElement>("#toggle").addEventListener("click", () => {
			window.setTimeout(() => {
				el<HTMLElement>("#lb").innerHTML = '<li role="option" id="opt">Work</li>';
				el<HTMLElement>("#opt").addEventListener("click", () => (clicked = true));
			}, 300);
		});
		window.setTimeout(() => {
			const flag = Symbol.for("dg.pwExt.canceled");
			((window as unknown as Record<symbol, Set<string>>)[flag] ??= new Set()).add("n1");
		}, 120);

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "Work", cancel: "n1" });
		await new Promise((resolve) => window.setTimeout(resolve, 500));

		expect(result).toEqual({ error: expect.stringContaining("canceled") });
		expect(clicked).toBe(false);
	});

	it("refuses a disabled native select like fill", async () => {
		page('<select id="s" aria-label="Pick" disabled><option value="a">Alpha</option></select>');

		expect(await pwExtPageAction({ kind: "pick", target: "#s", option: "Alpha" })).toEqual({ error: expect.stringContaining("cannot be filled") });
	});

	it("does not fall back to other options in the document when the referenced list is empty", async () => {
		page(`
			<input id="folder" role="combobox" aria-label="Folder" aria-controls="mine">
			<ul id="mine" role="listbox"></ul>
			<ul id="other" role="listbox"><li role="option" id="stray">Work</li></ul>
		`);
		let clicked = false;
		el<HTMLElement>("#stray").addEventListener("click", () => (clicked = true));

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "Work" });

		expect(result).toEqual({ error: "no option Work; options: (none)" });
		expect(clicked).toBe(false);
	});
});

describe("pick on a shadow-root combobox with plain list items", () => {
	function lastPassFolder(items: string[], opens: "input" | "toggle" = "input"): { committed: () => string | undefined; root: ShadowRoot } {
		page('<div id="host"></div>');
		const root = (el<HTMLElement>("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<div id="field"><input id="folder" role="combobox" aria-label="Folder"><ul id="menu" role="listbox" hidden></ul></div>';
		const input = root.querySelector("#folder") as HTMLElement;
		const menu = root.querySelector("#menu") as HTMLElement;
		let committed: string | undefined;
		const open = () => {
			menu.innerHTML = items.map((name) => `<li>${name}</li>`).join("");
			menu.hidden = false;
			for (const item of Array.from(menu.querySelectorAll("li")))
				(item as HTMLElement).addEventListener("click", () => {
					committed = item.textContent ?? undefined;
					menu.hidden = true;
				});
		};
		if (opens === "input") input.addEventListener("click", open);
		return { committed: () => committed, root };
	}

	it("opens the list by clicking the input and picks a plain li by its text", async () => {
		const state = lastPassFolder(["Shared-Dev-IT", "Shared-Dev-IT-Certs", "Personal"]);
		const snap = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in snap)) throw new Error(JSON.stringify(snap));
		const ref = /- combobox "Folder" \[ref=(e\d+)\]/.exec(snap.tree)?.[1] as string;

		const result = await pwExtPageAction({ kind: "pick", target: ref, option: "Shared-Dev-IT" });

		expect(result).toEqual({ detail: expect.stringContaining("picked") });
		expect(state.committed()).toBe("Shared-Dev-IT");
	});

	it("matches case-insensitively and names the items on a miss", async () => {
		const state = lastPassFolder(["Shared-Dev-IT", "Personal"]);
		const snap = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in snap)) throw new Error(JSON.stringify(snap));
		const ref = /- combobox "Folder" \[ref=(e\d+)\]/.exec(snap.tree)?.[1] as string;

		const miss = await pwExtPageAction({ kind: "pick", target: ref, option: "zz-no-such-folder" });
		expect(miss).toEqual({ error: "no option zz-no-such-folder; options: Shared-Dev-IT, Personal" });

		await pwExtPageAction({ kind: "pick", target: ref, option: "personal" });
		expect(state.committed()).toBe("Personal");
	});

	it("answers well inside the page deadline when the list never opens", async () => {
		page('<input id="folder" role="combobox" aria-label="Folder"><ul role="listbox"></ul>');
		const started = Date.now();

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "Work" });

		expect(result).toEqual({ error: expect.stringMatching(/no option Work|did not open/) });
		expect(Date.now() - started).toBeLessThan(9000);
	}, 12_000);

	it("returns a ref for the option instead of clicking it when asked to hand the click to trusted input", async () => {
		const state = lastPassFolder(["Shared-Dev-IT", "Personal"]);
		const snap = pwExtPageAction({ kind: "snapshot" });
		if (!("tree" in snap)) throw new Error(JSON.stringify(snap));
		const ref = /- combobox "Folder" \[ref=(e\d+)\]/.exec(snap.tree)?.[1] as string;

		const result = await pwExtPageAction({ kind: "pick", target: ref, option: "Personal", handOff: true });

		expect(result).toEqual({ pickRef: expect.stringMatching(/^e\d+$/) });
		expect(state.committed()).toBeUndefined();
		const handed = (result as { pickRef: string }).pickRef;
		expect(pwExtPageAction({ kind: "count", target: handed })).toEqual({ detail: expect.stringContaining("matches 1 element") });
	});
});

describe("count and selectors pierce open shadow roots", () => {
	it("finds elements inside a shadow root by a plain selector", () => {
		page('<div id="host"></div><ul role="listbox"><li>light</li></ul>');
		const root = (el<HTMLElement>("#host") as unknown as { attachShadow(init: { mode: "open" }): ShadowRoot }).attachShadow({ mode: "open" });
		root.innerHTML = '<ul role="listbox"><li>one</li><li>two</li></ul>';

		expect(pwExtPageAction({ kind: "count", target: "[role=listbox] li" })).toEqual({ detail: expect.stringContaining("matches 3 elements") });
	});
});

describe("pick miss on a filtering combobox", () => {
	function filtering(items: string[]) {
		page('<input id="folder" role="combobox" aria-label="Folder" value="Inbox"><ul id="lb" role="listbox"></ul>');
		const input = el<HTMLInputElement>("#folder");
		const list = el<HTMLElement>("#lb");
		const render = () => {
			const typed = input.value.toLowerCase();
			list.innerHTML = items.filter((name) => name.toLowerCase().includes(typed)).map((name) => `<li role="option">${name}</li>`).join("");
		};
		input.addEventListener("input", render);
		input.addEventListener("click", render);
		return input;
	}

	it("clears what it typed, restores the old value and lists the unfiltered options", async () => {
		const input = filtering(["Shared-Dev-IT", "Shared-Dev-IT-Certs", "Personal"]);

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "zz-no-such-folder" });

		expect(result).toEqual({ error: "no option zz-no-such-folder; options: Shared-Dev-IT, Shared-Dev-IT-Certs, Personal" });
		expect(input.value).toBe("Inbox");
	});

	it("caps a long list at 20 names and says how many more", async () => {
		const names = Array.from({ length: 25 }, (_, i) => `Folder ${i + 1}`);
		filtering(names);

		const result = await pwExtPageAction({ kind: "pick", target: "#folder", option: "zz" });

		expect(result).toEqual({ error: expect.stringContaining("Folder 20, and 5 more") });
	});
});

describe("page actions on a PHI site", () => {
	const HIDDEN = "hidden: PHI site";
	const throwOnClick = (error: Error) => {
		const button = el<HTMLElement>("#go");
		for (const name of ["click", "focus", "dispatchEvent", "scrollIntoView"] as const)
			Object.defineProperty(button, name, {
				value: () => {
					throw error;
				},
			});
	};
	const act = (action: Parameters<typeof pwExtPageAction>[0]) => pwExtPageAction(action, null, false, [], undefined, HIDDEN);

	it("names a clicked button by role only", () => {
		page('<button id="go">Discharge Test Patient Alpha</button>');

		expect(act({ kind: "click", target: "#go" })).toEqual({ detail: `clicked button (name ${HIDDEN})` });
	});

	it("names a filled field by role only", () => {
		page('<label for="n">Test Patient Alpha</label><input id="n">');

		expect(act({ kind: "fill", target: "#n", value: "x" })).toEqual({ detail: `filled textbox (name ${HIDDEN})` });
	});

	it("names a disabled button by role only in the error", () => {
		page('<button id="go" disabled>Test Patient Alpha</button>');

		expect(act({ kind: "click", target: "#go" })).toEqual({ error: `button (name ${HIDDEN}) is disabled.` });
	});

	it("names the element in an upload reply by role only", () => {
		page('<input id="f" type="file" aria-label="Test Patient Alpha">');

		const result = act({ kind: "upload", target: "#f", base64: "aGk=", fileName: "a.txt", fileType: "text/plain" });

		expect(result).toEqual({ detail: `uploaded a.txt to button (name ${HIDDEN})` });
	});

	it("names both elements of a press by role only", () => {
		page('<input id="a" aria-label="Test Patient Alpha"><button id="b">Test Patient Beta</button>');
		el<HTMLInputElement>("#a").focus();

		expect(act({ kind: "press", chord: "Tab", key: "Tab", modifiers: [] })).toEqual({
			detail: `pressed Tab on textbox (name ${HIDDEN}); focus moved to button (name ${HIDDEN})`,
		});
	});

	it("hides the option a native select picked and the options it lists when none matches", async () => {
		page('<select id="s" aria-label="Test Patient Alpha"><option value="a">Alpha One</option><option value="b">Beta Two</option></select>');

		expect(await act({ kind: "pick", target: "#s", option: "Beta Two" })).toEqual({
			detail: `selected (option ${HIDDEN}) in combobox (name ${HIDDEN})`,
		});
		expect(await act({ kind: "pick", target: "#s", option: "Missing" })).toEqual({
			error: `combobox (name ${HIDDEN}) has no option "Missing". Options: (${HIDDEN}).`,
		});
	});

	it("hides the options of an ARIA combobox that matches none, and the one it picked", async () => {
		page(`
			<input id="folder" role="combobox" aria-label="Test Patient Alpha" aria-controls="lb">
			<button id="toggle" aria-label="Toggle suggestions">v</button>
			<ul id="lb" role="listbox" hidden></ul>
		`);
		el<HTMLElement>("#toggle").addEventListener("click", () => {
			const lb = el<HTMLElement>("#lb");
			lb.innerHTML = '<li role="option">Alpha One</li><li role="option">Beta Two</li>';
			lb.hidden = false;
		});

		expect(await act({ kind: "pick", target: "#folder", option: "Missing" })).toEqual({ error: `no option Missing; options: (${HIDDEN})` });
		expect(await act({ kind: "pick", target: "#folder", option: "Beta Two" })).toEqual({
			detail: `picked (option ${HIDDEN}) in combobox (name ${HIDDEN})`,
		});
	});

	it("still names elements as before when the page is not told to hide", () => {
		page('<button id="go">Go</button>');

		expect(pwExtPageAction({ kind: "click", target: "#go" })).toEqual({ detail: 'clicked button "Go"' });
	});

	it("names an element with a role the page made up by its tag", () => {
		page('<div id="x" role="JaneDoe-MRN12345" tabindex="0">Test Patient Alpha</div>');

		expect(act({ kind: "click", target: "#x" })).toEqual({ detail: `clicked div (name ${HIDDEN})` });
	});

	it("keeps a role from the ARIA list", () => {
		page('<div id="x" role="tab" tabindex="0">Test Patient Alpha</div>');

		expect(act({ kind: "click", target: "#x" })).toEqual({ detail: `clicked tab (name ${HIDDEN})` });
	});

	it("reports only the error name when the page script throws", () => {
		page('<button id="go">Go</button>');
		throwOnClick(new SyntaxError('\'label[for="Test Patient Alpha\nMRN 12345"]\' is not a valid selector.'));

		expect(act({ kind: "click", target: "#go" })).toEqual({ error: "The page script threw SyntaxError. Nothing more ran." });
	});

	it("keeps the thrown message when the page is not told to hide", () => {
		page('<button id="go">Go</button>');
		throwOnClick(new SyntaxError("not a valid selector"));

		expect(pwExtPageAction({ kind: "click", target: "#go" })).toEqual({ error: "The page script threw SyntaxError: not a valid selector. Nothing more ran." });
	});

	it("names an element with a made up role as before when the page is not told to hide", () => {
		page('<div id="x" role="JaneDoe" tabindex="0">Go</div>');

		expect(pwExtPageAction({ kind: "click", target: "#x" })).toEqual({ detail: 'clicked JaneDoe "Go"' });
	});
});
