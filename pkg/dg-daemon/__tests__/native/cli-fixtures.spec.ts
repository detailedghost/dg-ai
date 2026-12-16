import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_MAX_MANIFEST_BYTES, CHAT_MAX_MESSAGE_BODY_BYTES } from "@dg/common";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { cliArea } from "../../../../scripts/daemon-cli-fixtures";
import { CLI_RECV_BACKSTOP_POLL_MS, CLI_RECV_MAX_TIMEOUT_MS } from "../../src/server/frame-handlers";
import { CLI_FILES, type Manifest, type Scenario } from "./ws-transcript";

const REQUIRED = [
	"upgrade-valid-session",
	"upgrade-bad-token",
	"upgrade-unknown-session",
	"upgrade-browser-origin",
	"upgrade-grant-headers",
	"recv-empty-nonblocking",
	"recv-delivered-immediately",
	"recv-delivered-after-wait",
	"recv-timeout",
	"recv-timeout-zero",
	"recv-closed-by-session-close",
	"recv-closed-by-sigterm",
	"recv-redelivery-after-lease",
	"recv-ack-stops-redelivery",
	"send-to-page",
	"send-to-agent-identity",
	"send-body-too-large",
	"progress-frames",
	"manifest-publish-broadcast",
	"manifest-subagent-mention-reaches-recv",
	"manifest-over-cap",
	"manifest-forbidden-host",
	"manifest-unresolvable",
	"manifest-symlink-to-forbidden-host",
	"presence-attach-progress-quiet",
	"session-closed-fanout-order",
	"agent-gone-after-manifest-broadcast",
	"invalid-recv-block",
	"invalid-ack-empty-claim",
	"invalid-send-blank-to",
	"invalid-progress-state",
	"cli-frame-on-ws",
];
const FOLDER = join(DAEMON_FIXTURE_DIR, "cli");
const NATIVE = (process.env.DG_DAEMON_TEST_BIN ?? "") !== "";

const read = <T>(name: string): T => JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as T;
const scenarios = (): Scenario[] => CLI_FILES.flatMap((file) => read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios);

describe("the cli fixture area", () => {
	it("owns the cli directory and writes the manifest and the transcript files", async () => {
		expect(cliArea.name).toBe("cli");
		expect(cliArea.dirs).toEqual(["cli"]);
		expect(Object.keys(await cliArea.files()).sort()).toEqual(["manifest", ...CLI_FILES].map((name) => `cli/${name}.json`).sort());
	}, 600_000);

	it.skipIf(NATIVE)("matches the files on disk, so the Bun server and the transcripts agree", async () => {
		const generated = await cliArea.files();

		for (const [name, text] of Object.entries(generated)) {
			expect(readFileSync(join(DAEMON_FIXTURE_DIR, name), "utf8")).toBe(text);
		}
	}, 600_000);
});

describe("the recorded cli transcripts", () => {
	it("list every required scenario exactly once and map each file to its names", () => {
		const manifest = read<Manifest>("manifest.json");
		const names = scenarios().map((scenario) => scenario.name);

		expect(new Set(names).size).toBe(names.length);
		for (const required of REQUIRED) expect(names).toContain(required);
		expect([...manifest.required].sort()).toEqual([...REQUIRED].sort());
		expect(Object.keys(manifest.files).sort()).toEqual([...CLI_FILES].sort());
		for (const file of CLI_FILES) {
			expect(manifest.files[file]).toEqual(read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios.map((scenario) => scenario.name));
		}
	});

	it("pin the limits to the constants of the Bun daemon", () => {
		const { limits } = read<Manifest & { limits: Record<string, number> }>("manifest.json");

		expect(limits.cliRecvMaxTimeoutMs).toBe(CLI_RECV_MAX_TIMEOUT_MS);
		expect(limits.cliRecvBackstopPollMs).toBe(CLI_RECV_BACKSTOP_POLL_MS);
		expect(limits.chatMaxMessageBodyBytes).toBe(CHAT_MAX_MESSAGE_BODY_BYTES);
		expect(limits.chatMaxManifestBytes).toBe(CHAT_MAX_MANIFEST_BYTES);
	});

	it("replace claim ids, message ids, sequence numbers and times with placeholders", () => {
		const text = CLI_FILES.map((file) => readFileSync(join(FOLDER, `${file}.json`), "utf8")).join("\n");

		expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/);
		expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
		expect(text).not.toMatch(/127\.0\.0\.1:\d{4,5}(?!\d)/);
	});

	it("seed message rows with a user-message frame of the ws format", () => {
		const seeded = scenarios().filter((scenario) => scenario.name.startsWith("recv-delivered"));

		expect(seeded.length).toBeGreaterThan(0);
		for (const scenario of seeded) expect(scenario.seed?.userMessages?.length ?? 0).toBeGreaterThan(0);
	});

	it("include the invalid cli frames and a cli frame on a ws socket", () => {
		const names = scenarios().map((scenario) => scenario.name);

		for (const name of ["invalid-recv-block", "invalid-ack-empty-claim", "invalid-send-blank-to", "invalid-progress-state", "cli-frame-on-ws"]) {
			expect(names).toContain(name);
		}
	});
});
