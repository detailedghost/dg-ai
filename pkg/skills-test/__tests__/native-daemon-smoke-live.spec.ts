import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGE_TEXT, ageOps, isPqIdentity, isPqRecipient } from "../../dg-daemon/src/dgdb/age";
import { checkLiveHome, checkNoIdentityText, diagnosticTail, redactIdentities, checkNoKeychainFiles, checkStartOutput, encodePqIdentity, LIVE_PASSES, readLiveHome } from "../../../scripts/native-daemon-smoke";

const GOOD_HOME = { credLiveType: "integer", credLive: 1, dekWrappedType: "blob", userVersion: 1001 };
const SEED = Uint8Array.from({ length: 32 }, (_, index) => index * 7 + 3);

describe("LIVE_PASSES", () => {
	test("runs native, then Bun, then native on one home", () => {
		expect(LIVE_PASSES.map((pass) => [pass.number, pass.runtime])).toEqual([
			[1, "native"],
			[2, "bun"],
			[3, "native"],
		]);
	});
});

describe("checkLiveHome", () => {
	test("passes a home with cred_live 1, a wrapped data key and credentials.db at 1001", () => {
		expect(checkLiveHome(GOOD_HOME)).toEqual([]);
	});

	test.each([
		["a real 1", { credLiveType: "real", credLive: 1 }],
		["the integer 0", { credLiveType: "integer", credLive: 0 }],
		["a text 1", { credLiveType: "text", credLive: "1" }],
		["no row", { credLiveType: null, credLive: null }],
	])("names cred_live when it is %s", (_name, change) => {
		const lines = checkLiveHome({ ...GOOD_HOME, ...change });
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("cred_live");
	});

	test.each([["text"], ["integer"], [null]])("names dek_wrapped when it is %p", (dekWrappedType) => {
		const lines = checkLiveHome({ ...GOOD_HOME, dekWrappedType });
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("dek_wrapped");
	});

	test.each([[1], [0], [1000], [null]])("names the credentials.db version when it is %p", (userVersion) => {
		const lines = checkLiveHome({ ...GOOD_HOME, userVersion });
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("credentials.db");
		expect(lines[0]).toContain("1001");
	});

	test("reports every fault", () => {
		expect(checkLiveHome({ credLiveType: null, credLive: null, dekWrappedType: null, userVersion: null })).toHaveLength(3);
	});
});

describe("checkStartOutput", () => {
	test("passes a start that printed nothing about the data key", () => {
		expect(checkStartOutput("dg daemon: listening\n", 2, "bun")).toBeNull();
	});

	test("fails a data-key line on stderr in pass 2 and names the Bun pass", () => {
		const problem = checkStartOutput("dg daemon: cannot open the dg.db data key: age decrypt failed\n", 2, "bun");
		expect(problem).not.toBeNull();
		expect(problem).toContain("pass 2");
		expect(problem).toContain("Bun");
	});

	test("fails a migration line in pass 1 and names the native pass", () => {
		const problem = checkStartOutput("noise\ndg daemon: dg.db migration stopped; credentials stay in credentials.db\n", 1, "native");
		expect(problem).toContain("pass 1");
		expect(problem).toContain("native");
	});

	test("matches only a line that begins with the text", () => {
		expect(checkStartOutput("see: dg daemon: cannot open the dg.db data key\n", 3, "native")).toBeNull();
	});
});

describe("redactIdentities", () => {
	test("hides each identity in a failure line, also inside a joined report and in lower case", () => {
		const identity = encodePqIdentity(new Uint8Array(32).fill(7));
		const report = `dg daemon serve exit 1, output: starting | ${identity} | cannot open | ${identity.toLowerCase()}`;
		const redacted = redactIdentities(report);
		expect(redacted).not.toContain(identity);
		expect(redacted.toLowerCase()).not.toContain(identity.toLowerCase());
		expect(redacted).toContain("dg daemon serve exit 1, output: starting | AGE-SECRET-KEY-[redacted] | cannot open");
	});

	test("leaves a line with no identity as it is", () => {
		expect(redactIdentities("GET /healthz answered 503, expected 200")).toBe("GET /healthz answered 503, expected 200");
	});
});

describe("checkNoIdentityText", () => {
	test.each([
		["a line of its own", (identity: string) => `a\n${identity}\n`],
		["a line after a timestamp and a severity", (identity: string) => `2026-12-23T23:40:00.000Z INFO dg daemon: ${identity}\n`],
		["the middle of a line", (identity: string) => `key=${identity} (kept)\n`],
	])("fails an identity on %s without printing it", (_name, line) => {
		const identity = encodePqIdentity(SEED);
		const problem = checkNoIdentityText(line(identity));
		expect(problem).not.toBeNull();
		expect(problem).not.toContain(identity);
		expect(problem).not.toContain("AGE-SECRET-KEY-PQ");
	});

	test("passes ordinary output", () => {
		expect(checkNoIdentityText("dg daemon: listening\n")).toBeNull();
	});
});

describe("checkNoKeychainFiles", () => {
	test("passes a home with neither file", () => {
		expect(checkNoKeychainFiles([])).toBeNull();
	});

	test.each([["identity.in-keychain"], ["identity.dpapi"]])("names %s", (name) => {
		expect(checkNoKeychainFiles([`/x/state/${name}`])).toContain(name);
	});
});

describe("encodePqIdentity", () => {
	test("makes a line that passes isPqIdentity", () => {
		const identity = encodePqIdentity(SEED);
		expect(identity.startsWith("AGE-SECRET-KEY-PQ-1")).toBe(true);
		expect(isPqIdentity(identity)).toBe(true);
	});

	test("makes a line that ageOps.recipientOf accepts and that opens what its recipient wraps", async () => {
		const identity = encodePqIdentity(SEED);
		const recipient = await ageOps.recipientOf(identity);
		expect(isPqRecipient(recipient)).toBe(true);
		const data = Uint8Array.from({ length: 32 }, (_, index) => index);
		expect(await ageOps.unwrap(await ageOps.wrap(data, [recipient]), identity)).toEqual(data);
	});

	test("makes the same line for the same seed and a different line for another seed", () => {
		expect(encodePqIdentity(SEED)).toBe(encodePqIdentity(Uint8Array.from(SEED)));
		expect(encodePqIdentity(SEED)).not.toBe(encodePqIdentity(SEED.map((byte) => byte ^ 1)));
	});

	test("makes a line that a changed last character breaks", async () => {
		const identity = encodePqIdentity(SEED);
		const broken = `${identity.slice(0, -1)}${identity.endsWith("Q") ? "P" : "Q"}`;
		await expect(ageOps.recipientOf(broken)).rejects.toThrow(AGE_TEXT.badIdentity);
	});

	test("refuses a seed that is not 32 bytes", () => {
		expect(() => encodePqIdentity(new Uint8Array(31))).toThrow();
	});
});

describe("diagnosticTail", () => {
	test("leaves no part of an identity that spans the 2000 character cut", () => {
		const identity = encodePqIdentity(new Uint8Array(32).fill(7));
		const secretPart = identity.slice("AGE-SECRET-KEY-".length);
		const text = "x".repeat(4000) + identity + "y".repeat(2000 - Math.floor(identity.length / 2));

		const tail = diagnosticTail(text);

		expect(tail.length).toBeLessThanOrEqual(2000);
		expect(tail).not.toContain(secretPart.slice(-40));
		expect(redactIdentities(text).slice(-2000)).toBe(tail);
	});
});

describe("readLiveHome", () => {
	test("reads a home whose databases are in WAL mode and are not held open", () => {
		const root = mkdtempSync(join(tmpdir(), "live-home-"));
		try {
			const core = new Database(join(root, "dg.db"));
			core.run("PRAGMA journal_mode = WAL");
			core.run("CREATE TABLE core_meta (key TEXT PRIMARY KEY, value)");
			core.run("INSERT INTO core_meta VALUES ('cred_live', 1), ('dek_wrapped', x'01')");
			core.close();
			const cred = new Database(join(root, "credentials.db"));
			cred.run("PRAGMA journal_mode = WAL");
			cred.run("PRAGMA user_version = 1001");
			cred.close();

			expect(readLiveHome(root)).toEqual(GOOD_HOME);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
