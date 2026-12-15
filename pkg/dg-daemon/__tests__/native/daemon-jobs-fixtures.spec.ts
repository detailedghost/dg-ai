import { describe, expect, it, setSystemTime } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEvery } from "@dg/common";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { cronFiles, jobsArea } from "../../../../scripts/daemon-jobs-fixtures";
import {
	countEnabledScheduled,
	envNameProblem,
	parseContinuousJobs,
	parseJobEntry,
	parseJobs,
	parseScheduledJobs,
} from "../../src/jobs/config";
import { nextCronRun } from "../../src/jobs/cron";
import { declarationHash } from "../../src/jobs/declaration";
import { isDaemonIdle } from "../../src/jobs/idle";
import { parseFeedLines } from "../../src/jobs/parse";
import { REFRESH_WINDOW_MS, createRefreshLimiter } from "../../src/jobs/credential-refresh";
import { sanitize } from "../../src/jobs/sanitize";
import { parseSetupAnswers } from "../../src/jobs/setup-answers";
import { duration } from "../../src/commands/job-entry";
import { parseEnvFile } from "../../src/services/env-file";
import { exponentialBackoffMs } from "../../src/services/supervisor";

type Row = { name: string; op: string } & Record<string, unknown>;
type CronRow = { name: string; expr: string; from: string; tz: string; tags: string[]; expect: { ok: boolean; next?: string; error?: string } };

const FOLDERS = ["config", "declaration", "manifest", "sources", "setup-answers", "sanitize", "parse", "duration", "idle", "backoff", "env-file", "launcher-env", "feed", "refresh"];
const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "daemon-fixtures.ts");
const CRON_REASONS = [
	"CronPattern: Invalid value for minute: 61",
	"CronPattern: Invalid value for dayOfWeek: 8",
	"CronPattern: Invalid value for month: 12",
	"CronPattern: From value is larger than to value: '5-1'",
	"CronPattern: Syntax error, illegal stepping: 0",
	"CronPattern: nth weekday out of range, should be 1-5 or L. Value: 6, Type: string",
	"CronPattern: Syntax error, L has to be a value of its own in day-of-month ('L2').",
	"CronPattern: @reboot is not supported in this environment. This is an event-based trigger that requires system startup detection.",
];

const rowsOf = (folder: string): Row[] =>
	(JSON.parse(readFileSync(join(DAEMON_FIXTURE_DIR, "jobs", folder, "rows.json"), "utf8")) as { rows: Row[] }).rows;
const cronRows = (): CronRow[] =>
	(JSON.parse(readFileSync(join(DAEMON_FIXTURE_DIR, "cron", "next-run.json"), "utf8")) as { rows: CronRow[] }).rows;
const ofOp = (folder: string, op: string): Row[] => rowsOf(folder).filter((row) => row.op === op);
const thrown = (run: () => unknown): string => {
	try {
		run();
		return "no error";
	} catch (error) {
		return (error as Error).message;
	}
};
const withZone = <T>(tz: string, now: string, run: () => T): T => {
	const before = process.env.TZ;
	process.env.TZ = tz;
	setSystemTime(new Date(now));
	try {
		return run();
	} finally {
		setSystemTime();
		if (before === undefined) delete process.env.TZ;
		else process.env.TZ = before;
	}
};
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("the jobs fixture area", () => {
	it("owns one folder for each module and the cron folder", () => {
		expect(jobsArea.name).toBe("jobs");
		expect([...jobsArea.dirs].sort()).toEqual([...FOLDERS.map((folder) => `jobs/${folder}`), "cron"].sort());
	});

	it("writes rows.json in each module folder and next-run.json for cron", async () => {
		const files = await jobsArea.files();

		for (const folder of FOLDERS) expect(Object.keys(files)).toContain(`jobs/${folder}/rows.json`);
		expect(Object.keys(files)).toContain("cron/next-run.json");
	});

	it("matches a fresh recording", async () => {
		const child = Bun.spawn([process.execPath, SCRIPT, "--check"], { stdout: "pipe", stderr: "pipe" });
		const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);

		expect({ code, stderr: stderr.slice(0, 400) }).toEqual({ code: 0, stderr: expect.any(String) });
	}, 900_000);

	it("writes the same cron bytes on two different days", () => {
		const record = (day: string, expectedYear: number): string => {
			setSystemTime(new Date(day));
			try {
				expect(new Date().getUTCFullYear()).toBe(expectedYear);
				return cronFiles()["cron/next-run.json"] as string;
			} finally {
				setSystemTime();
			}
		};
		const first = record("2031-03-04T05:06:07Z", 2031);
		const second = record("2044-11-30T23:59:59Z", 2044);

		expect(first.length).toBeGreaterThan(0);
		expect(second).toBe(first);
	});
});

describe("the config rows", () => {
	it("gives the Bun result for each parseJobEntry row", () => {
		const rows = ofOp("config", "entry");
		expect(rows.length).toBeGreaterThan(20);
		for (const row of rows) {
			const got = withZone(row.tz as string, row.now as string, () => parseJobEntry(row.jobName as string, JSON.parse(row.rawJson as string)));
			expect({ row: row.name, got: asJson(got) }).toEqual({ row: row.name, got: row.expect });
		}
	});

	it("gives the Bun result for each table row in every view", () => {
		const rows = ofOp("config", "table");
		expect(rows.length).toBeGreaterThan(2);
		for (const row of rows) {
			const config = JSON.parse(row.configJson as string);
			const got = withZone(row.tz as string, row.now as string, () => ({
				all: parseJobs(config),
				continuous: parseContinuousJobs(config),
				scheduled: parseScheduledJobs(config),
				enabledScheduled: countEnabledScheduled(config),
			}));
			expect({ row: row.name, got: asJson(got) }).toEqual({
				row: row.name,
				got: { all: row.all, continuous: row.continuous, scheduled: row.scheduled, enabledScheduled: row.enabledScheduled },
			});
		}
	});

	it("gives the Bun text for each environment name row", () => {
		for (const row of ofOp("config", "envName")) expect(envNameProblem(row.value as string) ?? null).toBe(row.expect as string | null);
	});

	it("holds the JS rule rows", () => {
		const blob = JSON.stringify(rowsOf("config"));

		for (const text of ["5.0", "5e3", "9007199254740993", "-0", "__proto__"]) expect(blob).toContain(text);
		expect(rowsOf("config").some((row) => row.name.includes("duplicate-key"))).toBe(true);
		expect(rowsOf("config").some((row) => (row.rawJson as string | undefined) === "[]")).toBe(true);
		expect(rowsOf("config").some((row) => (row.rawJson as string | undefined) === "null")).toBe(true);
	});

	it("holds a platform flag on the path rows", () => {
		const paths = ofOp("config", "insideRoot");

		expect(new Set(paths.map((row) => row.platform))).toEqual(new Set(["posix", "win32"]));
	});
});

describe("the duration rows", () => {
	it("gives the Bun value or text for parseEvery and duration", () => {
		for (const row of ofOp("duration", "parseEvery")) {
			const got = (row.expect as { value?: number; error?: string }).error === undefined
				? { value: parseEvery(row.input as string, row.flag as string) }
				: { error: thrown(() => parseEvery(row.input as string, row.flag as string)) };
			expect<unknown>({ row: row.name, got }).toEqual({ row: row.name, got: row.expect });
		}
		for (const row of ofOp("duration", "duration")) {
			const got = (row.expect as { value?: number; error?: string }).error === undefined
				? { value: duration(row.input as string, row.flag as string, row.prefix as string) }
				: { error: thrown(() => duration(row.input as string, row.flag as string, row.prefix as string)) };
			expect<unknown>({ row: row.name, got }).toEqual({ row: row.name, got: row.expect });
		}
	});

	it("holds the zero, trimmed, zero-padded, twenty-digit and fractional rows", () => {
		const inputs = ofOp("duration", "parseEvery").map((row) => row.input);

		for (const input of ["0s", " 5m ", "05m", "12345678901234567890s", "1.5h"]) expect(inputs).toContain(input);
	});
});

describe("the declaration rows", () => {
	it("gives the Bun hash for each hash row", () => {
		const rows = ofOp("declaration", "hash");
		for (const row of rows) expect<unknown>({ row: row.name, got: declarationHash(JSON.parse(row.dgJson as string)) }).toEqual({ row: row.name, got: row.expect });
		for (const edge of ["non-bmp", "lone-surrogate", "u-2028", "number-1e21", "negative-zero"]) {
			expect(rows.map((row) => row.name)).toContain(edge);
		}
	});
});

describe("the sanitize, setup answer, feed and idle rows", () => {
	it("gives the Bun text for each sanitize row", () => {
		const rows = ofOp("sanitize", "text");
		expect(rows.length).toBeGreaterThan(5);
		for (const row of rows) expect<unknown>({ row: row.name, got: sanitize(row.input as string) }).toEqual({ row: row.name, got: row.expect });
	});

	it("gives the Bun result for each setup answer row", () => {
		for (const row of ofOp("setup-answers", "parse")) {
			const got = parseSetupAnswers(row.text as string, { job: row.job as string, credentials: row.credentials as string[] });
			expect({ row: row.name, got: asJson(got) }).toEqual({ row: row.name, got: row.expect });
		}
	});

	it("gives the Bun result for each feed row", () => {
		const rows = ofOp("parse", "feed");
		expect(rows.length).toBeGreaterThan(5);
		for (const row of rows) {
			const text = Buffer.from(row.stdoutBase64 as string, "base64").toString("utf8");
			expect({ row: row.name, got: asJson(parseFeedLines(text)) }).toEqual({ row: row.name, got: row.expect });
		}
		expect(rows.some((row) => Buffer.from(row.stdoutBase64 as string, "base64").includes(0xff))).toBe(true);
	});

	it("gives the Bun answer for each idle row", () => {
		const rows = ofOp("idle", "idle");
		expect(rows.length).toBeGreaterThanOrEqual(5);
		for (const row of rows) {
			const got = isDaemonIdle(row.activeSessions as number, row.openConnections as number, row.enabledJobs as number, row.runningServices as number);
			expect<unknown>({ row: row.name, got }).toEqual({ row: row.name, got: row.expect });
		}
	});
});

describe("the cron rows", () => {
	it("gives the croner result for each row in its zone", () => {
		const rows = cronRows();
		expect(rows.length).toBeGreaterThan(40);
		for (const row of rows) {
			const got = withZone(row.tz, row.from, () => {
				try {
					return { ok: true, next: nextCronRun(row.expr, new Date(row.from)).toISOString() };
				} catch (error) {
					return { ok: false, error: (error as Error).message };
				}
			});
			expect<unknown>({ row: row.name, got }).toEqual({ row: row.name, got: row.expect });
		}
	});

	it("covers the required shapes, nicknames and every croner reason", () => {
		const rows = cronRows();
		const tags = new Set(rows.flatMap((row) => row.tags));
		const required = [
			"dst-gap", "dst-overlap", "from-on-run", "month-end", "feb-29", "dom-and-dow", "L", "#", "W", "?", "step", "range", "list",
			"six-field", "@yearly", "@annually", "@monthly", "@weekly", "@daily", "@hourly", "@midnight", "rejected", "no-run",
		];

		expect(required.filter((tag) => !tags.has(tag))).toEqual([]);
		const errors = rows.filter((row) => !row.expect.ok).map((row) => row.expect.error as string);
		expect(CRON_REASONS.filter((reason) => !errors.some((error) => error.includes(reason)))).toEqual([]);
		expect(rows.some((row) => row.tz === "America/New_York")).toBe(true);
	});

	it("pins every from instant to a fixed past or future date, never the generation day", () => {
		for (const row of cronRows()) expect(row.from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
	});
});

describe("the sources and manifest rows", () => {
	it("holds check rows with an expected registry or error", () => {
		const rows = ofOp("sources", "check");

		expect(rows.length).toBeGreaterThan(10);
		for (const row of rows) {
			const expect_ = row.expect as { error?: string; registry?: unknown };
			expect(expect_.error !== undefined || expect_.registry !== undefined).toBe(true);
		}
	});

	it("holds manifest rows for kind, built-in entry, credentials, pin commit, pin mismatch and the size cap", () => {
		const names = rowsOf("manifest").map((row) => row.name).join(" ");

		for (const word of ["kind-not-job", "built-in", "credentials", "pin-commit", "pin-mismatch", "size-cap"]) expect(names).toContain(word);
	});

	it("holds feed rows for the line number, an invalid line and a non-UTF-8 byte", () => {
		const names = rowsOf("parse").map((row) => row.name).join(" ");

		for (const word of ["line-number", "invalid-line", "non-utf8"]) expect(names).toContain(word);
	});
});

describe("the launcher, supervisor and refresh rows", () => {
	it("holds the Bun backoff delay for failures 0 to 10", () => {
		const rows = rowsOf("backoff");

		expect(rows.map((row) => row.failures)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		for (const row of rows) expect(row.expect).toBe(exponentialBackoffMs(row.failures as number));
	});

	it("holds env-file parse rows that match the Bun parser and load rows for private and shared modes", () => {
		for (const row of ofOp("env-file", "parse")) {
			let actual: unknown;
			try {
				actual = { ok: true, env: parseEnvFile(row.text as string) };
			} catch (error) {
				actual = { ok: false, error: (error as Error).message };
			}
			expect(actual).toEqual(row.expect);
		}
		const loads = ofOp("env-file", "load");
		expect(loads.some((row) => (row.expect as { ok: boolean }).ok)).toBe(true);
		expect(loads.some((row) => !(row.expect as { ok: boolean }).ok && (row.mode as number) !== 0o600)).toBe(true);
	});

	it("holds launcher rows for the allowlist, passEnv, env file, credentials, collisions, DG_HOME and the failure texts", () => {
		const rows = rowsOf("launcher-env");
		const expects = rows.map((row) => row.expect as { ok: boolean; env?: Record<string, string>; error?: string });

		expect(expects.filter((expect) => !expect.ok).map((expect) => expect.error)).toEqual(
			expect.arrayContaining([
				"credential api-key is missing \u2014 run dg job setup svc",
				"credential api-key cannot be an environment variable",
				"env file entry 2 is not KEY=VALUE",
			]),
		);
		expect(expects.some((expect) => expect.env?.DG_HOME === "/dg-home")).toBe(true);
		expect(expects.every((expect) => !expect.ok || expect.env?.DG_SERVICE_API === "1")).toBe(true);
	});

	it("holds feed rows whose duplicates, unread counts and prune results come from the Bun store", () => {
		const rows = rowsOf("feed");

		expect(rows.length).toBeGreaterThanOrEqual(5);
		const results = rows.flatMap((row) => row.expect as { duplicates?: number; removed?: number }[]);
		expect(results.some((step) => (step.duplicates ?? 0) > 0)).toBe(true);
		expect(results.some((step) => (step.removed ?? 0) > 0)).toBe(true);
	});

	it("holds limiter rows that match the Bun limiter and refresh rows for 409, 429 and 502", () => {
		for (const row of ofOp("refresh", "limiter")) {
			expect(row.windowMs).toBe(REFRESH_WINDOW_MS);
			const limiter = createRefreshLimiter();
			const actual = (row.steps as { op: string; name: string; now: number }[]).map((step) => {
				if (step.op === "release") {
					limiter.release(step.name);
					return { size: limiter.size() };
				}
				return { retryAfter: limiter.claim(step.name, step.now) ?? null, size: limiter.size() };
			});
			expect<unknown>(actual).toEqual(row.expect);
		}
		const statuses = new Set(ofOp("refresh", "refresh").flatMap((row) => (row.expect as { status?: number }[]).map((result) => result.status)));
		expect([...statuses]).toEqual(expect.arrayContaining([undefined, 409, 429, 502]));
	});
});
