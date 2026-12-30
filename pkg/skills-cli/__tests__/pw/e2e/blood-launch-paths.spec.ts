import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LIST_CHANGED_LINE } from "../../../src/pw/core/blood-fallback";
import { BLOOD_START_ERROR } from "../../../src/pw/core/blood";
import { startBloodRig } from "./blood-rig";
import { fullChromium, headlessShell } from "./phi-sites-fixture";

const chromium = headlessShell() ?? fullChromium();
const TIMEOUT_MS = 180_000;
const LISTED = '[pw]\nphi_sites = ["https://ehr.localhost"]\n';
const UNREADABLE = "[pw\n";
const SCRATCH = ["open", "--scratch", "--headless"];

describe.skipIf(chromium === undefined)("each path that starts Blood Browser or its Chromium keeps to [pw] phi_sites (real Chromium)", () => {
	let rig: ReturnType<typeof startBloodRig>;
	let bin: string;
	const at = (name: string): string => path.join(bin, name);
	const pw = (...args: string[]) => rig.pwEnv({ DG_BLOOD_BROWSER: at("blood-browser"), PATH: `${bin}:${process.env["PATH"]}` }, ...args);
	const setConfig = (text: string): void => {
		mkdirSync(path.dirname(rig.configFile), { recursive: true });
		writeFileSync(rig.configFile, text);
	};
	const lines = (name: string): number => (existsSync(at(name)) ? readFileSync(at(name), "utf8").trim().split("\n").length : 0);
	const bloodStarts = (): number => lines("starts");
	const bloodRuns = (): number => lines("runs");
	const running = (): string[] =>
		readdirSync("/proc")
			.filter((name) => /^\d+$/.test(name))
			.flatMap((name) => {
				try {
					const line = readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ");
					return line.includes(`--user-data-dir=${rig.temp}`) && !line.includes("--type=") && !line.includes("blood-browser") ? [line] : [];
				} catch {
					return [];
				}
			});

	beforeAll(() => {
		rig = startBloodRig();
		bin = path.join(rig.root, "bin");
		mkdirSync(bin);
		symlinkSync(chromium as string, at("chromium"));
		writeFileSync(
			at("blood-browser"),
			`#!/bin/sh
echo run >> "${at("runs")}"
if [ "$1" = --version ]; then echo "blood-browser 0.1.1"; exit 0; fi
echo start >> "${at("starts")}"
[ -f "${at("on-start")}" ] && cp "${at("on-start")}" "${rig.configFile}"
[ -f "${at("fail")}" ] && exit 1
"${chromium}" --user-agent="Mozilla/5.0 blood-browser/0.1.1" "$@"
[ -f "${at("on-end")}" ] && cp "${at("on-end")}" "${rig.configFile}"
exit 0
`,
			{ mode: 0o755 },
		);
	});
	beforeEach(() => setConfig(""));
	afterEach(async () => {
		await pw("close");
		for (const name of ["runs", "starts", "on-start", "on-end", "fail"]) rmSync(at(name), { force: true });
		rig.clear();
	});
	afterAll(async () => {
		await pw("close-all");
		rig.stop();
	});

	const pagesAsked = (): string[] => rig.requests.filter(({ path: asked }) => asked !== "/favicon.ico").map((request) => `${request.path} ${request.userAgent.includes("blood-browser") ? "blood" : "chromium"}`);

	const expectBlocked = async (): Promise<void> => {
		const browsers = running();
		expect(browsers).toHaveLength(1);
		expect(browsers[0]).toContain("--host-resolver-rules=");
		expect(browsers[0]).toContain("MAP ehr.localhost ~NOTFOUND");
		rig.clear();
		const listed = await pw("goto", rig.url.replace("127.0.0.1", "ehr.localhost"));
		expect(listed.code).toBe(1);
		expect(rig.requests).toEqual([]);
	};

	const expectNothing = (): void => {
		expect(running()).toEqual([]);
		expect(rig.requests).toEqual([]);
	};

	test("an open that picks its browser", async () => {
		expect((await pw(...SCRATCH, rig.url)).out).toContain("- Browser: blood");
		expect(bloodStarts()).toBe(1);
		await pw("close");

		const runs = bloodRuns();
		expect(runs).toBeGreaterThan(1);
		setConfig(LISTED);
		const listed = await pw(...SCRATCH, rig.url);
		expect([listed.code, listed.out.includes("- Browser: blood"), bloodStarts()]).toEqual([0, false, 1]);
		await expectBlocked();
		await pw("close");

		rig.clear();
		setConfig(UNREADABLE);
		expect((await pw(...SCRATCH, rig.url)).code).not.toBe(0);
		expect([bloodStarts(), bloodRuns()]).toEqual([1, runs]);
		expectNothing();
	}, TIMEOUT_MS);

	test("an open with --browser=blood", async () => {
		const explicit = [...SCRATCH, "--browser=blood", rig.url];
		expect((await pw(...explicit)).out).toContain("- Browser: blood");
		await pw("close");
		rig.clear();
		const runs = bloodRuns();
		for (const config of [LISTED, UNREADABLE]) {
			setConfig(config);
			const refused = await pw(...explicit);
			expect(refused.code).not.toBe(0);
			if (config === LISTED) expect(refused.err).toContain(BLOOD_START_ERROR);
			expect([bloodStarts(), bloodRuns()]).toEqual([1, runs]);
			expectNothing();
		}
	}, TIMEOUT_MS);

	test("an open with --browser=blood and no program exits 1 with a listed site and 3 with an empty list", async () => {
		const missing = () => rig.pwEnv({ DG_BLOOD_BROWSER: at("gone") }, "open", "--browser=blood", rig.url);
		expect((await missing()).code).toBe(3);
		setConfig(LISTED);
		const refused = await missing();
		expect([refused.code, refused.err.includes(BLOOD_START_ERROR)]).toEqual([1, true]);
		expectNothing();
	}, TIMEOUT_MS);

	test("the Chromium after a Blood Browser that does not start", async () => {
		writeFileSync(at("fail"), "");
		const empty = await pw(...SCRATCH, rig.url);
		expect([empty.code, empty.err.includes("Blood Browser did not start"), running().length]).toEqual([0, true, 1]);
		expect(running()[0]).not.toContain("NOTFOUND");
		await pw("close");

		writeFileSync(at("on-start"), LISTED);
		expect((await pw(...SCRATCH, rig.url)).err).toContain("Blood Browser did not start");
		await expectBlocked();
		await pw("close");

		rig.clear();
		setConfig("");
		writeFileSync(at("on-start"), UNREADABLE);
		expect((await pw(...SCRATCH, rig.url)).code).toBe(1);
		expect(bloodStarts()).toBe(3);
		expectNothing();
	}, TIMEOUT_MS);

	test.each([["a listed site", LISTED], ["a list that cannot be read", UNREADABLE]])("no Chromium starts when the list becomes %s before the switch", async (_name, config) => {
		const opening = pw(...SCRATCH, `${rig.url}refused`);
		while (rig.requests.length === 0) await Bun.sleep(1);
		setConfig(config);
		expect((await opening).code).toBe(1);
		expect(pagesAsked()).toEqual(["/refused blood"]);
		expect(running()).toEqual([]);
	}, TIMEOUT_MS);

	test("the Chromium of a switch, also when the list changes while Blood Browser closes", async () => {
		const moved = await pw(...SCRATCH, `${rig.url}refused`);
		expect([moved.code, moved.err.includes("the site answered 403"), running().length]).toEqual([0, true, 1]);
		setConfig(LISTED);
		rig.clear();
		const stale = await pw("goto", rig.url);
		expect([stale.code, rig.requests]).toEqual([1, []]);
		await pw("close");

		for (const config of [LISTED, UNREADABLE]) {
			setConfig("");
			rig.clear();
			writeFileSync(at("on-end"), config);
			const ended = await pw(...SCRATCH, `${rig.url}refused`);
			expect([ended.code, ended.err.includes(LIST_CHANGED_LINE)]).toEqual([1, true]);
			expect(pagesAsked()).toEqual(["/refused blood"]);
			expect(`${ended.out}${ended.err}`).not.toContain("Page URL");
			expect(running()).toEqual([]);
			rmSync(at("on-end"));
		}
	}, TIMEOUT_MS);

	test("a Blood Browser session that runs when the list changes", async () => {
		for (const config of [LISTED, UNREADABLE]) {
			setConfig("");
			expect((await pw(...SCRATCH, rig.url)).out).toContain("- Browser: blood");
			setConfig(config);
			rig.clear();
			for (const verb of [["goto", rig.url], ["snapshot"], ["eval", "1"]]) expect((await pw(...verb)).code).toBe(1);
			expect(rig.requests).toEqual([]);
			expect((await pw("close")).code).toBe(0);
		}
	}, TIMEOUT_MS);

	test.each(["DG_BROWSER", "DG_VERIFY_BROWSER"])("%s that points at Blood Browser starts nothing, whatever the list holds", async (name) => {
		for (const config of ["", LISTED, UNREADABLE]) {
			setConfig(config);
			const refused = await rig.pwEnv({ [name]: at("blood-browser"), PATH: `${bin}:${process.env["PATH"]}` }, ...SCRATCH, rig.url);
			expect(refused.code).not.toBe(0);
			expect(bloodStarts()).toBe(0);
			expectNothing();
		}
	}, TIMEOUT_MS);
});
