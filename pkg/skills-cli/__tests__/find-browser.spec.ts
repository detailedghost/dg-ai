import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	BrowserMissingError,
	chromiumExecutable,
	pickLaunch,
} from "../src/pw/core/browser";
import {
	assertBrowserPath,
	browserOverride,
	type FinderSeams,
	findInstalledChromium,
	PATH_CANDIDATES,
	searchedLocations,
	isChromiumFile,
} from "../src/utils/find-browser";
import { downloadedChromium, markerPath } from "../src/pw/core/downloaded";

const seams = (overrides: Partial<FinderSeams> = {}): FinderSeams => ({
	env: {},
	platform: "linux",
	which: () => null,
	exists: () => false,
	...overrides,
});

const onPath =
	(...names: string[]) =>
	(name: string) =>
		names.includes(name) ? `/usr/bin/${name}` : null;

describe("findInstalledChromium", () => {
	test("returns DG_BROWSER before anything on PATH", () => {
		expect(
			findInstalledChromium(
				seams({ env: { DG_BROWSER: "/opt/x/browser" }, which: onPath("brave-browser") }),
			),
		).toBe("/opt/x/browser");
	});

	test.each(["ext", "local", "auto", "LOCAL"])("refuses DG_BROWSER=%s because it is a pw mode word", (word) => {
		const message = `dg: DG_BROWSER is the browser executable path, not a pw mode. Next: set DG_PW_MODE=${word.toLowerCase()}.`;
		expect(() =>
			findInstalledChromium(seams({ env: { DG_BROWSER: word, DG_VERIFY_BROWSER: "/opt/y" }, which: onPath("brave-browser") })),
		).toThrow(message);
	});

	test("accepts DG_VERIFY_BROWSER as an alias", () => {
		expect(findInstalledChromium(seams({ env: { DG_VERIFY_BROWSER: "/opt/y" } }))).toBe("/opt/y");
	});

	test("finds Brave Beta when it is the only browser on PATH", () => {
		expect(findInstalledChromium(seams({ which: onPath("brave-browser-beta") }))).toBe(
			"/usr/bin/brave-browser-beta",
		);
	});

	test("finds a Chrome or Edge on PATH before Brave", () => {
		expect(
			findInstalledChromium(seams({ which: onPath("brave", "google-chrome-stable") })),
		).toBe("/usr/bin/google-chrome-stable");
		expect(
			findInstalledChromium(seams({ which: onPath("brave", "microsoft-edge") })),
		).toBe("/usr/bin/microsoft-edge");
	});

	test("prefers Brave over Chromium over Vivaldi", () => {
		expect(
			findInstalledChromium(seams({ which: onPath("vivaldi", "chromium", "brave") })),
		).toBe("/usr/bin/brave");
		expect(findInstalledChromium(seams({ which: onPath("vivaldi", "chromium") }))).toBe(
			"/usr/bin/chromium",
		);
	});

	test("finds a macOS app bundle that is not on PATH", () => {
		const app = "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
		expect(
			findInstalledChromium(seams({ platform: "darwin", exists: (file) => file === app })),
		).toBe(app);
	});

	test("finds a Windows install under a Program Files prefix", () => {
		const exe = "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
		expect(
			findInstalledChromium(
				seams({
					platform: "win32",
					env: { PROGRAMFILES: "C:\\Program Files" },
					exists: (file) => file === exe,
				}),
			),
		).toBe(exe);
	});

	test("returns null when nothing is installed", () => {
		expect(findInstalledChromium(seams())).toBeNull();
	});
});

describe("pickLaunch with other Chromium-family browsers", () => {
	test("picks an installed Brave before the downloaded Chromium", () => {
		expect(
			pickLaunch({
				system: () => false,
				installed: () => "/usr/bin/brave-browser-beta",
				downloaded: () => "/dl/chrome",
			}),
		).toEqual({ executablePath: "/usr/bin/brave-browser-beta" });
	});

	test("lets DG_BROWSER win over the Chrome channel", () => {
		expect(
			pickLaunch({
				override: () => "/opt/x/browser",
				system: () => true,
				installed: () => "/usr/bin/brave",
				downloaded: () => null,
			}),
		).toEqual({ executablePath: "/opt/x/browser" });
	});

	test("still prefers the Chrome channel over Brave", () => {
		expect(
			pickLaunch({
				system: (channel) => channel === "chrome",
				installed: () => "/usr/bin/brave",
				downloaded: () => null,
			}),
		).toEqual({ channel: "chrome" });
	});
});

describe("searchedLocations", () => {
	test("names each PATH binary and app folder the finder checks", () => {
		const exe = "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
		const tried = searchedLocations(
			seams({ platform: "win32", env: { PROGRAMFILES: "C:\\Program Files" } }),
		);
		expect(tried).toContain("brave-browser-beta on PATH");
		expect(tried).toContain(exe);
	});
});

describe("chromiumExecutable", () => {
	test("tries DG_BROWSER, then installed browsers, then the download", () => {
		expect(
			chromiumExecutable({ override: () => "/o", installed: () => "/i", downloaded: () => "/d" }),
		).toBe("/o");
		expect(chromiumExecutable({ installed: () => "/i", downloaded: () => "/d" })).toBe("/i");
		expect(chromiumExecutable({ installed: () => null, downloaded: () => "/d" })).toBe("/d");
		expect(chromiumExecutable({ installed: () => null, downloaded: () => null })).toBeNull();
	});
});

describe("BrowserMissingError", () => {
	test("lists what it checked and DG_VERIFY_BROWSER before the download hint", () => {
		const message = new BrowserMissingError().message;
		for (const name of ["Chrome", "Edge", ...PATH_CANDIDATES]) expect(message).toContain(name);
		expect(message.indexOf("DG_VERIFY_BROWSER")).toBeLessThan(message.indexOf("install-browser"));
	});
});

describe("a variable that points at Blood Browser", () => {
	const root = mkdtempSync(path.join(tmpdir(), "find-blood-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const file = (...parts: string[]): string => {
		const target = path.join(root, ...parts);
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, "#!/bin/sh\n");
		return target;
	};
	const text = (variable: string) =>
		`dg: ${variable} points at Blood Browser. dg starts Blood Browser by itself for a headless --scratch open, or with dg pw open --browser=blood. Next: unset ${variable}.`;

	test("browserOverride throws the override text for the file name blood-browser", () => {
		const blood = file("x", "blood-browser");
		expect(() => browserOverride({ DG_BROWSER: blood })).toThrow(text("DG_BROWSER"));
		expect(() => browserOverride({ DG_BROWSER: blood })).toThrow(expect.objectContaining({ exitCode: 1 }) as never);
	});

	test.each(["DG_BROWSER", "DG_VERIFY_BROWSER"])("refuses the program of DG_BLOOD_BROWSER under each name in %s, and starts nothing", (variable) => {
		const program = path.join(root, `tool-${variable}`);
		writeFileSync(program, `#!/bin/sh\ntouch "${root}/ran"\n`, { mode: 0o755 });
		const link = path.join(root, `link-${variable}`);
		symlinkSync(program, link);
		for (const [value, configured] of [[program, program], [link, program], [program, link]] as const)
			expect(() => browserOverride({ [variable]: value, DG_BLOOD_BROWSER: configured })).toThrow(text(variable));
		expect(browserOverride({ [variable]: program, DG_BLOOD_BROWSER: path.join(root, "other") })).toBe(program);
		expect(existsSync(path.join(root, "ran"))).toBe(false);
	});

	test.each(["Blood-Browser", "BLOOD-BROWSER"])("refuses the file name %s, also behind a link, because a file system can ignore the case", (name) => {
		const blood = file(`case-${name}`, name);
		const link = path.join(root, `case-${name}`, "chromium");
		symlinkSync(name, link);
		for (const value of [blood, link]) expect(() => browserOverride({ DG_BROWSER: value })).toThrow(text("DG_BROWSER"));
		expect(isChromiumFile(blood)).toBe(false);
	});

	test("names DG_VERIFY_BROWSER when only that variable holds the path", () => {
		const blood = file("v", "blood-browser");
		expect(() => browserOverride({ DG_VERIFY_BROWSER: blood })).toThrow(text("DG_VERIFY_BROWSER"));
	});

	test("recognizes a link with another name that resolves to blood-browser", () => {
		const target = file("y", "blood-browser");
		const link = path.join(root, "x2", "chromium");
		mkdirSync(path.dirname(link), { recursive: true });
		symlinkSync(target, link);
		expect(() => browserOverride({ DG_BROWSER: link })).toThrow(text("DG_BROWSER"));
	});

	test("recognizes the link blood-browser when its program has a version in its name, also through a second link", () => {
		const link = path.join(root, "versioned", "blood-browser");
		symlinkSync(file("versioned", "blood-browser-0.1.1"), link);
		const second = path.join(root, "versioned", "chromium");
		symlinkSync("blood-browser", second);
		for (const value of [link, second]) expect(() => browserOverride({ DG_BROWSER: value })).toThrow(text("DG_BROWSER"));
	});

	test("follows a link that goes up from a folder link", () => {
		file("real", "blood-browser");
		mkdirSync(path.join(root, "real", "v1"));
		mkdirSync(path.join(root, "up"));
		symlinkSync(path.join(root, "real", "v1"), path.join(root, "up", "current"));
		const link = path.join(root, "up", "chrome");
		symlinkSync("current/../blood-browser", link);
		expect(() => browserOverride({ DG_BROWSER: link })).toThrow(text("DG_BROWSER"));
	});

	test("a system channel and a downloaded browser that resolve to blood-browser do not count", () => {
		const blood = file("m", "blood-browser");
		expect([isChromiumFile(blood), isChromiumFile(file("m", "chrome"))]).toEqual([false, true]);
		writeFileSync(markerPath(path.join(root, "m")), JSON.stringify({ version: "1", executablePath: blood }));
		expect(downloadedChromium(path.join(root, "m"))).toBeNull();
	});

	test("does not take a link that points at itself", () => {
		const loop = path.join(root, "loop");
		symlinkSync("loop", loop);
		expect(browserOverride({ DG_BROWSER: loop })).toBe(loop);
	});

	test("does not take a regular file named chromium", () => {
		const chromium = file("z", "chromium");
		expect(browserOverride({ DG_BROWSER: chromium })).toBe(chromium);
	});

	test("does not take a file whose name only starts with blood-browser", () => {
		const notes = file("n", "blood-browser-notes");
		expect(browserOverride({ DG_BROWSER: notes })).toBe(notes);
	});

	test("does not take a path with no file", () => {
		const missing = path.join(root, "none", "blood-browser");
		expect(browserOverride({ DG_BROWSER: missing })).toBe(missing);
	});

	test("recognizes the bare program name when it is on PATH", () => {
		const blood = file("bin", "blood-browser");
		chmodSync(blood, 0o755);
		const env = { DG_VERIFY_BROWSER: "blood-browser", PATH: path.dirname(blood) };
		expect(() => browserOverride(env)).toThrow(text("DG_VERIFY_BROWSER"));
	});

	test("does not take a bare name that is not on PATH", () => {
		expect(browserOverride({ DG_BROWSER: "blood-browser", PATH: path.join(root, "empty") })).toBe("blood-browser");
	});

	test("findInstalledChromium and pickLaunch refuse it too", () => {
		const blood = file("p", "blood-browser");
		expect(() => findInstalledChromium(seams({ env: { DG_BROWSER: blood } }))).toThrow(text("DG_BROWSER"));
		expect(() => pickLaunch({ override: () => browserOverride({ DG_BROWSER: blood }), system: () => false, downloaded: () => null })).toThrow(text("DG_BROWSER"));
	});

	test("findInstalledChromium skips a PATH candidate that resolves to blood-browser and takes the next one", () => {
		const link = path.join(root, "path", "chromium");
		mkdirSync(path.dirname(link), { recursive: true });
		symlinkSync(file("w", "blood-browser"), link);
		const vivaldi = file("path", "vivaldi");
		const found = (names: Record<string, string>) => findInstalledChromium(seams({ env: {}, which: (name) => names[name] ?? null, exists: () => false }));
		expect(found({ chromium: link, vivaldi })).toBe(vivaldi);
		expect(found({ chromium: link })).toBeNull();
	});

	test("assertBrowserPath does not throw, so a call that reads no launch path keeps working", () => {
		const blood = file("q", "blood-browser");
		expect(() => assertBrowserPath({ DG_BROWSER: blood })).not.toThrow();
	});
});
