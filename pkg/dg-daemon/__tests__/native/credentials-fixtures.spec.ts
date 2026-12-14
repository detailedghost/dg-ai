import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { credentialsArea } from "../../../../scripts/daemon-credentials-fixtures";
import { APPROVAL_KEY_REFUSED, NOT_ALLOWED } from "../../src/server/credentials";

type Step = { request: { operation: string }; socket?: string; expect: { ok: boolean; error?: string; value?: unknown } };
type Fixture = { scenarios: { name: string; steps: Step[] }[] };

const OPERATIONS = ["set", "get", "list", "delete", "grant", "revoke", "grant-list", "intake", "approval-sign", "approval-verify", "exec"];
const SEALED_GET = "Credentials under pw/ are never returned; use dg credentials exec to run a command with them.";
const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "daemon-fixtures.ts");

const fixture = JSON.parse(readFileSync(join(DAEMON_FIXTURE_DIR, "credentials", "frames.json"), "utf8")) as Fixture;
const steps = fixture.scenarios.flatMap((scenario) => scenario.steps);

describe("the credentials fixture area", () => {
	it("owns the credentials directory with frames.json and the interop seed", () => {
		expect(credentialsArea.name).toBe("credentials");
		expect(credentialsArea.dirs).toEqual(["credentials"]);
	});

	it("holds a row for every operation and every socket kind", () => {
		expect(new Set(steps.map((step) => step.request.operation))).toEqual(new Set([...OPERATIONS, "shout"]));
		const kinds = new Set(steps.map((step) => step.socket ?? "session"));
		for (const kind of ["session", "extension", "localPage", "none"]) expect(kinds.has(kind)).toBe(true);
		expect([...kinds].some((kind) => kind.startsWith("grant:"))).toBe(true);
	});

	it("records the Bun access texts for the refusal rows", () => {
		const errors = new Set(steps.map((step) => step.expect.error));
		for (const text of [NOT_ALLOWED, APPROVAL_KEY_REFUSED, SEALED_GET]) expect(errors.has(text)).toBe(true);
	});

	it("holds only placeholders for times, paths, urls and keys in the expectations", () => {
		const rows = steps.filter((step) => step.expect.ok && step.expect.value !== null && typeof step.expect.value === "object").map((step) => JSON.stringify(step.expect.value));
		const stamped = rows.filter((row) => /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"[^}]*$/.test(row) && row.includes("updatedAt") && !row.includes("@@time@@"));

		expect(stamped).toEqual([]);
		expect(JSON.stringify(steps.map((step) => step.expect))).not.toMatch(/[0-9a-f]{64}/);
	});

	it("matches a fresh recording from a Bun daemon", async () => {
		const child = Bun.spawn([process.execPath, SCRIPT, "--check"], { stdout: "pipe", stderr: "pipe" });
		const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);

		expect({ code, stderr: stderr.slice(0, 400) }).toEqual({ code: 0, stderr: expect.any(String) });
	}, 900_000);
});
