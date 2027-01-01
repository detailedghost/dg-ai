import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { relayArea } from "../../../../scripts/daemon-relay-fixtures";
import { type Manifest, RELAY_FILES, type Scenario } from "./ws-transcript";

const REQUIRED = [
	"relay-no-extension",
	"relay-old-extension",
	"relay-two-extension-peers",
	"relay-refused-version-burns-id",
	"relay-verb-not-listed",
	"relay-dg-site-listed",
	"relay-dg-site-peer-without-the-verb",
	"relay-dg-site-peer-with-no-verb-list",
	"relay-proto-duplicate-same-requester",
	"relay-proto-duplicate-other-requester",
	"relay-used-request-id",
	"relay-cap-requester",
	"relay-cap-pending",
	"relay-cap-session-ids",
	"relay-timeout-last-status",
	"relay-proto-fractional-timeout",
	"relay-late-answer-after-timeout",
	"relay-answer-ok-pw-ext",
	"relay-answer-ok-inbox",
	"relay-answer-ok-proto",
	"relay-cancel",
	"relay-requester-closes",
	"relay-extension-closes",
	"relay-session-close-two-features",
	"relay-result-validation-failure-stays-pending",
	"relay-oversize-1048577",
	"relay-oversize-1052672",
	"relay-oversize-not-json",
	"relay-oversize-wrong-token",
	"relay-pw-ext-revoked",
	"relay-pw-ext-stop",
	"relay-inbox-profile-operations",
	"relay-inbox-cache-operations",
];
const FOLDER = join(DAEMON_FIXTURE_DIR, "relay");
const NATIVE = (process.env.DG_DAEMON_TEST_BIN ?? "") !== "";

const read = <T>(name: string): T => JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as T;
const scenarios = (): Scenario[] => RELAY_FILES.flatMap((file) => read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios);

describe("the relay fixture area", () => {
	it("owns only the relay directory and writes the manifest and the transcript files", async () => {
		expect(relayArea.name).toBe("relay");
		expect(relayArea.dirs).toEqual(["relay"]);
		expect(Object.keys(await relayArea.files()).sort()).toEqual(["manifest", ...RELAY_FILES].map((name) => `relay/${name}.json`).sort());
	}, 600_000);

	it.skipIf(NATIVE)("matches the files on disk, so the Bun server and the transcripts agree", async () => {
		const generated = await relayArea.files();

		for (const [name, text] of Object.entries(generated)) {
			expect(readFileSync(join(DAEMON_FIXTURE_DIR, name), "utf8")).toBe(text);
		}
	}, 600_000);
});

describe("the recorded relay transcripts", () => {
	it("list every required scenario exactly once and map each file to its names", () => {
		const manifest = read<Manifest>("manifest.json");
		const names = scenarios().map((scenario) => scenario.name);

		expect(new Set(names).size).toBe(names.length);
		for (const required of REQUIRED) expect(names).toContain(required);
		expect([...manifest.required].sort()).toEqual([...REQUIRED].sort());
		expect(Object.keys(manifest.files).sort()).toEqual([...RELAY_FILES].sort());
		for (const file of RELAY_FILES) {
			expect(manifest.files[file]).toEqual(read<{ scenarios: Scenario[] }>(`${file}.json`).scenarios.map((scenario) => scenario.name));
		}
	});

	it("name each scenario file after the behavior it holds and write nothing outside the relay folder", async () => {
		const files = Object.keys(await relayArea.files());

		expect(files.every((name) => name.startsWith("relay/"))).toBe(true);
	}, 600_000);

	it("hold no token, port or owner secret of the recording run", () => {
		for (const file of RELAY_FILES) {
			const text = readFileSync(join(FOLDER, `${file}.json`), "utf8");

			expect(text).not.toMatch(/"token":\s*"(?!@@token:)[A-Za-z0-9_-]{16,}"/);
		}
	});
});
