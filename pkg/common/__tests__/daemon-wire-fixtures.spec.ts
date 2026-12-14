import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as assertModule from "../src/assert";
import * as chatFormat from "../src/chat-format";
import * as chatFrame from "../src/chat-frame";
import * as cliWire from "../src/cli-wire";
import * as credentialsFormat from "../src/credentials-format";
import { INBOX_WIRE } from "../src/inbox-format";
import { PROTO_WIRE, validateProtoIdentifier } from "../src/proto-format";
import { isPwExtModuleVerb, PW_EXT_WIRE } from "../src/pw-ext-format";
import { RELAY_FEATURES } from "../src/relay-features";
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
	feature?: string;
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
const validatePwExtRelayFrame = chatFormat.createChatFrameValidator(chatFormat.chatFrameRules([PW_EXT_WIRE]));
const validateInboxRelayFrame = chatFormat.createChatFrameValidator(chatFormat.chatFrameRules([INBOX_WIRE]));
const validateProtoRelayFrame = chatFormat.createChatFrameValidator(chatFormat.chatFrameRules([PROTO_WIRE]));
const RELAY_FRAME_VALIDATORS: Record<string, (value: unknown) => unknown> = {
	"pw-ext": validatePwExtRelayFrame,
	inbox: validateInboxRelayFrame,
	proto: validateProtoRelayFrame,
};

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
			return attempt(() => (RELAY_FRAME_VALIDATORS[row.feature ?? ""] ?? validateHandFrame)(value));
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

const FIXTURE_ROOT = join(import.meta.dir, "..", "fixtures", "daemon", "wire");
const PW_EXT_ROW_FILES = ["constants", "keys", "predicates", "requests", "sites", "steps"] as const;
const RELAY_ROW_FILES = ["pw-ext-frames"] as const;
const REQUIRED_EDGES = [
	"integer-like-keys-before-unknown-key",
	"duplicate-key-first-position-last-value",
	"null-is-not-absent",
	"number-1e400",
	"number-2-pow-53",
	"number-1-point-0",
	"byte-limit-at",
	"byte-limit-one-over",
	"lone-surrogate-three-bytes",
	"pattern-final-line-feed",
	"arabic-indic-digits",
	"u-feff",
	"u-0085",
] as const;

type WireRow = Row & { validator?: string; edge?: string[] };

const wireRows = (dir: string, file: string): WireRow[] => {
	const path = join(FIXTURE_ROOT, dir, `${file}.json`);
	return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { rows: WireRow[] }).rows : [];
};

const pwExtRows = PW_EXT_ROW_FILES.flatMap((file) => wireRows("pw-ext", file).map((row) => ({ file, row })));
const relayRows = RELAY_ROW_FILES.flatMap((file) => wireRows("relay", file).map((row) => ({ file, row })));
const urlRows = wireRows("url", "urls");

describe("wire pw-ext fixture layout", () => {
	for (const file of PW_EXT_ROW_FILES) {
		test(`wire/pw-ext/${file}.json exists with rows of unique names`, () => {
			const names = wireRows("pw-ext", file).map((row) => row.name);
			expect(names.length).toBeGreaterThan(0);
			expect(new Set(names).size).toBe(names.length);
		});
	}

	for (const file of RELAY_ROW_FILES) {
		test(`wire/relay/${file}.json exists with rows of unique names`, () => {
			const names = wireRows("relay", file).map((row) => row.name);
			expect(names.length).toBeGreaterThan(0);
			expect(new Set(names).size).toBe(names.length);
		});
	}

	test("wire/pw-ext/manifest.json exists", () => {
		expect(existsSync(join(FIXTURE_ROOT, "pw-ext", "manifest.json"))).toBe(true);
	});

	test("wire/url/urls.json exists with rows of unique names", () => {
		const names = urlRows.map((row) => row.name);
		expect(names.length).toBeGreaterThan(0);
		expect(new Set(names).size).toBe(names.length);
	});

	test("the rows of wire/pw-ext and wire/relay carry every required edge tag", () => {
		const tags = new Set([...pwExtRows, ...relayRows].flatMap(({ row }) => row.edge ?? []));
		for (const edge of REQUIRED_EDGES) expect(tags.has(edge), edge).toBe(true);
	});

	test("every invalid row with a payload field declares the secrets it carries", () => {
		const PAYLOAD_KEYS = ["value", "body", "headers", "args", "text"];
		const carries = (value: unknown): boolean =>
			typeof value === "object" && value !== null
				? Object.entries(value).some(([key, inner]) => (PAYLOAD_KEYS.includes(key) && typeof inner !== "undefined") || carries(inner))
				: false;
		const invalid = [...pwExtRows, ...relayRows].filter(({ row }) => !row.valid && row.parse !== "fail");
		const withPayload = invalid.filter(({ row }) => {
			try {
				return carries(JSON.parse(inputText(row)));
			} catch {
				return false;
			}
		});
		expect(withPayload.length).toBeGreaterThan(0);
		for (const { file, row } of withPayload) expect((row.secrets ?? []).length, `${file}/${row.name}`).toBeGreaterThan(0);
	});
});

const PW_EXT_MODULES = {
	"pw-ext-format": () => import("../src/pw-ext-format"),
	"pw-ext-step": () => import("../src/pw-ext-step"),
	"pw-ext-network": () => import("../src/pw-ext-network"),
	"pw-ext-limits": () => import("../src/pw-ext-limits"),
	"keyboard-keys": () => import("../src/keyboard-keys"),
	"webmcp-format": () => import("../src/webmcp-format"),
	"phi-sites": () => import("../src/phi-sites"),
	"relay-features": () => import("../src/relay-features"),
	"relay-format": () => import("../src/relay-format"),
} as const;

async function runPwExt(row: WireRow): Promise<Outcome> {
	const [moduleName, exportName] = row.exports[0]?.split("/") as [keyof typeof PW_EXT_MODULES, string];
	const module = (await PW_EXT_MODULES[moduleName]()) as Record<string, any>;
	const value: any = row.absent ? undefined : JSON.parse(inputText(row));
	switch (row.exports[0]) {
		case "pw-ext-format/validatePwExtRequest":
		case "pw-ext-format/validatePwExtCliRequest":
		case "pw-ext-format/validatePwExtCliCancel":
		case "pw-ext-format/validatePwExtRequestId":
		case "pw-ext-format/validatePwExtResponse":
			return attempt(() => module[exportName](value, ...(row.path === undefined ? [] : [row.path])));
		case "pw-ext-step/pwExtStep":
			return attempt(() => module.pwExtStep(value));
		case "keyboard-keys/parseKeyChord": {
			const chord = module.parseKeyChord(value);
			return { ok: chord !== undefined, result: chord ?? null };
		}
		case "keyboard-keys/normalizeKey":
			return { ok: true, result: module.normalizeKey(value) };
		case "pw-ext-format/isPwExtSecretTooShort":
		case "pw-ext-format/isPwExtWebUrl":
		case "phi-sites/isSiteKey":
			return predicate(module[exportName](value));
		case "relay-features/PW_EXT_RELAY": {
			const { name, frames, inbound } = module.PW_EXT_RELAY;
			return { ok: true, result: { name, frames, inbound } };
		}
		default:
			return { ok: true, result: module[exportName] };
	}
}

describe("wire pw-ext fixtures through the TS validators", () => {
	for (const { file, row } of pwExtRows.filter(({ row }) => row.valid)) {
		test(`pw-ext/${file}/${row.name} gives the fixture result`, async () => {
			const outcome = await runPwExt(row);
			expect(outcome.error).toBeUndefined();
			expect(outcome.ok).toBe(true);
			if (row.result !== undefined) expect(outcome.result).toEqual(row.result);
		});
	}

	for (const { file, row } of pwExtRows.filter(({ row }) => !row.valid)) {
		test(`pw-ext/${file}/${row.name} is rejected with the fixture text`, async () => {
			const outcome = await runPwExt(row);
			expect(outcome.ok).toBe(false);
			expect(outcome.error).toBe(row.error);
			if (row.result !== undefined) expect(outcome.result).toEqual(row.result);
		});
	}

	for (const { file, row } of pwExtRows.filter(({ row }) => (row.secrets ?? []).length > 0)) {
		test(`pw-ext/${file}/${row.name} puts no secret into its error text`, () => {
			for (const secret of row.secrets as string[]) expect(row.error ?? "").not.toContain(secret);
		});
	}
});

describe("wire relay fixtures through the TS validators", () => {
	function runRelay(row: WireRow): Outcome {
		const frame = JSON.parse(inputText(row));
		const [kind, feature] = (row.validator as string).split(":");
		if (row.validator === "chat-frame") return attempt(() => chatFrame.validateChatFrame(frame));
		const table = RELAY_FEATURES.find((candidate) => candidate.name === feature) as any;
		if (kind === "cli-request") return attempt(() => table.validateCliRequest(frame));
		return attempt(() => table.validateCliCancel(frame));
	}

	for (const { row } of relayRows.filter(({ row }) => row.valid)) {
		test(`relay/${row.name} is accepted`, () => {
			const outcome = runRelay(row);
			expect(outcome.error).toBeUndefined();
			expect(outcome.ok).toBe(true);
		});
	}

	for (const { row } of relayRows.filter(({ row }) => !row.valid)) {
		test(`relay/${row.name} is rejected with the fixture text`, () => {
			const outcome = runRelay(row);
			expect(outcome.ok).toBe(false);
			expect(outcome.error).toBe(row.error);
		});
	}

	test("every row names one of the pw-ext validators and the PW_EXT_RELAY export", () => {
		expect(relayRows.length).toBeGreaterThan(0);
		for (const { row } of relayRows) {
			expect(["chat-frame", "cli-request:pw-ext", "cli-cancel:pw-ext"]).toContain(row.validator as string);
			expect(row.exports).toContain("relay-features/PW_EXT_RELAY");
		}
	});
});

describe("wire pw-ext coverage of pw-ext-verbs.json", () => {
	const verbsData = () =>
		JSON.parse(readFileSync(join(import.meta.dir, "..", "data", "pw-ext-verbs.json"), "utf8")) as Record<string, { verbs: string[] }>;
	const verbOf = (row: WireRow): string | undefined => {
		try {
			return (JSON.parse(inputText(row)) as { verb?: string }).verb;
		} catch {
			return undefined;
		}
	};

	test("each verb of the file has a valid request row, an invalid request row and a step row", () => {
		const requests = wireRows("pw-ext", "requests");
		const steps = wireRows("pw-ext", "steps");
		for (const { verbs } of Object.values(verbsData())) {
			for (const verb of verbs) {
				expect(requests.some((row) => row.valid && verbOf(row) === verb), `${verb} has no valid row`).toBe(true);
				expect(requests.some((row) => !row.valid && verbOf(row) === verb), `${verb} has no invalid row`).toBe(true);
				expect(steps.filter((row) => verbOf(row) === verb).length, `${verb} has no step row`).toBe(1);
			}
		}
	});

	test("each valid request row of a verb in the file is accepted by the module validator", () => {
		for (const row of wireRows("pw-ext", "requests").filter((candidate) => candidate.valid)) {
			const verb = verbOf(row) as string;
			if (Object.values(verbsData()).some(({ verbs }) => verbs.includes(verb))) expect(isPwExtModuleVerb(verb)).toBe(true);
		}
	});

	test("the step rows give one string of at most 80 characters", () => {
		for (const row of wireRows("pw-ext", "steps")) {
			expect(typeof row.result).toBe("string");
			expect((row.result as string).length).toBeLessThanOrEqual(80);
		}
	});

	test("each limit and each version constant has a constants row", () => {
		const names = new Set(wireRows("pw-ext", "constants").map((row) => row.exports[0]));
		for (const name of [
			"pw-ext-limits/PW_EXT_MAX_TARGET_BYTES",
			"pw-ext-limits/PW_EXT_MAX_VALUE_BYTES",
			"pw-ext-limits/PW_EXT_MAX_KEY_CHARS",
			"pw-ext-limits/PW_EXT_MAX_TAB_ID",
			"pw-ext-step/PW_EXT_MAX_STEP_CHARS",
			"pw-ext-format/PW_EXT_MIN_EXTENSION_VERSION",
			"pw-ext-format/PW_EXT_STEP_EXTENSION_VERSION",
			"pw-ext-format/PW_EXT_DEFAULT_TIMEOUT_MS",
			"pw-ext-format/PW_EXT_MAX_TIMEOUT_MS",
			"pw-ext-format/PW_EXT_MAX_IMAGE_CHARS",
			"phi-sites/PHI_SITES_MAX",
			"pw-ext-network/PW_EXT_NETWORK_MAX_ENTRIES",
			"webmcp-format/WEBMCP_SCRIPT_MAX_BYTES",
			"relay-features/PW_EXT_RELAY",
		])
			expect(names.has(name), name).toBe(true);
	});

	test("the parseKeyChord rows hold a chord, a modifier chord and a rejected chord", () => {
		const keys = wireRows("pw-ext", "keys").filter((row) => row.exports[0] === "keyboard-keys/parseKeyChord");
		expect(keys.some((row) => row.valid && (row.result as { modifiers: string[] }).modifiers.length === 0)).toBe(true);
		expect(keys.some((row) => row.valid && (row.result as { modifiers: string[] }).modifiers.length > 0)).toBe(true);
		expect(keys.some((row) => !row.valid)).toBe(true);
	});
});

describe("wire pw-ext manifest", () => {
	const pwManifest = (): Manifest =>
		JSON.parse(readFileSync(join(FIXTURE_ROOT, "pw-ext", "manifest.json"), "utf8")) as Manifest;

	test("every runtime export of a registered module has a known mark", async () => {
		const manifest = pwManifest();
		for (const [name, load] of Object.entries(PW_EXT_MODULES)) {
			const marks = manifest.modules[name];
			expect(marks, name).toBeDefined();
			const module = (await load()) as Record<string, unknown>;
			for (const key of Object.keys(module)) {
				const entry = marks?.[key];
				expect(entry, `${name}/${key} has no mark`).toBeDefined();
				expect(entry?.mark).toMatch(/^(validator|constant|not-ported|owned-by-slice-\d+)$/);
				if (entry?.mark === "not-ported" || entry?.mark.startsWith("owned-by-slice-"))
					expect((entry.reason ?? "").trim().length).toBeGreaterThan(0);
			}
			for (const key of Object.keys(marks ?? {})) expect(key in module, `${name}/${key} is not an export`).toBe(true);
		}
	});

	test("a constant mark holds the value of the export", async () => {
		const manifest = pwManifest();
		for (const [name, load] of Object.entries(PW_EXT_MODULES)) {
			const module = (await load()) as Record<string, unknown>;
			for (const [key, entry] of Object.entries(manifest.modules[name] ?? {}))
				if (entry.mark === "constant") expect(entry.value, `${name}/${key}`).toEqual(module[key]);
		}
	});

	test("every export marked validator has a valid and an invalid row", () => {
		const manifest = pwManifest();
		const rows = [...pwExtRows, ...relayRows].map(({ row }) => row);
		for (const [name, marks] of Object.entries(manifest.modules)) {
			for (const [key, entry] of Object.entries(marks)) {
				if (entry.mark !== "validator") continue;
				const mine = rows.filter((row) => row.exports.includes(`${name}/${key}`));
				expect(mine.some((row) => row.valid), `${name}/${key} has no valid row`).toBe(true);
				expect(mine.some((row) => !row.valid), `${name}/${key} has no invalid row`).toBe(true);
			}
		}
	});

	test("the registered modules include the PW_EXT_RELAY and pwExtStep exports the daemon imports", () => {
		const manifest = pwManifest();
		expect(manifest.modules["relay-features"]?.PW_EXT_RELAY).toBeDefined();
		expect(manifest.modules["pw-ext-step"]?.pwExtStep?.mark).toBe("validator");
	});
});

describe("wire url fixtures through new URL()", () => {
	for (const row of urlRows) {
		test(`url/${row.name} is the new URL() result of Bun`, () => {
			const input = row.input;
			const supported = (() => {
				try {
					const { protocol } = new URL(input);
					return protocol === "http:" || protocol === "https:";
				} catch {
					return false;
				}
			})();
			expect((row as unknown as { supported: boolean }).supported).toBe(supported);
			if (!supported) return;
			const url = new URL(input);
			const origin = url.origin;
			url.hash = "";
			expect(row.result).toEqual({
				href: url.href,
				origin,
				protocol: url.protocol,
				hostname: url.hostname,
				port: url.port,
				pathname: url.pathname,
				search: url.search,
			});
		});
	}
});

describe("wire url range probe through new URL()", () => {
	const blocks = (
		JSON.parse(readFileSync(join(FIXTURE_ROOT, "url", "ranges.json"), "utf8")) as {
			blocks: { name: string; start: number; end: number; accepted: Record<string, string> }[];
		}
	).blocks;

	test("the probe holds a block for each script the old exclusion covered and each letter block outside the mapped blocks", () => {
		expect(blocks.map((block) => block.name)).toEqual([
			"hebrew",
			"arabic",
			"syriac",
			"arabic-supplement",
			"thaana",
			"nko",
			"arabic-extended-a",
			"devanagari",
			"thai",
			"hebrew-presentation-forms",
			"arabic-presentation-forms-a",
			"arabic-presentation-forms-b",
			"latin-1-supplement",
			"latin-extended-a",
			"latin-extended-b",
			"latin-extended-additional",
			"letterlike-symbols",
			"linear-b-syllabary",
			"old-italic",
			"gothic",
			"deseret",
			"osage",
			"vithkuqi",
			"warang-citi",
			"medefaidrin",
			"adlam",
		]);
	});

	for (const block of blocks) {
		test(`url range ${block.name} lists the code points that new URL() accepts and their hostnames`, () => {
			const accepted: Record<string, string> = {};
			for (let point = block.start; point <= block.end; point++) {
				if (point >= 0xd800 && point <= 0xdfff) continue;
				try {
					accepted[point.toString(16).toUpperCase().padStart(4, "0")] = new URL(`http://${String.fromCodePoint(point)}/`).hostname;
				} catch {
					continue;
				}
			}
			expect(Object.keys(block.accepted).length).toBeGreaterThan(0);
			expect(block.accepted).toEqual(accepted);
		});
	}
});

describe("wire url letter table", () => {
	const letters = JSON.parse(readFileSync(join(FIXTURE_ROOT, "url", "letters.json"), "utf8")) as {
		ranges: [number, number][];
		lowered: [number, number][];
	};
	const kept = (point: number) => letters.ranges.some(([start, end]) => point >= start && point <= end);

	test("keeps a letter only when new URL() gives the punycode of its lowercase form", () => {
		for (const point of [0xe9, 0xdf, 0x3b1, 0x131, 0x4e00]) {
			const text = String.fromCodePoint(point);
			expect(kept(point)).toBe(true);
			expect(new URL(`http://${text}/`).hostname).toBe(new URL(`http://${text.toLowerCase()}/`).hostname);
		}
	});

	test("leaves out letters that new URL() maps to another form and letters that compose under NFC", () => {
		for (const point of [0xaa, 0xba, 0xb5, 0x132, 0x13f, 0x1c4, 0x1c5, 0x1c6, 0x1e9a, 0x958, 0xe33, 0x1161, 0x11a8, 0x1ee00]) {
			expect(kept(point)).toBe(false);
		}
		expect(() => new URL("http://xn--hba.com/")).toThrow();
		expect(() => new URL("http://xn--ypd8q/")).toThrow();
	});

	test("lists the lowercase form of each kept capital letter", () => {
		expect(letters.lowered).toContainEqual([0xc0, 0xe0]);
		expect(letters.lowered).toContainEqual([0x391, 0x3b1]);
		for (const [point, lower] of letters.lowered) {
			expect(kept(point)).toBe(true);
			expect(String.fromCodePoint(point).toLowerCase()).toBe(String.fromCodePoint(lower));
		}
	});
});

const PROTO_INBOX_DIRS = ["proto", "inbox"] as const;
const PROTO_INBOX_MODULE = { proto: "proto-format", inbox: "inbox-format" } as const;
const PROTO_INBOX_EDGES = [
	"identifier-at-128",
	"identifier-over-128",
	"final-line-feed",
	"non-ascii-digit",
	"preview-at-600000",
	"preview-over-600000",
	"timeout-ms-0",
	"timeout-ms-minus-1",
	"timeout-ms-over-max",
	"timeout-ms-1e400",
	"timeout-ms-string",
	"integer-1-point-0",
	"integer-1-point-5",
	"inbox-response-at-786432",
	"inbox-response-over-786432",
	"duplicate-key",
	"lone-surrogate",
	"white-space",
	"url-fragment",
	"url-uppercase-host",
	"url-default-port",
	"url-ipv6-host",
	"url-percent-encoded-path",
	"url-non-http-scheme",
] as const;
const TWO_ERRORS = "two-errors";
const PROTO_VALIDATORS = [
	"validateProtoCliRequest",
	"validateProtoMarkedUrl",
	"validateProtoBrowserData",
	"validateStyleGuide",
	"validateProtoNotReadyError",
	"validateVerdict",
	"PROTO_WIRE",
] as const;
const INBOX_VALIDATORS = [
	"validateInboxProvider",
	"validateInboxProfileName",
	"validateInboxProfile",
	"validateInboxAuthCache",
	"validateInboxBrowserRequest",
	"validateInboxBrowserResponse",
	"validateInboxCliRequest",
	"INBOX_WIRE",
] as const;
const PROTO_NOT_PORTED = [
	"validateProtoPlan",
	"validateProtoRenderLimits",
	"canonicalizeStyleGuide",
	"escapeHtml",
	"sanitizeVariationHtml",
	"assembleAnswerPage",
] as const;
const WIRE_FRAME_TYPES: Record<string, string[]> = {
	"proto-format/PROTO_WIRE": ["proto-browser-request", "proto-browser-result", "proto-browser-progress"],
	"inbox-format/INBOX_WIRE": ["inbox-browser-request", "inbox-browser-result"],
};
const RESULT_BEARING = [
	"proto-format/markedUrlForTimeout",
	"proto-format/validateProtoMarkedUrl",
	"proto-format/PROTO_WIRE",
	"inbox-format/validateInboxProvider",
	"inbox-format/validateInboxProfileName",
	"inbox-format/INBOX_WIRE",
];

const protoInboxFiles = (dir: string): string[] => {
	const path = join(FIXTURE_ROOT, dir);
	return existsSync(path) ? readdirSync(path).filter((name) => name.endsWith(".json") && name !== "manifest.json").sort() : [];
};
const protoInboxRows = PROTO_INBOX_DIRS.flatMap((dir) =>
	protoInboxFiles(dir).flatMap((file) =>
		wireRows(dir, file.replace(/\.json$/, "")).map((row) => ({ dir, file, row })),
	),
);

async function runProtoInbox(row: WireRow): Promise<Outcome> {
	const [moduleName, exportName] = row.exports[0]?.split("/") as [string, string];
	const module = (await import(`../src/${moduleName}`)) as Record<string, any>;
	const value: any = row.absent ? undefined : JSON.parse(inputText(row));
	switch (exportName) {
		case "validateProtoMarkedUrl":
			return attempt(() => module.validateProtoMarkedUrl(value, row.path));
		case "markedUrlForTimeout":
			return { ok: true, result: module.markedUrlForTimeout(value) };
		case "PROTO_WIRE":
		case "INBOX_WIRE":
			return attempt(() => {
				module[exportName].validators[row.type as string](value, row.path ?? "chat frame");
				const { requestId } = value;
				return (row.type as string).endsWith("-result") ? { requestId, ok: value.ok } : { requestId };
			});
		case "validateProtoCliRequest":
		case "validateProtoBrowserData":
		case "validateStyleGuide":
		case "validateProtoNotReadyError":
		case "validateVerdict":
		case "validateInboxProvider":
		case "validateInboxProfileName":
		case "validateInboxProfile":
		case "validateInboxAuthCache":
		case "validateInboxBrowserRequest":
		case "validateInboxBrowserResponse":
		case "validateInboxCliRequest":
			return attempt(() => module[exportName](value));
		default:
			return { ok: true, result: module[exportName] };
	}
}

describe("wire proto and inbox fixture layout", () => {
	for (const dir of PROTO_INBOX_DIRS) {
		test(`wire/${dir} holds row files with rows of unique names and a manifest`, () => {
			expect(protoInboxFiles(dir).length).toBeGreaterThan(0);
			expect(existsSync(join(FIXTURE_ROOT, dir, "manifest.json"))).toBe(true);
			for (const file of protoInboxFiles(dir)) {
				const names = wireRows(dir, file.replace(/\.json$/, "")).map((row) => row.name);
				expect(names.length, file).toBeGreaterThan(0);
				expect(new Set(names).size, file).toBe(names.length);
			}
		});
	}

	for (const edge of PROTO_INBOX_EDGES) {
		test(`a row of wire/proto or wire/inbox carries the edge tag ${edge}`, () => {
			const tags = new Set(protoInboxRows.flatMap(({ row }) => row.edge ?? []));
			expect(tags.has(edge)).toBe(true);
		});
	}

	test("the wire frame rows name the frame type of the validator they run", () => {
		for (const { row } of protoInboxRows.filter(({ row }) => (row.exports[0] ?? "") in WIRE_FRAME_TYPES)) {
			expect(WIRE_FRAME_TYPES[row.exports[0] as string]).toContain(row.type as string);
		}
	});

	test("the rows of the result-bearing exports carry the result", () => {
		for (const { row } of protoInboxRows.filter(({ row }) => RESULT_BEARING.includes(row.exports[0] as string) && row.valid && row.parse !== "fail")) {
			expect(row.result, `${row.exports[0]}/${row.name}`).toBeDefined();
		}
	});
});

describe("wire proto and inbox fixtures through the TS validators", () => {
	for (const { dir, file, row } of protoInboxRows.filter(({ row }) => row.valid)) {
		test(`${dir}/${file}/${row.name} gives the fixture result`, async () => {
			const outcome = await runProtoInbox(row);
			expect(outcome.error).toBeUndefined();
			expect(outcome.ok).toBe(true);
			if (row.result !== undefined) expect(outcome.result).toEqual(row.result);
		});
	}

	for (const { dir, file, row } of protoInboxRows.filter(({ row }) => !row.valid && row.parse !== "fail")) {
		test(`${dir}/${file}/${row.name} is rejected with the fixture text`, async () => {
			const outcome = await runProtoInbox(row);
			expect(outcome.ok).toBe(false);
			expect(outcome.error).toBe(row.error);
		});
	}

	for (const { dir, file, row } of protoInboxRows.filter(({ row }) => row.parse === "fail")) {
		test(`${dir}/${file}/${row.name} does not parse as JSON`, () => {
			expect(() => JSON.parse(inputText(row))).toThrow();
		});
	}

	for (const { dir, file, row } of protoInboxRows.filter(({ row }) => (row.secrets ?? []).length > 0)) {
		test(`${dir}/${file}/${row.name} puts no secret into its error text`, () => {
			for (const secret of row.secrets as string[]) expect(row.error ?? "").not.toContain(secret);
		});
	}
});

describe("wire proto and inbox manifests", () => {
	const manifestOf = (dir: (typeof PROTO_INBOX_DIRS)[number]): Manifest =>
		JSON.parse(readFileSync(join(FIXTURE_ROOT, dir, "manifest.json"), "utf8")) as Manifest;
	const rowsFor = (key: string) => protoInboxRows.filter(({ row }) => row.exports.includes(key)).map(({ row }) => row);

	for (const dir of PROTO_INBOX_DIRS) {
		const moduleName = PROTO_INBOX_MODULE[dir];

		test(`${moduleName}: every runtime export has a known mark and every mark is an export`, async () => {
			const marks = manifestOf(dir).modules[moduleName] ?? {};
			const module = (await import(`../src/${moduleName}`)) as Record<string, unknown>;
			for (const key of Object.keys(module)) {
				const entry = marks[key];
				expect(entry, `${moduleName}/${key} has no mark`).toBeDefined();
				expect(entry?.mark).toMatch(/^(validator|constant|not-ported|owned-by-slice-\d+)$/);
				if (entry?.mark === "not-ported" || entry?.mark.startsWith("owned-by-slice-"))
					expect((entry.reason ?? "").trim().length).toBeGreaterThan(0);
				if (entry?.mark === "constant") expect(entry.value, `${moduleName}/${key}`).toEqual(module[key]);
			}
			for (const key of Object.keys(marks)) expect(key in module, `${moduleName}/${key} is not an export`).toBe(true);
		});
	}

	test("the ported validators are marked validator and each has a valid and an invalid row", () => {
		for (const [dir, names] of [["proto", PROTO_VALIDATORS], ["inbox", INBOX_VALIDATORS]] as const) {
			const moduleName = PROTO_INBOX_MODULE[dir];
			for (const name of names) {
				expect(manifestOf(dir).modules[moduleName]?.[name]?.mark, `${moduleName}/${name}`).toBe("validator");
				const mine = rowsFor(`${moduleName}/${name}`);
				expect(mine.some((row) => row.valid), `${moduleName}/${name} has no valid row`).toBe(true);
				expect(mine.some((row) => !row.valid && row.parse !== "fail"), `${moduleName}/${name} has no invalid row`).toBe(true);
			}
		}
	});

	test("the Bun CLI only exports are marked not-ported with a reason", () => {
		for (const name of PROTO_NOT_PORTED) {
			const entry = manifestOf("proto").modules["proto-format"]?.[name];
			expect(entry?.mark, name).toBe("not-ported");
			expect((entry?.reason ?? "").trim().length, name).toBeGreaterThan(0);
		}
	});

	test("each ported validator has a two-errors row that fails on the first check, and each wire frame type has one", () => {
		for (const [dir, names] of [["proto", PROTO_VALIDATORS], ["inbox", INBOX_VALIDATORS]] as const) {
			for (const name of names) {
				const key = `${PROTO_INBOX_MODULE[dir]}/${name}`;
				const twoErrors = rowsFor(key).filter((row) => (row.edge ?? []).includes(TWO_ERRORS));
				expect(twoErrors.length, key).toBeGreaterThan(0);
				expect(twoErrors.every((row) => !row.valid), key).toBe(true);
				for (const type of WIRE_FRAME_TYPES[key] ?? []) expect(twoErrors.some((row) => row.type === type), `${key} ${type}`).toBe(true);
			}
		}
	});

	test("each wire frame type has a valid and an invalid row", () => {
		for (const [key, types] of Object.entries(WIRE_FRAME_TYPES)) {
			for (const type of types) {
				const mine = rowsFor(key).filter((row) => row.type === type);
				expect(mine.some((row) => row.valid), `${key} ${type}`).toBe(true);
				expect(mine.some((row) => !row.valid), `${key} ${type}`).toBe(true);
			}
		}
	});
});
