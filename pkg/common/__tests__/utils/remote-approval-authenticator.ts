import {
	REMOTE_APPROVAL_HOST,
	REMOTE_APPROVAL_ORIGIN,
	base64urlEncode,
} from "../../src/remote-approval-format";

export type AssertionOptions = {
	challenge: Uint8Array;
	origin?: string;
	rpId?: string;
	type?: string;
	crossOrigin?: boolean;
	userPresent?: boolean;
	userVerified?: boolean;
	backupEligible?: boolean;
	backupState?: boolean;
	signCount?: number;
	challengeText?: string;
	authenticatorDataBytes?: number;
};

export type Assertion = {
	authenticatorData: Uint8Array;
	clientDataJSON: Uint8Array;
	signature: Uint8Array;
};

export type TestAuthenticator = {
	spki: Uint8Array;
	assert(options: AssertionOptions): Promise<Assertion>;
};

const encoder = new TextEncoder();

export function rawToDer(raw: Uint8Array): Uint8Array {
	const integer = (half: Uint8Array): Uint8Array => {
		let start = 0;
		while (start < half.length - 1 && half[start] === 0) start++;
		const body = half.subarray(start);
		const padded = (body[0] ?? 0) & 0x80 ? Uint8Array.from([0, ...body]) : body;
		return Uint8Array.from([0x02, padded.length, ...padded]);
	};
	const parts = [integer(raw.subarray(0, 32)), integer(raw.subarray(32))];
	const length = parts[0].length + parts[1].length;
	return Uint8Array.from([0x30, length, ...parts[0], ...parts[1]]);
}

export async function createTestAuthenticator(): Promise<TestAuthenticator> {
	const pair = await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign", "verify"],
	);
	return authenticatorFor(pair);
}

async function authenticatorFor(pair: {
	privateKey: CryptoKey;
	publicKey: CryptoKey;
}): Promise<TestAuthenticator> {
	const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
	return {
		spki,
		async assert(options) {
			const rpId = options.rpId ?? REMOTE_APPROVAL_HOST;
			const rpIdHash = new Uint8Array(
				await crypto.subtle.digest("SHA-256", encoder.encode(rpId)),
			);
			let flags = 0;
			if (options.userPresent ?? true) flags |= 0x01;
			if (options.userVerified ?? true) flags |= 0x04;
			if (options.backupEligible) flags |= 0x08;
			if (options.backupState) flags |= 0x10;
			const authenticatorData = new Uint8Array(options.authenticatorDataBytes ?? 37);
			authenticatorData.set(rpIdHash.subarray(0, Math.min(32, authenticatorData.length)));
			if (authenticatorData.length > 32) authenticatorData[32] = flags;
			if (authenticatorData.length >= 37) {
				new DataView(authenticatorData.buffer).setUint32(33, options.signCount ?? 0);
			}
			const clientData: Record<string, unknown> = {
				type: options.type ?? "webauthn.get",
				challenge: options.challengeText ?? base64urlEncode(options.challenge),
				origin: options.origin ?? REMOTE_APPROVAL_ORIGIN,
			};
			if (options.crossOrigin !== undefined) {
				clientData.crossOrigin = options.crossOrigin;
			}
			const clientDataJSON = encoder.encode(JSON.stringify(clientData));
			const clientHash = new Uint8Array(
				await crypto.subtle.digest("SHA-256", clientDataJSON),
			);
			const signed = new Uint8Array([...authenticatorData, ...clientHash]);
			const raw = new Uint8Array(
				await crypto.subtle.sign(
					{ name: "ECDSA", hash: "SHA-256" },
					pair.privateKey,
					signed,
				),
			);
			return { authenticatorData, clientDataJSON, signature: rawToDer(raw) };
		},
	};
}
