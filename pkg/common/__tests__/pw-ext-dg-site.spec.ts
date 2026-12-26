import { describe, expect, test } from "bun:test";
import { dgSiteAnswer, validatePwExtRequest } from "../src/pw-ext-format";

const ask = { verb: "dg-site", url: "https://ehr.example.org", session: "default", id: "0123456789abcdef", instance: 1, mode: "ask" };

describe("the dg-site verb", () => {
	test("accepts the three modes", () => {
		expect(validatePwExtRequest(ask).mode).toBe("ask");
		expect(validatePwExtRequest({ ...ask, mode: "login", site: "https://portal.example.org" }).site).toBe("https://portal.example.org");
		expect(validatePwExtRequest({ verb: "dg-site", session: "default", mode: "alive" }).mode).toBe("alive");
	});

	test.each([
		["no mode", { ...ask, mode: undefined }],
		["an unknown mode", { ...ask, mode: "grant" }],
		["a path in the entry", { ...ask, url: "https://ehr.example.org/a" }],
		["a bad session name", { ...ask, session: "../x" }],
		["a short id", { ...ask, id: "ab" }],
		["a negative instance", { ...ask, instance: -1 }],
		["a login with no site", { ...ask, mode: "login" }],
		["a site on an ask", { ...ask, site: "https://portal.example.org" }],
		["an alive check with an entry", { verb: "dg-site", session: "default", mode: "alive", url: "https://ehr.example.org" }],
		["a member that carries an answer", { ...ask, answer: "allow" }],
		["a member that carries a scope", { ...ask, scope: "all" }],
	])("rejects %s", (_name, request) => {
		expect(() => validatePwExtRequest(request)).toThrow();
	});
});

describe("the text of a positive answer", () => {
	test("an ask answer repeats the id, the entry and the browser session", () => {
		expect(dgSiteAnswer({ mode: "ask", id: ask.id, url: ask.url, session: ask.session })).toBe(`allow\n${ask.id}\n${ask.url}\ndefault`);
	});

	test("a login answer also repeats the site", () => {
		expect(dgSiteAnswer({ mode: "login", id: ask.id, url: ask.url, session: ask.session, site: "https://portal.example.org" })).toBe(`yes\n${ask.id}\n${ask.url}\ndefault\nhttps://portal.example.org`);
	});

	test("an alive answer carries nothing else", () => {
		expect(dgSiteAnswer({ mode: "alive" })).toBe("alive");
	});

	test("a different id, entry or session gives a different text", () => {
		const base = dgSiteAnswer({ mode: "ask", id: ask.id, url: ask.url, session: "default" });
		expect(dgSiteAnswer({ mode: "ask", id: "ffffffffffffffff", url: ask.url, session: "default" })).not.toBe(base);
		expect(dgSiteAnswer({ mode: "ask", id: ask.id, url: "https://lab.example.org", session: "default" })).not.toBe(base);
		expect(dgSiteAnswer({ mode: "ask", id: ask.id, url: ask.url, session: "other" })).not.toBe(base);
	});
});
