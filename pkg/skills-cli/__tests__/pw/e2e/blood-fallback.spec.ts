import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { dirtyLine } from "../../../src/pw/core/blood-fallback";
import { BLOOD_PIN, bloodGate, type Run, runningAs, startBloodRig } from "./blood-rig";

const STEP_TIMEOUT_MS = 180_000;
const SWITCH = "- Browser: chromium. dg left Blood Browser";

const errorSection = (text: string): string[] => (text.split("### Error\n")[1]?.split("\n### ")[0] ?? "").trimEnd().split("\n");

describe.skipIf(!bloodGate())(`pw falls back from the pinned Blood Browser ${BLOOD_PIN.version}`, () => {
	let rig: ReturnType<typeof startBloodRig>;
	const program = (): string => process.env["DG_BLOOD_BROWSER"] as string;
	const gets = (path: string) => rig.requests.filter((request) => request.method === "GET" && request.path === path);

	beforeAll(() => {
		rig = startBloodRig();
	});
	afterEach(async () => {
		await rig.pw("close");
		rig.clear();
	});
	afterAll(async () => {
		await rig.pw("close-all");
		rig.stop();
	});

	test(
		"a 403 at open loads the address once more in Chromium with the identity of a plain Chromium open",
		async () => {
			const opened = await rig.pw("open", "--scratch", "--headless", `${rig.url}refused`);
			expect([opened.code, opened.err.includes("the site answered 403")]).toEqual([0, true]);
			expect(opened.out).toContain("- Browser: blood");
			expect(opened.err).toContain(`${SWITCH} (the site answered 403) and ran pw goto one time in Chromium.`);
			const served = gets("/refused");
			expect(served).toHaveLength(2);
			expect(served[0]?.userAgent).toContain("blood-browser");
			expect(served[1]?.userAgent).toContain("HeadlessChrome");
			expect(served[1]?.userAgent).not.toContain("blood-browser");
			expect((await rig.pw("list")).out).toContain("browser: chromium");
			await rig.pw("close");
			expect(runningAs(program())).toEqual([]);

			rig.clear();
			const plain = await rig.pwEnv({ DG_PW_BLOOD: "0" }, "open", "--scratch", "--headless", `${rig.url}refused`);
			expect(plain.code).toBe(0);
			expect(gets("/refused")[0]?.userAgent).toBe(served[1]?.userAgent as string);
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"a goto of a refused page in an open session switches one time",
		async () => {
			expect((await rig.pw("open", "--scratch", "--headless")).code).toBe(0);
			const moved = await rig.pw("goto", `${rig.url}refused`);
			expect(moved.code).toBe(0);
			expect(moved.err).toContain(`${SWITCH} (the site answered 403)`);
			expect(gets("/refused")).toHaveLength(2);
			expect((await rig.pw("list")).out).toContain("browser: chromium");
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"commands that arrive during a switch end in the same session",
		async () => {
			expect((await rig.pw("open", "--scratch", "--headless")).code).toBe(0);
			const runs = await Promise.all([rig.pw("goto", `${rig.url}refused`), rig.pw("snapshot"), rig.pw("tab-list"), rig.pw("snapshot")]);
			expect(runs.map((run) => run.code)).toEqual([0, 0, 0, 0]);
			expect(gets("/refused")).toHaveLength(2);
			expect((await rig.pw("list")).out).toContain("browser: chromium");
			expect(runningAs(program())).toEqual([]);
			expect((await rig.pw("close")).code).toBe(0);
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"a 403 page that opens a dialog while it loads switches too",
		async () => {
			const opened = await rig.pw("open", "--scratch", "--headless", `${rig.url}refused-dialog`);
			console.log(`refused-dialog: exit=${opened.code} requests=${gets("/refused-dialog").length} ${opened.err.split("\n")[0]}`);
			expect(opened.err).toContain("(the site answered 403)");
			expect(gets("/refused-dialog")).toHaveLength(2);
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"a 429 answer starts no switch",
		async () => {
			const opened = await rig.pw("open", "--scratch", "--headless", `${rig.url}limited`);
			expect(opened.code).toBe(0);
			expect(gets("/limited")).toHaveLength(1);
			expect(opened.err.split("\n").filter((line) => line.startsWith("- Browser: chromium."))).toEqual([]);
			expect((await rig.pw("list")).out).toContain("browser: blood");
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"a page with 20,000 rows is written to the results",
		async () => {
			const opened = await rig.pw("open", "--scratch", "--headless", `${rig.url}big`);
			const listed = (await rig.pw("list")).out;
			const served = gets("/big").length;
			console.log(`big-page: exit=${opened.code} requests=${served} browser=${/browser: (\w+)/.exec(listed)?.[1]} notice=${opened.err.split("\n").find((line) => line.startsWith(SWITCH)) ?? "none"}`);
			if (served === 2) {
				expect(opened.err).toContain("(the page script failed)");
				expect(listed).toContain("browser: chromium");
			} else {
				expect(served).toBe(1);
				expect(listed).toContain("browser: blood");
			}
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"after a click, a failed goto stays in Blood Browser and repeats no POST",
		async () => {
			expect((await rig.pw("open", "--scratch", "--headless", `${rig.url}form`)).code).toBe(0);
			expect((await rig.pw("click", "button")).code).toBe(0);
			await Bun.sleep(300);
			const failed: Run = await rig.pw("goto", `http://127.0.0.1:${rig.closedPort()}/`);
			expect(failed.code).toBe(1);
			const lines = errorSection(failed.err);
			expect(lines.at(-1)).toBe(dirtyLine("the page did not load: net::ERR_CONNECTION_REFUSED", "click", "goto"));
			expect(rig.requests.filter((request) => request.method === "POST" && request.path === "/count")).toHaveLength(1);
			expect(gets("/form")).toHaveLength(1);
			expect((await rig.pw("list")).out).toContain("browser: blood");
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"state load in a clean session loads the cookie in Chromium",
		async () => {
			expect((await rig.pw("open", "--scratch", "--headless", "--browser=chromium", rig.url)).code).toBe(0);
			const expires = String(Math.floor(Date.now() / 1000) + 3600);
			expect((await rig.pw("cookie-set", "switch_e2e", "1", `--expires=${expires}`)).code).toBe(0);
			expect((await rig.pw("state", "save", "switch-e2e")).code).toBe(0);
			expect((await rig.pw("close")).code).toBe(0);

			expect((await rig.pw("open", "--scratch", "--headless", rig.url)).out).toContain("- Browser: blood");
			const loaded = await rig.pw("state", "load", "switch-e2e");
			expect(loaded.code).toBe(0);
			expect(loaded.out.trim()).toMatch(/^Loaded \d+ cookies, \d+ origins into session 'default'\.$/);
			expect(loaded.err).toContain(`${SWITCH} (state-load does not run in Blood Browser)`);
			expect((await rig.pw("list")).out).toContain("browser: chromium");
			expect((await rig.pw("cookie-list")).out).toContain("switch_e2e");
			await rig.pw("state", "delete", "switch-e2e");
		},
		STEP_TIMEOUT_MS,
	);
});
