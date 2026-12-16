import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CHAT_JOBS_PATH } from "@dg/common";
import { freshTempDir } from "../utils/daemon-harness";
import { type FakeDaemon, startFakeDaemon } from "./job-cli-helpers";
import { type AwsAnswer, type CliBox, cliSandbox } from "./job-cli-sandbox";
import {
	credentialJob,
	everything,
	gitRecord,
	noValue,
	type Stored,
	VALUE_A,
	VALUE_B,
	VALUE_C,
} from "./job-setup-kit";

setDefaultTimeout(30_000);

const box = cliSandbox(["tool", "sh"]);
const daemons: FakeDaemon[] = [];
afterEach(async () => {
	for (const daemon of daemons.splice(0)) daemon.stop();
	await box.cleanup();
});

const SOURCE = { type: "aws-secretsmanager", secretId: "prod/api", region: "us-east-1", profile: "p" };

type SetCall = { name: string; value: string; meta: unknown };

type RigOptions = {
	stored?: Stored[];
	grant?: string;
	running?: string[];
	aws?: Record<string, AwsAnswer>;
	marks?: Record<string, unknown>;
};

/** A DG_HOME with job x, a source record, a fake aws on PATH and a fake daemon that serves the credential route. */
function rigFor(options: RigOptions, details: Record<string, unknown>) {
	const sb: CliBox = box.create({
		x: credentialJob(freshTempDir("job-cwd"), { credentials: ["api", "metrics", "errors"], grant: "x" }),
	});
	mkdirSync(dirname(sb.paths.jobSourcesPath), { recursive: true });
	writeFileSync(
		sb.paths.jobSourcesPath,
		JSON.stringify(gitRecord(["x"], details, options.marks ?? { prefixAccepted: true })),
		{ mode: 0o600 },
	);
	if (options.aws) sb.fakeAws(options.aws);
	const stored = [...(options.stored ?? [])];
	const sets: SetCall[] = [];
	const calls = { rotateGrant: 0 };
	let grant = options.grant ?? "missing";
	const running = new Set(options.running ?? []);
	const daemon = startFakeDaemon(sb.dgHome, async (method, path, request) => {
		if (method === "GET" && path === CHAT_JOBS_PATH) {
			const live = running.has("x");
			return Response.json({
				instanceId: "i",
				jobs: [{ label: "x", state: live ? "running" : "stopped", pid: live ? 4242 : null, restarts: 0, logFile: "/log" }],
			});
		}
		if (method === "POST" && path === `${CHAT_JOBS_PATH}/x/credentials`) {
			const body = (await request.json()) as { operation: string; name: string; value: string; meta: unknown };
			switch (body.operation) {
				case "status":
					return Response.json({
						prefix: "x",
						grant,
						credentials: stored.map((entry) => ({
							name: entry.name,
							meta: entry.meta ?? {},
							updatedAt: entry.updatedAt ?? "2026-01-02T03:04:05.000Z",
						})),
					});
				case "set":
					sets.push({ name: body.name, value: body.value, meta: body.meta });
					return Response.json({ ok: true });
				case "ensure-grant":
					grant = "ok";
					return Response.json({ created: true, path: "/token" });
				case "rotate-grant":
					calls.rotateGrant++;
					return Response.json({ path: "/token" });
			}
		}
		return new Response("not found", { status: 404 });
	});
	daemons.push(daemon);
	return { sb, sets, calls, run: (args: string[]) => sb.run(args) };
}

const both = { api: { source: SOURCE }, metrics: { source: { ...SOURCE, secretId: "prod/m" } } };
const answer = (stdout: string): AwsAnswer => ({ code: 0, stdout, stderr: "" });
const secretIds = (sb: CliBox) => sb.awsCalls().map((argv) => argv[argv.indexOf("--secret-id") + 1]);

describe("job setup --refresh", () => {
	it("fetches each credential with a source, stores each, asks nothing and needs no terminal", async () => {
		const rig = rigFor(
			{
				stored: [
					{ name: "x/api", meta: { site: "s", expiresAt: "2001-01-01T00:00:00Z", provider: "old" } },
					{ name: "x/metrics" },
					{ name: "x/errors" },
				],
				grant: "ok",
				running: ["x"],
				aws: { "prod/api": answer(`${VALUE_A}\n`), "prod/m": answer(`${VALUE_B}\n`) },
			},
			both,
		);

		const result = await rig.run(["setup", "x", "--refresh"]);

		expect(result.code).toBe(0);
		expect(secretIds(rig.sb)).toEqual(["prod/api", "prod/m"]);
		expect(`${result.stdout}${result.stderr}`).not.toContain("[y/N]");
		expect(rig.sets.map((call) => [call.name, call.value])).toEqual([
			["x/api", VALUE_A],
			["x/metrics", VALUE_B],
		]);
		expect(rig.sets[0].meta).toEqual({
			site: "s",
			provider: "aws-secretsmanager",
			createdBy: "dg job setup",
		});
		expect(result.stdout).toContain("refreshed api, metrics");
		expect(result.stdout).toContain("next: dg job restart x");
		expect(rig.calls.rotateGrant).toBe(0);
		noValue(everything(result));
	});

	it("gives aws the secret id, the region and the profile of the source", async () => {
		const rig = rigFor({ grant: "ok", aws: { "prod/api": answer(VALUE_A) } }, { api: { source: SOURCE } });

		await rig.run(["setup", "x", "--refresh"]);

		expect(rig.sb.awsCalls()).toEqual([
			[
				"secretsmanager",
				"get-secret-value",
				"--secret-id",
				"prod/api",
				"--region",
				"us-east-1",
				"--profile",
				"p",
				"--query",
				"SecretString",
				"--output",
				"text",
			],
		]);
	});

	it("changes no credential that has no source", async () => {
		const rig = rigFor(
			{ stored: [{ name: "x/errors" }], aws: { "prod/api": answer(VALUE_C) } },
			{ api: { source: SOURCE } },
		);

		await rig.run(["setup", "x", "--refresh"]);

		expect(rig.sets.map((call) => call.name)).toEqual(["x/api"]);
	});

	it("stores nothing when one of two fetches fails and prints the line and the hint", async () => {
		const rig = rigFor(
			{
				aws: {
					"prod/api": answer(VALUE_A),
					"prod/m": { code: 255, stdout: "", stderr: "Token has expired" },
				},
			},
			both,
		);

		const result = await rig.run(["setup", "x", "--refresh"]);

		expect(result.code).toBe(1);
		expect(rig.sets).toEqual([]);
		expect(result.stderr).toContain("job setup: aws failed for metrics: Token has expired");
		expect(result.stderr).toContain("hint: aws sso login --profile p");
		noValue(everything(result));
	});

	it("exits 1 for a job that has no credential with a source", async () => {
		const rig = rigFor({}, {});

		const result = await rig.run(["setup", "x", "--refresh"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			'job setup: no credential of job "x" has a source — run dg job setup x to enter a value',
		);
		expect(rig.sets).toEqual([]);
	});

	it("exits 1 with the not installed line when aws is missing", async () => {
		const rig = rigFor({}, both);

		const result = await rig.run(["setup", "x", "--refresh"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("job setup: aws is not installed — it is necessary for api");
		expect(rig.sb.awsCalls()).toEqual([]);
	});

	it("is not combined with --rotate-token", async () => {
		const rig = rigFor({ aws: { "prod/api": answer(VALUE_A), "prod/m": answer(VALUE_B) } }, both);

		const result = await rig.run(["setup", "x", "--rotate-token", "--refresh"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("job setup: give --refresh alone");
		expect(rig.sb.awsCalls()).toEqual([]);
	});

	it("exits 1 with no terminal and stores nothing when the prefix holds credentials and has no mark", async () => {
		const rig = rigFor(
			{ stored: [{ name: "x/other" }], grant: "ok", aws: { "prod/api": answer(VALUE_A) }, marks: {} },
			{ api: { source: SOURCE } },
		);

		const result = await rig.run(["setup", "x", "--refresh"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("the prefix x/ holds credentials");
		expect(rig.sets).toEqual([]);
		expect(rig.sb.awsCalls()).toEqual([]);
	});
});
