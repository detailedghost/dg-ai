import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { redactText } from "../src/redact";
import {
	REMOTE_AGENT_MAX_CHARS,
	REMOTE_ANSWER_PREFIX,
	REMOTE_APPROVAL_HOST,
	REMOTE_APPROVAL_ORIGIN,
	REMOTE_ENROLL_PREFIX,
	REMOTE_GRANT_SECONDS,
	REMOTE_LINK_MAX_CHARS,
	REMOTE_READ_VERBS,
	REMOTE_REASON_MAX_CHARS,
	REMOTE_REQUEST_PREFIX,
	REMOTE_REQUEST_TTL_MS,
	REMOTE_TOKEN_MAX_CHARS,
	type RemoteRequest,
	answerChallenge,
	base32Decode,
	base32Encode,
	base64urlDecode,
	base64urlEncode,
	decodeAnswerToken,
	decodeDeviceCard,
	decodeEnroll,
	decodeLink,
	decodePinToken,
	decodeRequest,
	encodeAnswerToken,
	encodeDeviceCard,
	encodeEnroll,
	encodePinToken,
	encodeRequest,
	enrollChallenge,
	enrollLink,
	fingerprintOf,
	requestCode,
	requestLink,
} from "../src/remote-approval-format";

const RID = "AAECAwQFBgcICQoLDA0ODw";
const SPKI_HEX =
	"3059301306072a8648ce3d020106082a8648ce3d03010703420004ee3356225306eeca8a5b3cece79e99620d83b3a63d48e67f2591414b99cd55d0e0ce532c5e0f1d8413fa051fc1d78f452dea51205dc0b3fdf1e9952150613a9f";
const spki = Uint8Array.from(Buffer.from(SPKI_HEX, "hex"));
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const utf8 = (value: string) => new TextEncoder().encode(value);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

function request(over: Partial<RemoteRequest> = {}): RemoteRequest {
	return {
		rid: RID,
		site: "https://example.org",
		named: "example.org and its subdomains",
		access: "read",
		verbs: ["open", "snapshot"],
		grantSeconds: 900,
		session: "ab12cd34",
		agent: "claude",
		reason: "check the page",
		issuedAt: 1766500000000,
		expiresAt: 1766500600000,
		...over,
	};
}

function requestBytes(items: unknown[]): Uint8Array {
	return utf8(REMOTE_REQUEST_PREFIX + JSON.stringify(items));
}

function itemsOf(r: RemoteRequest): unknown[] {
	return [
		r.rid,
		r.site,
		r.named,
		r.access,
		r.verbs,
		r.grantSeconds,
		r.session,
		r.agent,
		r.reason,
		r.issuedAt,
		r.expiresAt,
	];
}

function refusedBoth(over: Partial<RemoteRequest>): void {
	const bad = request(over);
	expect(encodeRequest(bad)).toBeUndefined();
	expect(decodeRequest(requestBytes(itemsOf(bad)))).toBeUndefined();
}

describe("remote approval constants", () => {
	test("the host and origin are exact", () => {
		expect(REMOTE_APPROVAL_HOST).toBe("passkey.thundermane.io");
		expect(REMOTE_APPROVAL_ORIGIN).toBe("https://passkey.thundermane.io");
	});

	test("the constants hold the approved values", () => {
		expect(REMOTE_REQUEST_PREFIX).toBe("dg-remote-approval:v1\n");
		expect(REMOTE_ANSWER_PREFIX).toBe("dg-remote-answer:v1\n");
		expect(REMOTE_ENROLL_PREFIX).toBe("dg-remote-enroll:v1\n");
		expect(REMOTE_REQUEST_TTL_MS).toBe(600000);
		expect(REMOTE_GRANT_SECONDS).toBe(900);
		expect(REMOTE_REASON_MAX_CHARS).toBe(200);
		expect(REMOTE_AGENT_MAX_CHARS).toBe(64);
		expect(REMOTE_TOKEN_MAX_CHARS).toBe(2048);
		expect(REMOTE_LINK_MAX_CHARS).toBe(4096);
	});

	test("the misspelled host is in no codec or page source", () => {
		const root = join(import.meta.dir, "../..");
		const files = [
			join(root, "common/src/remote-approval-format.ts"),
			...[...new Bun.Glob("pages/src/passkey/**/*").scanSync({ cwd: root })].map(
				(file) => join(root, file),
			),
			...[...new Bun.Glob("pages/dist/site/*").scanSync({ cwd: root })].map(
				(file) => join(root, file),
			),
		];
		for (const file of files) {
			expect(readFileSync(file, "utf8")).not.toContain("thundermain");
		}
	});

	test("the codec has no Node API, global process or import", () => {
		const source = readFileSync(
			join(import.meta.dir, "../src/remote-approval-format.ts"),
			"utf8",
		);
		expect(source).not.toMatch(/\bnode:/);
		expect(source).not.toMatch(/\bBuffer\b/);
		expect(source).not.toMatch(/\bprocess\b/);
		expect(source).not.toMatch(/^\s*import\s/m);
		expect(source).not.toMatch(/\brequire\(/);
	});
});

describe("remote approval golden vectors", () => {
	test("one request gives one byte string, link, code and challenge", async () => {
		const bytes = encodeRequest(request());
		expect(text(bytes)).toBe(
			'dg-remote-approval:v1\n["AAECAwQFBgcICQoLDA0ODw","https://example.org","example.org and its subdomains","read",["open","snapshot"],900,"ab12cd34","claude","check the page",1766500000000,1766500600000]',
		);
		expect(requestLink(bytes as Uint8Array)).toBe(
			"https://passkey.thundermane.io/#v1.MRTS24TFNVXXIZJNMFYHA4TPOZQWYOTWGEFFWISBIFCUGQLXKFDEEZ3DJFBVC32MIRATAT2EO4RCYITIOR2HA4Z2F4XWK6DBNVYGYZJON5ZGOIRMEJSXQYLNOBWGKLTPOJTSAYLOMQQGS5DTEBZXKYTEN5WWC2LOOMRCYITSMVQWIIRMLMRG64DFNYRCYITTNZQXA43IN52CEXJMHEYDALBCMFRDCMTDMQZTIIRMEJRWYYLVMRSSELBCMNUGKY3LEB2GQZJAOBQWOZJCFQYTONRWGUYDAMBQGAYDAMBMGE3TMNRVGAYDMMBQGAYDAXI",
		);
		expect(await requestCode(bytes as Uint8Array)).toBe("XZBT-4AEJ");
		expect(hex(await answerChallenge(bytes as Uint8Array))).toBe(
			"7dd4faa815dfd4004a02a1e5f35cf9fb50a71803f71d91ab12255c859f61292a",
		);
	});

	test("one enroll input gives one byte string, link and challenge", async () => {
		const bytes = encodeEnroll({
			rid: RID,
			issuedAt: 1766500000000,
			expiresAt: 1766500600000,
		});
		expect(text(bytes)).toBe(
			'dg-remote-enroll:v1\n["AAECAwQFBgcICQoLDA0ODw",1766500000000,1766500600000]',
		);
		expect(enrollLink(bytes as Uint8Array)).toBe(
			"https://passkey.thundermane.io/#e1.MRTS24TFNVXXIZJNMVXHE33MNQ5HMMIKLMRECQKFINAXOUKGIJTWGSKDKFXUYRCBGBHUI5ZCFQYTONRWGUYDAMBQGAYDAMBMGE3TMNRVGAYDMMBQGAYDAXI",
		);
		expect(hex(await enrollChallenge(bytes as Uint8Array))).toBe(
			"d4e44bccc192a8329198df763565b4d6c1d3319caab8e8d7bd7fcdeed55acc70",
		);
	});

	test("the fingerprint is 80 bits of the key hash in four groups", async () => {
		expect(await fingerprintOf(spki)).toBe("WRC5-DXMG-RQRG-4EEP");
	});

	test("the answer and enroll challenges of the same bytes differ", async () => {
		const bytes = encodeRequest(request()) as Uint8Array;
		expect(hex(await answerChallenge(bytes))).not.toBe(
			hex(await enrollChallenge(bytes)),
		);
	});
});

describe("remote approval round trips", () => {
	test("a request round trips through bytes and link", () => {
		const bytes = encodeRequest(request()) as Uint8Array;
		expect(decodeRequest(bytes)).toEqual(request());
		const fragment = requestLink(bytes).replace(REMOTE_APPROVAL_ORIGIN + "/", "");
		const link = decodeLink(fragment);
		expect(link?.kind).toBe("request");
		expect(decodeRequest(link?.bytes as Uint8Array)).toEqual(request());
	});

	test("an enroll window must be positive and at most the request lifetime", () => {
		const make = (issuedAt: number, expiresAt: number) =>
			encodeEnroll({ rid: RID, issuedAt, expiresAt });
		expect(make(100, 100)).toBeUndefined();
		expect(make(200, 100)).toBeUndefined();
		expect(make(0, REMOTE_REQUEST_TTL_MS + 1)).toBeUndefined();
		expect(make(0, REMOTE_REQUEST_TTL_MS)).toBeDefined();
		const raw = (a: number, b: number) =>
			utf8(REMOTE_ENROLL_PREFIX + JSON.stringify([RID, a, b]));
		expect(decodeEnroll(raw(200, 100))).toBeUndefined();
		expect(decodeEnroll(raw(0, REMOTE_REQUEST_TTL_MS + 1))).toBeUndefined();
		expect(decodeEnroll(raw(1, 2))).toEqual({ rid: RID, issuedAt: 1, expiresAt: 2 });
	});

	test("an enroll record round trips through bytes and link", () => {
		const enroll = { rid: RID, issuedAt: 5, expiresAt: 9 };
		const bytes = encodeEnroll(enroll) as Uint8Array;
		expect(decodeEnroll(bytes)).toEqual(enroll);
		const link = decodeLink(enrollLink(bytes).split("/")[3] as string);
		expect(link?.kind).toBe("enroll");
		expect(decodeEnroll(link?.bytes as Uint8Array)).toEqual(enroll);
	});

	test("an answer token round trips", () => {
		const fields = {
			rid: RID,
			authenticatorData: Uint8Array.from([1, 2, 3]),
			clientDataJSON: Uint8Array.from([4, 5]),
			signature: Uint8Array.from([6]),
		};
		const token = encodeAnswerToken(fields);
		expect(token.startsWith("dga1.")).toBe(true);
		expect(decodeAnswerToken(token)).toEqual(fields);
		expect(decodeAnswerToken(`  ${token}\n`)).toEqual(fields);
	});

	test("a device card round trips and takes only a P-256 key", () => {
		const card = encodeDeviceCard(spki);
		expect(card.startsWith("dgdev1.")).toBe(true);
		expect(decodeDeviceCard(card)).toEqual(spki);
		expect(decodeDeviceCard(encodeDeviceCard(spki.subarray(0, 90)))).toBeUndefined();
		const wrongHeader = Uint8Array.from(spki);
		wrongHeader[10] = 0x03;
		expect(decodeDeviceCard(encodeDeviceCard(wrongHeader))).toBeUndefined();
	});

	test("a pin token round trips", () => {
		const fields = {
			rid: RID,
			spki,
			authenticatorData: Uint8Array.from([1, 2, 3]),
			clientDataJSON: Uint8Array.from([4, 5]),
			signature: Uint8Array.from([6]),
		};
		const token = encodePinToken(fields);
		expect(token.startsWith("dgp1.")).toBe(true);
		expect(decodePinToken(token)).toEqual(fields);
	});
});

describe("remote approval decoders refuse and never throw", () => {
	const hostile: [string, Uint8Array | string][] = [
		["an empty text", ""],
		["100,000 characters", "A".repeat(100000)],
		["100,000 characters of dots", ".".repeat(100000)],
		["random bytes", crypto.getRandomValues(new Uint8Array(512))],
	];
	const asText = (value: Uint8Array | string) =>
		typeof value === "string" ? value : base64urlEncode(value);
	const asBytes = (value: Uint8Array | string) =>
		typeof value === "string" ? utf8(value) : value;

	test.each(hostile)("each text decoder returns undefined for %s", (_name, value) => {
		const input = asText(value);
		for (const decode of [
			base64urlDecode,
			(v: string) => decodeAnswerToken("dga1." + v),
			(v: string) => decodePinToken("dgp1." + v),
			(v: string) => decodeDeviceCard("dgdev1." + v),
			decodeAnswerToken,
			decodePinToken,
			decodeDeviceCard,
			decodeLink,
			(v: string) => decodeLink("#v1." + v),
			(v: string) => decodeLink("#e1." + v),
		]) {
			expect(() => decode(input)).not.toThrow();
		}
		expect(decodeAnswerToken(input)).toBeUndefined();
		expect(decodePinToken(input)).toBeUndefined();
		expect(decodeDeviceCard(input)).toBeUndefined();
		expect(decodeLink(input)).toBeUndefined();
	});

	test.each(hostile)("each byte decoder returns undefined for %s", (_name, value) => {
		const bytes = asBytes(value);
		expect(decodeRequest(bytes)).toBeUndefined();
		expect(decodeEnroll(bytes)).toBeUndefined();
		expect(decodeRequest(utf8(REMOTE_REQUEST_PREFIX + text(bytes)))).toBeUndefined();
		expect(decodeEnroll(utf8(REMOTE_ENROLL_PREFIX + text(bytes)))).toBeUndefined();
	});

	test("a decoder refuses a value that is not text or bytes", () => {
		expect(decodeAnswerToken(undefined as unknown as string)).toBeUndefined();
		expect(decodeDeviceCard(7 as unknown as string)).toBeUndefined();
		expect(decodeLink(null as unknown as string)).toBeUndefined();
		expect(decodeRequest("x" as unknown as Uint8Array)).toBeUndefined();
		expect(base32Decode(null as unknown as string)).toBeUndefined();
	});

	test("a truncated, padded or oversized token is refused", () => {
		const token = encodeAnswerToken({
			rid: RID,
			authenticatorData: Uint8Array.from([1, 2, 3]),
			clientDataJSON: Uint8Array.from([4, 5]),
			signature: Uint8Array.from([6]),
		});
		expect(decodeAnswerToken(token.slice(0, -3))).toBeUndefined();
		expect(decodeAnswerToken(token.replace("dga1.", "dgp1."))).toBeUndefined();
		const big = encodeAnswerToken({
			rid: RID,
			authenticatorData: new Uint8Array(1600),
			clientDataJSON: Uint8Array.from([4, 5]),
			signature: Uint8Array.from([6]),
		});
		expect(big.length).toBeGreaterThan(REMOTE_TOKEN_MAX_CHARS);
		expect(decodeAnswerToken(big)).toBeUndefined();
	});

	test("a token with an empty field or a bad rid is refused", () => {
		const empty = encodeAnswerToken({
			rid: RID,
			authenticatorData: new Uint8Array(0),
			clientDataJSON: Uint8Array.from([4, 5]),
			signature: Uint8Array.from([6]),
		});
		expect(decodeAnswerToken(empty)).toBeUndefined();
		const badRid = encodeAnswerToken({
			rid: RID.slice(1),
			authenticatorData: Uint8Array.from([1]),
			clientDataJSON: Uint8Array.from([4, 5]),
			signature: Uint8Array.from([6]),
		});
		expect(decodeAnswerToken(badRid)).toBeUndefined();
	});

	test("a link with another kind, no payload or a bad payload is refused", () => {
		expect(decodeLink("#x1.MFRGG")).toBeUndefined();
		expect(decodeLink("#v1.")).toBeUndefined();
		expect(decodeLink("#v1.MFRGG=")).toBeUndefined();
		expect(decodeLink("#v2.MFRGG")).toBeUndefined();
		expect(decodeLink("#v1." + "A".repeat(REMOTE_LINK_MAX_CHARS))).toBeUndefined();
	});
});

describe("remote approval field limits", () => {
	test("a rid of 21 characters is refused", () => {
		refusedBoth({ rid: RID.slice(1) });
	});

	test("a rid with trailing bits that are not zero is refused", () => {
		refusedBoth({ rid: "AAECAwQFBgcICQoLDA0ODx" });
	});

	test("a site with an upper-case letter, a path or no scheme is refused", () => {
		refusedBoth({ site: "https://Example.org" });
		refusedBoth({ site: "https://example.org/path" });
		refusedBoth({ site: "example.org" });
	});

	test("a site key with an underscore in its host round-trips", () => {
		for (const site of [
			"https://my_site.com",
			"https://foo_bar.co.uk",
			"http://my_host",
			"http://my_host:8080",
			"https://my_host.github.io",
		]) {
			const ok = request({ site });
			expect(decodeRequest(encodeRequest(ok) as Uint8Array)).toEqual(ok);
		}
	});

	test("a site that is not a canonical origin is refused", () => {
		for (const site of [
			"https://example.org:99999",
			"https://[",
			"https://127.1",
			"https://example.org:443",
		]) {
			refusedBoth({ site });
		}
		const ok = request({ site: "http://localhost:8080" });
		expect(decodeRequest(encodeRequest(ok) as Uint8Array)).toEqual(ok);
	});

	test("a site above 270 characters is refused and 270 is allowed", () => {
		refusedBoth({ site: "https://" + "a".repeat(263) });
		const ok = request({ site: "https://" + "a".repeat(262) });
		expect(decodeRequest(encodeRequest(ok) as Uint8Array)).toEqual(ok);
	});

	test("a named of 301 characters or with a non-ASCII character is refused", () => {
		refusedBoth({ named: "a".repeat(301) });
		refusedBoth({ named: "exämple.org" });
	});

	test("a session of 7 characters is refused", () => {
		refusedBoth({ session: "ab12cd3" });
	});

	test("a verb with a digit, an upper-case letter or 25 characters is refused", () => {
		refusedBoth({ verbs: ["open2"] });
		refusedBoth({ verbs: ["Open"] });
		refusedBoth({ verbs: ["a".repeat(25)] });
		refusedBoth({ verbs: Array.from({ length: 33 }, () => "open") });
	});

	test("an access other than read, a grant other than 900 and another window are refused", () => {
		refusedBoth({ access: "write" as unknown as "read" });
		refusedBoth({ grantSeconds: 600 as unknown as 900 });
		refusedBoth({ expiresAt: 1766500600001 });
		refusedBoth({ issuedAt: 1.5, expiresAt: 600001.5 });
	});

	test("the read verbs are the ten names of the read grant, in order", () => {
		expect([...REMOTE_READ_VERBS]).toEqual([
			"open",
			"new",
			"current",
			"snapshot",
			"screenshot",
			"selection",
			"console",
			"count",
			"network",
			"storage",
		]);
	});

	test("every read verb is accepted and each other verb is refused", () => {
		const ok = request({ verbs: [...REMOTE_READ_VERBS] });
		expect(decodeRequest(encodeRequest(ok) as Uint8Array)).toEqual(ok);
		for (const verb of ["click", "fill", "upload", "reload", "go-back", "go-forward", "values", "eval"]) {
			refusedBoth({ verbs: ["open", verb] });
		}
		refusedBoth({ verbs: ["open", "open"] });
	});

	test("an agent above 64 characters is refused", () => {
		refusedBoth({ agent: "a".repeat(65) });
	});

	test("a reason of 201 characters is refused by the decoder and cut by the encoder", () => {
		const long = request({ reason: "r".repeat(201) });
		expect(decodeRequest(requestBytes(itemsOf(long)))).toBeUndefined();
		const cut = decodeRequest(encodeRequest(long) as Uint8Array);
		expect(cut?.reason).toBe("r".repeat(200));
	});

	test("bytes with a wrong prefix, item count or item type are refused", () => {
		const items = itemsOf(request());
		expect(decodeRequest(utf8(JSON.stringify(items)))).toBeUndefined();
		expect(decodeRequest(requestBytes(items.slice(1)))).toBeUndefined();
		expect(decodeRequest(requestBytes([...items, 1]))).toBeUndefined();
		expect(decodeRequest(requestBytes({ ...items }) )).toBeUndefined();
		expect(decodeRequest(requestBytes(items.map(String)))).toBeUndefined();
		expect(decodeRequest(utf8(REMOTE_ANSWER_PREFIX + JSON.stringify(items)))).toBeUndefined();
	});

	test("request bytes with a space after a comma are refused", () => {
		const spaced = utf8(REMOTE_REQUEST_PREFIX + JSON.stringify(itemsOf(request())).replace(",", ", "));
		expect(decodeRequest(spaced)).toBeUndefined();
	});

	test("a byte order mark before a valid request or enroll record is refused", () => {
		const bom = Uint8Array.from([0xef, 0xbb, 0xbf]);
		const withBom = (bytes: Uint8Array) => Uint8Array.from([...bom, ...bytes]);
		expect(decodeRequest(withBom(encodeRequest(request()) as Uint8Array))).toBeUndefined();
		const enroll = encodeEnroll({ rid: RID, issuedAt: 1, expiresAt: 2 }) as Uint8Array;
		expect(decodeEnroll(enroll)).toBeDefined();
		expect(decodeEnroll(withBom(enroll))).toBeUndefined();
	});

	test("invalid UTF-8 after a valid prefix is refused", () => {
		const bytes = Uint8Array.from([...utf8(REMOTE_REQUEST_PREFIX), 0xff, 0xfe]);
		expect(decodeRequest(bytes)).toBeUndefined();
	});

	test("with every field at its limit the link has at most 4,096 characters", () => {
		const worst = request({
			site: "https://" + "a".repeat(262),
			named: '"'.repeat(300),
			verbs: [...REMOTE_READ_VERBS],
			session: '""""""""',
			agent: "\u0001".repeat(64),
			reason: "",
		});
		const empty = encodeRequest(worst);
		expect(empty).toBeDefined();
		expect(requestLink(empty as Uint8Array).length).toBeLessThanOrEqual(4096);
		const heavy = encodeRequest({ ...worst, reason: "\u0001".repeat(200) });
		expect(heavy).toBeDefined();
		const link = requestLink(heavy as Uint8Array);
		expect(link.length).toBeLessThanOrEqual(4096);
		const decoded = decodeRequest(heavy as Uint8Array);
		expect(decoded?.reason.length).toBeLessThan(200);
		expect(decoded?.agent).toBe("\u0001".repeat(64));
	});

	test("a huge reason is cut in one bounded pass", () => {
		const started = performance.now();
		const decoded = decodeRequest(
			encodeRequest(request({ reason: "r".repeat(3_000_000) })) as Uint8Array,
		);
		expect(decoded?.reason).toBe("r".repeat(200));
		expect(performance.now() - started).toBeLessThan(2000);
	});

	test("a reason cut by the encoder never splits a surrogate pair", () => {
		const worst = request({
			named: '"'.repeat(300),
			verbs: [...REMOTE_READ_VERBS],
			agent: "\u0001".repeat(64),
			reason: "😀".repeat(100),
		});
		const decoded = decodeRequest(encodeRequest(worst) as Uint8Array);
		expect(decoded?.reason).toBe(
			"😀".repeat((decoded?.reason.length ?? 0) / 2),
		);
	});

	test("the link builders never write a question mark", () => {
		const bytes = encodeRequest(request()) as Uint8Array;
		expect(requestLink(bytes)).not.toContain("?");
		expect(enrollLink(bytes)).not.toContain("?");
	});
});

describe("remote approval base32 and base64url", () => {
	test("base32 matches RFC 4648 vectors in upper case with no padding", () => {
		const vectors: [string, string][] = [
			["", ""],
			["f", "MY"],
			["fo", "MZXQ"],
			["foo", "MZXW6"],
			["foob", "MZXW6YQ"],
			["fooba", "MZXW6YTB"],
			["foobar", "MZXW6YTBOI"],
		];
		for (const [plain, encoded] of vectors) {
			expect(base32Encode(utf8(plain))).toBe(encoded);
			expect(text(base32Decode(encoded))).toBe(plain);
		}
	});

	test("base32 refuses =, the character 1 and trailing bits that are not zero", () => {
		expect(base32Decode("MY======")).toBeUndefined();
		expect(base32Decode("MY1")).toBeUndefined();
		expect(base32Decode("MZ")).toBeUndefined();
		expect(base32Decode("M")).toBeUndefined();
		expect(base32Decode("MZX")).toBeUndefined();
	});

	test("a link in lower case decodes to the same bytes as upper case", () => {
		const bytes = encodeRequest(request()) as Uint8Array;
		const fragment = requestLink(bytes).split("/")[3] as string;
		expect(decodeLink(fragment.toLowerCase())?.bytes).toEqual(bytes);
		expect(decodeLink(fragment)?.bytes).toEqual(bytes);
	});

	test("base64url round trips every length and refuses padding and the standard alphabet", () => {
		for (let length = 0; length < 40; length++) {
			const bytes = crypto.getRandomValues(new Uint8Array(length));
			expect(base64urlDecode(base64urlEncode(bytes))).toEqual(bytes);
		}
		expect(base64urlDecode("AA==")).toBeUndefined();
		expect(base64urlDecode("a+b/")).toBeUndefined();
		expect(base64urlDecode("A")).toBeUndefined();
		expect(base64urlDecode("AB")).toBeUndefined();
	});
});

describe("remote approval redaction", () => {
	test("redactText leaves 10,000 random request links and an enroll link unchanged", () => {
		const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789.-";
		const random = (length: number, from: string) =>
			Array.from(
				crypto.getRandomValues(new Uint8Array(length)),
				(byte) => from[byte % from.length],
			).join("");
		for (let index = 0; index < 10000; index++) {
			const rid = base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
			const issuedAt = 1700000000000 + index;
			const bytes = encodeRequest(
				request({
					rid,
					site: `https://${random(12, "abcdefghijklmnopqrstuvwxyz0123456789")}.org`,
					session: random(8, alphabet),
					agent: random(20, alphabet),
					reason: random(60, alphabet),
					issuedAt,
					expiresAt: issuedAt + REMOTE_REQUEST_TTL_MS,
				}),
			) as Uint8Array;
			const link = requestLink(bytes);
			expect(redactText(link)).toBe(link);
			const enroll = enrollLink(
				encodeEnroll({ rid, issuedAt, expiresAt: issuedAt + 1 }) as Uint8Array,
			);
			expect(redactText(enroll)).toBe(enroll);
		}
	});
});
