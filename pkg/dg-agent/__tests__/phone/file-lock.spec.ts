import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { processStartTime, tryFileLock, windowsStartCommand, windowsStartTicks, withFileLock } from "../../src/phone/file-lock";

const NAME = "test.lock";
const OLD = (Date.now() - 60_000) / 1000;

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "file-lock-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function plantLock(content: string, ageSeconds = 60): string {
	const path = join(root, NAME);
	writeFileSync(path, content);
	const when = Date.now() / 1000 - ageSeconds;
	utimesSync(path, when, when);
	return path;
}

function deadPid(): number {
	const child = Bun.spawnSync(["true"]);
	return child.pid;
}

const START = "start-a";
const startedAt = (start: string | undefined) => () => start;

function holder(extra: Record<string, unknown> = {}): string {
	return JSON.stringify({ pid: process.pid, host: hostname(), start: START, id: "x", ...extra });
}

describe("file lock takeover", () => {
	it("keeps a lock whose holder is alive even when it is past the stale window", () => {
		const path = plantLock(holder());
		expect(tryFileLock(root, NAME, startedAt(START))).toBeUndefined();
		expect(tryFileLock(root, NAME, startedAt(START))).toBeUndefined();
		expect(existsSync(path)).toBe(true);
	});

	it("keeps a live sync holder that has held the lock for more than 10 minutes", () => {
		const path = plantLock(holder(), 11 * 60);
		expect(tryFileLock(root, NAME, startedAt(START))).toBeUndefined();
		expect(tryFileLock(root, NAME, startedAt(START))).toBeUndefined();
		expect(readFileSync(path, "utf8")).toBe(holder());
	});

	it("takes over a lock whose pid was reused by a process with a different start time", () => {
		plantLock(holder(), 0);
		tryFileLock(root, NAME, startedAt("start-b"));
		const release = tryFileLock(root, NAME, startedAt("start-b"));
		expect(release).toBeFunction();
		release?.();
	});

	it("keeps a live-pid lock older than 10 minutes when the start time cannot be read", () => {
		const path = plantLock(holder(), 11 * 60);
		expect(tryFileLock(root, NAME, startedAt(undefined))).toBeUndefined();
		expect(tryFileLock(root, NAME, startedAt(undefined))).toBeUndefined();
		expect(existsSync(path)).toBe(true);
	});

	it("reads a stable start time for this process", () => {
		const first = processStartTime(process.pid);
		expect(first).toBeString();
		expect(first?.length).toBeGreaterThan(0);
		expect(processStartTime(process.pid)).toBe(first);
	});

	it("records this process start time with its pid and host", () => {
		const release = tryFileLock(root, NAME);
		expect(JSON.parse(readFileSync(join(root, NAME), "utf8"))).toMatchObject({
			pid: process.pid,
			host: hostname(),
			start: processStartTime(process.pid),
		});
		release?.();
	});

	it("keeps a lock held by this process at its real start time", () => {
		const start = processStartTime(process.pid);
		const body = holder({ start });
		const path = plantLock(body, 11 * 60);
		expect(tryFileLock(root, NAME)).toBeUndefined();
		expect(tryFileLock(root, NAME)).toBeUndefined();
		expect(readFileSync(path, "utf8")).toBe(body);
	});

	it("reads the holder start time once for an unchanged lock, then again after the recheck time", () => {
		const reads: number[] = [];
		const reader = (pid: number) => {
			reads.push(pid);
			return START;
		};
		const now = Date.now();
		const clock = spyOn(Date, "now").mockReturnValue(now);
		try {
			plantLock(holder(), 0);
			tryFileLock(root, NAME, reader);
			const first = reads.length;
			tryFileLock(root, NAME, reader);
			const secondOwnReads = reads.length - first;
			clock.mockReturnValue(now + 5_000);
			tryFileLock(root, NAME, reader);
			expect([first, secondOwnReads, reads.length - first - secondOwnReads]).toEqual([2, 1, 2]);
		} finally {
			clock.mockRestore();
		}
	});

	it("keeps a live lock that replaced the stale one during the start time read", () => {
		const live = holder({ start: "live start", id: "live" });
		const path = plantLock(holder(), 0);
		let reads = 0;
		const reader = () => {
			reads += 1;
			if (reads === 2) writeFileSync(path, live);
			return "live start";
		};
		expect(tryFileLock(root, NAME, reader)).toBeUndefined();
		expect(readFileSync(path, "utf8")).toBe(live);
		expect(reads).toBe(2);
	});

	it("keeps a lock whose heartbeat came back during the stale check", () => {
		const path = plantLock(holder({ host: "another-host" }), 60);
		const now = Date.now();
		const clock = spyOn(Date, "now").mockImplementation(() => {
			utimesSync(path, new Date(now), new Date(now));
			return now;
		});
		try {
			expect(tryFileLock(root, NAME, startedAt(START))).toBeUndefined();
		} finally {
			clock.mockRestore();
		}
		expect(existsSync(path)).toBe(true);
	});

	it("does not trust an earlier check for a lock with new content", () => {
		let start = START;
		const reader = () => start;
		plantLock(holder(), 0);
		tryFileLock(root, NAME, reader);
		start = "another start";
		plantLock(holder({ id: "y" }), 0);
		tryFileLock(root, NAME, reader);
		const release = tryFileLock(root, NAME, reader);
		expect(release).toBeFunction();
		release?.();
	});

	it("takes over a lock whose pid is this process but whose start time is not", () => {
		plantLock(holder(), 0);
		tryFileLock(root, NAME);
		const release = tryFileLock(root, NAME);
		expect(release).toBeFunction();
		release?.();
	});

	it("records the holder start time with its pid and host", () => {
		const release = tryFileLock(root, NAME, startedAt(START));
		expect(JSON.parse(readFileSync(join(root, NAME), "utf8"))).toMatchObject({ pid: process.pid, host: hostname(), start: START });
		release?.();
	});

	it("takes over a lock whose holder pid is dead", () => {
		plantLock(holder({ pid: deadPid() }), 0);
		tryFileLock(root, NAME, startedAt(START));
		const release = tryFileLock(root, NAME, startedAt(START));
		expect(release).toBeFunction();
		release?.();
	});

	it("takes over an unreadable lock older than the stale window", () => {
		plantLock("not json");
		tryFileLock(root, NAME);
		const release = tryFileLock(root, NAME);
		expect(release).toBeFunction();
		release?.();
	});

	it("keeps a fresh unreadable lock", () => {
		plantLock("not json", 0);
		expect(tryFileLock(root, NAME)).toBeUndefined();
		expect(tryFileLock(root, NAME)).toBeUndefined();
	});

	it("keeps an old lock held from another host until the stale window passes", () => {
		plantLock(JSON.stringify({ pid: deadPid(), host: `${hostname()}-other`, id: "x" }), 0);
		expect(tryFileLock(root, NAME)).toBeUndefined();
		expect(tryFileLock(root, NAME)).toBeUndefined();
	});
});

describe("windows start time", () => {
	it("asks powershell for the invariant utc ticks of Process.StartTime", () => {
		expect(windowsStartCommand(4242)).toBe(
			"[Diagnostics.Process]::GetProcessById(4242).StartTime.ToUniversalTime().Ticks.ToString([System.Globalization.CultureInfo]::InvariantCulture)",
		);
		expect(windowsStartCommand(0)).toBeUndefined();
		expect(windowsStartCommand(-5)).toBeUndefined();
		expect(windowsStartCommand(1.5)).toBeUndefined();
	});

	it("accepts only an invariant tick string", () => {
		expect(windowsStartTicks(0, "621355968000000000\r\n")).toBe("621355968000000000");
		expect(windowsStartTicks(0, "\uFEFF621355968000000000")).toBe("621355968000000000");
		expect(windowsStartTicks(1, "621355968000000000")).toBeUndefined();
		expect(windowsStartTicks(0, "Mon Nov 5")).toBeUndefined();
		expect(windowsStartTicks(0, "")).toBeUndefined();
		expect(windowsStartTicks(null, "1")).toBeUndefined();
	});
});

describe("withFileLock heartbeat", () => {
	it("refreshes the lock mtime while work runs and clears the timer afterward", async () => {
		let beat: (() => void) | undefined;
		const timers = spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void) => {
			beat = fn;
			return { unref() {} } as unknown as ReturnType<typeof setInterval>;
		}) as unknown as typeof setInterval);
		const cleared = spyOn(globalThis, "clearInterval");
		try {
			await withFileLock(root, NAME, "busy", async () => {
				const path = join(root, NAME);
				utimesSync(path, OLD, OLD);
				beat?.();
				expect(statSync(path).mtimeMs).toBeGreaterThan(Date.now() - 5_000);
				expect(readFileSync(path, "utf8")).toContain(String(process.pid));
			});
			expect(cleared).toHaveBeenCalledTimes(1);
			expect(existsSync(join(root, NAME))).toBe(false);
		} finally {
			timers.mockRestore();
			cleared.mockRestore();
		}
	});
});
