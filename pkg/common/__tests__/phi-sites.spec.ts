import { describe, expect, it } from "bun:test";
import { isBrowserPage, isPhiSite, isSiteKey, phiAddress, phiCookieDomainListed, phiHostListed, phiHostRules, phiHostsMissing, phiListedHosts, phiPageAddress, phiSitesDropped, phiSpellings, withoutTextDirective } from "../src/phi-sites";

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

	it("matches a host that ends with several dots", () => {
		expect(isPhiSite("https://ehr.example.org../", sites)).toBe(true);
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

describe("phiHostListed", () => {
	const sites = ["https://ehr.example.org", "http://localhost:8080"];

	it("matches the host and its subdomains on any scheme and port", () => {
		expect(phiHostListed("ehr.example.org", sites)).toBe(true);
		expect(phiHostListed("app.ehr.example.org", sites)).toBe(true);
		expect(phiHostListed("localhost", sites)).toBe(true);
		expect(phiHostListed("EHR.example.org.", sites)).toBe(true);
	});

	it("matches an IPv4 address in its IPv4-mapped IPv6 form and with several trailing dots", () => {
		expect(phiHostListed("[::ffff:7f00:1]", ["http://127.0.0.1:3000"])).toBe(true);
		expect(phiHostListed("[::ffff:a00:5]", ["http://10.0.0.5"])).toBe(true);
		expect(phiHostListed("[::ffff:a00:6]", ["http://10.0.0.5"])).toBe(false);
		expect(phiHostListed("ehr.example.org..", sites)).toBe(true);
	});

	it("keeps other hosts and look-alikes out", () => {
		expect(phiHostListed("example.org", sites)).toBe(false);
		expect(phiHostListed("notehr.example.org", sites)).toBe(false);
		expect(phiHostListed("ehr.example.org.evil.test", sites)).toBe(false);
		expect(phiHostListed("", sites)).toBe(false);
		expect(phiHostListed("ehr.example.org", [])).toBe(false);
	});
});

describe("phiCookieDomainListed", () => {
	const sites = ["https://ehr.example.org"];

	it("matches a cookie that reaches the listed host or comes from it", () => {
		expect(phiCookieDomainListed("ehr.example.org", sites)).toBe(true);
		expect(phiCookieDomainListed(".ehr.example.org", sites)).toBe(true);
		expect(phiCookieDomainListed("example.org", sites)).toBe(true);
		expect(phiCookieDomainListed("app.ehr.example.org", sites)).toBe(true);
	});

	it("keeps unrelated cookies out", () => {
		expect(phiCookieDomainListed("other.org", sites)).toBe(false);
		expect(phiCookieDomainListed("notehr.example.org", sites)).toBe(false);
		expect(phiCookieDomainListed("", sites)).toBe(false);
	});
});

describe("phiHostRules", () => {
	it("maps each listed host and its subdomains to NOTFOUND once, with and without a trailing dot", () => {
		expect(phiHostRules(["https://ehr.example.org", "http://ehr.example.org:8080", "http://localhost:3000"])).toEqual([
			"MAP ehr.example.org ~NOTFOUND",
			"MAP ehr.example.org. ~NOTFOUND",
			"MAP *.ehr.example.org ~NOTFOUND",
			"MAP *.ehr.example.org. ~NOTFOUND",
			"MAP localhost ~NOTFOUND",
			"MAP localhost. ~NOTFOUND",
			"MAP *.localhost ~NOTFOUND",
			"MAP *.localhost. ~NOTFOUND",
		]);
	});

	it("leaves out the wildcard for an IP literal, maps an IPv4 address in its IPv6 form, and skips a bad key", () => {
		expect(phiHostRules(["http://10.0.0.5:8080", "not a key"])).toEqual([
			"MAP 10.0.0.5 ~NOTFOUND",
			"MAP 10.0.0.5. ~NOTFOUND",
			"MAP ::ffff:a00:5 ~NOTFOUND",
		]);
		expect(phiHostRules([])).toEqual([]);
	});

	it("writes an IPv6 literal without its brackets, because the flag does not match them", () => {
		expect(phiHostRules(["http://[::1]:3000"])).toEqual(["MAP ::1 ~NOTFOUND"]);
	});
});

describe("phiListedHosts", () => {
	it("lists each host once and skips a bad key", () => {
		expect(phiListedHosts(["https://a.test", "http://a.test:81", "http://[::1]", "bad"])).toEqual(["a.test", "[::1]"]);
	});
});

describe("phiHostsMissing", () => {
	const launch = ["https://ehr.example.org"];

	it("is false when the live list adds a port, a scheme or a subdomain of a launched host", () => {
		expect(phiHostsMissing(launch, ["https://ehr.example.org", "http://ehr.example.org:81", "https://app.ehr.example.org"])).toBe(false);
	});

	it("is false for an empty live list and for a list that only shrank", () => {
		expect(phiHostsMissing(launch, [])).toBe(false);
		expect(phiHostsMissing([...launch, "https://b.test"], launch)).toBe(false);
	});

	it("is true for a host that the launch list does not cover, also a parent or a sibling", () => {
		expect(phiHostsMissing(launch, ["https://example.org"])).toBe(true);
		expect(phiHostsMissing(launch, ["https://other.example.org"])).toBe(true);
		expect(phiHostsMissing([], ["https://a.test"])).toBe(true);
	});
});

describe("phiSpellings", () => {
	it("gives a name with and without a trailing dot", () => {
		expect(phiSpellings("ehr.example.org")).toEqual(["ehr.example.org", "ehr.example.org."]);
	});

	it("gives an IPv4 address with its IPv4-mapped IPv6 form in the canonical hex spelling", () => {
		expect(phiSpellings("10.9.8.7")).toEqual(["10.9.8.7", "[::ffff:a09:807]"]);
	});

	it("gives an IPv6 literal as it is", () => {
		expect(phiSpellings("[2001:db8::7]")).toEqual(["[2001:db8::7]"]);
	});
});

describe("isBrowserPage", () => {
	it.each(["chrome://history", "CHROME://newtab", "edge://settings", "chrome-untrusted://new-tab-page/", "about:history", "about:blanks", "view-source:chrome://history/", "view-source:about:history", "devtools://devtools/bundled/inspector.html"])("is true for %s", (url) => {
		expect(isBrowserPage(url)).toBe(true);
	});

	it.each(["about:blank", "about:srcdoc", "about:blank#section", "about:srcdoc?x", "https://example.org/chrome://x", "http://localhost:3000"])("is false for %s", (url) => {
		expect(isBrowserPage(url)).toBe(false);
	});
});

describe("an entry that is an IPv4-mapped IPv6 address", () => {
	const entry = ["http://[::ffff:a09:807]"];

	it("lists the entry itself and the IPv4 spelling of the same address", () => {
		expect(phiHostListed("[::ffff:a09:807]", entry)).toBe(true);
		expect(phiHostListed("10.9.8.7", entry)).toBe(true);
		expect(phiHostListed("10.9.8.8", entry)).toBe(false);
	});

	it("does not count as missing from a browser that started with the same list", () => {
		expect(phiHostsMissing(entry, entry)).toBe(false);
	});

	it("sees a list that its owner changed in place", () => {
		const list = ["https://a.example.org"];
		expect(phiHostListed("b.example.org", list)).toBe(false);
		list[0] = "https://b.example.org";
		expect(phiHostListed("b.example.org", list)).toBe(true);
		expect(phiHostListed("a.example.org", list)).toBe(false);
	});

	it("parses each entry of a full list a few times and not once for each pair", () => {
		const full = Array.from({ length: 256 }, (_, index) => `https://s${index}.example.org`);
		const real = globalThis.URL;
		let parses = 0;
		globalThis.URL = class extends real {
			constructor(...input: ConstructorParameters<typeof real>) {
				super(...input);
				parses++;
			}
		} as typeof real;
		try {
			expect(phiHostsMissing(full, [...full, "https://new.test"])).toBe(true);
			for (let cookie = 0; cookie < 100; cookie++) phiCookieDomainListed(`c${cookie}.test`, full);
		} finally {
			globalThis.URL = real;
		}
		expect(parses).toBeLessThan(1_000);
	});

	it("lists a cookie of either spelling", () => {
		expect(phiCookieDomainListed("[::ffff:a09:807]", ["http://10.9.8.7"])).toBe(true);
		expect(phiCookieDomainListed("[::ffff:a09:807]", entry)).toBe(true);
		expect(phiCookieDomainListed("10.9.8.7", entry)).toBe(true);
		expect(phiCookieDomainListed("[::ffff:a09:808]", entry)).toBe(false);
	});

	it("blocks both spellings with the launch flag", () => {
		expect(phiHostRules(entry)).toEqual(["MAP 10.9.8.7 ~NOTFOUND", "MAP 10.9.8.7. ~NOTFOUND", "MAP ::ffff:a09:807 ~NOTFOUND"]);
	});

	it("matches an address of the same scheme and port in either spelling", () => {
		expect(isPhiSite("http://[::ffff:a09:807]/x", entry)).toBe(true);
		expect(isPhiSite("http://10.9.8.7/x", entry)).toBe(true);
	});

	it.each([
		["http://ehr.example.org", "ehr.example.org"],
		["http://10.9.8.7", "10.9.8.7"],
		["http://10.9.8.7", "[::ffff:a09:807]"],
		["http://[::ffff:a09:807]", "10.9.8.7"],
		["http://[2001:db8::7]", "[2001:db8::7]"],
		["http://[::ffff:a09:807]", "[::ffff:a09:807]"],
	])("an entry %s is not missing from a launch with the same entry and lists the host %s", (key, host) => {
		expect(phiHostsMissing([key], [key])).toBe(false);
		expect(phiHostListed(host, [key])).toBe(true);
		for (const spelling of phiListedHosts([key]).flatMap(phiSpellings)) expect(phiHostListed(spelling, [key])).toBe(true);
	});
});
