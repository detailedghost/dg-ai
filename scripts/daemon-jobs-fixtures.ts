import { setSystemTime } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { parseEvery } from "../pkg/common/src/chat-format";
import { isInjectionEnvName } from "../pkg/common/src/credentials-format";
import { isJobName, jobStateDir, resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { insideRoot } from "../pkg/common/src/node/fs";
import { duration } from "../pkg/dg-daemon/src/commands/job-entry";
import {
	countEnabledScheduled,
	envNameProblem,
	parseContinuousJobs,
	parseJobEntry,
	parseJobs,
	parseScheduledJobs,
} from "../pkg/dg-daemon/src/jobs/config";
import { nextCronRun } from "../pkg/dg-daemon/src/jobs/cron";
import { declarationHash, parseJobDeclaration } from "../pkg/dg-daemon/src/jobs/declaration";
import { isDaemonIdle } from "../pkg/dg-daemon/src/jobs/idle";
import { parseFeedLines } from "../pkg/dg-daemon/src/jobs/parse";
import { assertJobPinnedSync } from "../pkg/dg-daemon/src/jobs/pin-check";
import { parseFolderManifest } from "../pkg/dg-daemon/src/jobs/plugin-manifest";
import { buildJobEnv } from "../pkg/dg-daemon/src/jobs/launcher";
import { sanitize } from "../pkg/dg-daemon/src/jobs/sanitize";
import { parseSetupAnswers } from "../pkg/dg-daemon/src/jobs/setup-answers";
import { REFRESH_WINDOW_MS, createRefreshLimiter, refreshCredential } from "../pkg/dg-daemon/src/jobs/credential-refresh";
import { readSourceRecords, updateMarks, writeSource } from "../pkg/dg-daemon/src/jobs/sources";
import { loadEnvFile, parseEnvFile } from "../pkg/dg-daemon/src/services/env-file";
import { exponentialBackoffMs } from "../pkg/dg-daemon/src/services/supervisor";
import { writeJobEntry } from "../pkg/dg-daemon/src/server/config-store";
import type { FixtureArea } from "./daemon-fixtures";

type Row = Record<string, unknown> & { name: string };

const NOW = "2026-01-01T00:00:00.000Z";
const FOLDERS = [
	"config",
	"declaration",
	"manifest",
	"sources",
	"setup-answers",
	"sanitize",
	"parse",
	"duration",
	"idle",
	"backoff",
	"env-file",
	"launcher-env",
	"feed",
	"refresh",
] as const;
const SHA_A = "a".repeat(40);
const COMMIT_DATE = "2026-01-01T00:00:00Z";

const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const thrown = (run: () => unknown): string | undefined => {
	try {
		run();
		return undefined;
	} catch (error) {
		return (error as Error).message;
	}
};
const fileText = (rows: Row[]): string => `${JSON.stringify({ rows }, null, "\t")}\n`;

function withZone<T>(tz: string, now: string | undefined, run: () => T): T {
	const before = process.env.TZ;
	process.env.TZ = tz;
	if (now !== undefined) setSystemTime(new Date(now));
	try {
		return run();
	} finally {
		if (now !== undefined) setSystemTime();
		if (before === undefined) delete process.env.TZ;
		else process.env.TZ = before;
	}
}

function scratch<T>(label: string, run: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), `dg-jobs-fixture-${label}-`));
	try {
		return run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const HEAD = '"continuous":true,"argv":["run"],"cwd":"/srv/app"';
const SCHED = '"argv":["run"],"cwd":"/srv/app"';

const ENTRY_ROWS: [string, string, string, string?][] = [
	["continuous-minimal", "svc", `{${HEAD}}`],
	["continuous-full", "svc", `{${HEAD},"enabled":true,"envFile":"/srv/env","passEnv":["HOME_X","A","A"],"stopTimeoutMs":1000,"grant":"svc","credentials":["Api/Key","b"],"credentialEnv":{"API_KEY":"API/KEY"}}`],
	["schedule-valid", "nightly", `{"schedule":"0 9 * * *",${SCHED},"enabled":true,"feed":true,"notify":"me","timeoutMs":5000}`],
	["schedule-invalid", "nightly", `{"schedule":"nope",${SCHED}}`],
	["schedule-reboot", "nightly", `{"schedule":"@reboot",${SCHED}}`],
	["schedule-no-run", "nightly", `{"schedule":"0 0 30 2 *",${SCHED}}`],
	["schedule-not-string", "nightly", `{"schedule":5,${SCHED}}`],
	["schedule-new-york", "nightly", `{"schedule":"30 2 * * *",${SCHED}}`, "America/New_York"],
	["every-valid", "poll", `{"every":"15m",${SCHED}}`],
	["every-padded", "poll", `{"every":" 5m ",${SCHED}}`],
	["every-zero", "poll", `{"every":"0s",${SCHED}}`],
	["every-fraction", "poll", `{"every":"1.5h",${SCHED}}`],
	["every-not-string", "poll", `{"every":true,${SCHED}}`],
	["stop-timeout-5.0", "svc", `{${HEAD},"stopTimeoutMs":5.0}`],
	["stop-timeout-5e3", "svc", `{${HEAD},"stopTimeoutMs":5e3}`],
	["stop-timeout-above-2-53", "svc", `{${HEAD},"stopTimeoutMs":9007199254740993}`],
	["stop-timeout-fraction", "svc", `{${HEAD},"stopTimeoutMs":1.5}`],
	["stop-timeout-scheduled", "poll", `{"every":"5m",${SCHED},"stopTimeoutMs":10}`],
	["timeout-negative-zero", "poll", `{"every":"5m",${SCHED},"timeoutMs":-0}`],
	["timeout-1e21", "poll", `{"every":"5m",${SCHED},"timeoutMs":1e21}`],
	["duplicate-key-argv", "svc", `{"continuous":true,"argv":["x"],"cwd":"/srv/app","argv":["b"]}`],
	["proto-key", "svc", `{${HEAD},"__proto__":1}`],
	["unknown-keys-order", "svc", '{"zz":1,"10":1,"2":1,"continuous":true}'],
	["array-entry", "svc", "[]"],
	["null-entry", "svc", "null"],
	["number-entry", "svc", "5"],
	["bad-name", "Bad Name", "{}"],
	["windows-device-name", "con", `{${HEAD}}`],
	["two-modes", "svc", `{"continuous":true,"every":"5m",${SCHED}}`],
	["no-mode", "svc", `{${SCHED}}`],
	["continuous-false", "svc", `{"continuous":false,${SCHED}}`],
	["argv-empty", "svc", '{"continuous":true,"argv":[],"cwd":"/srv/app"}'],
	["argv-empty-arg-continuous", "svc", '{"continuous":true,"argv":["a",""],"cwd":"/srv/app"}'],
	["argv-empty-arg-scheduled", "poll", '{"every":"5m","argv":["a",""],"cwd":"/srv/app"}'],
	["argv-nul", "svc", '{"continuous":true,"argv":["a\\u0000b"],"cwd":"/srv/app"}'],
	["cwd-relative", "svc", '{"continuous":true,"argv":["a"],"cwd":"srv"}'],
	["env-file-relative", "svc", `{${HEAD},"envFile":"env"}`],
	["enabled-not-boolean", "svc", `{${HEAD},"enabled":"yes"}`],
	["pass-env-bad", "svc", `{${HEAD},"passEnv":["1A"]}`],
	["grant-bad", "svc", `{${HEAD},"grant":"Svc"}`],
	["grant-null", "svc", `{${HEAD},"grant":null}`],
	["feed-on-continuous", "svc", `{${HEAD},"feed":true}`],
	["feed-not-boolean", "poll", `{"every":"5m",${SCHED},"feed":1}`],
	["notify-without-feed", "poll", `{"every":"5m",${SCHED},"notify":"me"}`],
	["notify-empty", "poll", `{"every":"5m",${SCHED},"feed":true,"notify":""}`],
	["credentials-without-grant", "svc", `{${HEAD},"credentials":["a"]}`],
	["credentials-not-array", "svc", `{${HEAD},"grant":"svc","credentials":"a"}`],
	["credentials-too-many", "svc", `{${HEAD},"grant":"svc","credentials":${JSON.stringify(Array.from({ length: 17 }, (_, i) => `c${i}`))}}`],
	["credentials-dot-segment", "svc", `{${HEAD},"grant":"svc","credentials":["a/../b"]}`],
	["credentials-number", "svc", `{${HEAD},"grant":"svc","credentials":[5]}`],
	["credentials-twice-by-case", "svc", `{${HEAD},"grant":"svc","credentials":["A","a"]}`],
	["credentials-kelvin", "svc", `{${HEAD},"grant":"svc","credentials":["\\u212aey"]}`],
	["credential-env-without-grant", "svc", `{${HEAD},"credentialEnv":{}}`],
	["credential-env-not-object", "svc", `{${HEAD},"grant":"svc","credentialEnv":[]}`],
	["credential-env-reserved", "svc", `{${HEAD},"grant":"pw","credentials":["a"],"credentialEnv":{"A_KEY":"a"}}`],
	["credential-env-not-listed", "svc", `{${HEAD},"grant":"svc","credentials":["a"],"credentialEnv":{"A_KEY":"b"}}`],
	["credential-env-bad-name", "svc", `{${HEAD},"grant":"svc","credentials":["a"],"credentialEnv":{"DG_X":"a"}}`],
	["credential-env-injection", "svc", `{${HEAD},"grant":"svc","credentials":["a"],"credentialEnv":{"LD_PRELOAD":"a"}}`],
];

const TABLE_ROWS: [string, string][] = [
	["mixed", `{"jobs":{"svc":{${HEAD},"enabled":true},"nightly":{"schedule":"0 9 * * *",${SCHED},"enabled":true},"poll":{"every":"5m",${SCHED}},"broken":{"every":"zz",${SCHED},"enabled":true},"two":{"continuous":true,"every":"5m"},"Bad":{}}}`],
	["jobs-array", '{"jobs":[]}'],
	["jobs-null", '{"jobs":null}'],
	["no-jobs", '{"other":1}'],
	["proto-job", `{"jobs":{"__proto__":{${HEAD}},"a":{"every":"5m",${SCHED},"enabled":true}}}`],
	["integer-names", `{"jobs":{"b":{${HEAD}},"7":{"every":"5m",${SCHED},"enabled":true},"2":{${HEAD}}}}`],
];

const ENV_NAMES = ["", "A_b", "_x", "1a", "dg_x", "DG_Y", "Dg_", "LD_PRELOAD", "ld_preload", "PATH", "PATHEXT", "__proto__", "a-b", "a".repeat(64), "a".repeat(65), "NODE_OPTIONS", "MY_TOKEN", "é"];
const JOB_NAMES = ["a", "0-x", "-a", "A", "a_b", "", "con", "com1", "lpt9", "com0", "console", "nul", "aux", "prn", "a".repeat(64), "a".repeat(65), "job-1", "a--b", "a-"];
const INJECTION_NAMES = ["LD_PRELOAD", "ld_preload", "DYLD_X", "_RLD", "NODE_OPTIONS", "NODE_OPTIONSX", "PATH", "path", "PATHEXT", "HTTPS_PROXY", "HTTP_PROXY", "HTTPSX_PROXY", "GIT_DIR", "NPM_CONFIG_REGISTRY", "PYTHONPATH", "MY_TOKEN", "ENVIRONMENT", "ENV", "IFS", "BUN_X"];
const INSIDE_ROWS: [string, string, "posix" | "win32"][] = [
	["/r", "/r/a", "posix"],
	["/r", "/r", "posix"],
	["/r", "/rr", "posix"],
	["/r", "/r/a/../..", "posix"],
	["/r/", "/r/a/b", "posix"],
	["/", "/a", "posix"],
	["/r", "/R/a", "posix"],
	["C:\\Jobs", "c:\\jobs\\a", "win32"],
	["C:\\Jobs", "c:\\jobs", "win32"],
	["C:\\Jobs", "D:\\Jobs\\a", "win32"],
	["C:\\Jobs", "C:/Jobs/a/b", "win32"],
	["C:\\Jobs", "C:\\Jobs\\..\\x", "win32"],
	["\\\\server\\share\\repo", "\\\\server\\other\\..\\share\\repo\\run.exe", "win32"],
	["\\\\server\\share", "\\\\server\\share\\", "win32"],
	["\\\\server\\share", "\\\\server\\share\\a\\..", "win32"],
	["\\\\server\\share", "\\\\server\\share\\repo", "win32"],
	["\\\\server\\share\\", "\\\\SERVER\\Share\\repo", "win32"],
	["\\\\server\\share", "\\\\server\\\\share\\repo", "win32"],
	["\\\\server\\share\\repo", "\\\\server\\share\\repo\\..\\..\\..\\share\\repo\\x", "win32"],
	["\\\\server\\share\\repo", "\\\\server\\share\\repo\\run.exe", "win32"],
	["\\\\server\\share\\repo", "\\\\SERVER\\Share\\Repo\\Run.exe", "win32"],
	["\\\\server\\share\\repo", "\\\\server\\share\\repo\\..\\x", "win32"],
	["\\\\server\\share\\repo", "\\\\server\\share2\\repo\\run.exe", "win32"],
];

const WRITE_ROWS: [string, string, string, string | undefined][] = [
	["keeps-other-keys-and-jobs-version", '{"jobsVersion":2,"native":true,"jobs":{"old":{"x":1}}}', "new", `{${HEAD}}`],
	["moves-existing-name-last", '{"jobs":{"a":{"k":1},"b":{"k":2}}}', "a", '{"k":3}'],
	["removes-a-name", '{"jobsVersion":2,"jobs":{"old":{"x":1}}}', "old", undefined],
	["integer-name-goes-first", '{"jobs":{"a":{"k":1}}}', "7", '{"k":2}'],
	["no-jobs-key", '{"jobsVersion":2,"port":1}', "a", "{}"],
	["proto-key-kept", '{"__proto__":{"x":1},"jobs":{}}', "a", "{}"],
	["values-kept-as-written", '{"jobs":{}}', "a", '{"n":-0,"big":1e21,"s":"\\u2028\\ud83d\\ude00"}'],
];

function configRows(): Row[] {
	const rows: Row[] = [];
	for (const [name, jobName, rawJson, tz = "UTC"] of ENTRY_ROWS) {
		const expect = withZone(tz, NOW, () => asJson(parseJobEntry(jobName, JSON.parse(rawJson))));
		rows.push({ name: `entry-${name}`, op: "entry", jobName, rawJson, now: NOW, tz, expect });
	}
	for (const [name, configJson] of TABLE_ROWS) {
		const config = JSON.parse(configJson);
		const got = withZone("UTC", NOW, () => ({
			all: asJson(parseJobs(config)),
			continuous: asJson(parseContinuousJobs(config)),
			scheduled: asJson(parseScheduledJobs(config)),
			enabledScheduled: countEnabledScheduled(config),
		}));
		rows.push({ name: `table-${name}`, op: "table", configJson, now: NOW, tz: "UTC", ...got });
	}
	ENV_NAMES.forEach((value, index) => rows.push({ name: `env-name-${index}`, op: "envName", value, expect: envNameProblem(value) ?? null }));
	JOB_NAMES.forEach((value, index) => rows.push({ name: `job-name-${index}`, op: "jobName", value, expect: isJobName(value) }));
	INJECTION_NAMES.forEach((value, index) =>
		rows.push({ name: `injection-env-${index}`, op: "injectionEnv", value, expect: isInjectionEnvName(value) }),
	);
	INSIDE_ROWS.forEach(([root, dir, platform], index) =>
		rows.push({ name: `inside-root-${index}`, op: "insideRoot", root, dir, platform, expect: insideRoot(root, dir, platform === "win32" ? "win32" : "linux") }),
	);
	for (const [name, before, jobName, entryJson] of WRITE_ROWS) {
		const after = scratch("config", (home) => {
			const paths = resolveDgPaths({ platform: "linux", homeDir: home, env: { DG_HOME: join(home, "dg") } });
			mkdirSync(join(paths.daemonConfigPath, ".."), { recursive: true });
			writeFileSync(paths.daemonConfigPath, before);
			writeJobEntry(paths, jobName, entryJson === undefined ? undefined : JSON.parse(entryJson));
			return readFileSync(paths.daemonConfigPath, "utf8");
		});
		rows.push({ name: `write-${name}`, op: "write", before, jobName, ...(entryJson === undefined ? {} : { entryJson }), after });
	}
	return rows;
}

const HASH_ROWS: [string, string][] = [
	["key-order", '{"b":[1,2],"a":1}'],
	["nested", '{"jobs":{"x":{"argv":["a","b"],"continuous":true}},"credentials":{}}'],
	["empty", "{}"],
	["non-bmp", '{"\\ud83d\\ude00":"\\ud83d\\ude00x"}'],
	["lone-surrogate", '{"\\ud800":"\\udc00"}'],
	["u-2028", '{"a\\u2028":"\\u2028\\u2029"}'],
	["number-1e21", '{"x":1e21,"y":1e-7,"z":123456789012345680000}'],
	["negative-zero", '{"-0":-0,"n":[-0,0]}'],
	["key-sort-utf16", '{"b":1,"a":2,"B":3,"\\u00e9":4,"10":5,"2":6,"\\ud83d\\ude00":7,"\\uffff":8}'],
	["scalars", '{"t":true,"f":false,"n":null,"s":"\\"\\\\\\n\\u0001"}'],
	["array-of-objects", '[{"b":1,"a":2},{"d":[{"z":0,"y":1}]}]'],
];

const CONTEXT = { source: "src-a", sourceDir: "/repo/src-a", stateRoot: "/state/jobs" };

const DECLARATION_ROWS: [string, unknown][] = [
	["no-dg", { name: "x" }],
	["not-object", []],
	["dg-not-object", { dg: [] }],
	["dg-unknown-keys", { dg: { zz: 1, jobs: {}, aa: 2 } }],
	["empty-dg", { dg: {} }],
	["jobs-not-object", { dg: { jobs: [] } }],
	["too-many-jobs", { dg: { jobs: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`j${i}`, { continuous: true, argv: ["a"] }])) } }],
	["bad-job-name", { dg: { jobs: { Bad: { continuous: true, argv: ["a"] } } } }],
	["job-not-object", { dg: { jobs: { a: 5 } } }],
	["forbidden-cwd", { dg: { jobs: { a: { continuous: true, argv: ["a"], cwd: "/x" } } } }],
	["forbidden-grant", { dg: { jobs: { a: { continuous: true, argv: ["a"], grant: "x" } } } }],
	["argv-too-long", { dg: { jobs: { a: { continuous: true, argv: Array.from({ length: 65 }, () => "x") } } } }],
	["credentials-not-array", { dg: { jobs: { a: { continuous: true, argv: ["a"], credentials: "x" } } } }],
	["minimal-job", { dg: { jobs: { a: { continuous: true, argv: ["run"] } } } }],
	["scheduled-job", { dg: { jobs: { a: { schedule: "0 9 * * *", argv: ["run"], feed: true } } } }],
	["bad-schedule", { dg: { jobs: { a: { schedule: "0 0 31 2 *", argv: ["run"] } } } }],
	["no-mode", { dg: { jobs: { a: { argv: ["run"] } } } }],
	["env-file-relative", { dg: { jobs: { a: { continuous: true, argv: ["run"], envFile: "conf/.env" } } } }],
	["env-file-absolute", { dg: { jobs: { a: { continuous: true, argv: ["run"], envFile: "/etc/env" } } } }],
	["env-file-windows-absolute", { dg: { jobs: { a: { continuous: true, argv: ["run"], envFile: "C:\\env" } } } }],
	["env-file-escapes", { dg: { jobs: { a: { continuous: true, argv: ["run"], envFile: "../b/.env" } } } }],
	["env-file-dot", { dg: { jobs: { a: { continuous: true, argv: ["run"], envFile: "." } } } }],
	["env-file-not-string", { dg: { jobs: { a: { continuous: true, argv: ["run"], envFile: 5 } } } }],
	["argv-path-inside", { dg: { jobs: { a: { continuous: true, argv: ["./bin/run"] } } } }],
	["argv-path-escapes", { dg: { jobs: { a: { continuous: true, argv: ["../other/run"] } } } }],
	["argv-path-unc-escapes", { dg: { jobs: { a: { continuous: true, argv: ["//server/other/../share/repo/run.exe"] } } } }],
	["argv-absolute", { dg: { jobs: { a: { continuous: true, argv: ["/usr/bin/run"] } } } }],
	["credentials-listed", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["Api/Key", "b"] } } } }],
	["credentials-empty-list", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: [] } } } }],
	["credential-details", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { prompt: "Key", required: true, env: "API_KEY", meta: { account: { prompt: "Account", default: "me" } }, source: { type: "aws-secretsmanager", secretId: "s", region: "us-east-1", key: "k", profile: "p" } } } } }],
	["credential-env-two-jobs", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key", "other"] }, b: { every: "5m", argv: ["run"], credentials: ["key"] } }, credentials: { key: { env: "API_KEY" }, other: { env: "OTHER_KEY" } } } }],
	["credential-env-bound-twice", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key", "other"] } }, credentials: { key: { env: "API_KEY" }, other: { env: "API_KEY" } } } }],
	["credentials-details-not-object", { dg: { jobs: {}, credentials: [] } }],
	["credential-not-listed", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { other: {} } } }],
	["credential-declared-twice", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: {}, KEY: {} } } }],
	["credential-unknown-detail", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { zz: 1, yy: 2 } } } }],
	["credential-prompt-long", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { prompt: "p".repeat(201) } } } }],
	["credential-required-not-boolean", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { required: "yes" } } } }],
	["credential-env-optional", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { env: "API_KEY", required: false } } } }],
	["credential-env-bad", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { env: "PATH" } } } }],
	["credential-env-not-string", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { env: 1 } } } }],
	["meta-secret-like", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: { apiToken: { prompt: "x" } } } } } }],
	["meta-store-owned", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: { provider: { prompt: "x" } } } } } }],
	["meta-structured", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: { scopes: { prompt: "x" } } } } } }],
	["meta-bad-shape", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: { account: { prompt: "x", other: 1 } } } } } }],
	["meta-no-prompt", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: { account: { default: "x" } } } } } }],
	["meta-default-long", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: { account: { prompt: "x", default: "d".repeat(201) } } } } } }],
	["meta-not-object", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { meta: [] } } } }],
	["source-bad-type", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: { type: "vault" } } } } }],
	["source-missing-type", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: {} } } } }],
	["source-unknown-key", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: { type: "aws-secretsmanager", zz: 1 } } } } }],
	["source-bad-region", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: { type: "aws-secretsmanager", secretId: "s", region: "US_EAST" } } } } }],
	["source-dash-secret", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: { type: "aws-secretsmanager", secretId: "-s", region: "us-east-1" } } } } }],
	["source-bad-profile", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: { type: "aws-secretsmanager", secretId: "s", region: "us-east-1", profile: "" } } } } }],
	["source-not-object", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: ["key"] } }, credentials: { key: { source: "x" } } } }],
	["requires-valid", { dg: { requires: ["git", "node"] } }],
	["requires-path", { dg: { requires: ["bin/git"] } }],
	["requires-empty-string", { dg: { requires: [""] } }],
	["build-valid", { dg: { build: ["bun", "install"] } }],
	["build-empty", { dg: { build: [] } }],
	["build-not-array", { dg: { build: "make" } }],
	["string-too-long", { dg: { jobs: { a: { continuous: true, argv: ["x".repeat(1025)] } } } }],
	["too-many-credentials", { dg: { jobs: { a: { continuous: true, argv: ["run"], credentials: Array.from({ length: 16 }, (_, i) => `c${i}`) }, b: { continuous: true, argv: ["run"], credentials: ["z"] } } } }],
];

function windowsParseExpect(expect: unknown, packageJson: unknown, stateDir: (job: string) => string): unknown {
	const parsed = expect as { ok: boolean; jobs?: { name: string; entry: Record<string, unknown> }[] };
	if (!parsed.ok || parsed.jobs === undefined) return undefined;
	const declared = (packageJson as { dg: { jobs: Record<string, { envFile?: string }> } }).dg.jobs;
	const jobs = parsed.jobs.map((job) =>
		typeof job.entry.envFile === "string"
			? { ...job, entry: { ...job.entry, envFile: win32.resolve(stateDir(job.name), declared[job.name]?.envFile as string) } }
			: job,
	);
	return jobs.some((job, index) => job !== parsed.jobs?.[index]) ? { ...parsed, jobs } : undefined;
}

function declarationRows(): Row[] {
	const rows: Row[] = HASH_ROWS.map(([name, dgJson]) => ({ name, op: "hash", dgJson, expect: declarationHash(JSON.parse(dgJson)) }));
	for (const [name, packageJson] of DECLARATION_ROWS) {
		const text = JSON.stringify(packageJson);
		const context = { source: CONTEXT.source, sourceDir: CONTEXT.sourceDir, stateDir: (job: string) => jobStateDir({ jobStateRoot: CONTEXT.stateRoot }, job) };
		const expect = withZone("UTC", NOW, () => asJson(parseJobDeclaration(JSON.parse(text), context)));
		const expectWin32 = windowsParseExpect(expect, packageJson, context.stateDir);
		rows.push({ name: `parse-${name}`, op: "parse", packageJson: text, ...CONTEXT, now: NOW, tz: "UTC", expect, ...(expectWin32 === undefined ? {} : { expectWin32 }) });
	}
	return rows;
}

const MANIFEST_HEAD = 'name = "demo"\nversion = "1.0.0"\n';
const MANIFEST_ROWS: [string, string][] = [
	["job-entry", `${MANIFEST_HEAD}kind = "job"\nentry = { command = "run", args = ["--x"] }\n`],
	["no-args", `${MANIFEST_HEAD}kind = "job"\nentry = { command = "run" }\n`],
	["kind-not-job", `${MANIFEST_HEAD}kind = "skill"\ncommit = "${SHA_A}"\nsource = "https://example.org/x.git"\nentry = { command = "run" }\n`],
	["kind-hook", `${MANIFEST_HEAD}kind = "hook"\nentry = { command = "run" }\n`],
	["built-in-entry", `${MANIFEST_HEAD}kind = "job"\nentry = { builtin = "x" }\n`],
	["credentials-list", `${MANIFEST_HEAD}kind = "job"\nentry = { command = "run", args = [] }\n[permissions]\ncredentials = ["a/b", "c"]\n`],
	["credentials-empty", `${MANIFEST_HEAD}kind = "job"\nentry = { command = "run" }\n[permissions]\ncredentials = []\n`],
	["pin-commit", `${MANIFEST_HEAD}kind = "job"\nsource = "https://example.org/x.git"\ncommit = "${SHA_A}"\nentry = { command = "run" }\n`],
	["bad-version", 'name = "demo"\nversion = "one"\nkind = "job"\nentry = { command = "run" }\n'],
];

function manifestText(name: string, text: string): string {
	if (name !== "size-cap-exact") return text;
	const base = `${MANIFEST_HEAD}kind = "job"\nentry = { command = "run" }\n`;
	return base + "#".repeat(64 * 1024 - Buffer.byteLength(base) - 1) + "\n";
}

const gitEnv = (home: string): Record<string, string> => ({
	...Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !key.startsWith("GIT_")) as [string, string][]),
	HOME: home,
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "fixture",
	GIT_AUTHOR_EMAIL: "fixture@example.org",
	GIT_AUTHOR_DATE: COMMIT_DATE,
	GIT_COMMITTER_NAME: "fixture",
	GIT_COMMITTER_EMAIL: "fixture@example.org",
	GIT_COMMITTER_DATE: COMMIT_DATE,
});

function git(cwd: string, home: string, args: string[]): string {
	const result = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-c", "core.fsmonitor=false", "-c", "core.excludesFile=/dev/null", ...args], {
		cwd,
		env: gitEnv(home),
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
	return result.stdout.toString();
}

type JudgeCase = { pin?: string; tree?: string; change?: (clone: string, home: string) => void };
const JUDGE_CASES: [string, JudgeCase][] = [
	["judge-clean", {}],
	["judge-pin-mismatch", { pin: "f".repeat(40) }],
	["judge-tree-mismatch", { tree: "e".repeat(40) }],
	["judge-hidden", { change: (clone, home) => git(clone, home, ["update-index", "--skip-worktree", "a.txt"]) }],
	["judge-excludes", { change: (clone) => writeFileSync(join(clone, ".git", "info", "exclude"), "# comment\nextra\n") }],
	["judge-dirty", { change: (clone) => writeFileSync(join(clone, "extra.txt"), "x") }],
	["judge-dirty-and-modified", { change: (clone) => { writeFileSync(join(clone, "a.txt"), "changed"); writeFileSync(join(clone, "b.txt"), "b"); } }],
];

function judgeRow(name: string, plan: JudgeCase): Row {
	return scratch("pin", (home) => {
		const jobsDir = join(home, "jobs");
		const clone = join(jobsDir, "demo");
		mkdirSync(clone, { recursive: true });
		git(clone, home, ["init", "-q"]);
		writeFileSync(join(clone, "a.txt"), "a");
		git(clone, home, ["add", "a.txt"]);
		git(clone, home, ["commit", "-q", "-m", "one"]);
		const [sha, headTree] = git(clone, home, ["rev-parse", "HEAD", "HEAD^{tree}"]).trim().split("\n") as [string, string];
		const commit = plan.pin ?? sha;
		const tree = plan.tree ?? headTree;
		const record = { kind: "git", url: "https://example.org/d.git", ref: null, sha, jobs: ["demo"], declarationHash: "h", credentials: {}, pin: { kind: "commit", value: commit }, tree };
		const jobSourcesPath = join(jobsDir, "sources.json");
		writeFileSync(jobSourcesPath, JSON.stringify({ demo: record }));
		plan.change?.(clone, home);
		const dirty = git(clone, home, ["status", "--porcelain", "--untracked-files=all"]).split("\n").filter((line) => line !== "");
		const hidden = git(clone, home, ["ls-files", "-v"]).split("\n").filter((line) => /^[a-zS] /.test(line)).map((line) => line.slice(2));
		const excludes = readFileSync(join(clone, ".git", "info", "exclude"), "utf8").split("\n").some((line) => line.trim() !== "" && !line.startsWith("#"));
		const expect = thrown(() => assertJobPinnedSync("demo", { jobsDir, jobSourcesPath })) ?? null;
		return { name, op: "judge", job: "demo", clone: "/jobs/demo", commit, tree, sha, headTree, dirty, hidden, excludes, expect };
	});
}

function manifestRows(): Row[] {
	const rows: Row[] = [];
	for (const [name, text] of [...MANIFEST_ROWS, ["size-cap-exact", ""] as [string, string]]) {
		const body = manifestText(name, text);
		const error = thrown(() => parseFolderManifest(body, "/x/plugin.toml"));
		rows.push({ name, op: "parse", text: body, expect: error === undefined ? { dg: asJson(parseFolderManifest(body, "/x/plugin.toml").dg) } : { error } });
	}
	for (const [name, plan] of JUDGE_CASES) rows.push(judgeRow(name, plan));
	return rows;
}

const SOURCE_FILES: [string, string][] = [
	["empty-object", "{}"],
	["git-record", `{"repo":{"kind":"git","url":"https://example.org/r.git","ref":"main","sha":"${SHA_A}","jobs":["a","b"],"declarationHash":"h","credentials":{"x":{"env":"X"}},"pin":{"kind":"commit","value":"${SHA_A}"},"tree":"${"b".repeat(64)}"}}`],
	["git-ref-null", `{"repo":{"kind":"git","url":"u","ref":null,"sha":"${SHA_A}","jobs":[],"declarationHash":"","credentials":{}}}`],
	["path-record", `{"local":{"kind":"path","path":"/src/local","jobs":["a"],"declarationHash":"${"c".repeat(64)}","credentials":{},"pin":{"kind":"sha256","value":"ab"}}}`],
	["command-record", '{"solo":{"kind":"command"}}'],
	["marks-first", '{"solo":{"setupDone":["solo"],"prefixAccepted":false,"kind":"command"}}'],
	["key-order-kept", `{"local":{"credentials":{},"jobs":["a"],"path":"/p","kind":"path","pin":{"value":"ab","kind":"commit"}}}`],
	["integer-source-names", '{"b":{"kind":"command"},"10":{"kind":"command"},"2":{"kind":"command"}}'],
	["top-array", "[]"],
	["top-null", "null"],
	["bad-source-name", '{"Bad Name":{"kind":"command"}}'],
	["record-not-object", '{"s":5}'],
	["kind-unknown", '{"s":{"kind":"zip"}}'],
	["kind-missing", '{"s":{}}'],
	["unknown-key", '{"s":{"kind":"command","x":1}}'],
	["prefix-accepted-not-boolean", '{"s":{"kind":"command","prefixAccepted":1}}'],
	["setup-done-bad", '{"s":{"kind":"command","setupDone":["Bad"]}}'],
	["path-relative", '{"s":{"kind":"path","path":"rel","jobs":[],"credentials":{}}}'],
	["path-jobs-bad", '{"s":{"kind":"path","path":"/p","jobs":["Bad"],"credentials":{}}}'],
	["path-hash-bad", '{"s":{"kind":"path","path":"/p","jobs":[],"credentials":{},"declarationHash":"zz"}}'],
	["path-credentials-bad", '{"s":{"kind":"path","path":"/p","jobs":[],"credentials":[]}}'],
	["pin-bad-kind", '{"s":{"kind":"path","path":"/p","jobs":[],"credentials":{},"pin":{"kind":"md5","value":"aa"}}}'],
	["pin-upper-hex", '{"s":{"kind":"path","path":"/p","jobs":[],"credentials":{},"pin":{"kind":"commit","value":"AB"}}}'],
	["pin-null", '{"s":{"kind":"path","path":"/p","jobs":[],"credentials":{},"pin":null}}'],
	["git-url-dash", `{"s":{"kind":"git","url":"-x","ref":null,"sha":"a","jobs":[],"declarationHash":"h","credentials":{}}}`],
	["git-ref-missing", `{"s":{"kind":"git","url":"u","sha":"${SHA_A}","jobs":[],"declarationHash":"h","credentials":{}}}`],
	["git-ref-dash", `{"s":{"kind":"git","url":"u","ref":"-x","sha":"${SHA_A}","jobs":[],"declarationHash":"h","credentials":{}}}`],
	["git-sha-upper", `{"s":{"kind":"git","url":"u","ref":null,"sha":"${"A".repeat(40)}","jobs":[],"declarationHash":"h","credentials":{}}}`],
	["git-hash-not-string", `{"s":{"kind":"git","url":"u","ref":null,"sha":"${SHA_A}","jobs":[],"declarationHash":1,"credentials":{}}}`],
	["git-tree-bad", `{"s":{"kind":"git","url":"u","ref":null,"sha":"${SHA_A}","jobs":[],"declarationHash":"h","credentials":{},"tree":"abc"}}`],
];

type WriteStep = { kind: "mark"; job: string; prefixAccepted: boolean; setupDone?: string } | { kind: "remove"; source: string } | { kind: "rewrite"; source: string };
const SOURCE_WRITES: [string, string, WriteStep[]][] = [
	["rewrite-keeps-key-order", '{"local":{"credentials":{},"jobs":["a"],"path":"/p","kind":"path","pin":{"value":"ab","kind":"commit"}},"solo":{"kind":"command"}}', [{ kind: "rewrite", source: "local" }]],
	["remove-one", '{"a":{"kind":"command"},"b":{"kind":"command"}}', [{ kind: "remove", source: "a" }]],
	["integer-source-goes-first", '{"b":{"kind":"command"}}', [{ kind: "mark", job: "7", prefixAccepted: false, setupDone: "7" }]],
	["marks-on-path-record", '{"src-a":{"kind":"path","path":"/p","jobs":["j1"],"credentials":{}}}', [{ kind: "mark", job: "j1", prefixAccepted: true, setupDone: "j1" }, { kind: "mark", job: "j1", prefixAccepted: true, setupDone: "j2" }]],
	["marks-after-existing-setup", '{"solo":{"setupDone":["solo"],"kind":"command"}}', [{ kind: "mark", job: "solo", prefixAccepted: true }]],
	["mark-without-change-creates-command", "{}", [{ kind: "mark", job: "new", prefixAccepted: false }]],
];

function sourceRows(): Row[] {
	const rows: Row[] = [];
	for (const [name, text] of SOURCE_FILES) {
		const expect = scratch("sources", (dir) => {
			const jobSourcesPath = join(dir, "sources.json");
			writeFileSync(jobSourcesPath, text);
			try {
				return { registry: asJson(readSourceRecords({ jobSourcesPath })) };
			} catch (error) {
				return { error: (error as Error).message.replaceAll(jobSourcesPath, "@@file@@") };
			}
		});
		rows.push({ name, op: "check", fileText: text, expect });
	}
	for (const [name, before, steps] of SOURCE_WRITES) {
		const after = scratch("sources", (dir) => {
			const paths = { jobsDir: join(dir, "jobs"), jobSourcesPath: join(dir, "jobs", "sources.json") };
			mkdirSync(paths.jobsDir);
			writeFileSync(paths.jobSourcesPath, before);
			for (const step of steps) {
				if (step.kind === "mark") updateMarks(paths, step.job, { ...(step.prefixAccepted ? { prefixAccepted: true as const } : {}), ...(step.setupDone === undefined ? {} : { setupDone: step.setupDone }) });
				else if (step.kind === "remove") writeSource(paths, step.source, undefined);
				else writeSource(paths, step.source, readSourceRecords(paths)[step.source]);
			}
			return readFileSync(paths.jobSourcesPath, "utf8");
		});
		rows.push({ name, op: "write", before, steps, after });
	}
	return rows;
}

const SETUP_CREDENTIALS = ["a/b", "c", "10", "2"];
const SETUP_ROWS: [string, string][] = [
	["not-json", "x"],
	["not-object", "[]"],
	["version-missing", "{}"],
	["version-two", '{"version":2}'],
	["version-one-point-zero", '{"version":1.0}'],
	["unknown-top-key", '{"version":1,"zz":1}'],
	["credentials-null", '{"version":1,"credentials":null}'],
	["credentials-not-object", '{"version":1,"credentials":[]}'],
	["proto-name", '{"version":1,"credentials":{"__proto__":{}}}'],
	["constructor-name", '{"version":1,"credentials":{"constructor":{}}}'],
	["not-a-credential", '{"version":1,"credentials":{"q":{"skip":true}}}'],
	["control-in-name", '{"version":1,"credentials":{"q\\u0007":{"skip":true}}}'],
	["answer-not-object", '{"version":1,"credentials":{"c":5}}'],
	["answer-unknown-key", '{"version":1,"credentials":{"c":{"value":"x","zz":1}}}'],
	["answer-two-kinds", '{"version":1,"credentials":{"c":{"value":"a","keep":true}}}'],
	["answer-no-kind", '{"version":1,"credentials":{"c":{"meta":{}}}}'],
	["value-with-extras", '{"version":1,"credentials":{"c":{"expiresAt":"2030-01-01","value":"v","meta":{"k":"v","a":"b"}}}}'],
	["value-empty", '{"version":1,"credentials":{"c":{"value":""}}}'],
	["value-not-string", '{"version":1,"credentials":{"c":{"value":5}}}'],
	["source-true", '{"version":1,"credentials":{"c":{"source":true}}}'],
	["source-profile", '{"version":1,"credentials":{"c":{"source":{"profile":"p"},"expiresAt":"x"}}}'],
	["source-empty-object", '{"version":1,"credentials":{"c":{"source":{}}}}'],
	["source-extra-key", '{"version":1,"credentials":{"c":{"source":{"profile":"p","x":1}}}}'],
	["source-false", '{"version":1,"credentials":{"c":{"source":false}}}'],
	["profile-dash", '{"version":1,"credentials":{"c":{"source":{"profile":"-p"}}}}'],
	["keep", '{"version":1,"credentials":{"c":{"keep":true}}}'],
	["keep-false", '{"version":1,"credentials":{"c":{"keep":false}}}'],
	["skip-with-meta", '{"version":1,"credentials":{"c":{"skip":true,"meta":{}}}}'],
	["meta-not-object", '{"version":1,"credentials":{"c":{"value":"v","meta":[]}}}'],
	["meta-non-text", '{"version":1,"credentials":{"c":{"value":"v","meta":{"k":1}}}}'],
	["meta-proto", '{"version":1,"credentials":{"c":{"value":"v","meta":{"__proto__":"x"}}}}'],
	["expires-not-text", '{"version":1,"credentials":{"c":{"value":"v","expiresAt":1}}}'],
	["integer-like-names", '{"version":1,"credentials":{"c":{"keep":true},"10":{"skip":true},"2":{"skip":true}}}'],
];

function setupRows(): Row[] {
	return SETUP_ROWS.map(([name, text]) => ({
		name,
		op: "parse",
		text,
		job: "j",
		credentials: SETUP_CREDENTIALS,
		expect: asJson(parseSetupAnswers(text, { job: "j", credentials: SETUP_CREDENTIALS })),
	}));
}

const SANITIZE_INPUTS: [string, string][] = [
	["plain", "plain text"],
	["nul", "a\u0000b"],
	["tab-newline", "\t\n"],
	["delete", "\u007f"],
	["c1", "\u0085\u009f"],
	["arabic-mark", "\u061c"],
	["mongolian-separator", "\u180e"],
	["zero-width", "\u200b\u200c\u200d\u200e\u200f"],
	["line-separators", "\u2028\u2029"],
	["bidi-embedding", "\u202a\u202e"],
	["word-joiner", "\u2060\u2064\u2065"],
	["bidi-isolate", "\u2066\u2069"],
	["bom", "\ufeff"],
	["annotation", "\ufff9\ufffb\ufffc"],
	["tag-characters", String.fromCodePoint(0xe0000, 0xe0041, 0xe007f, 0xe0080)],
	["emoji", "\ud83d\ude00"],
	["lone-high", "\ud800x"],
	["lone-low", "x\udc00"],
	["mixed", "ok\u0007\u202e\ud83d\ude00\u2028end"],
];

const FEED_TEXTS: [string, Buffer][] = [
	["valid-lines", Buffer.from('{"id":"a","title":"T"}\n{"id":"b","title":"U","meta":"m","url":"http://x"}\n')],
	["duplicate-ids", Buffer.from('{"id":"a","title":"T"}\n{"id":"a","title":"dup"}\n')],
	["blank-lines-and-crlf", Buffer.from('\n\n  \n{"id":"z","title":"t"}\r\n')],
	["line-number", Buffer.from('\n\n  \n{"id":"z","title":"t"}\r\nbad')],
	["invalid-line", Buffer.from('{"id":"x","title":"t"}\nnope')],
	["not-object", Buffer.from("[]")],
	["null-line", Buffer.from("null")],
	["id-empty", Buffer.from('{"id":""}')],
	["id-number", Buffer.from('{"id":5,"title":"t"}')],
	["title-missing", Buffer.from('{"id":"a"}')],
	["meta-number", Buffer.from('{"id":"a","title":"t","meta":1}')],
	["url-null", Buffer.from('{"id":"a","title":"t","url":null}')],
	["url-number", Buffer.from('{"id":"a","title":"t","url":2}')],
	["non-utf8", Buffer.concat([Buffer.from('{"id":"a'), Buffer.from([0xff]), Buffer.from('","title":"t"}')])],
	["empty", Buffer.from("")],
	["error-after-items", Buffer.from('{"id":"a","title":"T"}\n{"id":"b"}\n')],
];

const IDLE_ROWS: [number, number, number, number][] = [
	[0, 0, 0, 0],
	[1, 0, 0, 0],
	[0, 1, 0, 0],
	[0, 0, 1, 0],
	[0, 0, 0, 1],
	[2, 3, 4, 5],
];

const DURATION_INPUTS = ["0s", " 5m ", "05m", "12345678901234567890s", "1.5h", "30s", "2h", "5", "-5m", "+5m", "x", "", "5M", "1d", "0005s", "9007199254740993s", "\ufeff5m\ufeff", "5m\n", "\u20035m", "5 m", "٥m"];

function durationRows(): Row[] {
	const rows: Row[] = [];
	DURATION_INPUTS.forEach((input, index) => {
		for (const flag of ["every", "--every"]) {
			const error = thrown(() => parseEvery(input, flag));
			rows.push({ name: `every-${index}-${flag}`, op: "parseEvery", input, flag, expect: error === undefined ? { value: parseEvery(input, flag) } : { error } });
		}
		const error = thrown(() => duration(input, "--every", "dg job add"));
		rows.push({ name: `duration-${index}`, op: "duration", input, flag: "--every", prefix: "dg job add", expect: error === undefined ? { value: duration(input, "--every", "dg job add") } : { error } });
	});
	return rows;
}

type CronCase = [string, string, string, string[]];
const CRON_CASES: CronCase[] = [
	["utc-daily", "0 9 * * *", "2026-01-01T00:00:00.000Z", ["range"]],
	["from-on-run", "0 9 * * *", "2026-01-01T09:00:00.000Z", ["from-on-run"]],
	["from-on-run-feb-29", "0 0 29 2 *", "2024-02-29T00:00:00.000Z", ["from-on-run", "feb-29"]],
	["from-with-millis", "0 30 9 * * *", "2026-01-01T00:00:00.900Z", ["six-field"]],
	["month-end-31", "0 0 31 * *", "2026-04-01T00:00:00.000Z", ["month-end"]],
	["month-end-last", "0 0 L * *", "2026-02-01T00:00:00.000Z", ["month-end", "L"]],
	["last-day-leap", "0 0 L 2 *", "2026-03-01T00:00:00.000Z", ["L", "feb-29"]],
	["last-weekday", "0 0 LW * *", "2026-01-01T00:00:00.000Z", ["L", "W"]],
	["last-friday", "0 0 * * 5L", "2026-01-01T00:00:00.000Z", ["L"]],
	["feb-29", "0 0 29 2 *", "2026-01-01T00:00:00.000Z", ["feb-29"]],
	["dom-or-dow", "0 0 13 * 5", "2026-01-01T00:00:00.000Z", ["dom-and-dow"]],
	["dom-and-dow-plus", "0 0 13 * +5", "2026-01-01T00:00:00.000Z", ["dom-and-dow"]],
	["nth-weekday", "0 0 * * 5#2", "2026-01-01T00:00:00.000Z", ["#"]],
	["nth-monday-name", "0 0 * * MON#1", "2026-01-06T00:00:00.000Z", ["#"]],
	["nth-fifth", "0 0 * * 4#5", "2026-01-01T00:00:00.000Z", ["#"]],
	["nearest-weekday", "0 0 15W * *", "2026-01-01T00:00:00.000Z", ["W"]],
	["nearest-weekday-saturday-first", "0 0 1W * *", "2026-07-15T00:00:00.000Z", ["W"]],
	["nearest-weekday-31", "0 0 31W * *", "2026-04-01T00:00:00.000Z", ["W"]],
	["question-mark", "0 0 ? * MON", "2026-01-01T00:00:00.000Z", ["?"]],
	["question-mark-dom", "0 0 ? * *", "2026-01-01T00:00:00.000Z", ["?"]],
	["step-minutes", "*/15 * * * *", "2026-01-01T00:07:00.000Z", ["step"]],
	["step-hours", "0 */6 * * *", "2026-01-01T07:00:00.000Z", ["step"]],
	["step-days", "0 0 */2 * *", "2026-01-30T12:00:00.000Z", ["step"]],
	["step-months", "0 0 1 */3 *", "2026-02-01T00:00:00.000Z", ["step"]],
	["range-step", "*/20 8-9 * * 1,3", "2026-01-01T00:00:00.000Z", ["step", "range", "list"]],
	["range-with-step", "0 1-23/4 * * *", "2026-01-01T02:00:00.000Z", ["step", "range"]],
	["weekday-range", "0 9-17 * * 1-5", "2026-01-03T00:00:00.000Z", ["range"]],
	["weekday-names", "0 0 * * MON-FRI", "2026-01-03T00:00:00.000Z", ["range"]],
	["weekday-to-sunday", "0 0 * * 5-7", "2026-01-05T00:00:00.000Z", ["range"]],
	["month-names", "0 0 1 JAN,JUL *", "2026-02-01T00:00:00.000Z", ["list"]],
	["list-hours", "0 0,12 * * *", "2026-01-01T01:00:00.000Z", ["list"]],
	["list-days", "0 0 1,15 * *", "2026-01-02T00:00:00.000Z", ["list"]],
	["six-field-seconds", "30 0 9 * * *", "2026-01-01T00:00:00.000Z", ["six-field"]],
	["six-field-step", "*/10 * * * * *", "2026-01-01T00:00:05.000Z", ["six-field", "step"]],
	["seven-field", "* * * * * * *", "2026-01-01T00:00:00.000Z", []],
	["seven-field-year", "0 0 0 1 1 * 2030", "2026-01-01T00:00:00.000Z", []],
	["seven-field-past-year", "0 0 0 1 1 * 2020", "2026-01-01T00:00:00.000Z", ["no-run"]],
	["yearly", "@yearly", "2026-01-01T00:00:00.000Z", ["@yearly"]],
	["annually", "@annually", "2026-03-01T00:00:00.000Z", ["@annually"]],
	["monthly", "@monthly", "2026-01-15T00:00:00.000Z", ["@monthly"]],
	["weekly", "@weekly", "2026-01-01T00:00:00.000Z", ["@weekly"]],
	["daily", "@daily", "2026-01-01T12:00:00.000Z", ["@daily"]],
	["hourly", "@hourly", "2026-01-01T12:30:00.000Z", ["@hourly"]],
	["midnight", "@midnight", "2026-01-01T12:00:00.000Z", ["@midnight"]],
	["nickname-upper-padded", " @DAILY ", "2026-01-01T12:00:00.000Z", ["@daily"]],
	["no-run-feb-30", "0 0 30 2 *", "2026-01-01T00:00:00.000Z", ["no-run"]],
	["no-run-apr-31", "0 0 31 4 *", "2026-01-01T00:00:00.000Z", ["no-run"]],
	["no-run-year-3000", "0 0 1 1 *", "3000-01-01T00:00:00.000Z", ["no-run"]],
	["no-run-end-of-range", "0 0 1 1 *", "9999-12-31T23:59:59.000Z", ["no-run"]],
	["once-iso-utc", "2026-06-01T10:00:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-iso-offset", "2026-06-01T10:00:00.250+02:00", "2026-01-01T00:00:00.000Z", []],
	["once-iso-compact-offset", "2026-06-01T10:00:00+0200", "2026-01-01T00:00:00.000Z", []],
	["once-iso-compact-offset-minus", "2026-06-01T10:00:00.5-0530", "2026-01-01T00:00:00.000Z", []],
	["once-iso-compact-offset-no-seconds", "2026-06-01T10:00+0200", "2026-01-01T00:00:00.000Z", []],
	["once-iso-past", "2025-06-01T10:00:00Z", "2026-01-01T00:00:00.000Z", ["no-run"]],
	["once-iso-local", "2026-06-01T10:00:00", "2026-01-01T00:00:00.000Z", []],
	["once-space-utc", "2026-06-01 10:00:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-lower-t-lower-z", "2026-06-01t10:00:00z", "2026-01-01T00:00:00.000Z", []],
	["once-lower-z", "2026-06-01T10:00:00z", "2026-01-01T00:00:00.000Z", []],
	["once-space-local", "2026-06-01 10:00", "2026-01-01T00:00:00.000Z", []],
	["once-two-spaces", "2026-06-01  10:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-space-before-z", "2026-06-01 10:00:00 Z", "2026-01-01T00:00:00.000Z", []],
	["once-spaces-before-lower-z", "2026-06-01 10:00:00  z", "2026-01-01T00:00:00.000Z", []],
	["once-space-compact-offset", "2026-06-01 10:00:00+0200", "2026-01-01T00:00:00.000Z", []],
	["once-space-before-offset", "2026-06-01 10:00:00 +02:00", "2026-01-01T00:00:00.000Z", []],
	["once-space-fraction", "2026-06-01 10:00:00.5Z", "2026-01-01T00:00:00.000Z", []],
	["once-space-hour-24", "2026-06-01 24:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-day-overflow", "2026-02-30T10:00:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-day-31-short-month", "2026-04-31T10:00:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-day-overflow-hour-24", "2026-04-31T24:00:00Z", "2026-01-01T00:00:00.000Z", []],
	["once-day-overflow-local", "2026-02-30 10:00", "2026-01-01T00:00:00.000Z", []],
	["once-hour-24-zero-fraction", "2026-06-01T24:00:00.0000Z", "2026-01-01T00:00:00.000Z", []],
	["once-sub-milli-fraction", "2026-06-01T10:00:00.0001Z", "2026-01-01T00:00:00.000Z", []],
];

const NEW_YORK: CronCase[] = [
	["ny-gap-fixed", "30 2 * * *", "2026-03-07T12:00:00.000Z", ["dst-gap"]],
	["ny-gap-fixed-from-before", "30 2 * * *", "2026-03-08T05:00:00.000Z", ["dst-gap"]],
	["ny-gap-hourly", "0 * * * *", "2026-03-08T06:30:00.000Z", ["dst-gap"]],
	["ny-gap-every-minute", "*/30 * * * *", "2026-03-08T06:45:00.000Z", ["dst-gap", "step"]],
	["ny-overlap-fixed", "30 1 * * *", "2026-11-01T04:00:00.000Z", ["dst-overlap"]],
	["ny-overlap-fixed-from-earlier", "30 1 * * *", "2026-11-01T05:45:00.000Z", ["dst-overlap"]],
	["ny-overlap-hourly", "0 * * * *", "2026-11-01T05:10:00.000Z", ["dst-overlap"]],
	["ny-overlap-hourly-from-later", "0 * * * *", "2026-11-01T06:10:00.000Z", ["dst-overlap"]],
	["ny-overlap-step", "*/20 1 * * *", "2026-11-01T05:30:00.000Z", ["dst-overlap", "step"]],
	["ny-once-day-overflow-lower-z", "2026-02-31T10:00:00z", "2026-01-01T00:00:00.000Z", []],
	["ny-once-day-overflow-local", "2026-02-31T10:00:00", "2026-01-01T00:00:00.000Z", []],
	["ny-feb-29", "0 0 29 2 *", "2026-01-01T00:00:00.000Z", ["feb-29"]],
	["ny-once-local-gap", "2026-03-08T02:30:00", "2026-01-01T00:00:00.000Z", ["dst-gap"]],
	["ny-once-space-local-gap", "2026-03-08 02:30:00", "2026-01-01T00:00:00.000Z", ["dst-gap"]],
	["ny-once-space-local-overlap", "2026-11-01 01:30", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-lower-z-overlap-later", "2026-11-01T06:30:00z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-lower-z-overlap-later-fraction", "2026-11-01T06:30:00.250z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-lower-z-overlap-earlier", "2026-11-01T05:30:00z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-upper-z-overlap-later", "2026-11-01T06:30:00Z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-lower-z-near-gap", "2026-03-08T02:30:00z", "2026-01-01T00:00:00.000Z", ["dst-gap"]],
	["ny-once-lower-z-gap-adjacent", "2026-03-08T07:30:00z", "2026-01-01T00:00:00.000Z", ["dst-gap"]],
	["ny-once-lower-t-lower-z-overlap", "2026-11-01t06:30:00z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-space-lower-z-overlap", "2026-11-01 06:30:00z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
	["ny-once-space-spaced-lower-z-overlap", "2026-11-01 06:30:00 z", "2026-01-01T00:00:00.000Z", ["dst-overlap"]],
];

const OTHER_ZONES: [string, string, string, string, string[]][] = [
	["berlin-gap", "30 2 * * *", "2026-03-28T12:00:00.000Z", "Europe/Berlin", ["dst-gap"]],
	["berlin-overlap", "30 2 * * *", "2026-10-24T12:00:00.000Z", "Europe/Berlin", ["dst-overlap"]],
	["kolkata-half-hour", "0 9 * * *", "2026-01-01T00:00:00.000Z", "Asia/Kolkata", []],
	["lord-howe-gap", "15 2 * * *", "2026-10-03T12:00:00.000Z", "Australia/Lord_Howe", ["dst-gap"]],
	["lord-howe-overlap", "45 1 * * *", "2026-04-04T12:00:00.000Z", "Australia/Lord_Howe", ["dst-overlap"]],
];

const REJECTED: [string, string][] = [
	["empty", ""],
	["three-parts", "* * *"],
	["eight-parts", "* * * * * * * *"],
	["minute-61", "61 * * * *"],
	["second-60", "60 * * * * *"],
	["hour-24", "0 24 * * *"],
	["day-32", "0 0 32 * *"],
	["day-0", "0 0 0 * *"],
	["dow-8", "* * * * 8"],
	["month-13", "0 0 1 13 *"],
	["year-0", "0 0 0 1 1 * 0"],
	["reversed-range", "5-1 * * * *"],
	["step-zero", "*/0 * * * *"],
	["step-too-large", "*/61 * * * *"],
	["step-nan", "*/x * * * *"],
	["step-missing-prefix", "/5 * * * *"],
	["step-numeric-prefix", "5/5 * * * *"],
	["range-step-zero", "0-10/0 * * * *"],
	["range-step-bad", "1-2-3/4 * * * *"],
	["range-three", "1-2-3 * * * *"],
	["range-lower-nan", "-5 * * * *"],
	["range-upper-nan", "5- * * * *"],
	["nth-out-of-range", "0 0 * * 5#6"],
	["nth-zero", "0 0 * * 5#0"],
	["nth-empty", "0 0 * * 5#"],
	["l-with-number", "0 0 L2 * *"],
	["lw-in-list", "0 0 LW,5 * *"],
	["l-empty-item", "0 0 L,,5 * *"],
	["illegal-characters", "0 0 * * MONDAY"],
	["illegal-minute", "a * * * *"],
	["name-not-alone", "0 0 * JANX *"],
	["empty-list-item", "0 1,,2 * * *"],
	["plus-empty", "0 0 * * +"],
	["w-outside-day", "0 0 * * 5W"],
	["w-in-range", "0 0 1-5W * *"],
	["w-with-step", "0 0 */5W * *"],
	["w-with-range-step", "0 0 1-5/2W * *"],
	["w-alone", "0 0 W * *"],
	["nearest-32", "0 0 32W * *"],
	["reboot", "@reboot"],
	["unknown-nickname", "@fortnightly"],
	["once-not-a-date", "12:30"],
	["once-offset-hour-only", "2026-06-01T10:00:00+02"],
	["once-offset-short-minute", "2026-06-01T10:00:00+02:0"],
	["once-offset-short-hour", "2026-06-01T10:00:00+2:00"],
	["once-offset-bad-minute", "2026-06-01T10:00:00+0260"],
	["once-offset-bad-hour", "2026-06-01T10:00:00+24:00"],
	["once-hour-only", "2026-06-01T10Z"],
	["once-t-space-before-offset", "2026-06-01T10:00:00 +02:00"],
	["once-t-space-before-z", "2026-06-01T10:00 Z"],
	["once-lower-t-space-before-z", "2026-06-01t10:00:00 Z"],
	["once-leading-spaces", "  2026-06-01T10:00:00Z"],
	["once-trailing-space", "2026-06-01T10:00:00Z "],
	["once-space-after-t", "2026-06-01T 10:00Z"],
	["once-z-then-text", "2026-06-01 10:00Zx"],
	["once-empty-fraction", "2026-06-01 10:00:00.Z"],
	["once-day-zero", "2026-06-00T10:00:00Z"],
	["once-day-32", "2026-02-32T10:00:00Z"],
	["once-hour-24-sub-milli-fraction", "2026-06-01T24:00:00.0001Z"],
];

function cronRow(name: string, expr: string, from: string, tz: string, tags: string[]): Row {
	const expect = withZone(tz, undefined, () => {
		try {
			return { ok: true, next: nextCronRun(expr, new Date(from)).toISOString() };
		} catch (error) {
			return { ok: false, error: (error as Error).message };
		}
	});
	return { name, expr, from, tz, tags, expect };
}

function cronRows(): Row[] {
	return [
		...CRON_CASES.map(([name, expr, from, tags]) => cronRow(name, expr, from, "UTC", tags)),
		...NEW_YORK.map(([name, expr, from, tags]) => cronRow(name, expr, from, "America/New_York", tags)),
		...OTHER_ZONES.map(([name, expr, from, tz, tags]) => cronRow(name, expr, from, tz, tags)),
		...REJECTED.map(([name, expr]) => cronRow(`rejected-${name}`, expr, NOW, "UTC", ["rejected"])),
	];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function backoffRows(): Row[] {
	return Array.from({ length: 11 }, (_, failures) => ({
		name: `failures-${failures}`,
		op: "backoff",
		failures,
		expect: exponentialBackoffMs(failures),
	}));
}

const ENV_PARSE_TEXTS: [string, string][] = [
	["pairs-comments-blanks", "# note\n\nA=1\r\n  B = two words \nC=\"quoted\"\nD='single'\nE=\"open\nF==x\n"],
	["repeated-key", "A=1\nA=2"],
	["empty-value", "A=\nB=''\n"],
	["mismatched-quotes", "A=\"x'\nB='y\""],
	["single-quote-char", "A='"],
	["only-comments", "# a\n# b\n"],
	["empty-text", ""],
	["crlf-lines", "A=1\r\nB=2\r\n"],
	["hash-inside-value", "A=x#y\n"],
	["indented-comment", "  # still a comment\nA=1"],
	["no-equals", "A=1\nnoequals"],
	["digit-first-key", "1BAD=x"],
	["empty-key", "# c\n\n=x"],
	["dash-in-key", "A=1\nB-C=2"],
	["space-in-key", "A B=1"],
];

const ENV_LOAD_CASES: [string, string, number][] = [
	["private-0600", "TOKEN=abc\nOTHER=\"two words\"\n", 0o600],
	["private-0400", "TOKEN=abc\n", 0o400],
	["group-readable-0640", "TOKEN=abc\n", 0o640],
	["world-readable-0644", "TOKEN=abc\n", 0o644],
	["group-writable-0660", "TOKEN=abc\n", 0o660],
	["world-only-0604", "TOKEN=abc\n", 0o604],
	["invalid-private", "A=1\nbroken\n", 0o600],
];

function envFileRows(): Row[] {
	const parse = ENV_PARSE_TEXTS.map(([name, text]) => {
		let expect: unknown;
		try {
			expect = { ok: true, env: parseEnvFile(text) };
		} catch (error) {
			expect = { ok: false, error: messageOf(error) };
		}
		return { name: `parse-${name}`, op: "parse", text, expect };
	});
	const load = ENV_LOAD_CASES.map(([name, text, mode]) =>
		scratch("env-file", (dir) => {
			const path = join(dir, "case.env");
			writeFileSync(path, text);
			chmodSync(path, mode);
			let expect: unknown;
			try {
				expect = { ok: true, env: loadEnvFile(path) };
			} catch (error) {
				expect = { ok: false, error: messageOf(error).replaceAll(path, "{path}") };
			}
			return { name: `load-${name}`, op: "load", text, mode, expect };
		}),
	);
	return [...parse, ...load];
}

type LauncherCase = {
	name: string;
	env: Record<string, string>;
	entry: Record<string, unknown>;
	envFile?: { text: string; mode: number };
	credentials?: Record<string, string>;
};

const BASE_ENV = { PATH: "/usr/bin:/bin", HOME: "/home/u", LANG: "C.UTF-8", TZ: "UTC" };
const LAUNCH_ENTRY = { continuous: true, argv: ["run"], cwd: "/srv/app" };
const ENV_FILE_REF = "$ENVFILE";

const LAUNCHER_CASES: LauncherCase[] = [
	{ name: "allowlist-only", env: { ...BASE_ENV, DG_DAEMON_NATIVE: "1", DG_PORT: "4100", AWS_SECRET_ACCESS_KEY: "leak" }, entry: LAUNCH_ENTRY },
	{ name: "allowlist-partial", env: { PATH: "/bin" }, entry: LAUNCH_ENTRY },
	{ name: "allowlist-empty-daemon", env: {}, entry: LAUNCH_ENTRY },
	{ name: "pass-env-set-and-unset", env: { PATH: "/bin", EDITOR: "vi" }, entry: { ...LAUNCH_ENTRY, passEnv: ["EDITOR", "MISSING", "EDITOR"] } },
	{ name: "pass-env-overrides-allowlist", env: { PATH: "/bin", HOME: "/h" }, entry: { ...LAUNCH_ENTRY, passEnv: ["HOME"] } },
	{
		name: "env-file-overrides-allowlist-and-pass-env",
		env: { PATH: "/usr/bin", SHARED: "passed" },
		entry: { ...LAUNCH_ENTRY, passEnv: ["SHARED"], envFile: ENV_FILE_REF },
		envFile: { text: "PATH=/from/file\nSHARED=file\nEXTRA=\"two words\"\n", mode: 0o600 },
	},
	{
		name: "credential-binding-overrides-env-file",
		env: { PATH: "/usr/bin" },
		entry: { ...LAUNCH_ENTRY, envFile: ENV_FILE_REF, grant: "github.com", credentials: ["api-key"], credentialEnv: { BOUND: "api-key", OTHER: "api-key" } },
		envFile: { text: "BOUND=file\nKEEP=1\n", mode: 0o600 },
		credentials: { "github.com/api-key": "from-credential" },
	},
	{
		name: "injected-keys-win-env-file-collisions",
		env: { PATH: "/usr/bin" },
		entry: { ...LAUNCH_ENTRY, envFile: ENV_FILE_REF },
		envFile: { text: "DG_SERVICE_LABEL=hijack\nDG_DAEMON_URL=http://evil\nDG_SERVICE_API=0\nDG_SERVICE_STATE_DIR=/etc\n", mode: 0o600 },
	},
	{ name: "grant-injects-prefix-and-file", env: { PATH: "/usr/bin" }, entry: { ...LAUNCH_ENTRY, grant: "github.com" } },
	{
		name: "no-grant-drops-grant-keys-from-env-file",
		env: { PATH: "/usr/bin" },
		entry: { ...LAUNCH_ENTRY, envFile: ENV_FILE_REF },
		envFile: { text: "DG_CREDENTIAL_GRANT_PREFIX=x\nDG_CREDENTIAL_GRANT_FILE=/etc/passwd\n", mode: 0o600 },
	},
	{
		name: "grant-keys-from-pass-env-are-dropped-without-a-grant",
		env: { PATH: "/usr/bin", DG_CREDENTIAL_GRANT_PREFIX: "x", DG_CREDENTIAL_GRANT_FILE: "/etc/passwd" },
		entry: { ...LAUNCH_ENTRY, passEnv: ["DG_CREDENTIAL_GRANT_PREFIX", "DG_CREDENTIAL_GRANT_FILE"] },
	},
	{ name: "dg-home-set", env: { PATH: "/bin", DG_HOME: "/dg-home" }, entry: LAUNCH_ENTRY },
	{ name: "dg-home-unset", env: { PATH: "/bin" }, entry: LAUNCH_ENTRY },
	{ name: "dg-home-empty-is-unset", env: { PATH: "/bin", DG_HOME: "" }, entry: LAUNCH_ENTRY },
	{
		name: "missing-credential",
		env: {},
		entry: { ...LAUNCH_ENTRY, grant: "github.com", credentials: ["api-key"], credentialEnv: { API_KEY: "api-key" } },
	},
	{
		name: "credential-with-nul",
		env: {},
		entry: { ...LAUNCH_ENTRY, grant: "github.com", credentials: ["api-key"], credentialEnv: { API_KEY: "api-key" } },
		credentials: { "github.com/api-key": "sec\0ret" },
	},
	{
		name: "env-file-bad-entry",
		env: {},
		entry: { ...LAUNCH_ENTRY, envFile: ENV_FILE_REF },
		envFile: { text: "A=1\nnot a pair\n", mode: 0o600 },
	},
	{
		name: "env-file-readable-by-others",
		env: {},
		entry: { ...LAUNCH_ENTRY, envFile: ENV_FILE_REF },
		envFile: { text: "A=1\n", mode: 0o644 },
	},
];

const FX_PATHS = {
	logDir: "/fx/logs",
	grantsDir: "/fx/grants",
	jobStateRoot: "/fx/jobs",
	jobsDir: "/fx/jobs-dir",
	jobSourcesPath: "/fx/sources.json",
};
const FX_DAEMON_URL = "http://127.0.0.1:4100";
const FX_JOB = "svc";

async function scratchAsync<T>(label: string, run: (dir: string) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), `dg-jobs-fixture-${label}-`));
	try {
		return await run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const DAEMON_ENV_KEYS = ["PATH", "HOME", "LANG", "TZ", "DG_HOME"];

function applyDaemonEnv(env: Record<string, string>, extra: readonly string[]): () => void {
	const keys = [...new Set([...DAEMON_ENV_KEYS, ...extra, ...Object.keys(env)])];
	const saved = keys.map((key): [string, string | undefined] => [key, process.env[key]]);
	for (const key of keys) {
		if (key in env) process.env[key] = env[key];
		else delete process.env[key];
	}
	return () => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
}

async function withDaemonEnvAsync<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
	const restore = applyDaemonEnv(env, []);
	try {
		return await run();
	} finally {
		restore();
	}
}

function withDaemonEnv<T>(env: Record<string, string>, extra: readonly string[], run: () => T): T {
	const restore = applyDaemonEnv(env, extra);
	try {
		return run();
	} finally {
		restore();
	}
}

function launcherRow(item: LauncherCase): Row {
	return scratch("launcher-env", (dir) => {
		const envFilePath = join(dir, "job.env");
		if (item.envFile) {
			writeFileSync(envFilePath, item.envFile.text);
			chmodSync(envFilePath, item.envFile.mode);
		}
		const entry = JSON.parse(JSON.stringify(item.entry).replaceAll(ENV_FILE_REF, envFilePath));
		const parsed = parseJobEntry(FX_JOB, entry);
		if (!parsed.ok) throw new Error(`launcher-env fixture ${item.name}: ${parsed.error}`);
		const warnings: string[] = [];
		let expect: Record<string, unknown>;
		try {
			const built = withDaemonEnv(item.env, (item.entry.passEnv as string[] | undefined) ?? [], () =>
				buildJobEnv(parsed, {
					paths: FX_PATHS,
					daemonUrl: () => FX_DAEMON_URL,
					logger: { warn: (text: string) => void warnings.push(text) },
					readCredential: (name) => item.credentials?.[name],
				}),
			);
			expect = { ok: true, env: Object.fromEntries(Object.entries(built).sort(([a], [b]) => (a < b ? -1 : 1))), warnings };
		} catch (error) {
			expect = { ok: false, error: messageOf(error).replaceAll(envFilePath, ENV_FILE_REF), warnings };
		}
		const { name: _label, ...rest } = item;
		return { name: item.name, op: "launcher-env", daemonEnv: item.env, entry: item.entry, envFile: rest.envFile ?? null, credentials: item.credentials ?? {}, expect };
	});
}

type FeedStep =
	| { op: "insert"; job: string; items: { fingerprint: string; title: string; meta?: string; url?: string }[] }
	| { op: "markRead"; job: string; fingerprint: string }
	| { op: "unread" }
	| { op: "prune"; limit: number };

const FEED_SCENARIOS: [string, string[], FeedStep[]][] = [
	[
		"same-fingerprint-twice-is-stored-once",
		["alpha"],
		[
			{ op: "insert", job: "alpha", items: [{ fingerprint: "a", title: "A" }, { fingerprint: "b", title: "B" }] },
			{ op: "insert", job: "alpha", items: [{ fingerprint: "b", title: "B again" }, { fingerprint: "c", title: "C" }] },
			{ op: "unread" },
		],
	],
	[
		"duplicate-inside-one-batch",
		["alpha"],
		[
			{ op: "insert", job: "alpha", items: [{ fingerprint: "a", title: "A" }, { fingerprint: "a", title: "A2" }, { fingerprint: "b", title: "B", meta: "m", url: "https://example.test/b" }] },
			{ op: "unread" },
		],
	],
	[
		"same-fingerprint-for-another-job-is-new",
		["alpha", "beta"],
		[
			{ op: "insert", job: "alpha", items: [{ fingerprint: "shared", title: "S" }] },
			{ op: "insert", job: "beta", items: [{ fingerprint: "shared", title: "S" }] },
			{ op: "unread" },
		],
	],
	[
		"unread-counts-omit-jobs-with-none",
		["alpha", "beta", "gamma"],
		[
			{ op: "insert", job: "alpha", items: [{ fingerprint: "a", title: "A" }, { fingerprint: "b", title: "B" }, { fingerprint: "c", title: "C" }] },
			{ op: "insert", job: "beta", items: [{ fingerprint: "x", title: "X" }] },
			{ op: "markRead", job: "alpha", fingerprint: "a" },
			{ op: "unread" },
			{ op: "markRead", job: "beta", fingerprint: "x" },
			{ op: "unread" },
		],
	],
	[
		"prune-keeps-the-newest-rows-of-each-job",
		["alpha", "beta"],
		[
			{ op: "insert", job: "alpha", items: ["a", "b", "c", "d", "e"].map((fingerprint) => ({ fingerprint, title: fingerprint })) },
			{ op: "insert", job: "beta", items: [{ fingerprint: "x", title: "X" }] },
			{ op: "prune", limit: 3 },
			{ op: "unread" },
			{ op: "prune", limit: 3 },
		],
	],
];

async function feedRow([name, labels, steps]: [string, string[], FeedStep[]]): Promise<Row> {
	const { ChatStore } = await import("../pkg/dg-daemon/src/store");
	const dir = mkdtempSync(join(tmpdir(), "dg-jobs-fixture-feed-"));
	const store = await ChatStore.open(resolveDgPaths({ env: { DG_HOME: dir } }), { env: { DG_KEY_SOURCE: "file" } });
	try {
		const ids = new Map(labels.map((label) => [label, store.insertJob({ label, argv: ["x"], cwd: "/tmp", intervalMs: 3_600_000 }).id]));
		const labelOf = new Map([...ids].map(([label, id]) => [id, label]));
		const idOf = (label: string): string => ids.get(label) as string;
		const remaining = (): Record<string, string[]> =>
			Object.fromEntries(
				labels.map((label) => [
					label,
					store
						.listFeedItems({ jobId: idOf(label), limit: 1000 })
						.map((item) => item.fingerprint)
						.reverse(),
				]),
			);
		const expect = steps.map((step) => {
			switch (step.op) {
				case "insert": {
					const result = store.insertFeedItems(idOf(step.job), step.items);
					return { inserted: result.inserted.map((item) => item.fingerprint), duplicates: result.duplicates };
				}
				case "markRead": {
					const item = store.listFeedItems({ jobId: idOf(step.job), limit: 1000 }).find((candidate) => candidate.fingerprint === step.fingerprint);
					return { marked: item ? store.markFeedItemRead(item.id) : false };
				}
				case "unread":
					return { counts: Object.fromEntries(Object.entries(store.countUnreadByJob()).map(([id, count]): [string, number] => [labelOf.get(id) as string, count]).sort(([x], [y]) => (x < y ? -1 : 1))) };
				case "prune":
					return { removed: store.pruneFeedItems(step.limit), remaining: remaining() };
			}
		});
		return { name, op: "feed", jobs: labels, steps, expect };
	} finally {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

const FEED_CHILD_FLAG = "--feed-rows";

function feedRowsFromChild(): Row[] {
	const run = Bun.spawnSync([process.execPath, import.meta.path, FEED_CHILD_FLAG], { stdout: "pipe", stderr: "pipe" });
	if (run.exitCode !== 0) throw new Error(`feed fixture child failed: ${run.stderr.toString()}`);
	return JSON.parse(run.stdout.toString()) as Row[];
}

if (import.meta.main && process.argv[2] === FEED_CHILD_FLAG) {
	process.stdout.write(JSON.stringify(await Promise.all(FEED_SCENARIOS.map(feedRow))));
}

type LimiterStep = { op: "claim"; name: string; now: number } | { op: "release"; name: string };

const LIMITER_SCENARIOS: [string, LimiterStep[]][] = [
	["first-claim-admitted", [{ op: "claim", name: "a/x", now: 1_000 }]],
	[
		"inside-window-refused-with-seconds-rounded-up",
		[
			{ op: "claim", name: "a/x", now: 0 },
			{ op: "release", name: "a/x" },
			{ op: "claim", name: "a/x", now: 5_000 },
			{ op: "claim", name: "a/x", now: 59_500 },
			{ op: "claim", name: "a/x", now: 59_999 },
		],
	],
	[
		"after-window-admitted",
		[
			{ op: "claim", name: "a/x", now: 0 },
			{ op: "release", name: "a/x" },
			{ op: "claim", name: "a/x", now: REFRESH_WINDOW_MS },
			{ op: "release", name: "a/x" },
			{ op: "claim", name: "a/x", now: REFRESH_WINDOW_MS + 1 },
		],
	],
	[
		"running-fetch-past-the-window-stays-refused-for-one-second",
		[
			{ op: "claim", name: "a/x", now: 0 },
			{ op: "claim", name: "a/x", now: 120_000 },
			{ op: "release", name: "a/x" },
			{ op: "claim", name: "a/x", now: 120_000 },
		],
	],
	[
		"finished-entries-past-the-window-are-purged",
		[
			{ op: "claim", name: "a/x", now: 0 },
			{ op: "release", name: "a/x" },
			{ op: "claim", name: "a/y", now: 61_000 },
		],
	],
	[
		"names-are-independent",
		[
			{ op: "claim", name: "a/x", now: 0 },
			{ op: "claim", name: "a/y", now: 0 },
			{ op: "claim", name: "a/x", now: 1 },
		],
	],
];

type AwsBehavior = { absent: true } | { code: number; stdout: string; stderr: string };

type RefreshCase = {
	name: string;
	record: boolean;
	key?: string;
	envFile?: string;
	aws: AwsBehavior;
	repeat?: number;
};

const REFRESH_NOW = 1_000_000;
const REFRESH_JOB = "svc";
const REFRESH_NAME = "a/x";
const found = (stdout: string): AwsBehavior => ({ code: 0, stdout, stderr: "" });

const REFRESH_CASES: RefreshCase[] = [
	{ name: "no-recorded-source", record: false, aws: found("s3cret\n") },
	{ name: "fetches-the-value", record: true, aws: found("s3cret\n") },
	{ name: "keyed-source-picks-the-property", record: true, key: "K", aws: found('{"K":"v"}\n') },
	{ name: "aws-not-installed", record: true, aws: { absent: true } },
	{ name: "aws-fails-with-stderr", record: true, aws: { code: 1, stdout: "ignored", stderr: "\n  AccessDenied: no\nsecond line\n" } },
	{ name: "aws-fails-silently", record: true, aws: { code: 7, stdout: "", stderr: "" } },
	{ name: "secret-has-no-text", record: true, aws: found("None\n") },
	{ name: "secret-is-empty", record: true, aws: found("") },
	{ name: "secret-is-not-json", record: true, key: "K", aws: found("not json at all") },
	{ name: "secret-has-no-key", record: true, key: "K", aws: found('{"N":"v"}') },
	{ name: "secret-key-is-empty", record: true, key: "K", aws: found('{"K":""}') },
	{ name: "secret-too-large-for-a-credential", record: true, aws: found("x".repeat(65_537)) },
	{ name: "env-file-cannot-be-read", record: true, envFile: "/fx/absent.env", aws: found("s3cret") },
	{ name: "second-request-inside-the-window", record: true, aws: found("s3cret"), repeat: 2 },
];

function sourceRecordText(key: string | undefined): string {
	return scratch("refresh-source", (dir) => {
		const paths = { jobsDir: dir, jobSourcesPath: join(dir, "sources.json") };
		writeSource(paths, "a", {
			kind: "path",
			path: "/srv/app",
			jobs: [REFRESH_JOB],
			credentials: { x: { source: { type: "aws-secretsmanager", secretId: "prod/x", region: "eu-west-1", ...(key === undefined ? {} : { key }) } } },
			setupDone: [REFRESH_JOB],
		});
		return readFileSync(paths.jobSourcesPath, "utf8");
	});
}

async function refreshCaseRow(item: RefreshCase): Promise<Row> {
	const entry = {
		continuous: true,
		argv: ["run"],
		cwd: "/srv",
		enabled: false,
		grant: "a",
		credentials: ["x"],
		...(item.envFile === undefined ? {} : { envFile: item.envFile }),
	};
	const parsed = parseJobEntry(REFRESH_JOB, entry);
	if (!parsed.ok) throw new Error(`refresh fixture ${item.name}: ${parsed.error}`);
	const sources = item.record ? sourceRecordText(item.key) : null;
	const expect = await scratchAsync("refresh", async (dir) => {
		const paths = { jobSourcesPath: join(dir, "sources.json"), jobStateRoot: join(dir, "jobs") };
		if (sources !== null) writeFileSync(paths.jobSourcesPath, sources);
		const limiter = createRefreshLimiter();
		const stored = new Map<string, string>();
		const store = {
			listCredentials: () => (stored.has(REFRESH_NAME) ? [{ name: REFRESH_NAME, updatedAt: "2026-01-01T00:00:00.000Z", meta: {} }] : []),
			setCredential: (name: string, value: string) => void stored.set(name, value),
		};
		const results: unknown[] = [];
		for (let attempt = 0; attempt < (item.repeat ?? 1); attempt++) {
			const result = await withDaemonEnvAsync({ PATH: "/fx/bin" }, () =>
				refreshCredential({
					paths,
					store: store as never,
					job: parsed,
					name: REFRESH_NAME,
					deps: {
						which: () => ("absent" in item.aws ? null : "/fx/bin/aws"),
						runSource: async () => {
							if ("absent" in item.aws) throw new Error("aws must not run");
							return item.aws;
						},
						now: () => REFRESH_NOW,
						limiter,
						logger: { warn: () => undefined },
					},
				}),
			);
			results.push(result.ok ? { ok: true } : { ok: false, status: result.status, error: result.error });
		}
		return results;
	});
	const aws = "absent" in item.aws ? { absent: true } : { code: item.aws.code, stdoutBase64: Buffer.from(item.aws.stdout).toString("base64"), stderrBase64: Buffer.from(item.aws.stderr).toString("base64") };
	return { name: item.name, op: "refresh", entry, sources, aws, repeat: item.repeat ?? 1, expect };
}

async function refreshRows(): Promise<Row[]> {
	const results: Row[] = [];
	for (const item of REFRESH_CASES) results.push(await refreshCaseRow(item));
	return [...results, ...limiterRows()];
}

function limiterRows(): Row[] {
	return LIMITER_SCENARIOS.map(([name, steps]) => {
		const limiter = createRefreshLimiter();
		const expect = steps.map((step) => {
			if (step.op === "release") {
				limiter.release(step.name);
				return { size: limiter.size() };
			}
			const retryAfter = limiter.claim(step.name, step.now);
			return { retryAfter: retryAfter ?? null, size: limiter.size() };
		});
		return { name, op: "limiter", windowMs: REFRESH_WINDOW_MS, steps, expect };
	});
}

async function jobsFiles(): Promise<Record<string, string>> {
	const feed = feedRowsFromChild();
	const rows: Record<Exclude<(typeof FOLDERS)[number], "launcher-env" | "refresh">, () => Row[]> = {
		config: configRows,
		declaration: declarationRows,
		manifest: manifestRows,
		sources: sourceRows,
		"setup-answers": setupRows,
		sanitize: () => SANITIZE_INPUTS.map(([name, input]) => ({ name, op: "text", input, expect: sanitize(input) })),
		parse: () =>
			FEED_TEXTS.map(([name, bytes]) => ({ name, op: "feed", stdoutBase64: bytes.toString("base64"), expect: asJson(parseFeedLines(bytes.toString("utf8"))) })),
		duration: durationRows,
		backoff: backoffRows,
		"env-file": envFileRows,
		feed: () => feed,
		idle: () =>
			IDLE_ROWS.map(([activeSessions, openConnections, enabledJobs, runningServices], index) => ({
				name: `idle-${index}`,
				op: "idle",
				activeSessions,
				openConnections,
				enabledJobs,
				runningServices,
				expect: isDaemonIdle(activeSessions, openConnections, enabledJobs, runningServices),
			})),
	};
	const files: Record<string, string> = {};
	for (const folder of Object.keys(rows) as (keyof typeof rows)[]) files[`jobs/${folder}/rows.json`] = fileText(rows[folder]());
	const cron = cronFiles();
	files["jobs/launcher-env/rows.json"] = fileText(LAUNCHER_CASES.map(launcherRow));
	files["jobs/refresh/rows.json"] = fileText(await refreshRows());
	return { ...files, ...cron };
}

export function cronFiles(): Record<string, string> {
	return { "cron/next-run.json": fileText(cronRows()) };
}

export const jobsArea: FixtureArea = {
	name: "jobs",
	dirs: [...FOLDERS.map((folder) => `jobs/${folder}`), "cron"],
	files: jobsFiles,
};
