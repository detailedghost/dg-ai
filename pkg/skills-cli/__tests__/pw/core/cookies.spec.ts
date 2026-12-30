import { describe, expect, test } from "bun:test";
import type { Cookie } from "playwright-core";
import { formatCookie, formatCookieDetail } from "../../../src/pw/core/cookies";
import { sharedLogin } from "../../../src/utils/phi-cookie";

const cookie: Cookie = {
	name: "sid",
	value: "1",
	domain: "a.test",
	path: "/",
	httpOnly: true,
	secure: false,
	sameSite: "Lax",
	expires: -1,
};

describe("cookie formatting", () => {
	test("short form names the cookie, domain, and path", () => {
		expect(formatCookie(cookie)).toBe("sid=1 (domain: a.test, path: /)");
	});

	test("detail form adds flags and expiry", () => {
		expect(formatCookieDetail(cookie)).toBe(
			"sid=1 (domain: a.test, path: /, httpOnly: true, secure: false, sameSite: Lax, expires: -1)",
		);
	});
});

describe("a shared login", () => {
	const listed = ["https://ehr.clinic.example"];

	test("is a parent-domain cookie of a listed host", () => {
		expect(sharedLogin({ domain: ".clinic.example" }, listed)).toBe(true);
	});

	test("is not a host-only cookie of an unlisted parent host, which a browser never sends to the listed host", () => {
		expect(sharedLogin({ domain: "clinic.example" }, listed)).toBe(false);
	});

	test("is not a cookie of the listed host itself or of an unrelated host", () => {
		expect(sharedLogin({ domain: "ehr.clinic.example" }, listed)).toBe(false);
		expect(sharedLogin({ domain: ".other.example" }, listed)).toBe(false);
	});
});
