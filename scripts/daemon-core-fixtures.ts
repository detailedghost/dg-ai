import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDaemonId, daemonIdPath } from "../pkg/common/src/node/daemon-id";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { ensurePrivateDir } from "../pkg/common/src/node/fs";
import { ownerTokenPath, readOwnerToken } from "../pkg/common/src/node/owner-token";
import { readPidFile, writePidFileAtomic } from "../pkg/common/src/node/pidfile";
import { clearNotedSecrets, maskJsonStrings, noteSecret, redactSecrets, redactText, redactLiterals, redactUnknown } from "../pkg/common/src/redact";
import type { FixtureArea } from "./daemon-fixtures";

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

function withHome<T>(run: (paths: ReturnType<typeof resolveDgPaths>) => T): T {
	const home = mkdtempSync(join(tmpdir(), "dg-daemon-fixtures-"));
	try {
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		ensurePrivateDir(paths.daemonDir);
		return run(paths);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

const HANDLE_INPUTS: ReadonlyArray<{ name: string; input: string }> = [
	{ name: "canonical", input: '{"pid":4242,"port":52311,"instanceId":"0123456789abcdef","versions":{"package":"9.13.0","protocol":1}}' },
	{ name: "port-zero-accepted", input: '{"pid":1,"port":0,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "port-65536-accepted", input: '{"pid":1,"port":65536,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "port-fraction-accepted", input: '{"pid":1,"port":1.5,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "pid-negative-accepted", input: '{"pid":-7,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "pid-huge-exponent", input: '{"pid":1e21,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "pid-negative-zero", input: '{"pid":-0,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "protocol-fraction-accepted", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1.5}}' },
	{ name: "package-empty", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"","protocol":1}}' },
	{ name: "instance-id-non-ascii", input: '{"pid":3,"port":10,"instanceId":"\\u00e9\\ud83d\\ude00","versions":{"package":"1.0.0","protocol":2}}' },
	{ name: "surrounding-whitespace", input: ' \n{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}\n' },
	{ name: "extra-key-accepted", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1},"note":"x"}' },
	{ name: "key-order-differs", input: '{"instanceId":"a","port":10,"pid":3,"versions":{"protocol":1,"package":"1.0.0"}}' },
	{ name: "token-key-rejected", input: '{"pid":3,"port":10,"instanceId":"a","token":"t","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "token-key-null-rejected", input: '{"pid":3,"port":10,"instanceId":"a","token":null,"versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "instance-id-missing", input: '{"pid":3,"port":10,"versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "instance-id-empty", input: '{"pid":3,"port":10,"instanceId":"","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "instance-id-number", input: '{"pid":3,"port":10,"instanceId":7,"versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "package-missing", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"protocol":1}}' },
	{ name: "protocol-string", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":"1"}}' },
	{ name: "protocol-null", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":null}}' },
	{ name: "protocol-infinity-literal", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1e400}}' },
	{ name: "versions-missing", input: '{"pid":3,"port":10,"instanceId":"a"}' },
	{ name: "versions-array", input: '{"pid":3,"port":10,"instanceId":"a","versions":[]}' },
	{ name: "pid-string", input: '{"pid":"3","port":10,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "port-null", input: '{"pid":3,"port":null,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "port-missing", input: '{"pid":3,"instanceId":"a","versions":{"package":"1.0.0","protocol":1}}' },
	{ name: "root-array", input: "[]" },
	{ name: "root-null", input: "null" },
	{ name: "root-string", input: '"handle"' },
	{ name: "not-json", input: "{pid:3}" },
	{ name: "empty-file", input: "" },
	{ name: "truncated", input: '{"pid":3,"port":10,"instanceId":"a","versions":{"package":"1.0' },
];

function handleRows() {
	return withHome((paths) =>
		HANDLE_INPUTS.map(({ name, input }) => {
			writeFileSync(paths.pidPath, input);
			const handle = readPidFile(paths);
			if (handle === undefined) return { name, input, accepted: false };
			const known = {
				pid: handle.pid,
				port: handle.port,
				instanceId: handle.instanceId,
				versions: { package: handle.versions.package, protocol: handle.versions.protocol },
			};
			writePidFileAtomic(paths, known);
			const text = readFileSync(paths.pidPath, "utf8");
			return { name, input, accepted: true, text, handle: { pid: known.pid, port: known.port, instanceId: known.instanceId, package: known.versions.package, protocol: known.versions.protocol } };
		}),
	);
}

const TOKEN_43 = Buffer.from(createHash("sha256").update("dg-daemon-fixture-owner-token").digest()).toString("base64url");

const FILE_CONTENTS: ReadonlyArray<{ name: string; content: string }> = [
	{ name: "plain", content: TOKEN_43 },
	{ name: "trailing-newline", content: `${TOKEN_43}\n` },
	{ name: "surrounding-spaces", content: `  ${TOKEN_43} \t\n` },
	{ name: "crlf", content: `${TOKEN_43}\r\n` },
	{ name: "empty", content: "" },
	{ name: "whitespace-only", content: " \n\t " },
	{ name: "byte-order-mark-wrapped", content: `﻿${TOKEN_43}﻿` },
	{ name: "no-break-space-wrapped", content: ` ${TOKEN_43} ` },
	{ name: "em-space-wrapped", content: ` ${TOKEN_43} ` },
	{ name: "next-line-not-trimmed", content: `\u0085${TOKEN_43}\u0085` },
	{ name: "zero-width-space-not-trimmed", content: `​${TOKEN_43}` },
	{ name: "inner-space-kept", content: "two words" },
];

function secretFileRows() {
	const owner = withHome((paths) =>
		FILE_CONTENTS.map(({ name, content }) => {
			writeFileSync(ownerTokenPath(paths), content);
			const token = readOwnerToken(paths);
			clearNotedSecrets();
			return { name, content, expected: token ?? null };
		}),
	);
	const id = withHome((paths) =>
		FILE_CONTENTS.filter(({ content }) => content.trim().length > 0).map(({ name, content }) => {
			writeFileSync(daemonIdPath(paths), content);
			const value = ensureDaemonId(paths);
			clearNotedSecrets();
			return { name, content, expected: value };
		}),
	);
	return { ownerToken: owner, daemonId: id };
}

const handleFile = () =>
	render({
		source: "validateDaemonHandle through readPidFile and writePidFileAtomic of pkg/common/src/node/pidfile.ts, one temp DG_HOME",
		rows: handleRows(),
	});

const secretsFile = () =>
	render({
		source: "readOwnerToken and ensureDaemonId of pkg/common/src/node; expected is the value Bun returns for a file with that content",
		...secretFileRows(),
	});

const STRINGIFY_SOURCES: ReadonlyArray<{ name: string; source: string }> = [
	{ name: "null", source: "null" },
	{ name: "true", source: "true" },
	{ name: "false", source: "false" },
	{ name: "empty-string", source: '""' },
	{ name: "ascii-string", source: '"hello world"' },
	{ name: "every-control-character", source: `"${Array.from({ length: 32 }, (_, i) => `\\u${i.toString(16).padStart(4, "0")}`).join("")}"` },
	{ name: "named-escapes", source: '"\\b\\t\\n\\f\\r"' },
	{ name: "quote-and-backslash", source: '"a\\"b\\\\c"' },
	{ name: "solidus-stays-raw", source: '"a/b\\/c"' },
	{ name: "delete-character-stays-raw", source: '"\\u007f"' },
	{ name: "line-separator-stays-raw", source: '"\\u2028\\u2029"' },
	{ name: "non-bmp-character", source: '"\\ud83d\\ude00 \\ud83d\\ude00"' },
	{ name: "lone-high-surrogate", source: '"\\ud800"' },
	{ name: "lone-low-surrogate", source: '"\\udc00"' },
	{ name: "lone-high-surrogate-then-text", source: '"\\ud800a"' },
	{ name: "reversed-surrogates", source: '"\\ude00\\ud83d"' },
	{ name: "lowercase-escape-hex", source: '"\\udbff\\u001f"' },
	{ name: "accented-and-cjk", source: '"é こんにちは"' },
	{ name: "zero", source: "0" },
	{ name: "negative-zero", source: "-0" },
	{ name: "integer", source: "42" },
	{ name: "negative-integer", source: "-17" },
	{ name: "fraction", source: "0.1" },
	{ name: "classic-sum-digits", source: "0.30000000000000004" },
	{ name: "one-e21", source: "1e21" },
	{ name: "one-e20", source: "1e20" },
	{ name: "one-e-7", source: "1e-7" },
	{ name: "one-e-6", source: "0.000001" },
	{ name: "one-and-a-half-e-7", source: "1.5e-7" },
	{ name: "integer-above-2-pow-53", source: "9007199254740993" },
	{ name: "twenty-digit-integer", source: "12345678901234567890" },
	{ name: "max-double", source: "1.7976931348623157e308" },
	{ name: "min-subnormal", source: "5e-324" },
	{ name: "overflow-to-infinity", source: "1e400" },
	{ name: "underflow-to-zero", source: "1e-400" },
	{ name: "exponent-with-fraction", source: "1.2345e25" },
	{ name: "empty-array", source: "[]" },
	{ name: "empty-object", source: "{}" },
	{ name: "array-of-scalars", source: '[1,"a",null,true,false,[],{}]' },
	{ name: "object-insertion-order", source: '{"z":1,"a":2,"m":3}' },
	{ name: "integer-like-keys-first", source: '{"b":1,"2":2,"a":3,"1":4,"10":5}' },
	{ name: "large-integer-like-keys", source: '{"4294967295":1,"4294967294":2,"x":3,"01":4,"-1":5,"1.5":6}' },
	{ name: "nested-key-order", source: '{"outer":{"z":[{"b":1,"a":2}],"a":{"y":null,"x":0}},"first":true}' },
	{ name: "escaped-key", source: '{"a\\"b":1,"\\u2028":2,"\\ud800":3,"\\u0000":4}' },
	{ name: "proto-key", source: '{"__proto__":1,"constructor":2}' },
	{ name: "empty-nested-containers", source: '{"a":[],"b":{},"c":[[],{}],"d":[{}]}' },
	{ name: "duplicate-key", source: '{"a":1,"b":2,"a":3}' },
];

function stringifyFile() {
	return render({
		source: "JSON.stringify(JSON.parse(source)) and JSON.stringify(JSON.parse(source), null, 2)",
		rows: STRINGIFY_SOURCES.map(({ name, source }) => {
			const value = JSON.parse(source);
			return { name, source, compact: JSON.stringify(value), indent2: JSON.stringify(value, null, 2) };
		}),
	});
}

const utf8 = (text: string): string => hexOf(Buffer.from(text, "utf8"));
const bytesHex = (...bytes: number[]): string => hexOf(Uint8Array.from(bytes));
const ascii = (text: string, ...tail: number[]): string => hexOf(Uint8Array.from([...Buffer.from(text, "utf8"), ...tail]));

const PARSE_INPUTS: ReadonlyArray<{ name: string; hex: string }> = [
	{ name: "object-with-array", hex: utf8('{"a":[1,2,{"b":null}],"c":"d"}') },
	{ name: "whitespace-between-tokens", hex: utf8(' \t\r\n[ 1 ,\n2 ] \n') },
	{ name: "duplicate-key-first-position-last-value", hex: utf8('{"a":1,"b":2,"a":3}') },
	{ name: "duplicate-key-three-times", hex: utf8('{"k":1,"j":2,"k":3,"j":4,"k":5}') },
	{ name: "overflow-number-is-infinity", hex: utf8("[1e400,-1e400]") },
	{ name: "negative-zero-number", hex: utf8("[-0,0,-0.0]") },
	{ name: "exponent-forms", hex: utf8("[1E2,1e+2,1e-2,0.5E1,0e0]") },
	{ name: "integer-above-2-pow-53", hex: utf8("[9007199254740993,12345678901234567890]") },
	{ name: "lone-high-surrogate-escape", hex: utf8('"\\ud800"') },
	{ name: "lone-low-surrogate-escape", hex: utf8('"\\udc00"') },
	{ name: "surrogate-pair-escape", hex: utf8('"\\ud83d\\ude00"') },
	{ name: "high-surrogate-then-text", hex: utf8('"\\ud83dx"') },
	{ name: "lone-surrogate-escape-as-key", hex: utf8('{"\\ud800":1}') },
	{ name: "all-escapes", hex: utf8('"\\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9"') },
	{ name: "integer-like-keys-ascending", hex: utf8('{"b":1,"2":2,"1":3,"a":4,"10":5,"0":6}') },
	{ name: "array-index-boundary-keys", hex: utf8('{"4294967295":1,"4294967294":2,"4294967296":3,"01":4,"-1":5,"1.5":6,"0":7}') },
	{ name: "proto-key-is-own-property", hex: utf8('{"__proto__":{"x":1},"a":2}') },
	{ name: "empty-containers", hex: utf8('{"a":[],"b":{}}') },
	{ name: "scalar-root-null", hex: utf8("null") },
	{ name: "scalar-root-number", hex: utf8("  12.5  ") },
	{ name: "leading-byte-order-mark", hex: ascii("", 0xef, 0xbb, 0xbf) + utf8("{}") },
	{ name: "utf8-multibyte-text", hex: utf8('"é 😀 こんにちは"') },
	{ name: "invalid-utf8-lone-continuation-byte", hex: ascii('"', 0x80) + utf8('"') },
	{ name: "invalid-utf8-ff-byte", hex: ascii('"', 0xff) + utf8('"') },
	{ name: "invalid-utf8-truncated-three-byte-sequence", hex: ascii('"', 0xe2, 0x82) + utf8('"') },
	{ name: "invalid-utf8-overlong-slash", hex: ascii('"', 0xc0, 0xaf) + utf8('"') },
	{ name: "invalid-utf8-encoded-surrogate", hex: ascii('"', 0xed, 0xa0, 0x80) + utf8('"') },
	{ name: "invalid-utf8-outside-string", hex: ascii("[1,", 0xff) + utf8("]") },
	{ name: "line-separator-raw-in-string", hex: utf8('"  "') },
	{ name: "comment-line", hex: utf8("// note\n1") },
	{ name: "comment-block", hex: utf8("/* note */ 1") },
	{ name: "trailing-comma-array", hex: utf8("[1,]") },
	{ name: "trailing-comma-object", hex: utf8('{"a":1,}') },
	{ name: "leading-comma-array", hex: utf8("[,1]") },
	{ name: "leading-zero-number", hex: utf8("01") },
	{ name: "plus-sign-number", hex: utf8("+1") },
	{ name: "bare-fraction", hex: utf8(".5") },
	{ name: "trailing-dot-number", hex: utf8("1.") },
	{ name: "dangling-exponent", hex: utf8("1e") },
	{ name: "lone-minus", hex: utf8("-") },
	{ name: "hex-number", hex: utf8("0x10") },
	{ name: "nan-literal", hex: utf8("NaN") },
	{ name: "infinity-literal", hex: utf8("Infinity") },
	{ name: "undefined-literal", hex: utf8("undefined") },
	{ name: "single-quoted-string", hex: utf8("'a'") },
	{ name: "unquoted-key", hex: utf8("{a:1}") },
	{ name: "bad-escape", hex: utf8('"\\x41"') },
	{ name: "short-unicode-escape", hex: utf8('"\\u12"') },
	{ name: "raw-control-character-in-string", hex: bytesHex(0x22, 0x01, 0x22) },
	{ name: "raw-newline-in-string", hex: utf8('"a\nb"') },
	{ name: "unterminated-string", hex: utf8('"abc') },
	{ name: "unterminated-array", hex: utf8("[1,2") },
	{ name: "unterminated-object", hex: utf8('{"a":1') },
	{ name: "missing-colon", hex: utf8('{"a" 1}') },
	{ name: "missing-comma", hex: utf8("[1 2]") },
	{ name: "trailing-garbage", hex: utf8("1 2") },
	{ name: "two-documents", hex: utf8("{}{}") },
	{ name: "empty-input", hex: "" },
	{ name: "whitespace-only-input", hex: utf8("  \n") },
	{ name: "form-feed-whitespace", hex: bytesHex(0x0c) + utf8("1") },
	{ name: "no-break-space-whitespace", hex: bytesHex(0xc2, 0xa0) + utf8("1") },
	{ name: "true-prefix-garbage", hex: utf8("truex") },
	{ name: "capitalized-literal", hex: utf8("True") },
	{ name: "nul-byte-after-value", hex: ascii("1", 0x00) },
];

type ParseInput = { hex: string } | { repeat: { open: string; close: string; core: string; depth: number } };

const repeatText = (open: string, core: string, close: string, depth: number): string => open.repeat(depth) + core + close.repeat(depth);

const DEPTH_ROWS: ReadonlyArray<{ name: string; open: string; close: string; core: string; depth: number }> = [
	{ name: "array-depth-64", open: "[", close: "]", core: "", depth: 64 },
	{ name: "array-depth-65", open: "[", close: "]", core: "", depth: 65 },
	{ name: "array-depth-1000", open: "[", close: "]", core: "", depth: 1000 },
	{ name: "array-depth-4096", open: "[", close: "]", core: "", depth: 4096 },
	{ name: "object-depth-64", open: '{"a":', close: "}", core: "null", depth: 64 },
	{ name: "object-depth-1000", open: '{"a":', close: "}", core: "null", depth: 1000 },
];

function parseRow(name: string, input: ParseInput, text: string) {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { name, input, ok: false };
	}
	const compact = JSON.stringify(value);
	return compact === text ? { name, input, ok: true, textIsInput: true } : { name, input, ok: true, text: compact };
}

function parseFile() {
	const rows = [
		...PARSE_INPUTS.map(({ name, hex }) => parseRow(name, { hex }, Buffer.from(hex, "hex").toString("utf8"))),
		...DEPTH_ROWS.map(({ name, open, close, core, depth }) => parseRow(name, { repeat: { open, close, core, depth } }, repeatText(open, core, close, depth))),
	];
	return render({
		source: "JSON.parse(Buffer.from(bytes).toString('utf8')); text is JSON.stringify of the result, textIsInput marks a result whose stringify equals the input",
		rows,
	});
}

type RedactRow = {
	name: string;
	fn: "text" | "secrets" | "literals" | "maskJson" | "unknown";
	message: string;
	secrets?: string[];
	literals?: string[];
	extraPatterns?: { source: string; replacement: string }[];
	noted?: string[];
	env?: Record<string, string>;
	mask?: "redact" | "bracket";
};

const KELVIN = "K";
const LONG_S = "ſ";
const BEARER_TOKEN = "abcABC123abcABC";

const REDACT_ROWS: RedactRow[] = [
	{ name: "plain-text-untouched", fn: "text", message: "nothing to hide here" },
	{ name: "email-at-string-start", fn: "text", message: "user.name+tag@example.com wrote back" },
	{ name: "email-after-text", fn: "text", message: "mail me: Jane@Example.ORG now" },
	{ name: "email-after-allowed-character", fn: "text", message: "x.y@example.com and a-b@c.io" },
	{ name: "email-kept-by-redact-secrets", fn: "secrets", message: "contact a@b.co token=abc" },
	{ name: "bearer-header", fn: "text", message: `Authorization: Bearer ${BEARER_TOKEN}==` },
	{ name: "bearer-lowercase-scheme", fn: "text", message: `got bearer ${BEARER_TOKEN} here` },
	{ name: "cookie-header-pair", fn: "text", message: "Cookie: session=abcdef; theme=dark" },
	{ name: "set-cookie-header", fn: "text", message: "Set-Cookie: id=abc123; Path=/" },
	{ name: "x-api-key-header", fn: "text", message: "x-api-key: k-1212121212" },
	{ name: "url-token-query", fn: "text", message: "http://h/start?token=abcdef&other=1#frag" },
	{ name: "url-code-and-key-query", fn: "text", message: "GET /cb?code=zzz&key=yyy&session=xxx" },
	{ name: "chat-fragment", fn: "text", message: "open http://127.0.0.1:9/start#_chat=AbC_123-xyz now" },
	{ name: "env-style-assignment", fn: "text", message: "MY_API_TOKEN=supersecretvalue1 and PATH=/usr/bin" },
	{ name: "provider-key-prefixes", fn: "text", message: "sk-abcdefgh12 ghp_abcdefghijkl AKIAABCDEFGHIJ xoxb-abcdefgh1" },
	{ name: "jwt-shape", fn: "text", message: "jwt eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeK done" },
	{ name: "json-secret-keys", fn: "text", message: '{"token":"abcdefghij","password":"hunter2hunter2","note":"shorty","apiKey":"12345678"}' },
	{ name: "json-secret-value-with-escape", fn: "text", message: '{"secret":"abc\\"defghij","x":1}' },
	{ name: "kelvin-sign-in-cookie-name", fn: "text", message: `coo${KELVIN}ie: abcdefgh` },
	{ name: "kelvin-sign-in-api-key-header", fn: "text", message: `x-api-${KELVIN}ey: abcdefgh` },
	{ name: "kelvin-sign-in-set-cookie", fn: "text", message: `set-coo${KELVIN}ie: abcdefgh` },
	{ name: "kelvin-sign-in-key-query", fn: "text", message: `?${KELVIN}ey=abcdefgh` },
	{ name: "long-s-in-session-query", fn: "text", message: `?${LONG_S}ession=abcdefgh` },
	{ name: "long-s-in-bearer-scheme-neighbor", fn: "text", message: `Bearer ${LONG_S}abc123` },
	{ name: "ascii-case-insensitive-still-matches", fn: "text", message: "COOKIE: abc and Cookie: def and SET-COOKIE: g" },
	{ name: "explicit-secret-masked", fn: "text", message: "the value hunter-two-secret leaked", secrets: ["hunter-two-secret"] },
	{ name: "explicit-secret-overlapping-occurrences", fn: "text", message: "aaaaaaaaaaaa", secrets: ["aaaaaaaa"] },
	{ name: "secret-shorter-than-eight-left-alone", fn: "text", message: "the value short7! leaked", secrets: ["short7!"] },
	{ name: "secret-of-eight-masked", fn: "text", message: "the value exactly8 leaked", secrets: ["exactly8"] },
	{ name: "literal-short-masked", fn: "text", message: "the value s3 leaked and s3 again", literals: ["s3"] },
	{ name: "literal-empty-ignored", fn: "text", message: "nothing changes", literals: [""] },
	{ name: "literal-whitespace-collapsed-form", fn: "literals", message: "line one two", secrets: ["line  one\t two"] },
	{ name: "literal-json-escaped-form", fn: "literals", message: 'said \\"quoted\\"\\nnext', secrets: ['"quoted"\nnext'] },
	{ name: "literal-line-break-free-form", fn: "literals", message: "ab cdef", secrets: ["ab \ncd\ref"] },
	{ name: "literal-url-encoded", fn: "text", message: "callback?x=my%20secret%2Fvalue%26more", literals: ["my secret/value&more"] },
	{ name: "literal-url-encoded-lowercase-hex", fn: "text", message: "callback?x=my%20secret%2fvalue%26more", literals: ["my secret/value&more"] },
	{ name: "literal-plus-form", fn: "text", message: "body=my+secret+value", literals: ["my secret value"] },
	{ name: "literal-form-encoded-specials", fn: "text", message: "body=a%2Bb%3Dc%26d+e", literals: ["a+b=c&d e"] },
	{ name: "literal-url-encoded-non-ascii", fn: "text", message: "q=%C3%A9%F0%9F%98%80", literals: ["é😀"] },
	{ name: "literal-url-encoded-unreserved-marks", fn: "text", message: "q=a-b_c.d!e~f*g'h(i)j%20k", literals: ["a-b_c.d!e~f*g'h(i)j k"] },
	{ name: "clipped-start-before-ellipsis", fn: "text", message: "failed with supersec… and more", secrets: ["supersecretvalue"] },
	{ name: "clipped-start-of-three-characters", fn: "text", message: "cut sup… here", secrets: ["supersecretvalue"] },
	{ name: "clipped-start-of-two-characters-kept", fn: "text", message: "cut su… here", secrets: ["supersecretvalue"] },
	{ name: "clipped-start-of-literal-form", fn: "text", message: "cut my%20sec… here", literals: ["my secret"] },
	{ name: "escape-sequence-spans-masked-range", fn: "text", message: "key pw-ab\\u0041tail end", secrets: ["pw-ab\\u00"] },
	{ name: "escape-sequence-short-form-spans-masked-range", fn: "text", message: "key pw-abcd\\ntail", secrets: ["pw-abcd\\"] },
	{ name: "escape-sequence-outside-mask-kept", fn: "text", message: "line\\nbreak Bearer abcdefgh\\tend" },
	{ name: "escape-sequence-at-end-of-text", fn: "text", message: "tail secret-12345 \\" , secrets: ["secret-12345"] },
	{ name: "noted-secret-masked", fn: "text", message: "owner token note-token-123456 used", noted: ["note-token-123456"] },
	{ name: "noted-secret-short-ignored", fn: "text", message: "owner token short used", noted: ["short"] },
	{ name: "environment-secret-masked", fn: "text", message: "env value env-secret-value leaked", env: { MY_API_TOKEN: "env-secret-value" } },
	{ name: "environment-secret-short-ignored", fn: "text", message: "env value tiny leaked", env: { MY_API_TOKEN: "tiny" } },
	{ name: "environment-name-without-secret-word-ignored", fn: "text", message: "env value plain-env-value leaked", env: { MY_HOME_DIR: "plain-env-value" } },
	{ name: "environment-name-lowercase-matches", fn: "text", message: "env value lower-env-value leaked", env: { my_password: "lower-env-value" } },
	{ name: "extra-pattern-with-group", fn: "text", message: "ticket internal-4821 and internal-77", extraPatterns: [{ source: "(internal-)[0-9]+", replacement: "$1<id>" }] },
	{ name: "extra-pattern-no-group", fn: "text", message: "ticket internal-4821", extraPatterns: [{ source: "internal-[0-9]+", replacement: "[redacted]" }] },
	{ name: "adjacent-masks-merge", fn: "text", message: "Bearer abcdef12 sk-abcdefgh12" },
	{ name: "unicode-text-around-secret", fn: "text", message: "é😀 hunter-two-secret こんにちは", secrets: ["hunter-two-secret"] },
	{ name: "mask-json-strings-values", fn: "maskJson", message: '{"user":"a@b.co","note":"plain","n":3,"arr":["x@y.io",1,null]}', mask: "redact" },
	{ name: "mask-json-strings-secret-key", fn: "maskJson", message: '{"token":"abcdefghij","password":"short","inner":{"secret":"abcdefghijk"}}', mask: "redact" },
	{ name: "mask-json-strings-keys-masked", fn: "maskJson", message: '{"a@b.co":1,"k":"v"}', mask: "redact" },
	{ name: "mask-json-strings-bracket-callback", fn: "maskJson", message: '{"a":"x","b":["y"]}', mask: "bracket" },
	{ name: "mask-json-strings-escapes", fn: "maskJson", message: '{"a":"line\\nbreak \\"q\\" \\u00e9 \\ud83d\\ude00"}', mask: "bracket" },
	{ name: "mask-json-strings-batch-separator-in-value", fn: "maskJson", message: '{"a":"x\\n\\u0000\\ny","b":"z@w.io"}', mask: "redact" },
	{ name: "mask-json-strings-not-json", fn: "maskJson", message: "{not json", mask: "redact" },
	{ name: "mask-json-strings-empty-object", fn: "maskJson", message: "{}", mask: "redact" },
	{ name: "mask-json-strings-whitespace-kept", fn: "maskJson", message: ' {\n "a" : "b@c.de" ,\n "n" : [ 1 , 2 ] } ', mask: "redact" },
	{ name: "bearer-nbsp-separator", fn: "text", message: `Bearer\u00a0${BEARER_TOKEN} tail` },
	{ name: "bearer-feff-separator", fn: "text", message: `Bearer\ufeff${BEARER_TOKEN} tail` },
	{ name: "bearer-line-separator", fn: "text", message: `Bearer\u2028${BEARER_TOKEN} tail` },
	{ name: "bearer-ideographic-space-separator", fn: "text", message: `Bearer\u3000${BEARER_TOKEN} tail` },
	{ name: "header-nbsp-before-colon", fn: "text", message: "Cookie\u00a0: session=abcdef; theme=dark" },
	{ name: "header-feff-after-colon", fn: "text", message: "x-api-key:\ufeffk-1212121212 rest" },
	{ name: "header-line-separator-after-colon", fn: "text", message: "Authorization:\u2028Basic abcdef rest" },
	{ name: "header-ideographic-space-after-colon", fn: "text", message: "Set-Cookie:\u3000id=abc123; Path=/" },
	{ name: "header-value-stops-at-nbsp", fn: "text", message: "Cookie: abc\u00a0def; more" },
	{ name: "header-value-stops-at-feff", fn: "text", message: "x-api-key: abc\ufeffdef more" },
	{ name: "header-value-stops-at-line-separator", fn: "text", message: "Cookie: abc\u2028def more" },
	{ name: "header-value-stops-at-ideographic-space", fn: "text", message: "Cookie: abc\u3000def more" },
	{ name: "url-query-value-stops-at-nbsp", fn: "text", message: "?token=abcdef\u00a0tail&x=1" },
	{ name: "url-query-value-stops-at-ideographic-space", fn: "text", message: "?code=abcdef\u3000tail" },
	{ name: "env-value-stops-at-nbsp", fn: "text", message: "MY_API_TOKEN=secretvalue1\u00a0after" },
	{ name: "env-value-stops-at-line-separator", fn: "text", message: "MY_API_TOKEN=secretvalue1\u2028after" },
	{ name: "env-value-stops-at-feff", fn: "text", message: "MY_API_TOKEN=secretvalue1\ufeffafter" },
	{ name: "json-key-nbsp-around-colon", fn: "text", message: '{"token"\u00a0:\u00a0"abcdefghij"}' },
	{ name: "json-key-feff-around-colon", fn: "text", message: '{"password"\ufeff:\ufeff"hunter2hunter2"}' },
	{ name: "json-key-line-separator-around-colon", fn: "text", message: '{"secret"\u2028:\u2028"abcdefghij"}' },
	{ name: "json-key-ideographic-space-around-colon", fn: "text", message: '{"apiKey"\u3000:\u3000"12345678"}' },
	{ name: "non-ascii-letter-before-sk-prefix", fn: "text", message: "\u00e9sk-abcdefgh12 tail" },
	{ name: "non-ascii-letter-before-akia-prefix", fn: "text", message: "\u00e9AKIAABCDEFGHIJ tail" },
	{ name: "non-ascii-letter-before-env-name", fn: "text", message: "\u00e9MY_TOKEN=secretvalue1 tail" },
	{ name: "non-ascii-letter-before-jwt", fn: "text", message: "\u00e9eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeK tail" },
	{ name: "non-ascii-letter-after-provider-key", fn: "text", message: "sk-abcdefgh12\u00e9 tail" },
	{ name: "non-ascii-letter-after-jwt", fn: "text", message: "eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeK\u00e9 tail" },
	{ name: "non-ascii-letter-after-akia-key", fn: "text", message: "AKIAABCDEFGHIJ\u00e9 tail" },
	{ name: "unknown-string-redacted", fn: "unknown", message: "Bearer abcdefgh and a@b.co" },
];

const LONG_ROW = {
	name: "line-near-the-log-size-cap",
	fn: "text",
	repeat: { text: "a", count: 4_999_900, suffix: " Bearer abcdef123456 done" },
} as const;

function runRedact(row: RedactRow, message: string): string | null {
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, row.env ?? {});
	clearNotedSecrets();
	for (const value of row.noted ?? []) noteSecret(value);
	try {
		const options = {
			literals: row.literals,
			extraPatterns: row.extraPatterns?.map(({ source, replacement }) => ({ pattern: new RegExp(source, "g"), replacement })),
		};
		switch (row.fn) {
			case "text":
				return redactText(message, row.secrets ?? [], options);
			case "secrets":
				return redactSecrets(message, row.secrets ?? [], options);
			case "literals":
				return redactLiterals(message, row.secrets ?? []);
			case "maskJson":
				return (
					maskJsonStrings(message, row.mask === "bracket" ? (value) => `<${value}>` : (value) => redactText(value, [], options)) ?? null
				);
			case "unknown":
				return redactUnknown(message) as string;
			default:
				return row.fn satisfies never;
		}
	} finally {
		clearNotedSecrets();
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

function redactFile() {
	const rows = REDACT_ROWS.map((row) => ({ ...row, expected: runRedact(row, row.message) }));
	const longMessage = LONG_ROW.repeat.text.repeat(LONG_ROW.repeat.count) + LONG_ROW.repeat.suffix;
	const longOut = runRedact({ name: LONG_ROW.name, fn: "text", message: longMessage }, longMessage) as string;
	return render({
		source: "redactText, redactSecrets, redactLiterals, maskJsonStrings and redactUnknown of pkg/common/src/redact.ts; env, noted and secrets are the whole inputs of a row",
		rows: [
			...rows,
			{ name: LONG_ROW.name, fn: LONG_ROW.fn, repeat: LONG_ROW.repeat, expectedLength: longOut.length, expectedSha256: sha256(longOut) },
		],
	});
}

export const coreArea: FixtureArea = {
	name: "core",
	dirs: ["handle", "json", "json/parse", "redact"],
	files: () => ({
		"handle/pid-file.json": handleFile(),
		"handle/secret-files.json": secretsFile(),
		"json/stringify.json": stringifyFile(),
		"json/parse/parse.json": parseFile(),
		"redact/redact.json": redactFile(),
	}),
};
