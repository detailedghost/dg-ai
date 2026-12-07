import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { main } from "../src/main";
import { API_KEY, WEEK, attempt, backend, exactPlan, fullWeek, posted, run, workDir, writePlan } from "./clockout-fixtures";

let root: string;

beforeEach(() => {
	root = workDir();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("clockout config", () => {
	test("calls GET /user and uses its active workspace when workspace_id is empty", async () => {
		const state = backend({ entries: fullWeek() });
		await run("verify", { week: WEEK }, root, { state });

		expect(state.calls[0]?.path).toBe("/user");
		expect(state.calls.some((call) => call.path === "/workspaces/ws-1/user/user-1/time-entries")).toBe(true);
	});

	test("uses workspace_id from settings instead of the active workspace", async () => {
		const state = backend({ entries: fullWeek() });
		await run("verify", { week: WEEK }, root, { state, settings: { time_zone: "UTC", workspace_id: "ws-other" } });

		expect(state.calls.some((call) => call.path.startsWith("/workspaces/ws-other/"))).toBe(true);
	});

	test("builds the regional base URL from region", async () => {
		const state = backend({ entries: fullWeek() });
		await run("verify", { week: WEEK }, root, { state, settings: { time_zone: "UTC", region: "euc1" } });

		expect(state.calls.every((call) => call.url.startsWith("https://euc1.clockify.me/api/v1/"))).toBe(true);
	});

	test("uses the default host when region is empty", async () => {
		const state = backend({ entries: fullWeek() });
		await run("verify", { week: WEEK }, root, { state });

		expect(state.calls[0]?.url).toBe("https://api.clockify.me/api/v1/user");
	});

	for (const region of ["euc1.example.com", "euc1/evil", "user@host", "euc1:8443", "EUC1", "-euc1", "euc1-"]) {
		test(`refuses region ${region} before any request`, async () => {
			const { error, state } = await attempt("verify", { week: WEEK }, root, { settings: { time_zone: "UTC", region } });

			expect(error?.message).toContain("region");
			expect(state.calls).toEqual([]);
		});
	}

	test("fails with the next steps when api_key is missing", async () => {
		const { error, state } = await attempt("verify", { week: WEEK }, root, { withKey: false });

		expect(error?.message).toContain("dg credentials set <name>");
		expect(error?.message).toContain("dg config set plugins.clockout.settings.api_key --credential <name>");
		expect(state.calls).toEqual([]);
	});

	test("fails when the stored credential has no value", async () => {
		const { error, state } = await attempt("verify", { week: WEEK }, root, { deps: { resolveSecret: async () => undefined } });

		expect(error?.message).toContain("dg credentials set clockify-test");
		expect(error?.message).not.toContain(API_KEY);
		expect(state.calls).toEqual([]);
	});

	test("sends the key only in the X-Api-Key header and refuses redirects", async () => {
		const state = backend({ entries: fullWeek() });
		await run("verify", { week: WEEK }, root, { state });

		for (const call of state.calls) {
			expect(call.headers["X-Api-Key"]).toBe(API_KEY);
			expect(call.redirect).toBe("error");
			expect(call.url).not.toContain(API_KEY);
		}
	});

	test("rejects an unknown time zone", async () => {
		const { error } = await attempt("verify", { week: WEEK, timeZone: "Mars/Olympus" }, root);

		expect(error?.message).toContain("unknown time zone");
	});

	test("the --time-zone option overrides the plan and settings", async () => {
		const planFile = writePlan(root, exactPlan({ timeZone: "Europe/Berlin" }));
		const state = backend({ entries: [] });
		const { out } = await run("preview", { plan: planFile, timeZone: "UTC" }, root, { state, settings: { time_zone: "Europe/Berlin" } });

		expect((out[0] as { timeZone: string }).timeZone).toBe("UTC");
	});

	test("refuses a plaintext api_key through dg config set", async () => {
		const realOut = process.stdout.write;
		const realErr = process.stderr.write;
		const realConsoleError = console.error;
		const realHome = process.env.DG_HOME;
		const err: string[] = [];
		process.env.DG_HOME = `${root}/dg`;
		process.stdout.write = (() => true) as typeof process.stdout.write;
		process.stderr.write = ((chunk: string | Uint8Array) => (err.push(String(chunk)), true)) as typeof process.stderr.write;
		console.error = (...parts: unknown[]) => void err.push(`${parts.join(" ")}\n`);
		try {
			const code = await main(["config", "set", "plugins.clockout.settings.api_key", "plain-text-key"]);
			expect(code).toBe(1);
		} finally {
			process.stdout.write = realOut;
			process.stderr.write = realErr;
			console.error = realConsoleError;
			if (realHome === undefined) delete process.env.DG_HOME;
			else process.env.DG_HOME = realHome;
		}
		expect(err.join("")).toContain("credential reference");
		expect(err.join("")).not.toContain("plain-text-key");
	});
});

describe("clockout week", () => {
	test("prints the last completed workweek without a credential or a request", async () => {
		const { out, state } = await run("week", { today: "2026-03-18" }, root, { withKey: false });

		expect(out[0]).toEqual({
			weekStart: "2026-03-09",
			weekEnd: "2026-03-13",
			dates: ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"],
			timeZone: "UTC",
		});
		expect(state.calls).toEqual([]);
	});

	test("uses the effective time zone for today", async () => {
		const now = () => new Date("2026-03-13T23:30:00Z");
		const berlin = await run("week", { timeZone: "Europe/Berlin" }, root, { withKey: false, deps: { now } });
		const utc = await run("week", {}, root, { withKey: false, deps: { now } });

		expect((berlin.out[0] as { weekStart: string }).weekStart).toBe("2026-03-09");
		expect((utc.out[0] as { weekStart: string }).weekStart).toBe("2026-03-02");
	});
});

describe("clockout confirm gate", () => {
	test("apply without --confirm makes no request", async () => {
		const planFile = writePlan(root, exactPlan());
		const { error, state } = await attempt("apply", { plan: planFile }, root);

		expect(error?.message).toContain("--confirm");
		expect(state.calls).toEqual([]);
	});

	test("submit without --confirm makes no request", async () => {
		const { error, state } = await attempt("submit", { week: WEEK }, root, { state: backend({ entries: fullWeek() }) });

		expect(error?.message).toContain("--confirm");
		expect(posted(state)).toEqual([]);
		expect(state.calls).toEqual([]);
	});
});
