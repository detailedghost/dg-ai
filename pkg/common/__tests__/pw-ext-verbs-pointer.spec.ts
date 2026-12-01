import { describe, expect, it } from "bun:test";
import { VERBS, validate } from "../src/pw-ext-verbs/pointer";

describe("VERBS", () => {
	it("lists the seven pointer verbs", () => {
		expect([...VERBS]).toEqual(["hover", "dblclick", "drag", "mousedown", "mouseup", "mousemove", "mousewheel"]);
	});
});

describe("validate", () => {
	it.each([
		[{ verb: "hover", target: "e3" }],
		[{ verb: "dblclick", tabId: 7, target: "#row" }],
		[{ verb: "drag", target: "e1", to: ".slot" }],
		[{ verb: "mousemove", x: 10, y: 20.5 }],
		[{ verb: "mousedown" }],
		[{ verb: "mouseup", button: "right" }],
		[{ verb: "mousewheel", dx: 0, dy: -120 }],
	])("accepts %j", (request) => expect(validate(request)).toEqual(request as never));

	it.each([
		[{ verb: "hover" }, "request.target"],
		[{ verb: "hover", target: "" }, "request.target"],
		[{ verb: "hover", target: "a".repeat(513) }, "request.target"],
		[{ verb: "drag", target: "e1" }, "request.to"],
		[{ verb: "mousemove", x: -1, y: 0 }, "request.x"],
		[{ verb: "mousemove", x: 1, y: Number.NaN }, "request.y"],
		[{ verb: "mousedown", button: "back" }, "request.button"],
		[{ verb: "mousewheel", dx: 1 }, "request.dy"],
		[{ verb: "mousewheel", dx: 1, dy: 1_000_000 }, "request.dy"],
		[{ verb: "hover", target: "e1", tabId: -1 }, "request.tabId"],
		[{ verb: "hover", target: "e1", tabId: 1.5 }, "request.tabId"],
		[{ verb: "hover", target: "e1", to: "e2" }, "request.to"],
		[{ verb: "click", target: "e1" }, "request.verb"],
	])("rejects %j", (request, path) => expect(() => validate(request)).toThrow(path));

	it("rejects a non-object", () => {
		expect(() => validate("hover")).toThrow("request must be an object");
	});
});

describe("trusted hover and dblclick", () => {
	it.each(["hover", "dblclick"])("accepts trusted on %s", (verb) => {
		expect(validate({ verb, target: "e1", trusted: true })).toEqual({ verb, target: "e1", trusted: true } as never);
	});

	it.each([
		[{ verb: "hover", target: "e1", trusted: false }, "request.trusted"],
		[{ verb: "drag", target: "e1", to: "e2", trusted: true }, "request.trusted"],
		[{ verb: "mousedown", trusted: true }, "request.trusted"],
	])("rejects %j", (request, message) => expect(() => validate(request)).toThrow(message));
});

describe("trusted mousewheel", () => {
	it.each([
		{ verb: "mousewheel", dx: 0, dy: 120, trusted: true },
		{ verb: "mousewheel", dx: 0, dy: -120, trusted: true, target: "e4" },
		{ verb: "mousewheel", dx: 5, dy: 0, target: ".rows" },
	])("accepts %j", (request) => expect(validate(request)).toEqual(request as never));

	it.each([
		[{ verb: "mousewheel", dx: 0, dy: 1, target: "" }, "request.target"],
		[{ verb: "mousewheel", dx: 0, dy: 1, trusted: false }, "request.trusted"],
		[{ verb: "mouseup", target: "e1" }, "request.target"],
	])("rejects %j", (request, message) => expect(() => validate(request)).toThrow(message));
});

describe("pointer verbs aimed at a position", () => {
	it.each([
		{ verb: "hover", at: [120, 80], trusted: true },
		{ verb: "dblclick", at: [0, 0], trusted: true },
		{ verb: "mousewheel", dx: 0, dy: 120, at: [300.5, 200], trusted: true },
	])("accepts %j", (request) => expect(validate(request)).toEqual(request as never));

	it.each([
		[{ verb: "hover", at: [1, 2] }, "trusted"],
		[{ verb: "hover", at: [1, 2], trusted: true, target: "e1" }, "target"],
		[{ verb: "mousewheel", dx: 0, dy: 1, at: [1, 2], trusted: true, target: "e1" }, "target"],
		[{ verb: "hover", at: [1], trusted: true }, "request.at"],
		[{ verb: "hover", at: [-1, 2], trusted: true }, "request.at"],
		[{ verb: "hover", at: [1, Number.NaN], trusted: true }, "request.at"],
		[{ verb: "hover", at: "1,2", trusted: true }, "request.at"],
		[{ verb: "drag", target: "e1", to: "e2", at: [1, 2], trusted: true }, "request.at"],
	])("rejects %j", (request, message) => expect(() => validate(request)).toThrow(message));
});
