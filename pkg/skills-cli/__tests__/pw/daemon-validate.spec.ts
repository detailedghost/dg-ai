import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BLOOD_CONFIG_ERROR, BLOOD_START_ERROR } from "../../src/pw/core/blood";
import type { LaunchSpec } from "../../src/pw/core/browser";
import { browsersDir, markerPath } from "../../src/pw/core/downloaded";
import { socketPathFor, write } from "../../src/pw/core/registry";
import { statePathFor, statesDir } from "../../src/pw/core/states";
import { resolveDgPaths } from "@dg/common/node";
import { validateSpec } from "../../src/pw/daemon";
import { useTempEnv, useTempScratch } from "../../src/pw/test-support";

useTempScratch();
useTempEnv("AI_STATE_DIR");
const dgHome = useTempEnv("DG_HOME");

const ENTRY = path.resolve(import.meta.dir, "../../src/index.ts");

const base: LaunchSpec = {
	name: "gh",
	key: "gh",
	socketPath: "/etc/hosts",
	cwd: "/tmp",
	outputDir: "/tmp",
	mode: "local",
	browser: "chrome",
	headless: true,
	scratch: false,
	codegen: false,
	profileDir: "/tmp/profiles/gh",
	executablePath: "/bin/sh",
};

const scratch: LaunchSpec = {
	...base,
	key: "gh@abc12345",
	scratch: true,
	profileDir: null,
};

const attached: LaunchSpec = {
	...base,
	mode: "cdp",
	profileDir: null,
	cdpUrl: "http://127.0.0.1:9222",
};

const windows: LaunchSpec = {
	...base,
	mode: "cdp",
	profileDir: "C:\\p\\gh",
	cdpUrl: "http://127.0.0.1:20001",
	winPid: 42,
};

const unreachable: LaunchSpec = { ...attached, cdpUrl: "http://127.0.0.1:1" };

describe("validateSpec", () => {
	test("rebuilds a client-shaped local spec from its known fields only", () => {
		expect(validateSpec({ ...base, extra: "x" })).toEqual({
			name: "gh",
			key: "gh",
			socketPath: socketPathFor("gh"),
			cwd: "/tmp",
			outputDir: "/tmp",
			mode: "local",
			browser: "chrome",
			headless: true,
			scratch: false,
			codegen: false,
			profileDir: "/tmp/profiles/gh",
		});
	});

	test.each([[null], [[]], ["spec"], [7]])(
		"rejects the non-object spec %p",
		(input) => {
			expect(() => validateSpec(input)).toThrow("must be a JSON object");
		},
	);

	test.each(["../x", "", "a b", ".hidden", "x".repeat(49), 7])(
		"rejects the session name %p",
		(name) => {
			expect(() => validateSpec({ ...base, name, key: name })).toThrow(
				"Invalid session name",
			);
		},
	);

	test.each(["../../../x", "a/b", "..", "gh@zz", "gh@abc12345", "other", 7])(
		"rejects the key %p for a persistent session",
		(key) => {
			expect(() => validateSpec({ ...base, key })).toThrow(
				"Invalid session key",
			);
		},
	);

	test("accepts a scratch key that carries an eight digit cwd hash", () => {
		expect(validateSpec(scratch).key).toBe("gh@abc12345");
	});

	test.each(["gh", "gh@abc", "other@abc12345"])(
		"rejects the scratch key %p",
		(key) => {
			expect(() => validateSpec({ ...scratch, key })).toThrow(
				"Invalid session key",
			);
		},
	);

	test("rejects an unknown browser", () => {
		expect(() => validateSpec({ ...base, browser: "netscape" })).toThrow(
			"browser must be one of",
		);
	});

	test.each([
		["outputDir", "relative/out"],
		["outputDir", "/tmp/../etc"],
		["outputDir", "/tmp/out/"],
		["cwd", "tmp"],
		["profileDir", "/tmp/a\0b"],
		["profileDir", null],
	])("rejects %s %p", (field, value) => {
		expect(() => validateSpec({ ...base, [field]: value })).toThrow(
			`${field} must be an absolute, normalized path`,
		);
	});

	test("rejects a profile directory on a scratch session", () => {
		expect(() => validateSpec({ ...scratch, profileDir: "/tmp/p" })).toThrow(
			"profileDir must be null",
		);
	});

	test.each(["headless", "scratch", "codegen"])(
		"rejects a non-boolean %s",
		(field) => {
			expect(() => validateSpec({ ...base, [field]: "yes" })).toThrow(
				`${field} must be true or false`,
			);
		},
	);

	test.each([-1, 1.5, "6"])(
		"rejects the snapshot depth %p",
		(snapshotDepth) => {
			expect(() => validateSpec({ ...base, snapshotDepth })).toThrow(
				"snapshotDepth must be a non-negative integer",
			);
		},
	);

	test("rejects an unknown mode", () => {
		expect(() => validateSpec({ ...base, mode: "x" })).toThrow(
			"mode must be local or cdp",
		);
	});
});

describe("validateSpec storage state", () => {
	test("accepts a saved state path", () => {
		const file = statePathFor("site");
		expect(validateSpec({ ...scratch, storageState: file }).storageState).toBe(
			file,
		);
	});

	test.each([
		() => "/etc/passwd",
		() => path.join(statesDir(), "..", "x.json"),
		() => path.join(statesDir(), "nested", "x.json"),
		() => path.join(statesDir(), "Upper.json"),
		() => path.join(statesDir(), "site.txt"),
	])("rejects a path outside the state dir (case %#)", (file) => {
		expect(() => validateSpec({ ...scratch, storageState: file() })).toThrow(
			"storageState must be a saved state",
		);
	});
});

function withoutBrowserOverride(): void {
	const saved: Record<string, string | undefined> = {};
	beforeEach(() => {
		for (const name of ["DG_BROWSER", "DG_VERIFY_BROWSER"]) {
			saved[name] = process.env[name];
			delete process.env[name];
		}
	});
	afterEach(() => {
		for (const [name, value] of Object.entries(saved))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
	});
}

describe("validateSpec Chromium discovery", () => {
	const searchPath = useTempEnv("PATH");
	withoutBrowserOverride();

	test("launches a Chromium-family browser found on PATH", () => {
		const brave = path.join(searchPath.dir, "brave-browser-beta");
		writeFileSync(brave, "#!/bin/sh\n");
		chmodSync(brave, 0o755);
		expect(validateSpec({ ...base, browser: "chromium" }).executablePath).toBe(
			brave,
		);
	});

	test("launches the DG_BROWSER override", () => {
		process.env["DG_BROWSER"] = "/opt/custom/browser";
		expect(validateSpec({ ...base, browser: "chromium" }).executablePath).toBe(
			"/opt/custom/browser",
		);
	});

	test("never trusts the executablePath sent on the wire", () => {
		expect(
			validateSpec({ ...base, browser: "chromium", executablePath: "/bin/sh" }),
		).not.toHaveProperty("executablePath");
	});
});

describe("validateSpec downloaded Chromium", () => {
	useTempEnv("PATH");
	withoutBrowserOverride();

	function writeMarker(executablePath: string): void {
		mkdirSync(browsersDir(), { recursive: true });
		writeFileSync(
			markerPath(),
			JSON.stringify({ version: "1", executablePath }),
		);
	}

	test("uses the downloaded Chromium under the browsers dir", () => {
		const executablePath = path.join(browsersDir(), "chromium", "chrome");
		mkdirSync(path.dirname(executablePath), { recursive: true });
		writeFileSync(executablePath, "");
		writeMarker(executablePath);
		expect(validateSpec({ ...base, browser: "chromium" }).executablePath).toBe(
			executablePath,
		);
	});

	test("uses a recorded browser path outside the browsers dir", () => {
		const outside = path.join(dgHome.dir, "brave-browser-beta");
		writeFileSync(outside, "");
		writeMarker(outside);
		expect(validateSpec({ ...base, browser: "chromium" }).executablePath).toBe(
			outside,
		);
	});

	test("ignores a marker whose browser is gone", () => {
		writeMarker(path.join(dgHome.dir, "missing"));
		expect(validateSpec({ ...base, browser: "chromium" })).not.toHaveProperty(
			"executablePath",
		);
	});
});

describe("validateSpec CDP sessions", () => {
	test.each([
		"http://127.0.0.1:9222",
		"http://[::1]:9222/",
		"ws://127.0.0.1:9222/devtools/browser/abc",
	])("accepts the loopback endpoint %s", (cdpUrl) => {
		expect(validateSpec({ ...attached, cdpUrl }).cdpUrl).toBe(cdpUrl);
	});

	test.each([
		"http://evil.example:9222",
		"http://127.0.0.1.evil.example:9222",
		"http://localhost:9222",
	])("rejects the non-loopback endpoint %s", (cdpUrl) => {
		expect(() => validateSpec({ ...attached, cdpUrl })).toThrow("loopback");
	});

	test.each(["http://127.0.0.1", "http://127.0.0.1:0"])(
		"rejects the port in %s",
		(cdpUrl) => {
			expect(() => validateSpec({ ...attached, cdpUrl })).toThrow(
				"port from 1 to 65535",
			);
		},
	);

	test("requires a CDP URL", () => {
		const { cdpUrl: _omitted, ...missing } = attached;
		expect(() => validateSpec(missing)).toThrow("cdpUrl is required");
	});

	test("rejects a scratch CDP session", () => {
		expect(() =>
			validateSpec({ ...attached, scratch: true, key: "gh@abc12345" }),
		).toThrow("scratch must be false");
	});

	test("rejects a browser outside chrome and msedge", () => {
		expect(() => validateSpec({ ...attached, browser: "firefox" })).toThrow(
			"browser must be one of chrome, msedge",
		);
	});

	test("rejects a profile directory on an attached session", () => {
		expect(() => validateSpec({ ...attached, profileDir: "/tmp/p" })).toThrow(
			"profileDir must be null",
		);
	});

	test("accepts a Windows browser session", () => {
		expect(validateSpec(windows)).toMatchObject({
			mode: "cdp",
			browser: "chrome",
			profileDir: "C:\\p\\gh",
			winPid: 42,
		});
	});

	test("keeps the hosts that the Windows browser started with, so the daemon compares the live list with them", () => {
		expect(validateSpec({ ...windows, launchSites: ["https://ehr.test", "http://10.0.0.5:81"] }).launchSites).toEqual(["https://ehr.test", "http://10.0.0.5:81"]);
	});

	test("rejects launch hosts that are not a list of site keys", () => {
		const bad: unknown[] = ["https://ehr.test", ["ehr.test"], [7], Array.from({ length: 257 }, (_, index) => `https://h${index}.test`)];
		for (const launchSites of bad) expect(() => validateSpec({ ...windows, launchSites })).toThrow("launchSites must be a list of site keys");
	});

	test.each([0, -3, 1.5, "42"])("rejects the Windows pid %p", (winPid) => {
		expect(() => validateSpec({ ...windows, winPid })).toThrow(
			"winPid must be a positive integer",
		);
	});

	test("rejects a Linux profile directory for a Windows browser", () => {
		expect(() => validateSpec({ ...windows, profileDir: "/tmp/p" })).toThrow(
			"must be a Windows path",
		);
	});

	test("rejects an unsafe Windows profile directory", () => {
		expect(() =>
			validateSpec({
				...windows,
				profileDir: 'C:\\p\\gh" --disable-web-security',
			}),
		).toThrow("Unsupported --profile");
	});
});

async function runDaemonProcess(
	...args: string[]
): Promise<{ code: number; out: string }> {
	const proc = Bun.spawn(
		[process.execPath, "run", ENTRY, "pw", "daemon", ...args],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env },
		},
	);
	const [out, code] = await Promise.all([
		new Response(proc.stdout).text(),
		proc.exited,
	]);
	return { code, out };
}

describe("runDaemon", () => {
	test.each([
		["a traversal key", { ...unreachable, key: "../../../../tmp/pwn" }],
		["a bad session name", { ...unreachable, name: "../x", key: "../x" }],
		[
			"a storage state outside the state dir",
			{ ...unreachable, storageState: "/etc/passwd" },
		],
		[
			"a non-loopback CDP URL",
			{ ...unreachable, cdpUrl: "http://evil.example:9222" },
		],
	])("exits 2 before it starts a browser for %s", async (_label, spec) => {
		const { code, out } = await runDaemonProcess(JSON.stringify(spec));
		expect(code).toBe(2);
		expect(out).toStartWith("ERROR ");
		expect(out).not.toContain("READY");
	});

	test("exits 2 when the JSON argument is missing", async () => {
		const { code, out } = await runDaemonProcess();
		expect(code).toBe(2);
		expect(out).toBe("ERROR missing launch spec\n");
	});

	test("exits 2 when the JSON argument does not parse", async () => {
		const { code, out } = await runDaemonProcess("{not json");
		expect(code).toBe(2);
		expect(out).toBe("ERROR launch spec is not valid JSON\n");
	});
});

describe("validateSpec for the protected Proton browser", () => {
	const protonProfile = () =>
		path.join(resolveDgPaths().stateDir, "inbox", "proton-profile");

	test("refuses the Proton profile under another session name", () => {
		expect(() =>
			validateSpec({ ...base, name: "mail-copy", key: "mail-copy", profileDir: protonProfile() }),
		).toThrow(/protected inbox-proton profile/);
	});

	test("refuses the Windows Proton profile under another session name", () => {
		expect(() =>
			validateSpec({
				...windows,
				name: "mail-copy",
				key: "mail-copy",
				profileDir: "C:\\Users\\me\\AppData\\Local\\playwright-cli\\profiles\\inbox-proton",
			}),
		).toThrow(/protected inbox-proton profile/);
	});

	test("keeps the trusted inbox-proton launch", () => {
		expect(
			validateSpec({
				...base,
				name: "inbox-proton",
				key: "inbox-proton",
				profileDir: protonProfile(),
			}).name,
		).toBe("inbox-proton");
	});

	test("refuses an attach to the CDP port of a protected browser record", () => {
		write({
			name: "inbox-proton",
			key: "inbox-proton",
			pid: 2147483646,
			socketPath: socketPathFor("inbox-proton"),
			cwd: "/tmp",
			outputDir: "/tmp",
			mode: "cdp",
			browser: "chrome",
			headless: true,
			scratch: false,
			codegen: false,
			profileDir: "C:\\p\\inbox-proton",
			cdpUrl: "http://127.0.0.1:20444",
			winPid: 4242,
			startedAt: "2026-11-02T00:00:00.000Z",
		});
		expect(() =>
			validateSpec({
				...attached,
				name: "mail-copy",
				key: "mail-copy",
				cdpUrl: "http://127.0.0.1:20444",
			}),
		).toThrow(/protected inbox-proton browser/);
	});
});

describe("validateSpec for Blood Browser", () => {
	let blood: string;
	let dir: string;
	let previous: string | undefined;
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "blood-validate-"));
		blood = path.join(dir, "blood-browser");
		writeFileSync(blood, `#!/bin/sh\necho run >> "${blood}.runs"\necho 'blood-browser 0.1.1'\n`);
		chmodSync(blood, 0o755);
		previous = process.env["DG_BLOOD_BROWSER"];
		process.env["DG_BLOOD_BROWSER"] = blood;
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
		if (previous === undefined) delete process.env["DG_BLOOD_BROWSER"];
		else process.env["DG_BLOOD_BROWSER"] = previous;
	});

	const bloodSpec = (): LaunchSpec => ({ ...scratch, browser: "blood", executablePath: undefined });

	test("keeps the scratch spec, takes the path of resolveBlood and passes fallback: true on", () => {
		const checked = validateSpec({ ...bloodSpec(), fallback: true });
		expect(checked).toMatchObject({ browser: "blood", scratch: true, profileDir: null, executablePath: blood, fallback: true });
		expect(checked).not.toHaveProperty("storageState");
		expect(validateSpec(bloodSpec())).not.toHaveProperty("fallback");
	});

	test("ignores an executablePath of the wire", () => {
		expect(validateSpec({ ...bloodSpec(), executablePath: "/bin/sh" }).executablePath).toBe(blood);
	});

	test("refuses a spec that is not scratch", () => {
		expect(() => validateSpec({ ...base, browser: "blood", executablePath: undefined })).toThrow("Invalid launch spec: scratch must be true for browser blood");
	});

	test("refuses a profile directory", () => {
		expect(() => validateSpec({ ...bloodSpec(), profileDir: "/tmp/profiles/gh" })).toThrow("Invalid launch spec: profileDir must be null for a scratch session");
	});

	test("refuses a saved state", () => {
		expect(() => validateSpec({ ...bloodSpec(), storageState: statePathFor("x") })).toThrow("Invalid launch spec: storageState is not allowed for browser blood");
	});

	test("refuses a CDP session of Blood Browser", () => {
		expect(() => validateSpec({ ...attached, browser: "blood" })).toThrow("must be one of");
	});

	test("refuses fallback for a chromium spec, and fallback that is not true", () => {
		expect(() => validateSpec({ ...scratch, browser: "chromium", fallback: true })).toThrow("Invalid launch spec: fallback is only for browser blood");
		expect(() => validateSpec({ ...bloodSpec(), fallback: false })).toThrow("Invalid launch spec: fallback must be true");
	});

	test("refuses a headed Blood spec", () => {
		expect(() => validateSpec({ ...bloodSpec(), headless: false })).toThrow("Invalid launch spec: headless must be true for browser blood");
	});

	test("throws the not-found text when the program is gone", () => {
		process.env["DG_BLOOD_BROWSER"] = path.join(path.dirname(blood), "gone");
		expect(() => validateSpec(bloodSpec())).toThrow("but no file is there");
	});

	const setConfig = (text: string): void => {
		const file = resolveDgPaths({ env: process.env }).configTomlPath;
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, text);
	};
	const ran = (): boolean => existsSync(`${blood}.runs`);

	describe.each([
		["a listed site", '[pw]\nphi_sites = ["https://ehr.localhost"]\n', BLOOD_START_ERROR],
		["a list that cannot be read", "[pw\n", BLOOD_CONFIG_ERROR("").slice(2)],
	])("with %s", (_name, config, message) => {
		beforeEach(() => setConfig(config));

		test("refuses the spec and does not run the program", () => {
			expect(() => validateSpec(bloodSpec())).toThrow(message);
			expect(ran()).toBe(false);
		});

		test("gives the same refusal when the program is missing", () => {
			process.env["DG_BLOOD_BROWSER"] = path.join(dir, "gone");
			expect(() => validateSpec(bloodSpec())).toThrow(message);
		});

		test("a real daemon process ends and does not run the program", async () => {
			const { code, out } = await runDaemonProcess(JSON.stringify(bloodSpec()));
			expect(code).toBe(2);
			expect(out).toStartWith("ERROR ");
			expect(out).toContain(message);
			expect(ran()).toBe(false);
		});
	});

	test("runs the program for its version with an empty list", () => {
		setConfig("");
		validateSpec(bloodSpec());
		expect(ran()).toBe(true);
	});
});
