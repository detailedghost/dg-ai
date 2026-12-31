import { DgCliError } from "@dg/common";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { DOCTOR_REGISTRY } from "../../src/doctor/registry";
import type { DoctorCheck, DoctorContext } from "../../src/doctor/types";
import type { SystemChannel } from "../../src/pw/core/browser";
import { markerPath } from "../../src/pw/core/downloaded";
import { BloodInvalidError, BloodMissingError } from "../../src/pw/core/blood";
import {
	browserPresent,
	createBloodCheck,
	createBrowserCheck,
	pwChecks,
	pwCodeChecks,
} from "../../src/pw/doctor";
import { checksOf, doctorWorld } from "../doctor-fixtures";

const INSTALL_FIX = "dg pw install-browser";

let dir: string;
let world: ReturnType<typeof doctorWorld>;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "pw-doctor-"));
	world = doctorWorld();
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	world.cleanup();
});

function context(): DoctorContext {
	return {
		home: dir,
		env: {},
		paths: resolveDgPaths({ homeDir: dir, env: { DG_HOME: dir } }),
		installedVersion: "0.0.0",
		memo: (_key, make) => make(),
	};
}

function systemOnly(...present: SystemChannel[]) {
	return (channel: SystemChannel) => present.includes(channel);
}

function recordDownload(version: string): void {
	const browsers = path.join(dir, "data", "browsers");
	const executablePath = path.join(browsers, "chromium", "chrome");
	mkdirSync(path.dirname(executablePath), { recursive: true });
	writeFileSync(executablePath, "");
	writeFileSync(
		markerPath(browsers),
		JSON.stringify({ version, executablePath }),
	);
}

describe("pwChecks browser check", () => {
	test("reports system chrome in one ok line", async () => {
		const result = await createBrowserCheck(systemOnly("chrome")).run(
			context(),
		);
		expect(result.status).toBe("ok");
		expect(result.detail).toBe("browser: chrome (system)");
	});

	test("reports system msedge when chrome is absent", async () => {
		const result = await createBrowserCheck(systemOnly("msedge")).run(
			context(),
		);
		expect(result.status).toBe("ok");
		expect(result.detail).toBe("browser: msedge (system)");
	});

	test("prefers chrome when both system browsers exist", async () => {
		const result = await createBrowserCheck(systemOnly("chrome", "msedge")).run(
			context(),
		);
		expect(result.detail).toBe("browser: chrome (system)");
	});

	test("reports an installed Brave before the downloaded chromium", async () => {
		recordDownload("131.0.1");
		const result = await createBrowserCheck(
			systemOnly(),
			() => "/usr/bin/brave-browser-beta",
		).run(context());
		expect(result.status).toBe("ok");
		expect(result.detail).toBe("browser: /usr/bin/brave-browser-beta (installed)");
	});

	test("reports a refused DG_BROWSER as a warning with the refusal text", async () => {
		const refusal = "dg: DG_BROWSER points at Blood Browser. Next: unset DG_BROWSER.";
		const result = await createBrowserCheck(systemOnly(), () => {
			throw new DgCliError(refusal);
		}).run(context());
		expect(result.status).toBe("warn");
		expect(result.detail).toBe(refusal);
	});

	test("reports a downloaded chromium as ok with its version", async () => {
		recordDownload("131.0.1");
		const result = await createBrowserCheck(systemOnly()).run(context());
		expect(result.status).toBe("ok");
		expect(result.detail).toContain("chromium");
		expect(result.detail).toContain("131.0.1");
		expect(result.detail).toContain("downloaded");
		expect(result.detail).not.toContain("\n");
	});

	test("warns with the install-browser fix when no browser exists", async () => {
		const result = await createBrowserCheck(systemOnly()).run(context());
		expect(result.status).toBe("warn");
		expect(result.fix).toContain(INSTALL_FIX);
		expect(result.detail).not.toContain("\n");
	});

	test("a marker whose executable is gone counts as no browser", async () => {
		recordDownload("131.0.1");
		rmSync(path.join(dir, "data", "browsers", "chromium"), { recursive: true });
		const result = await createBrowserCheck(systemOnly()).run(context());
		expect(result.status).toBe("warn");
	});
});

describe("pwChecks list", () => {
	test("covers skill files, browser, scratch root, state root and the allow rule", () => {
		const ids = pwChecks.map((check) => check.id);
		expect(ids).toContain("skill-files");
		expect(ids).toContain("browser");
		expect(ids.indexOf("blood")).toBe(ids.indexOf("browser") + 1);
		expect(ids).toContain("allow-rule");
		expect(ids.some((id) => /scratch/.test(id))).toBe(true);
		expect(ids.some((id) => /state/.test(id))).toBe(true);
	});

	test("checks the extension pairing for pw --ext as information only", async () => {
		const paired = pwChecks.find((check) => check.id === "extension-paired");
		expect(paired).toBeDefined();
		const result = await paired!.run(context());
		expect(result.status).toBe("info");
		expect(result.detail).toStartWith("--ext only:");
	});

	test("has unique check ids", () => {
		const ids = pwChecks.map((check) => check.id);
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe("pwCodeChecks list", () => {
	test("covers skill files and a no-allow-rule warning, and never the pw allow rule", () => {
		const ids = pwCodeChecks.map((check) => check.id);
		expect(ids).toContain("skill-files");
		expect(ids).not.toContain("allow-rule");
		expect(ids.length).toBe(2);
	});
});

describe("doctor registry rows", () => {
	test("registers pw and pw-code", () => {
		expect(DOCTOR_REGISTRY["pw"]).toBe(pwChecks);
		expect(DOCTOR_REGISTRY["pw-code"]).toBe(pwCodeChecks);
	});
});

function noRuleCheck(): DoctorCheck {
	const found = pwCodeChecks.find((check) => check.id !== "skill-files");
	if (!found) throw new Error("pwCodeChecks has no allow-rule guard");
	return found;
}

describe("doctor pw-code allow-rule guard", () => {
	test("is ok when settings.json has no pw-code rule", async () => {
		world.healthy([]);
		const { report } = await world.report(["pw-code"]);
		const guard = checksOf(report, "pw-code").find(
			(check) => check.id === noRuleCheck().id,
		);
		expect(guard?.status).toBe("ok");
	});

	test("warns when an allow rule covers pw-code", async () => {
		world.healthy(["pw-code"]);
		const { run, report } = await world.report(["pw-code"]);
		const guard = checksOf(report, "pw-code").find(
			(check) => check.id === noRuleCheck().id,
		);
		expect(guard?.status).toBe("warn");
		expect(guard?.fix).not.toBeNull();
		expect(guard?.detail).toContain("pw-code");
		expect(run.exitCode).toBe(0);
	});

	test("warns when the wildcard dg rule covers pw-code", async () => {
		world.healthy([]);
		writeFileSync(
			path.join(world.home, ".claude", "settings.json"),
			JSON.stringify({
				permissions: { allow: ["Bash(dg:*)"] },
			}),
		);
		const { report } = await world.report(["pw-code"]);
		const guard = checksOf(report, "pw-code").find(
			(check) => check.id === noRuleCheck().id,
		);
		expect(guard?.status).toBe("warn");
	});

	test.each(["Bash", "Bash(*)"])(
		"warns when the unrestricted %s rule covers pw-code",
		async (rule) => {
			world.healthy([]);
			writeFileSync(
				path.join(world.home, ".claude", "settings.json"),
				JSON.stringify({ permissions: { allow: [rule] } }),
			);
			const { report } = await world.report(["pw-code"]);
			const guard = checksOf(report, "pw-code").find(
				(check) => check.id === noRuleCheck().id,
			);
			expect(guard?.status).toBe("warn");
			expect(guard?.fix).toContain("Bash(*)");
		},
	);

	test("a pw allow rule alone does not trigger the pw-code warning", async () => {
		world.healthy(["pw"]);
		const { report } = await world.report(["pw-code"]);
		const guard = checksOf(report, "pw-code").find(
			(check) => check.id === noRuleCheck().id,
		);
		expect(guard?.status).toBe("ok");
	});
});

describe("browserPresent", () => {
	const deps = (
		wsl: boolean,
		linux: SystemChannel[],
		windows: SystemChannel[],
	) => ({
		isWSL: () => wsl,
		system: (channel: SystemChannel) => linux.includes(channel),
		windows: (channel: SystemChannel) => windows.includes(channel),
	});

	test("finds a Windows browser on WSL when Linux has none", () => {
		expect(browserPresent("chrome", deps(true, [], ["chrome"]))).toBe(true);
		expect(browserPresent("msedge", deps(true, [], ["chrome"]))).toBe(false);
	});

	test("ignores Windows browsers outside WSL", () => {
		expect(browserPresent("chrome", deps(false, [], ["chrome"]))).toBe(false);
		expect(browserPresent("chrome", deps(false, ["chrome"], []))).toBe(true);
	});
});

describe("doctor pw end to end", () => {
	test("reports the browser line and the allow rule for pw", async () => {
		world.healthy(["pw"]);
		const { run, report } = await world.report(["pw"]);
		expect(run.exitCode).toBe(0);
		const checks = checksOf(report, "pw");
		const browser = checks.find((check) => check.id === "browser");
		expect(browser?.detail.startsWith("browser: ")).toBe(true);
		expect(browser?.detail).not.toContain("\n");
		expect(checks.find((check) => check.id === "allow-rule")?.status).toBe(
			"ok",
		);
	});
});

describe("pwChecks blood check", () => {
	const PROGRAM = { path: "/opt/blood-browser", version: "0.1.1" };
	const check = (overrides: Partial<Parameters<typeof createBloodCheck>[0]> = {}) =>
		createBloodCheck({ resolveBlood: () => PROGRAM, bloodEnabled: () => true, phiSites: () => [], ...overrides });

	test("says that the program is first for a headless scratch open", async () => {
		const result = await check().run(context());
		expect(result).toEqual({ status: "ok", detail: "blood browser: /opt/blood-browser (0.1.1), first for a headless --scratch open" });
	});

	test("says that pw.blood is off", async () => {
		const result = await check({ bloodEnabled: () => false }).run(context());
		expect(result).toEqual({ status: "ok", detail: "blood browser: /opt/blood-browser (0.1.1), not in use: pw.blood is off" });
	});

	test.each(["DG_BROWSER", "DG_VERIFY_BROWSER"])("says that %s is set", async (name) => {
		const result = await check().run({ ...context(), env: { [name]: "/usr/bin/chromium" } });
		expect(result).toEqual({ status: "ok", detail: `blood browser: /opt/blood-browser (0.1.1), not in use: ${name} is set` });
	});

	test("says that phi_sites is not empty", async () => {
		const result = await check({ phiSites: () => ["https://ehr.test"] }).run(context());
		expect(result).toEqual({ status: "ok", detail: "blood browser: /opt/blood-browser (0.1.1), not in use: [pw] phi_sites is not empty" });
	});

	test("says that phi_sites cannot be read", async () => {
		const unreadable = check({
			phiSites: () => {
				throw new Error("bad toml");
			},
		});
		expect(await unreadable.run(context())).toEqual({ status: "ok", detail: "blood browser: /opt/blood-browser (0.1.1), not in use: [pw] phi_sites cannot be read" });
	});

	test("says that it is not installed for each BloodMissingError", async () => {
		for (const message of ["Blood Browser not found.", "Blood Browser has no Windows build."]) {
			const result = await check({
				resolveBlood: () => {
					throw new BloodMissingError(message);
				},
			}).run(context());
			expect(result).toEqual({ status: "ok", detail: "blood browser: not installed (optional; dg does not download it)" });
		}
	});

	test("warns with the reason when the program that it found or was given is not usable", async () => {
		const reason = "/opt/b is not Blood Browser: y. Next: set DG_BLOOD_BROWSER.";
		const result = await check({
			resolveBlood: () => {
				throw new BloodInvalidError(reason);
			},
		}).run(context());
		expect(result).toEqual({ status: "warn", detail: `blood browser: not in use: ${reason}` });
	});

	test("does not hide an error that is not a BloodMissingError", async () => {
		const failing = check({
			resolveBlood: () => {
				throw new Error("disk error");
			},
		});
		await expect(Promise.resolve().then(() => failing.run(context()))).rejects.toThrow("disk error");
	});

	test("starts no browser and offers no installer", async () => {
		const launches: string[] = [];
		const result = await check({ resolveBlood: () => (launches.push("resolve"), PROGRAM) }).run(context());
		expect(launches).toEqual(["resolve"]);
		expect(result.fix).toBeUndefined();
		const missing = await check({
			resolveBlood: () => {
				throw new BloodMissingError("nope");
			},
		}).run(context());
		expect(missing.fix).toBeUndefined();
	});

	test("is not part of the demo or rerun checks", async () => {
		const { DOCTOR_REGISTRY } = await import("../../src/doctor/registry");
		for (const item of ["demo", "rerun"]) expect((DOCTOR_REGISTRY[item] ?? []).map((entry) => entry.id)).not.toContain("blood");
	});
});
