import { describe, expect, it } from "bun:test";
import { grantSiteOf, siteOf } from "@/lib/background/site-key";

describe("siteOf", () => {
	it("groups hosts of one registrable domain", () => {
		expect(siteOf("https://login.live.com/oauth").key).toBe("https://live.com");
		expect(siteOf("https://outlook.live.com/mail/0/").key).toBe(
			"https://live.com",
		);
		expect(siteOf("https://live.com/").key).toBe("https://live.com");
	});

	it("keeps outlook.cloud.microsoft and microsoft.com apart", () => {
		expect(siteOf("https://outlook.cloud.microsoft/mail/").key).toBe(
			"https://cloud.microsoft",
		);
		expect(siteOf("https://www.microsoft.com/").key).toBe(
			"https://microsoft.com",
		);
	});

	it.each([
		["https://a.github.io/", "https://b.github.io/"],
		["https://a.vercel.app/", "https://b.vercel.app/"],
		["https://a.azurewebsites.net/", "https://b.azurewebsites.net/"],
	])("keeps the tenants %s and %s apart", (first, second) => {
		expect(siteOf(first).key).not.toBe(siteOf(second).key);
	});

	it("keeps the scheme in the key", () => {
		expect(siteOf("http://login.live.com/").key).toBe("http://live.com");
		expect(siteOf("http://login.live.com/").key).not.toBe(
			siteOf("https://login.live.com/").key,
		);
	});

	it.each([
		[
			"http://localhost:3000/a",
			"http://localhost:3000",
			"http://localhost:3000",
		],
		[
			"http://127.0.0.1:8080/",
			"http://127.0.0.1:8080",
			"http://127.0.0.1:8080",
		],
		["http://[::1]/", "http://[::1]", "http://[::1]"],
		["http://intranet/home", "http://intranet", "http://intranet"],
		["https://github.io/", "https://github.io", "github.io"],
		["https://example.com./", "https://example.com.", "example.com."],
		["https://foo.github.io./", "https://foo.github.io.", "foo.github.io."],
		[
			"http://app.localhost./",
			"http://app.localhost.",
			"http://app.localhost.",
		],
	])("keys %s by its exact host", (url, key, name) => {
		expect(siteOf(url)).toEqual({ key, name, grouped: false });
	});

	it("drops a default port and keeps a non-default one in a grouped key", () => {
		expect(siteOf("https://www.example.com:443/").key).toBe(
			"https://example.com",
		);
		expect(siteOf("http://www.example.com:80/").key).toBe("http://example.com");
		expect(siteOf("https://example.com:8080/").key).toBe(
			"https://example.com:8080",
		);
		expect(siteOf("https://app.example.com:3000/")).toEqual({
			key: "https://example.com:3000",
			name: "example.com:3000",
			grouped: true,
		});
	});

	it("shares a grouped key across hosts on one port and splits ports", () => {
		expect(siteOf("https://app.example.com:3000/").key).toBe(
			siteOf("https://example.com:3000/").key,
		);
		expect(siteOf("https://app.example.com:3000/").key).not.toBe(
			siteOf("https://example.com:8080/").key,
		);
		expect(siteOf("https://example.com:8080/").key).not.toBe(
			siteOf("https://example.com/").key,
		);
	});

	it("keeps two local ports apart", () => {
		expect(siteOf("http://localhost:3000/").key).not.toBe(
			siteOf("http://localhost:8080/").key,
		);
	});

	it("names a grouped site by its domain, with the scheme only for http", () => {
		expect(siteOf("https://login.live.com/")).toEqual({
			key: "https://live.com",
			name: "live.com",
			grouped: true,
		});
		expect(siteOf("http://login.live.com/")).toEqual({
			key: "http://live.com",
			name: "http://live.com",
			grouped: true,
		});
	});
});

describe("grantSiteOf", () => {
	it("keys a Defender proxy host by its full host", () => {
		expect(grantSiteOf("https://outlook.cloud.microsoft.mcas.ms").key).toBe(
			"https://outlook.cloud.microsoft.mcas.ms",
		);
		expect(grantSiteOf("https://outlook.cloud.microsoft.mcas.ms").name).toBe(
			"outlook.cloud.microsoft.mcas.ms",
		);
		expect(grantSiteOf("https://outlook.live.com.mcas.ms/mail/").key).not.toBe(
			grantSiteOf("https://outlook.office.com.mcas.ms/mail/").key,
		);
	});

	it("keeps a non-default port in a Defender proxy key", () => {
		const plain = grantSiteOf("https://outlook.cloud.microsoft.mcas.ms").key;
		const ported = grantSiteOf("https://outlook.cloud.microsoft.mcas.ms:8443");
		expect(ported.key).toBe("https://outlook.cloud.microsoft.mcas.ms:8443");
		expect(ported.name).toBe("outlook.cloud.microsoft.mcas.ms:8443");
		expect(ported.key).not.toBe(plain);
	});

	it("keeps the registrable-domain key for a direct host", () => {
		expect(grantSiteOf("https://outlook.live.com").key).toBe(
			"https://live.com",
		);
		expect(grantSiteOf("https://outlook.cloud.microsoft").key).toBe(
			"https://cloud.microsoft",
		);
	});
});
