import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { httpArea } from "../../../../scripts/daemon-http-fixtures";

type Step = {
	name: string;
	request: { method: string; path: string; headers: Record<string, string>; body?: string; times?: number };
	response: { status: number; headers: Record<string, string | null>; body: Record<string, unknown> };
	bind?: Record<string, string>;
};
type Scenario = { name: string; env?: Record<string, string>; config?: Record<string, unknown>; steps: Step[] };
type Manifest = { listedHeaders: string[]; required: string[]; files: Record<string, string[]> };

const FILES = ["start", "attach", "chat-code", "sessions", "guards", "pages", "routes"];
const LISTED = ["content-type", "x-content-type-options", "x-frame-options", "cache-control", "content-security-policy"];
const REQUIRED = [
	"start-ok",
	"start-parser-texts",
	"start-capacity-429",
	"start-owner-before-capacity",
	"attach-branches",
	"attach-limiter",
	"chat-code-bearer",
	"chat-code-owner",
	"chat-exchange-limiter",
	"page-codes-cap-17",
	"sessions-clear-owner",
	"sessions-clear-pinned-origin",
	"sessions-clear-unpinned",
	"sessions-local",
	"guards-host",
	"guards-owner",
	"local-pages",
	"not-found",
	"pair-404",
	"status-ok",
];
const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "daemon-fixtures.ts");
const FOLDER = join(DAEMON_FIXTURE_DIR, "http");

const read = <T>(name: string): T => JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as T;
const scenarios = (): Scenario[] => FILES.flatMap((file) => read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios);

let copy: string;

beforeEach(() => {
	copy = mkdtempSync(join(tmpdir(), "dg-http-fixture-"));
	cpSync(DAEMON_FIXTURE_DIR, copy, { recursive: true });
});

afterEach(() => {
	rmSync(copy, { recursive: true, force: true });
});

async function check(dir: string): Promise<{ code: number; stderr: string; stdout: string }> {
	const child = Bun.spawn([process.execPath, SCRIPT, "--check", "--dir", dir], { stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	return { code, stderr, stdout };
}

describe("the http fixture area", () => {
	it("owns the http directory and writes the manifest and the seven scenario files", async () => {
		expect(httpArea.name).toBe("http");
		expect(httpArea.dirs).toEqual(["http"]);
		expect(Object.keys(await httpArea.files()).sort()).toEqual(["manifest", ...FILES].map((name) => `http/${name}.json`).sort());
	}, 180_000);

	it("matches the files on disk, so the Bun server and the fixtures agree", async () => {
		const generated = await httpArea.files();

		for (const [name, text] of Object.entries(generated)) {
			expect(readFileSync(join(DAEMON_FIXTURE_DIR, name), "utf8")).toBe(text);
		}
	}, 180_000);
});

describe("the recorded http scenarios", () => {
	it("list the five headers and every required scenario exactly once", () => {
		const manifest = read<Manifest>("manifest.json");
		const names = scenarios().map((scenario) => scenario.name);

		expect(manifest.listedHeaders).toEqual(LISTED);
		expect(new Set(names).size).toBe(names.length);
		for (const required of REQUIRED) expect(names).toContain(required);
		expect([...manifest.required].sort()).toEqual([...REQUIRED].sort());
		expect(Object.keys(manifest.files).sort()).toEqual([...FILES].sort());
	});

	it("keep the five header keys on every answer except a bare 404 and name each step once", () => {
		for (const scenario of scenarios()) {
			expect(scenario.steps.length).toBeGreaterThan(0);
			expect(new Set(scenario.steps.map((step) => step.name)).size).toBe(scenario.steps.length);
			for (const step of scenario.steps) expect(step.name.length).toBeLessThanOrEqual(40);
			for (const step of scenario.steps) {
				const { status, headers } = step.response;
				if (status === 404 && Object.keys(headers).length === 0) continue;
				expect(Object.keys(headers).sort()).toEqual([...LISTED].sort());
			}
		}
	});

	it("never record a raw session id, token, page code, owner token or port", () => {
		const text = FILES.map((file) => readFileSync(join(FOLDER, `${file}.json`), "utf8")).join("\n");

		expect(text).not.toMatch(/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/);
		expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
		expect(text).not.toMatch(/127\.0\.0\.1:\d{4,5}(?!\d)/);
	});

	it("cover the 17th page code, the exchange and attach limiters and each credential of /sessions/clear", () => {
		const byName = new Map(scenarios().map((scenario) => [scenario.name, scenario]));
		const mints = byName.get("page-codes-cap-17")?.steps.filter((step) => step.request.path === "/chat/code") ?? [];
		const exchange = byName.get("chat-exchange-limiter")?.steps ?? [];
		const attach = byName.get("attach-limiter")?.steps ?? [];

		expect(mints.length).toBe(17);
		expect(exchange.some((step) => step.response.status === 429)).toBe(true);
		expect(attach.some((step) => step.response.status === 429)).toBe(true);
		expect(byName.get("sessions-clear-owner")?.steps.some((step) => step.request.path === "/sessions/clear")).toBe(true);
		expect(byName.get("sessions-clear-pinned-origin")?.config).toBeDefined();
		expect(byName.get("start-capacity-429")?.env?.DG_MAX_SESSIONS).toBeDefined();
	});

	it("record the 404 rows of /pair, /pair/offer and /pair/claim", () => {
		const paths = scenarios()
			.find((scenario) => scenario.name === "pair-404")
			?.steps.map((step) => step.request.path);

		expect(paths).toEqual(expect.arrayContaining(["/pair", "/pair/offer", "/pair/claim"]));
	});
});

describe("bun scripts/daemon-fixtures.ts --check for the http area", () => {
	it("exits 0 on the fixtures as they are", async () => {
		const result = await check(copy);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("daemon fixtures up to date");
	}, 240_000);

	it("exits 1 when a recorded status no longer matches the Bun server", async () => {
		const file = join(copy, "http", "start.json");
		const fixture = JSON.parse(readFileSync(file, "utf8")) as { scenarios: Scenario[] };
		const first = fixture.scenarios[0]?.steps[0];
		if (first) first.response.status += 1;
		writeFileSync(file, `${JSON.stringify(fixture, null, "\t")}\n`);

		const result = await check(copy);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("stale fixtures");
		expect(result.stderr).toContain("start.json");
	}, 240_000);

	it("exits 1 when the http directory is missing, so the area is registered", async () => {
		rmSync(join(copy, "http"), { recursive: true, force: true });

		const result = await check(copy);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("http");
	}, 240_000);
});
