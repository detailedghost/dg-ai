import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as assertModule from "../src/assert";
import * as chatFormat from "../src/chat-format";
import * as chatFrame from "../src/chat-frame";
import * as cliWire from "../src/cli-wire";
import * as credentialsFormat from "../src/credentials-format";
import { validateProtoIdentifier } from "../src/proto-format";
import * as pwExt from "../src/pw-ext-credential-format";
import * as sessionConnect from "../src/session-connect";

const DIR = join(import.meta.dir, "..", "fixtures", "daemon", "wire", "chat");
const ROW_FILES = [
	"assert",
	"chat-format",
	"credentials-format",
	"frames",
	"proto-format",
	"pw-ext-credential-format",
	"session-connect",
] as const;

type Row = {
	name: string;
	exports: string[];
	input: string;
	pad?: { unit: string; count: number };
	path?: string;
	absent?: boolean;
	nonEmpty?: boolean;
	allowed?: string[];
	valid: boolean;
	error?: string;
	result?: unknown;
	parse?: "fail";
	bytes?: number;
	secrets?: string[];
	type?: string;
	category?: string;
	divergence?: string;
};

type Mark = { mark: string; reason?: string; value?: unknown };
type Manifest = {
	frameTypes: string[];
	inboundTypes: string[];
	modules: Record<string, Record<string, Mark>>;
};

const readJson = (file: string): unknown => JSON.parse(readFileSync(join(DIR, file), "utf8"));
const manifest = readJson("manifest.json") as Manifest;
const rows = (file: string): Row[] => (readJson(`${file}.json`) as { rows: Row[] }).rows;
const allRows = ROW_FILES.flatMap((file) => rows(file).map((row) => ({ file, row })));

const handRules = chatFormat.chatFrameRules([]);
const validateHandFrame = chatFormat.createChatFrameValidator(handRules);

const MODULES: Record<string, Record<string, unknown>> = {
	assert: assertModule,
	"chat-format": chatFormat,
	"chat-frame": chatFrame,
	"cli-wire": cliWire,
	"credentials-format": credentialsFormat,
	"pw-ext-credential-format": pwExt,
	"session-connect": sessionConnect,
};

function inputText(row: Row): string {
	return row.pad ? row.input.replaceAll("@@PAD@@", row.pad.unit.repeat(row.pad.count)) : row.input;
}

type Outcome = { ok: boolean; error?: string; result?: unknown };

function attempt(call: () => unknown): Outcome {
	try {
		return { ok: true, result: call() };
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		return { ok: false, error: error.message };
	}
}

function predicate(accepted: boolean): Outcome {
	return { ok: accepted, result: accepted };
}

function run(row: Row): Outcome {
	const value: any = row.absent ? undefined : JSON.parse(inputText(row));
	const path = row.path as string;
	switch (row.exports[0]) {
		case "assert/requireString":
			return attempt(() => assertModule.requireString(value, path, { nonEmpty: row.nonEmpty === true }));
		case "assert/requireRecord":
			return attempt(() => assertModule.requireRecord(value, path));
		case "assert/requireFiniteNumber":
			return attempt(() => assertModule.requireFiniteNumber(value, path));
		case "assert/requireOneOf":
			return attempt(() => assertModule.requireOneOf(value, path, row.allowed as string[]));
		case "assert/requireStringArray":
			return attempt(() => assertModule.requireStringArray(value, path, { nonEmpty: row.nonEmpty === true }));
		case "assert/requireStringRecord":
			return attempt(() => assertModule.requireStringRecord(value, path));
		case "chat-frame/validateChatFrame":
			return attempt(() => validateHandFrame(value));
		case "chat-format/validateIsoTimestamp":
			return attempt(() => chatFormat.validateIsoTimestamp(value, path));
		case "chat-format/validateOverwatchLane":
			return attempt(() => chatFormat.validateOverwatchLane(value));
		case "chat-format/validateOverwatchLaneUpdate":
			return attempt(() => chatFormat.validateOverwatchLaneUpdate(value));
		case "chat-format/validateOverwatchMerge":
			return attempt(() => chatFormat.validateOverwatchMerge(value));
		case "chat-format/validateOverwatchAction":
			return attempt(() => chatFormat.validateOverwatchAction(value));
		case "chat-format/validateCommandManifest":
			return attempt(() => chatFormat.validateCommandManifest(value));
		case "chat-format/validateSessionBootstrap":
			return attempt(() => chatFormat.validateSessionBootstrap(value));
		case "chat-format/validateSessionAdopt":
			return attempt(() => chatFormat.validateSessionAdopt(value));
		case "chat-format/validateLinkFrame":
			return attempt(() => chatFormat.validateLinkFrame(value));
		case "chat-format/isLinkFrame":
			return predicate(chatFormat.isLinkFrame(value));
		case "proto-format/validateProtoIdentifier":
			return attempt(() => (path === undefined ? validateProtoIdentifier(value) : validateProtoIdentifier(value, path)));
		case "credentials-format/CREDENTIAL_NAME_PATTERN":
			return predicate(credentialsFormat.CREDENTIAL_NAME_PATTERN.test(value));
		case "credentials-format/CREDENTIAL_GRANT_PREFIX_PATTERN":
			return predicate(credentialsFormat.CREDENTIAL_GRANT_PREFIX_PATTERN.test(value));
		case "credentials-format/APPROVAL_MAC":
			return predicate(credentialsFormat.APPROVAL_MAC.test(value));
		case "credentials-format/APPROVAL_KEY":
			return predicate(credentialsFormat.APPROVAL_KEY.test(value));
		case "credentials-format/isInjectionEnvName":
			return predicate(credentialsFormat.isInjectionEnvName(value));
		case "credentials-format/isReservedCredentialPrefix":
			return predicate(credentialsFormat.isReservedCredentialPrefix(value));
		case "credentials-format/credentialNameInPrefix":
			return predicate(credentialsFormat.credentialNameInPrefix(value.name, value.prefix));
		case "credentials-format/fillSitesOf": {
			const sites = credentialsFormat.fillSitesOf(value);
			return { ok: sites.length > 0, result: sites };
		}
		case "credentials-format/validateCredentialName":
			return attempt(() => credentialsFormat.validateCredentialName(value));
		case "credentials-format/validateCredentialGrantPrefix":
			return attempt(() => credentialsFormat.validateCredentialGrantPrefix(value));
		case "credentials-format/validateCredentialMeta":
			return attempt(() => credentialsFormat.validateCredentialMeta(value));
		case "credentials-format/validateCredentialValue":
			return attempt(() => credentialsFormat.validateCredentialValue(value));
		case "credentials-format/validateCredentialsCliRequest":
			return attempt(() => credentialsFormat.validateCredentialsCliRequest(value));
		case "pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME":
			return predicate(pwExt.PW_EXT_CREDENTIAL_NAME.test(value));
		case "pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE":
			return predicate(pwExt.PW_EXT_CREDENTIAL_SITE.test(value));
		case "pw-ext-credential-format/pwExtCredentialName":
			return attempt(() => pwExt.pwExtCredentialName(value.site, value.name));
		case "pw-ext-credential-format/parsePwExtCredentialRef":
			return attempt(() => pwExt.parsePwExtCredentialRef(value));
		case "pw-ext-credential-format/validatePwExtCredentialStore":
			return attempt(() => pwExt.validatePwExtCredentialStore(value, path));
		case "pw-ext-credential-format/validatePwExtCredentialStored":
			return attempt(() => pwExt.validatePwExtCredentialStored(value, path));
		case "pw-ext-credential-format/validatePwExtCredentialRead":
			return attempt(() => pwExt.validatePwExtCredentialRead(value, path));
		case "pw-ext-credential-format/validatePwExtCredentialValue":
			return attempt(() => pwExt.validatePwExtCredentialValue(value, path));
		case "session-connect/validateAttachRequest":
			return attempt(() => sessionConnect.validateAttachRequest(value));
		case "session-connect/decideLocalAttach": {
			const decision = sessionConnect.decideLocalAttach(value);
			return { ok: decision.action === "return", result: decision };
		}
		default:
			throw new Error(`no runner case for ${row.exports[0]}`);
	}
}

const parsedRows = allRows.filter(({ row }) => row.parse !== "fail");
const divergentRows = allRows.filter(({ row }) => row.divergence !== undefined);
const NATIVE_ISO_ONLY = "native-iso-only";
const bunText = (file: string, name: string): Row => {
	const found = rows(file).find((row) => row.name === name);
	if (found === undefined) throw new Error(`no row ${file}/${name}`);
	return found;
};

describe("wire chat fixtures through the TS validators", () => {
	test("every row file holds rows with unique names", () => {
		for (const file of ROW_FILES) {
			const names = rows(file).map((row) => row.name);
			expect(names.length).toBeGreaterThan(0);
			expect(new Set(names).size).toBe(names.length);
		}
	});

	for (const { file, row } of parsedRows.filter(({ row }) => row.valid)) {
		test(`${file}/${row.name} is accepted`, () => {
			const outcome = run(row);
			expect(outcome.error).toBeUndefined();
			expect(outcome.ok).toBe(true);
			if (row.result !== undefined) expect(outcome.result).toEqual(row.result);
		});
	}

	for (const { file, row } of parsedRows.filter(({ row }) => !row.valid && row.divergence === undefined)) {
		test(`${file}/${row.name} is rejected with the fixture text`, () => {
			const outcome = run(row);
			expect(outcome.ok).toBe(false);
			expect(outcome.error).toBe(row.error);
			if (row.result !== undefined) expect(outcome.result).toEqual(row.result);
		});
	}

	for (const { file, row } of divergentRows) {
		test(`${file}/${row.name} is accepted by Bun although the fixture records the native rejection`, () => {
			const outcome = run(row);
			expect(outcome.error).toBeUndefined();
			expect(outcome.ok).toBe(true);
			expect(row.valid).toBe(false);
		});
	}

	for (const { file, row } of allRows.filter(({ row }) => row.parse === "fail")) {
		test(`${file}/${row.name} is not parseable JSON`, () => {
			expect(() => JSON.parse(inputText(row))).toThrow();
		});
	}

	for (const { file, row } of allRows.filter(({ row }) => row.bytes !== undefined)) {
		test(`${file}/${row.name} re-serializes to the byte count of the fixture`, () => {
			expect(Buffer.byteLength(JSON.stringify(JSON.parse(inputText(row))))).toBe(row.bytes as number);
		});
	}

	for (const { file, row } of allRows.filter(({ row }) => (row.secrets ?? []).length > 0)) {
		test(`${file}/${row.name} puts no secret into its error text`, () => {
			const outcome = run(row);
			for (const secret of row.secrets as string[]) {
				expect(outcome.error ?? "").not.toContain(secret);
				expect(row.error ?? "").not.toContain(secret);
			}
		});
	}
});

describe("wire chat manifest", () => {
	test("every runtime export of a registered module has a known mark", () => {
		for (const [name, module] of Object.entries(MODULES)) {
			const marks = manifest.modules[name];
			expect(marks).toBeDefined();
			for (const key of Object.keys(module)) {
				const entry = marks[key];
				expect(entry, `${name}/${key} has no mark`).toBeDefined();
				expect(entry.mark).toMatch(/^(validator|constant|not-ported|owned-by-slice-\d+)$/);
				if (entry.mark === "not-ported" || entry.mark.startsWith("owned-by-slice-")) {
					expect((entry.reason ?? "").trim().length).toBeGreaterThan(0);
				}
			}
			for (const key of Object.keys(marks)) expect(key in module, `${name}/${key} is not an export`).toBe(true);
		}
	});

	test("a constant mark holds the value of the export", () => {
		for (const [name, module] of Object.entries(MODULES)) {
			for (const [key, entry] of Object.entries(manifest.modules[name])) {
				if (entry.mark === "constant") expect(entry.value).toEqual(module[key]);
			}
		}
	});

	test("every export marked validator has a valid and an invalid row", () => {
		for (const [name, marks] of Object.entries(manifest.modules)) {
			for (const [key, entry] of Object.entries(marks)) {
				if (entry.mark !== "validator") continue;
				const mine = allRows.filter(({ row }) => row.exports.includes(`${name}/${key}`));
				expect(
					mine.some(({ row }) => row.valid),
					`${name}/${key} has no valid row`,
				).toBe(true);
				expect(
					mine.some(({ row }) => !row.valid),
					`${name}/${key} has no invalid row`,
				).toBe(true);
			}
		}
	});

	test("the borrowed exports have a valid and an invalid row", () => {
		for (const key of ["proto-format/validateProtoIdentifier"]) {
			const mine = allRows.filter(({ row }) => row.exports.includes(key));
			expect(mine.some(({ row }) => row.valid)).toBe(true);
			expect(mine.some(({ row }) => !row.valid)).toBe(true);
		}
	});

	test("the emitted frame type sets are the hand-only sets of the chat validator", () => {
		expect(new Set(manifest.frameTypes)).toEqual(handRules.frameTypes as Set<string>);
		expect(new Set(manifest.inboundTypes)).toEqual(handRules.inboundTypes as Set<string>);
		expect(manifest.frameTypes.length).toBe(handRules.frameTypes.size);
	});

	test("each hand frame type has a valid and an invalid frame row", () => {
		const frames = rows("frames");
		for (const type of manifest.frameTypes) {
			const mine = frames.filter((row) => row.type === type);
			expect(
				mine.some((row) => row.valid),
				`${type} has no valid row`,
			).toBe(true);
			expect(
				mine.some((row) => !row.valid && row.parse !== "fail"),
				`${type} has no invalid row`,
			).toBe(true);
		}
	});
});

describe("wire chat known divergences", () => {
	const REQUIRED = [
		"meta-expires-legacy-month-name",
		"meta-expires-legacy-slashes",
		"meta-expires-legacy-space-time",
	];

	test("the legacy Date.parse expiresAt rows exist and carry the native-iso-only marker", () => {
		const names = divergentRows.map(({ row }) => row.name);
		for (const name of REQUIRED) expect(names).toContain(name);
		expect(divergentRows.length).toBeGreaterThanOrEqual(REQUIRED.length + 3);
	});

	test("every divergence row is a credential meta expiresAt row that records the Bun ISO error text", () => {
		const isoError = bunText("credentials-format", "meta-expires-garbage").error;
		expect(isoError).toBeDefined();
		for (const { file, row } of divergentRows) {
			expect(file).toBe("credentials-format");
			expect(row.divergence).toBe(NATIVE_ISO_ONLY);
			expect(row.exports).toEqual(["credentials-format/validateCredentialMeta"]);
			expect(row.valid).toBe(false);
			expect(row.error).toBe(isoError);
		}
	});

	test("Date.parse accepts every legacy form of a divergence row", () => {
		for (const { row } of divergentRows) {
			const text = (JSON.parse(row.input) as { expiresAt: string }).expiresAt;
			expect(Number.isNaN(Date.parse(text))).toBe(false);
		}
	});
});

describe("wire chat JS behavior rows", () => {
	const discriminant = (name: string) => {
		const row = bunText("frames", name);
		return { row, parsed: JSON.parse(inputText(row)) as { type?: unknown } };
	};

	for (const name of ["type-absent", "type-object", "type-array", "type-null", "type-true", "type-1e21", "type-fraction"]) {
		test(`frames/${name} reports String(type) in the discriminant error`, () => {
			const { row, parsed } = discriminant(name);
			expect(row.valid).toBe(false);
			expect(row.error).toBe(`chat frame.type must be one of the ratified discriminants, got ${String(parsed.type)}`);
		});
	}

	test("a string of only U+FEFF is empty after the JS trim", () => {
		const row = bunText("assert", "string-feff-only-non-empty");
		expect(row.valid).toBe(false);
		expect("\ufeff".trim()).toBe("");
	});

	test("each hand scanner row with a final line feed or a non-ASCII digit is rejected by its pattern", () => {
		const scanners = allRows.filter(({ row }) =>
			row.exports[0].match(/\/(PW_EXT_CREDENTIAL_NAME|PW_EXT_CREDENTIAL_SITE|CREDENTIAL_NAME_PATTERN|CREDENTIAL_GRANT_PREFIX_PATTERN)$/) !== null,
		);
		const hostile = scanners.filter(({ row }) => /line-feed|non-ascii|fullwidth|line-separator|kelvin/.test(row.name));
		expect(hostile.length).toBeGreaterThanOrEqual(15);
		for (const { row } of hostile) {
			expect(row.valid, row.name).toBe(false);
			expect(row.result, row.name).toBe(false);
		}
	});

	test("decideLocalAttach rows reach the 400 reject, the 404 reject and the return decision", () => {
		const decisions = rows("session-connect")
			.filter((row) => row.exports[0] === "session-connect/decideLocalAttach")
			.map((row) => row.result as { action: string; status?: number; sessionIds?: string[] });
		expect(decisions.some((d) => d.action === "reject" && d.status === 400)).toBe(true);
		expect(decisions.some((d) => d.action === "reject" && d.status === 404)).toBe(true);
		expect(decisions.some((d) => d.action === "return" && d.sessionIds?.length === 1)).toBe(true);
	});

	test("every validator rejects an absent value with a TypeError rather than crashing", () => {
		const absent = allRows.filter(({ row }) => row.absent === true && row.exports[0] !== "assert/requireRecord");
		expect(absent.length).toBeGreaterThanOrEqual(10);
		for (const { row } of absent) {
			const outcome = run(row);
			expect(outcome.ok, row.name).toBe(row.valid);
			if (!row.valid) expect(outcome.error, row.name).toBe(row.error);
		}
	});
});
