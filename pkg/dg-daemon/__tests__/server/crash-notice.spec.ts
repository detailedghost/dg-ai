import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DesktopNotice, type DgPaths, resolveDgPaths, withFileLock } from "@dg/common/node";
import {
	CRASH_MARK_FILE,
	CRASH_NOTICE_FILE,
	type CrashNoticeSeams,
	markRunning,
	markStopping,
	RUN_MARK_FILE,
	showCrashNotice,
	showGaveUpNotice,
} from "../../src/server/crash-notice";

const HOUR_MS = 3_600_000;
const NOW = 1_800_000_000_000;
const DEAD_PID = 4242;

let home: string;
let paths: DgPaths;
let sent: DesktopNotice[];

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dg-crash-notice-"));
	paths = resolveDgPaths({ env: { DG_HOME: home } });
	sent = [];
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const seams = (extra: CrashNoticeSeams = {}): CrashNoticeSeams => ({
	env: { DG_HOME: home },
	now: NOW,
	isAlive: () => false,
	send: async (notice) => {
		sent.push(notice);
		return "sent";
	},
	...extra,
});

function crash(): void {
	markRunning(paths, DEAD_PID);
	markRunning(paths, process.pid);
}

function writeCrashMark(mark: Record<string, unknown>): string {
	const path = join(paths.daemonDir, CRASH_MARK_FILE);
	mkdirSync(paths.daemonDir, { recursive: true });
	writeFileSync(path, JSON.stringify(mark));
	return path;
}

describe("the run mark of the daemon", () => {
	test("the first start finds no crash", () => {
		expect(markRunning(paths, DEAD_PID)).toBe(false);
		expect(existsSync(join(paths.daemonDir, RUN_MARK_FILE))).toBe(true);
	});

	test("a start after a requested stop finds no crash", () => {
		markRunning(paths, DEAD_PID);
		markStopping(paths, DEAD_PID);

		expect(markRunning(paths, process.pid)).toBe(false);
	});

	test("a start finds the mark that a killed daemon left", () => {
		markRunning(paths, DEAD_PID);

		expect(markRunning(paths, process.pid)).toBe(true);
	});

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a mark that cannot be removed does not stop the shutdown", () => {
		markRunning(paths, DEAD_PID);
		chmodSync(paths.daemonDir, 0o500);

		expect(() => markStopping(paths, DEAD_PID)).not.toThrow();
		chmodSync(paths.daemonDir, 0o700);
	});

	test("the stop of an old daemon keeps the mark of the new one", () => {
		markRunning(paths, process.pid);
		markStopping(paths, DEAD_PID);

		expect(existsSync(join(paths.daemonDir, RUN_MARK_FILE))).toBe(true);
	});
});

describe("showCrashNotice", () => {
	test("shows one fixed notice for one crash", async () => {
		crash();

		expect(await showCrashNotice(paths, seams())).toBe("sent");
		expect(await showCrashNotice(paths, seams({ now: NOW + 2 * HOUR_MS }))).toBe("off");
		expect(sent).toEqual([
			{ title: "dg daemon", body: "The dg daemon stopped unexpectedly and started again. To check it, run dg doctor." },
		]);
	});

	test("shows nothing without a crash", async () => {
		markRunning(paths, process.pid);

		expect(await showCrashNotice(paths, seams())).toBe("off");
		expect(sent).toEqual([]);
	});

	test.each([
		["a second crash 59 minutes later", HOUR_MS - 60_000, 1],
		["a second crash one hour later", HOUR_MS, 2],
		["a clock that went back", -HOUR_MS, 2],
	])("for %s it shows %p -> %p notices", async (_name, later, count) => {
		crash();
		await showCrashNotice(paths, seams());
		crash();
		await showCrashNotice(paths, seams({ now: NOW + later }));

		expect(sent).toHaveLength(count);
	});

	test("a notice that did not show does not use up the hour", async () => {
		crash();
		await showCrashNotice(paths, seams({ send: async () => "failed" }));
		crash();

		expect(await showCrashNotice(paths, seams())).toBe("sent");
	});

	test("the off switch shows nothing", async () => {
		mkdirSync(join(paths.configTomlPath, ".."), { recursive: true });
		writeFileSync(paths.configTomlPath, "[plugins.notify.settings]\nenabled = false\n");
		crash();

		expect(await showCrashNotice(paths, seams())).toBe("off");
		expect(sent).toEqual([]);
	});

	test("a daemon that still runs did not crash", async () => {
		crash();

		expect(await showCrashNotice(paths, seams({ isAlive: () => true }))).toBe("off");
	});

	test("a restart of the computer is not a crash", async () => {
		writeCrashMark({ pid: DEAD_PID, bootId: "boot-1" });

		expect(await showCrashNotice(paths, seams({ bootId: "boot-2" }))).toBe("off");
	});

	test.each([
		["before the last boot", -1_000, "off"],
		["after the last boot", 1_000, "sent"],
	] as const)("without a boot id, a daemon that started %s gives %p -> %s", async (_name, offset, result) => {
		const path = writeCrashMark({ pid: DEAD_PID, bootId: "" });
		const startedAt = new Date(NOW + offset);
		utimesSync(path, startedAt, startedAt);

		expect(await showCrashNotice(paths, seams({ bootId: "", bootedAt: NOW }))).toBe(result);
	});

	test.each([["{"], ['{"pid":"x"}'], ["[]"]])("a broken mark %p shows nothing", async (text) => {
		mkdirSync(paths.daemonDir, { recursive: true });
		writeFileSync(join(paths.daemonDir, CRASH_MARK_FILE), text);

		expect(await showCrashNotice(paths, seams())).toBe("off");
	});
});

describe("showGaveUpNotice", () => {
	test("two calls at the same time show one notice", async () => {
		const results = await Promise.all([showGaveUpNotice(paths, seams()), showGaveUpNotice(paths, seams())]);

		expect(results.sort()).toEqual(["off", "sent"]);
		expect(sent).toHaveLength(1);
	});

	test("waits for a helper that reserves the hour at the same time", async () => {
		const path = join(paths.daemonDir, CRASH_NOTICE_FILE);
		mkdirSync(paths.daemonDir, { recursive: true });
		let second: Promise<unknown> | undefined;
		await withFileLock(path, async () => {
			second = showGaveUpNotice(paths, seams({ now: undefined }));
			await Bun.sleep(50);
			writeFileSync(path, String(Date.now()));
		});

		expect(await second).toBe("off");
		expect(sent).toEqual([]);
	});

	test("a failed notice removes only its own reservation", async () => {
		const path = join(paths.daemonDir, CRASH_NOTICE_FILE);
		const newer = String(NOW + HOUR_MS);
		const send = async () => {
			writeFileSync(path, newer);
			return "failed" as const;
		};

		expect(await showGaveUpNotice(paths, seams({ send }))).toBe("failed");
		expect(readFileSync(path, "utf8")).toBe(newer);
	});

	test("says that the daemon does not run, and shares the hour with the crash notice", async () => {
		expect(await showGaveUpNotice(paths, seams())).toBe("sent");
		crash();
		expect(await showCrashNotice(paths, seams({ now: NOW + 1_000 }))).toBe("off");

		expect(sent).toEqual([
			{ title: "dg daemon", body: "The dg daemon could not start and does not run now. To check it, run dg doctor." },
		]);
	});
});
