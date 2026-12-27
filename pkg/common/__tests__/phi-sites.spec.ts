import { describe, expect, it } from "bun:test";
import { isPhiSite, isSiteKey, phiAddress, phiPageAddress, phiSitesDropped, withoutTextDirective } from "../src/phi-sites";

describe("isSiteKey", () => {
	it.each(["https://example.org", "http://localhost:8080", "https://a.b.example.org", "http://[::1]:3000"])("accepts %s", (key) => {
		expect(isSiteKey(key)).toBe(true);
	});

	it.each(["example.org", "https://Example.org", "https://example.org/path", "ftp://example.org", "", "https://", "https://:", "http://[", "https://example.org:443", "https://a b", "https://ehr.example.org.", "https://a..b", "https://-a.org", "https://a-.org", "https://a.-b.org", "https://a.b-.org", "https://.a.org", "https://example.org:0", "http://[::1]:0"])("rejects %p", (key) => {
		expect(isSiteKey(key)).toBe(false);
	});
});

describe("isPhiSite", () => {
	const sites = ["https://ehr.example.org", "http://localhost:8080"];

	it("matches the site and its subdomains on the same scheme", () => {
		expect(isPhiSite("https://ehr.example.org/chart/1", sites)).toBe(true);
		expect(isPhiSite("https://app.ehr.example.org/", sites)).toBe(true);
	});

	it.each(["https://ehr.example.org./chart", "https://app.ehr.example.org./", "https://ehr.example.org../chart"])("matches %s, which has final dots", (url) => {
		expect(isPhiSite(url, sites)).toBe(true);
	});

	it("matches a listed site on its port when the host has a final dot", () => {
		expect(isPhiSite("http://localhost.:8080/", sites)).toBe(true);
		expect(isPhiSite("http://localhost.:9090/", sites)).toBe(false);
	});

	it("keeps other sites, schemes and look-alike hosts out", () => {
		expect(isPhiSite("https://example.org/", sites)).toBe(false);
		expect(isPhiSite("http://ehr.example.org/", sites)).toBe(false);
		expect(isPhiSite("https://notehr.example.org/", sites)).toBe(false);
		expect(isPhiSite("https://ehr.example.org.evil.test/", sites)).toBe(false);
	});

	it("matches a non-default port exactly", () => {
		expect(isPhiSite("http://localhost:8080/x", sites)).toBe(true);
		expect(isPhiSite("http://localhost:9090/x", sites)).toBe(false);
		expect(isPhiSite("http://localhost/x", sites)).toBe(false);
	});

	it("matches a fully qualified host written with a trailing dot", () => {
		expect(isPhiSite("https://ehr.example.org./chart/1", sites)).toBe(true);
		expect(isPhiSite("https://app.ehr.example.org./", sites)).toBe(true);
		expect(isPhiSite("https://example.org./", sites)).toBe(false);
	});

	it("never matches through a listed key that ends with a dot", () => {
		expect(isPhiSite("https://ehr.example.org./", ["https://ehr.example.org.", "https://a..b", "https://-a.org", "https://a-.org", "https://a.-b.org", "https://a.b-.org", "https://.a.org", "https://example.org:0", "http://[::1]:0"])).toBe(false);
	});

	it("is false for an empty list and for a url that does not parse", () => {
		expect(isPhiSite("https://ehr.example.org/", [])).toBe(false);
		expect(isPhiSite("not a url", sites)).toBe(false);
	});

	it("answers instead of throwing when a listed key does not parse", () => {
		expect(isPhiSite("https://ehr.example.org/", ["https://:"])).toBe(false);
	});
});

describe("phiAddress", () => {
	it("cuts an address to its origin", () => {
		expect(phiAddress("https://user:pw@ehr.example.org:8443/chart/1?name=x#top")).toBe("https://ehr.example.org:8443");
	});

	it("gives the fixed text for an address that cannot be read", () => {
		expect(phiAddress(undefined)).toBe("(hidden: PHI site)");
		expect(phiAddress("not a url")).toBe("(hidden: PHI site)");
	});
});

describe("withoutTextDirective", () => {
	it.each([
		["https://ehr.example.org/c#:~:text=Ali", "https://ehr.example.org/c"],
		["https://ehr.example.org/c#top:~:text=Ali&text=B", "https://ehr.example.org/c#top"],
		["https://ehr.example.org/c?x=1#:~:text=Ali", "https://ehr.example.org/c?x=1"],
		["https://ehr.example.org/c#a:~:text=x:~:text=y", "https://ehr.example.org/c#a"],
		["ehr.example.org#:~:text=Ali", "ehr.example.org"],
	])("cuts the directive from %s", (url, expected) => {
		expect(withoutTextDirective(url)).toBe(expected);
	});

	it.each([
		["https://ehr.example.org/c#:~\t:text=Ali", "https://ehr.example.org/c"],
		["https://ehr.example.org/c#:\n~:text=Ali", "https://ehr.example.org/c"],
		["https://ehr.example.org/c#top:\r~:\ttext=Ali", "https://ehr.example.org/c#top"],
		["https://ehr.example.org/c\t#:~:text=Ali", "https://ehr.example.org/c"],
		["https://ehr.example.org/c#:~:text=Ali\n", "https://ehr.example.org/c"],
		[" \u0001https://ehr.example.org/c#:~:text=Ali ", " \u0001https://ehr.example.org/c"],
	])("cuts the directive that tab, newline and carriage return hide in %j", (url, expected) => {
		expect(withoutTextDirective(url)).toBe(expected);
	});

	it.each(["https://ehr.example.org/c\t#top", "https://ehr.example.org/c#a\nb"])("returns an address that the parser reads the same without a directive in %j", (url) => {
		expect(new URL(withoutTextDirective(url)).hash).toBe(new URL(url).hash);
		expect(withoutTextDirective(url)).not.toContain("\t");
	});

	it("never leaves a directive in what the URL parser reads", () => {
		for (const gap of ["\t", "\n", "\r", "\t\n\r"]) {
			const url = `https://ehr.example.org/c#a:~${gap}:text=Ali`;
			expect(new URL(withoutTextDirective(url)).hash).not.toContain(":~:");
		}
	});

	it.each(["https://ehr.example.org/c", "https://ehr.example.org/c#top", "https://ehr.example.org/c?q=:~:text=x", "about:blank", ""])(
		"leaves %p as it is",
		(url) => {
			expect(withoutTextDirective(url)).toBe(url);
		},
	);
});

describe("phiPageAddress", () => {
	const sites = ["https://ehr.example.org"];
	const isPhiPage = (url: string, listed: readonly string[], opener?: string) => isPhiSite(phiPageAddress(url, opener), listed);

	it.each([
		"blob:https://ehr.example.org/6d2f1c7e-0000-4000-8000-000000000000",
		"filesystem:https://ehr.example.org/temporary/report.pdf",
		"view-source:https://ehr.example.org/chart/1",
		"VIEW-SOURCE:https://app.ehr.example.org/chart/1",
		"view-source:blob:https://ehr.example.org/6d2f",
	])("counts %s by its inner origin", (url) => {
		expect(isPhiPage(url, sites)).toBe(true);
		expect(isPhiSite(url, sites)).toBe(false);
	});

	it.each(["blob:https://other.example.org/6d2f", "blob:null/6d2f", "view-source:https://other.example.org/", "filesystem:https://other.example.org/temporary/a"])(
		"keeps %s out",
		(url) => {
			expect(isPhiPage(url, sites)).toBe(false);
		},
	);

	it.each(["about:blank", "about:blank#section", "about:blank?a=1#b", "about:srcdoc", "about:srcdoc#top", ""])("takes the opener's address for %p when it is known", (url) => {
		expect(isPhiPage(url, sites, "https://ehr.example.org/chart/1")).toBe(true);
		expect(isPhiPage(url, sites, "https://other.example.org/")).toBe(false);
		expect(isPhiPage(url, sites)).toBe(false);
	});

	it("takes an opener that is itself a blob of a listed site", () => {
		expect(isPhiPage("about:blank", sites, "blob:https://ehr.example.org/6d2f")).toBe(true);
	});

	it("does not take a blank page with a fragment for an opener that has an address", () => {
		expect(phiPageAddress("about:blank", "about:blank#section")).toBe("about:blank");
	});

	it("does not use the opener for a page that has an address of its own", () => {
		expect(isPhiPage("https://other.example.org/", sites, "https://ehr.example.org/")).toBe(false);
	});
});

describe("phiSitesDropped", () => {
	it("is empty when every site is kept, added to or widened", () => {
		expect(phiSitesDropped(["https://a.test", "https://x.b.test"], ["https://a.test", "https://b.test", "https://c.test"])).toEqual([]);
	});

	it.each([
		[["https://a.test"], []],
		[["https://a.test"], ["https://x.a.test"]],
		[["https://a.test"], ["http://a.test"]],
		[["https://a.test"], ["https://a.test:8443"]],
		[["https://a.test", "https://b.test"], ["https://a.test"]],
	])("names what %p loses in %p", (before, after) => {
		expect(phiSitesDropped(before, after).length).toBeGreaterThan(0);
	});
});
