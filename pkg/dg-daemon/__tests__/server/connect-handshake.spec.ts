import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateChatFrame } from "@dg/common";
import { isConnectHandshake } from "../../src/server/frame-handlers";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "common", "fixtures", "relay", "connect");

type Valid = { name: string; validator: string; frame: unknown };
type Invalid = Valid & { then: { validator: string; error: string } };

function load<T>(dir: "valid" | "invalid"): T[] {
	return readdirSync(join(FIXTURES, dir))
		.filter((file) => file.endsWith(".json"))
		.sort()
		.map((file) => ({ name: file.slice(0, -".json".length), ...JSON.parse(readFileSync(join(FIXTURES, dir, file), "utf8")) }));
}

const valid = load<Valid>("valid");
const invalid = load<Invalid>("invalid");

const REQUIRED_VALID = [
	"connect-minimal",
	"connect-extension-version",
	"connect-empty-extension-version",
	"connect-non-integer-protocol-version",
	"connect-pw-ext-verbs-64",
	"connect-pw-ext-verb-32-chars",
	"connect-pw-ext-verbs-empty-list",
];
const REQUIRED_INVALID = [
	"connect-pw-ext-verbs-null",
	"connect-pw-ext-verbs-65",
	"connect-pw-ext-verb-33-chars",
	"connect-missing-token",
	"connect-missing-session-id",
	"connect-protocol-version-string",
	"connect-extension-version-number",
	"connect-pw-ext-verb-not-string",
	"connect-pw-ext-verbs-object",
];

function failureOf(frame: unknown): string | undefined {
	try {
		validateChatFrame(frame);
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	return undefined;
}

describe("isConnectHandshake on the valid connect fixtures", () => {
	it.each(valid)("accepts $name", ({ frame }) => {
		expect(isConnectHandshake(frame)).toBe(true);
	});

	it("names the connect-handshake validator in every valid fixture", () => {
		for (const fixture of valid) expect({ name: fixture.name, validator: fixture.validator }).toEqual({ name: fixture.name, validator: "connect-handshake" });
	});

	it("holds every required valid edge row", () => {
		expect(valid.map((fixture) => fixture.name)).toEqual(expect.arrayContaining(REQUIRED_VALID));
	});

	it("keeps a non-integer protocol version, an empty extension version and the 64 verb and 32 character limits inside the guard", () => {
		const byName = new Map(valid.map((fixture) => [fixture.name, fixture.frame as Record<string, unknown>]));

		expect(Number.isInteger(byName.get("connect-non-integer-protocol-version")?.protocolVersion)).toBe(false);
		expect(byName.get("connect-empty-extension-version")?.extensionVersion).toBe("");
		expect((byName.get("connect-pw-ext-verbs-64")?.pwExtVerbs as string[]).length).toBe(64);
		expect(Math.max(...(byName.get("connect-pw-ext-verb-32-chars")?.pwExtVerbs as string[]).map((verb) => verb.length))).toBe(32);
	});
});

describe("isConnectHandshake on the invalid connect fixtures", () => {
	it.each(invalid)("rejects $name and leaves it to the validator the fixture names", ({ frame, then }) => {
		expect(isConnectHandshake(frame)).toBe(false);
		expect(then.validator).toBe("chat-frame");
		expect(failureOf(frame)).toBe(then.error);
	});

	it("holds every required invalid edge row", () => {
		expect(invalid.map((fixture) => fixture.name)).toEqual(expect.arrayContaining(REQUIRED_INVALID));
	});

	it("keeps 65 verbs, a 33 character verb and a null verb list outside the guard", () => {
		const byName = new Map(invalid.map((fixture) => [fixture.name, fixture.frame as Record<string, unknown>]));

		expect((byName.get("connect-pw-ext-verbs-65")?.pwExtVerbs as string[]).length).toBe(65);
		expect(Math.max(...(byName.get("connect-pw-ext-verb-33-chars")?.pwExtVerbs as string[]).map((verb) => verb.length))).toBe(33);
		expect(byName.get("connect-pw-ext-verbs-null")?.pwExtVerbs).toBeNull();
	});
});

describe("isConnectHandshake on frames that are not a connect frame", () => {
	it.each([[null], [undefined], [7], ["connect"], [[]], [{ type: "user-message", sessionId: "s", token: "t", protocolVersion: 1 }]])("rejects %p", (value) => {
		expect(isConnectHandshake(value)).toBe(false);
	});
});
