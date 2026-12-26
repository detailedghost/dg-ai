import { describe, expect, test } from "bun:test";
import { validatePwExtRequest } from "../src/pw-ext-format";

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
