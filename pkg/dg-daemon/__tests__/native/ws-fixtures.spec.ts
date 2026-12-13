import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_MAX_MESSAGE_BODY_BYTES, CHAT_MAX_PAYLOAD_BYTES } from "@dg/common";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { wsArea } from "../../../../scripts/daemon-ws-fixtures";
import { HISTORY_TAIL_ROW_LIMIT } from "../../src/server/frame-handlers";
import { type Manifest, type Scenario, type Step, WS_FILES } from "./ws-transcript";

const REQUIRED = [
	"upgrade-pin-moz-origin",
	"upgrade-pin-chrome-origin",
	"upgrade-chrome-origin-not-constant",
	"upgrade-stale-chrome-pin-rewritten",
	"upgrade-pin-mismatch",
	"upgrade-foreign-host-refused",
	"upgrade-local-page",
	"upgrade-get-without-upgrade",
	"connect-accepted",
	"connect-protocol-mismatch",
	"connect-non-integer-protocol-version",
	"connect-invalid-session",
	"connect-pins-origin-after-handshake",
	"connect-pw-ext-verb-limits",
	"connect-empty-extension-version",
	"link-ready-extension-peer",
	"link-ready-page-and-stale-pin",
	"frame-before-link-ready",
	"session-adopt-on-start",
	"start-extension-linked-false",
	"user-message-ack",
	"user-message-body-too-large",
	"history-request-order",
	"session-close-page",
	"session-close-unknown",
	"session-disconnect-ws",
	"config-frames",
	"session-create-on-ws",
	"keepalive-no-reply",
	"protocol-mismatch-and-unknown-type",
	"later-slice-frames",
	"session-closed-sigterm",
	"session-closed-other-reason",
	"session-list-on-change",
	"invalid-frame-budget-malformed-json",
	"invalid-frame-budget-error-frames",
	"payload-over-chat-max",
	"payload-over-host-cap",
	"history-request-limit-and-cut",
];
const LATER_SLICE_TYPES = ["cli-recv", "cli-credentials-request", "pw-ext-credential-store", "pw-ext-credential-read", "inbox-browser-result", "command-invocation", "overwatch-open-result"];
const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "daemon-fixtures.ts");
const FOLDER = join(DAEMON_FIXTURE_DIR, "ws");
const NATIVE = (process.env.DG_DAEMON_TEST_BIN ?? "") !== "";

const read = <T>(name: string): T => JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as T;
const scenarios = (): Scenario[] => WS_FILES.flatMap((file) => read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios);
const stepsOf = (name: string): Step[] => scenarios().find((scenario) => scenario.name === name)?.steps ?? [];

let copy: string;

beforeEach(() => {
	copy = mkdtempSync(join(tmpdir(), "dg-ws-fixture-"));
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

describe("the ws fixture area", () => {
	it("owns the ws directory and writes the manifest and the six transcript files", async () => {
		expect(wsArea.name).toBe("ws");
		expect(wsArea.dirs).toEqual(["ws"]);
		expect(Object.keys(await wsArea.files()).sort()).toEqual(["manifest", ...WS_FILES].map((name) => `ws/${name}.json`).sort());
	}, 600_000);

	it.skipIf(NATIVE)("matches the files on disk, so the Bun server and the transcripts agree", async () => {
		const generated = await wsArea.files();

		for (const [name, text] of Object.entries(generated)) {
			expect(readFileSync(join(DAEMON_FIXTURE_DIR, name), "utf8")).toBe(text);
		}
	}, 600_000);
});

describe("the recorded ws transcripts", () => {
	it("list every required scenario exactly once and map each file to its names", () => {
		const manifest = read<Manifest>("manifest.json");
		const names = scenarios().map((scenario) => scenario.name);

		expect(new Set(names).size).toBe(names.length);
		for (const required of REQUIRED) expect(names).toContain(required);
		expect([...manifest.required].sort()).toEqual([...REQUIRED].sort());
		expect(Object.keys(manifest.files).sort()).toEqual([...WS_FILES].sort());
		for (const file of WS_FILES) {
			expect(manifest.files[file]).toEqual(read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios.map((scenario) => scenario.name));
		}
	});

	it("pin the limits to the constants of the Bun daemon", () => {
		const { limits } = read<Manifest>("manifest.json");

		expect(limits.historyTailRowLimit).toBe(HISTORY_TAIL_ROW_LIMIT);
		expect(limits.chatMaxPayloadBytes).toBe(CHAT_MAX_PAYLOAD_BYTES);
		expect(limits.chatMaxMessageBodyBytes).toBe(CHAT_MAX_MESSAGE_BODY_BYTES);
		expect(limits.payloadHeadroomBytes).toBe(4096);
		expect(limits.invalidFrameBudget).toBe(10);
		expect(limits.agentGoneDelayMs).toBe(100);
	});

	it("give each scenario a seed, a clock start and named steps of at most 40 characters", () => {
		for (const scenario of scenarios()) {
			expect(Number.isInteger(scenario.randomSeed)).toBe(true);
			expect(Number.isNaN(Date.parse(scenario.clockStart))).toBe(false);
			expect(scenario.steps.length).toBeGreaterThan(0);
			expect(scenario.name.length).toBeLessThanOrEqual(40);
		}
	});

	it("never record a raw session id, token, daemon id, owner token or port", () => {
		const text = WS_FILES.map((file) => readFileSync(join(FOLDER, `${file}.json`), "utf8")).join("\n");

		expect(text).not.toMatch(/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/);
		expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
		expect(text).not.toMatch(/127\.0\.0\.1:\d{4,5}(?!\d)/);
	});

	it("keep every advance step at 250 ms or less", () => {
		for (const scenario of scenarios()) {
			for (const step of scenario.steps) if (step.op === "advance") expect(step.ms).toBeLessThanOrEqual(250);
		}
	});

	it("show the eleventh invalid frame closing with 1008 and a handler budget of ten", () => {
		for (const name of ["invalid-frame-budget-malformed-json", "invalid-frame-budget-error-frames"]) {
			const steps = stepsOf(name);
			const sends = steps.filter((step) => step.op === "send");
			const close = steps.find((step) => step.op === "expectClose");

			expect(sends.length).toBe(11);
			expect(close).toMatchObject({ op: "expectClose", code: 1008, reason: "invalid frame budget exceeded" });
		}
	});

	it("show a raw payload of CHAT_MAX_PAYLOAD_BYTES + 1 bytes and the host cap row", () => {
		const over = stepsOf("payload-over-chat-max").find((step) => step.op === "send" && "text" in step);
		const host = stepsOf("payload-over-host-cap").find((step) => step.op === "send" && "text" in step);

		expect(over).toMatchObject({ text: `@@repeat:${CHAT_MAX_PAYLOAD_BYTES + 1}:a@@` });
		expect(host).toMatchObject({ text: `@@repeat:${CHAT_MAX_PAYLOAD_BYTES + 4096 + 1}:a@@` });
		expect(stepsOf("payload-over-host-cap").some((step) => step.op === "expectClose" && Number.isInteger(step.code))).toBe(true);
	});

	it("mark each later-slice frame row with its slice and the not-actionable error", () => {
		const steps = stepsOf("later-slice-frames");
		const sends = steps.filter((step) => step.op === "send" && step.pendingSlice !== undefined) as Array<Extract<Step, { op: "send"; frame: Record<string, unknown> }>>;

		expect(sends.map((step) => step.frame.type).sort()).toEqual([...LATER_SLICE_TYPES].sort());
		for (const send of sends) {
			expect(send.pendingSlice).toBeGreaterThanOrEqual(9);
			const expectation = steps[steps.indexOf(send) + 1] as Extract<Step, { op: "expect" }>;
			expect(expectation.op).toBe("expect");
			expect(expectation.pendingSlice).toBe(send.pendingSlice);
			expect(expectation.frame).toMatchObject({ type: "error", message: `frame type "${String(send.frame.type)}" is not actionable inbound` });
		}
	});

	it("seed the history cut with multi-byte bodies that straddle the payload budget", () => {
		const scenario = scenarios().find((candidate) => candidate.name === "history-request-limit-and-cut");
		const seeds = scenario?.seed?.userMessages ?? [];

		expect(seeds.length).toBeGreaterThan(0);
		expect(seeds.some((seed) => /[^\u0000-\u007f]/.test(seed.body))).toBe(true);
		expect(seeds.reduce((sum, seed) => sum + seed.count, 0)).toBeGreaterThan(4);
	});

	it("cover each extension origin row of the upgrade", () => {
		const opens = (name: string) => stepsOf(name).filter((step) => step.op === "open") as Array<Extract<Step, { op: "open" }>>;

		expect(opens("upgrade-pin-moz-origin")[0]?.expect.status).toBe(101);
		expect(opens("upgrade-pin-chrome-origin")[0]?.expect.status).toBe(101);
		expect(opens("upgrade-chrome-origin-not-constant")[0]).toMatchObject({ expect: { status: 400, nosniff: true } });
		expect(opens("upgrade-pin-mismatch")[0]).toMatchObject({ expect: { status: 400, nosniff: true } });
		expect(opens("upgrade-pin-mismatch")[0]?.expect.text).toContain("does not match the pinned extension origin");
	});
});

describe("bun scripts/daemon-fixtures.ts --check for the ws area", () => {
	it.skipIf(NATIVE)("exits 0 on the fixtures as they are", async () => {
		const result = await check(copy);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("daemon fixtures up to date");
	}, 900_000);

	it("exits 1 when a recorded frame no longer matches the Bun server", async () => {
		const file = join(copy, "ws", "frames.json");
		const fixture = JSON.parse(readFileSync(file, "utf8")) as { scenarios: Scenario[] };
		const ack = fixture.scenarios.find((scenario) => scenario.name === "user-message-ack");
		const frame = ack?.steps.find((step) => step.op === "expect") as Extract<Step, { op: "expect" }> | undefined;
		if (frame) frame.frame = { ...frame.frame, type: "changed" };
		writeFileSync(file, `${JSON.stringify(fixture, null, "\t")}\n`);

		const result = await check(copy);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("stale fixtures");
		expect(result.stderr).toContain("frames.json");
	}, 900_000);

	it("exits 1 when the ws directory is missing, so the area is registered", async () => {
		rmSync(join(copy, "ws"), { recursive: true, force: true });

		const result = await check(copy);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("ws");
	}, 900_000);
});
