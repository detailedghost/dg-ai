import { describe, expect, test } from "bun:test";
import {
	REMOTE_APPROVAL_HOST,
	REMOTE_APPROVAL_ORIGIN,
	type RemoteRequest,
	answerChallenge,
	base64urlEncode,
	encodeEnroll,
	encodeRequest,
	enrollChallenge,
	verifyAssertionSignature,
	verifyRemoteAnswer,
} from "../src/remote-approval-format";
import {
	type Assertion,
	type TestAuthenticator,
	createTestAuthenticator,
	rawToDer,
} from "./utils/remote-approval-authenticator";

const RID_A = "AAECAwQFBgcICQoLDA0ODw";
const RID_B = "AAECAwQFBgcICQoLDA0OCw";

function request(rid: string, over: Partial<RemoteRequest> = {}): RemoteRequest {
	return {
		rid,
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

const bytesA = encodeRequest(request(RID_A)) as Uint8Array;
const enrollBytes = encodeEnroll({
	rid: RID_A,
	issuedAt: 1766500000000,
	expiresAt: 1766500600000,
}) as Uint8Array;

async function check(
	auth: TestAuthenticator,
	assertion: Assertion,
	over: Partial<Parameters<typeof verifyRemoteAnswer>[0]> = {},
) {
	return verifyRemoteAnswer({
		purpose: "answer",
		spki: auth.spki,
		bytes: bytesA,
		...assertion,
		...over,
	});
}

describe("verifyRemoteAnswer accepts a good assertion", () => {
	test("an answer signature of the test authenticator passes", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({ challenge: await answerChallenge(bytesA) });
		expect(await check(auth, assertion)).toEqual({ ok: true });
	});

	test("an enroll signature passes with purpose enroll", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({ challenge: await enrollChallenge(enrollBytes) });
		expect(
			await check(auth, assertion, { purpose: "enroll", bytes: enrollBytes }),
		).toEqual({ ok: true });
	});

	test("the backup flags and a sign count of 0 still pass", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({
			challenge: await answerChallenge(bytesA),
			backupEligible: true,
			backupState: true,
			signCount: 0,
		});
		expect(await check(auth, assertion)).toEqual({ ok: true });
		const counted = await auth.assert({
			challenge: await answerChallenge(bytesA),
			signCount: 4242,
		});
		expect(await check(auth, counted)).toEqual({ ok: true });
	});

	test("extra bytes after the 37 of authenticator data still pass", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({
			challenge: await answerChallenge(bytesA),
			authenticatorDataBytes: 80,
		});
		expect(await check(auth, assertion)).toEqual({ ok: true });
	});
});

describe("verifyRemoteAnswer refuses", () => {
	test("a signature for changed verbs", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({ challenge: await answerChallenge(bytesA) });
		const widened = encodeRequest(
			request(RID_A, { verbs: ["open", "snapshot", "click"] }),
		) as Uint8Array;
		expect(await check(auth, assertion, { bytes: widened })).toEqual({ ok: false });
	});

	test("a signature for site A against the bytes of site B", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({ challenge: await answerChallenge(bytesA) });
		const other = encodeRequest(
			request(RID_A, { site: "https://example.com" }),
		) as Uint8Array;
		expect(await check(auth, assertion, { bytes: other })).toEqual({ ok: false });
	});

	test("a token of request A against request B that differs only in rid", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({ challenge: await answerChallenge(bytesA) });
		const bytesB = encodeRequest(request(RID_B)) as Uint8Array;
		expect(await check(auth, assertion, { bytes: bytesB })).toEqual({ ok: false });
	});

	test.each([
		["another origin", { origin: "https://passkey.thundermane.io.evil.example" }],
		["a plain-text origin", { origin: "http://passkey.thundermane.io" }],
		["another relying party", { rpId: "example.org" }],
		["a cross-origin frame", { crossOrigin: true }],
		["the user-verified bit clear", { userVerified: false }],
		["the user-present bit clear", { userPresent: false }],
		["a create type", { type: "webauthn.create" }],
	])("an assertion with %s", async (_name, over) => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({
			challenge: await answerChallenge(bytesA),
			...over,
		});
		expect(await check(auth, assertion)).toEqual({ ok: false });
	});

	test("a cross-origin flag of false is allowed", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({
			challenge: await answerChallenge(bytesA),
			crossOrigin: false,
		});
		expect(await check(auth, assertion)).toEqual({ ok: true });
	});

	test("a valid signature from a key other than the given key", async () => {
		const signer = await createTestAuthenticator();
		const pinned = await createTestAuthenticator();
		const assertion = await signer.assert({ challenge: await answerChallenge(bytesA) });
		expect(await check(pinned, assertion)).toEqual({ ok: false });
	});

	test("an answer assertion with purpose enroll and an enroll assertion with purpose answer", async () => {
		const auth = await createTestAuthenticator();
		const answer = await auth.assert({ challenge: await answerChallenge(bytesA) });
		expect(await check(auth, answer, { purpose: "enroll" })).toEqual({ ok: false });
		const enroll = await auth.assert({ challenge: await enrollChallenge(enrollBytes) });
		expect(
			await check(auth, enroll, { purpose: "answer", bytes: enrollBytes }),
		).toEqual({ ok: false });
	});

	test("a challenge with padding or in the standard alphabet", async () => {
		const auth = await createTestAuthenticator();
		const challenge = await answerChallenge(bytesA);
		const exact = base64urlEncode(challenge);
		const padded = await auth.assert({ challenge, challengeText: exact + "=" });
		expect(await check(auth, padded)).toEqual({ ok: false });
		const standard = btoa(String.fromCharCode(...challenge));
		const plain = await auth.assert({ challenge, challengeText: standard });
		expect(await check(auth, plain)).toEqual({ ok: false });
		expect(standard).not.toBe(exact);
	});

	test("authenticator data of 36 bytes", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({
			challenge: await answerChallenge(bytesA),
			authenticatorDataBytes: 36,
		});
		expect(await check(auth, assertion)).toEqual({ ok: false });
	});

	test("a changed client data, authenticator data or signature byte", async () => {
		const auth = await createTestAuthenticator();
		const good = await auth.assert({ challenge: await answerChallenge(bytesA) });
		for (const field of ["authenticatorData", "signature"] as const) {
			const copy = { ...good, [field]: Uint8Array.from(good[field]) };
			copy[field][copy[field].length - 1] ^= 1;
			expect(await check(auth, copy)).toEqual({ ok: false });
		}
	});

	test("input that is not usable never throws", async () => {
		const auth = await createTestAuthenticator();
		const good = await auth.assert({ challenge: await answerChallenge(bytesA) });
		const bad = [
			{ clientDataJSON: new Uint8Array(0) },
			{ clientDataJSON: Uint8Array.from([0xff, 0xfe]) },
			{ clientDataJSON: new TextEncoder().encode("null") },
			{ clientDataJSON: new TextEncoder().encode("[1]") },
			{ authenticatorData: new Uint8Array(0) },
			{ signature: new Uint8Array(0) },
			{ spki: new Uint8Array(91) },
			{ spki: new Uint8Array(0) },
			{ bytes: new Uint8Array(0) },
		];
		for (const over of bad) {
			expect(await check(auth, good, over)).toEqual({ ok: false });
		}
		expect(
			await verifyRemoteAnswer(undefined as unknown as Parameters<typeof verifyRemoteAnswer>[0]),
		).toEqual({ ok: false });
	});

	test("the check names no reason", async () => {
		const auth = await createTestAuthenticator();
		const assertion = await auth.assert({
			challenge: await answerChallenge(bytesA),
			origin: "https://evil.example",
		});
		expect(Object.keys(await check(auth, assertion))).toEqual(["ok"]);
	});
});

describe("DER signatures", () => {
	async function signatureWith(
		auth: TestAuthenticator,
		wanted: (raw: Uint8Array) => boolean,
	): Promise<Assertion & { raw: Uint8Array }> {
		for (let attempt = 0; attempt < 20000; attempt++) {
			const assertion = await auth.assert({
				challenge: crypto.getRandomValues(new Uint8Array(32)),
			});
			const raw = derToRawForTest(assertion.signature);
			if (wanted(raw)) return { ...assertion, raw };
		}
		throw new Error("no signature of the wanted shape");
	}

	function derToRawForTest(der: Uint8Array): Uint8Array {
		const rLength = der[3] as number;
		const r = der.subarray(4, 4 + rLength);
		const s = der.subarray(6 + rLength);
		const pad = (value: Uint8Array) => {
			const trimmed = value[0] === 0 ? value.subarray(1) : value;
			const out = new Uint8Array(32);
			out.set(trimmed, 32 - trimmed.length);
			return out;
		};
		return Uint8Array.from([...pad(r), ...pad(s)]);
	}

	const lengthOf = (half: Uint8Array) => {
		let start = 0;
		while (start < 31 && half[start] === 0) start++;
		return 32 - start + ((half[start] as number) & 0x80 ? 1 : 0);
	};

	test.each([31, 32, 33])("an INTEGER of %d bytes in minimal form passes", async (size) => {
		const auth = await createTestAuthenticator();
		const found = await signatureWith(auth, (raw) => lengthOf(raw.subarray(0, 32)) === size);
		const verdict = await verifyAssertionSignature({ spki: auth.spki, ...found });
		expect(verdict).toBe(true);
		expect(found.signature[3]).toBe(size);
	});

	test("a trailing byte, a bad length, a negative INTEGER and a 34-byte INTEGER fail", async () => {
		const auth = await createTestAuthenticator();
		const found = await signatureWith(auth, (raw) => lengthOf(raw.subarray(0, 32)) === 33);
		const base = { spki: auth.spki, ...found };
		const der = found.signature;
		const trailing = Uint8Array.from([...der, 0]);
		trailing[1] = der[1] as number;
		expect(await verifyAssertionSignature({ ...base, signature: trailing })).toBe(false);

		const bumped = Uint8Array.from([...der, 0]);
		bumped[1] = (der[1] as number) + 1;
		expect(await verifyAssertionSignature({ ...base, signature: bumped })).toBe(false);

		const mismatch = Uint8Array.from(der);
		mismatch[1] = (der[1] as number) - 1;
		expect(await verifyAssertionSignature({ ...base, signature: mismatch })).toBe(false);

		const negative = Uint8Array.from([
			0x30,
			(der[1] as number) - 1,
			0x02,
			32,
			...der.subarray(5),
		]);
		expect(await verifyAssertionSignature({ ...base, signature: negative })).toBe(false);

		const wide = Uint8Array.from([
			0x30,
			(der[1] as number) + 1,
			0x02,
			34,
			0x00,
			...der.subarray(4),
		]);
		expect(await verifyAssertionSignature({ ...base, signature: wide })).toBe(false);
		expect(await verifyAssertionSignature({ ...base, signature: der })).toBe(true);
	});

	test("a non-minimal leading zero and a long-form length fail", async () => {
		const auth = await createTestAuthenticator();
		const found = await signatureWith(auth, (raw) => lengthOf(raw.subarray(0, 32)) === 32);
		const base = { spki: auth.spki, ...found };
		const der = found.signature;
		const padded = Uint8Array.from([
			0x30,
			(der[1] as number) + 1,
			0x02,
			33,
			0x00,
			...der.subarray(4),
		]);
		expect(await verifyAssertionSignature({ ...base, signature: padded })).toBe(false);
		const long = Uint8Array.from([0x30, 0x81, der[1] as number, ...der.subarray(2)]);
		expect(await verifyAssertionSignature({ ...base, signature: long })).toBe(false);
		expect(await verifyAssertionSignature({ ...base, signature: rawToDer(found.raw) })).toBe(true);
	});

	test("a signature that is not DER fails and does not throw", async () => {
		const auth = await createTestAuthenticator();
		const good = await auth.assert({ challenge: new Uint8Array(32) });
		for (const signature of [
			new Uint8Array(0),
			new Uint8Array(64),
			Uint8Array.from([0x30]),
			Uint8Array.from([0x30, 0x00]),
			Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]),
		]) {
			expect(
				await verifyAssertionSignature({ spki: auth.spki, ...good, signature }),
			).toBe(false);
		}
	});
});

describe("verifyAssertionSignature fixed vector", () => {
	const hex = (value: string) => Uint8Array.from(Buffer.from(value, "hex"));

	test("a pinned assertion of a test key, cross-checked with Python cryptography, passes", async () => {
		const spki = hex(
			"3059301306072a8648ce3d020106082a8648ce3d03010703420004ee3356225306eeca8a5b3cece79e99620d83b3a63d48e67f2591414b99cd55d0e0ce532c5e0f1d8413fa051fc1d78f452dea51205dc0b3fdf1e9952150613a9f",
		);
		const authenticatorData = hex(
			"78e0ba41f1798cbd87b11353f36b51b9f8236e07bce0e348d36e8310503dcc390500000000",
		);
		const clientDataJSON = hex(
			"7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a2266645436714258663141424b4171486c38317a352d31436e47415033485a477245695663685a39684b536f222c226f726967696e223a2268747470733a2f2f706173736b65792e7468756e6465726d616e652e696f227d",
		);
		const signature = hex(
			"3045022100ff95c7e85e0f1849451620c32f04af6b04fc2f76901623e031445aba63ef9a830220189f066bd47c3da803e496491f2c95e693f4df87b900824acf74689faaa187e9",
		);
		expect(
			await verifyAssertionSignature({ spki, authenticatorData, clientDataJSON, signature }),
		).toBe(true);
		const rpIdHash = new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(REMOTE_APPROVAL_HOST)),
		);
		expect(authenticatorData.subarray(0, 32)).toEqual(rpIdHash);
		expect(new TextDecoder().decode(clientDataJSON)).toContain(REMOTE_APPROVAL_ORIGIN);
		const tampered = Uint8Array.from(clientDataJSON);
		tampered[5] ^= 1;
		expect(
			await verifyAssertionSignature({
				spki,
				authenticatorData,
				clientDataJSON: tampered,
				signature,
			}),
		).toBe(false);
	});
});
