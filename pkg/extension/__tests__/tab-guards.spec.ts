import { describe, expect, it } from "bun:test";
import { mailbox, outlookWeb } from "@/lib/background/tab-guards";

describe("mailbox", () => {
	it.each([
		["https://mail.proton.me/u/0/inbox", true],
		["https://outlook.live.com/mail/0/", false],
		["https://outlook.office.com/mail/", false],
		["https://outlook.office365.com/mail/", false],
		["https://outlook.cloud.microsoft/mail/", false],
		["https://app.example.test/", false],
		["not a url", false],
		[undefined, false],
	])("gives %p the answer %p", (url, expected) => {
		expect(mailbox(url)).toBe(expected);
	});
});

describe("outlookWeb", () => {
	it.each([
		["https://outlook.live.com/mail/0/", true],
		["https://outlook.office.com/mail/", true],
		["https://outlook.office365.com/mail/", true],
		["https://outlook.cloud.microsoft/mail/", true],
		["https://outlook.live.com.mcas.ms/mail/", true],
		["https://outlook.office.com.mcas.ms/mail/", true],
		["https://outlook.office365.com.mcas.ms/mail/", true],
		["https://outlook.cloud.microsoft.mcas.ms/mail/", true],
		["https://other.example.com.mcas.ms/", false],
		["https://mcas.ms/", false],
		["https://outlook.com/", false],
		["not a url", false],
	])("%s: %p", (url, expected) => {
		expect(outlookWeb(url)).toBe(expected);
	});
});
