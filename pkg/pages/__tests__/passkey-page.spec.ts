import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
	REMOTE_APPROVAL_HOST,
	answerChallenge,
	base64urlEncode,
	decodeAnswerToken,
	decodeDeviceCard,
	decodePinToken,
	encodeDeviceCard,
	encodeRequest,
	enrollChallenge,
	fingerprintOf,
	requestCode,
	verifyRemoteAnswer,
} from "@dg/common/remote-approval-format";
import { createTestAuthenticator } from "../../common/__tests__/utils/remote-approval-authenticator";
import { buildSite } from "../build-site";
import { TEXT } from "../src/passkey/text";
import {
	RID,
	closeWindows,
	createMock,
	enrollBytes,
	enrollFragment,
	field,
	makeRequest,
	openPage,
	requestFragment,
	settle,
} from "./utils/passkey-harness";

beforeAll(async () => {
	await buildSite(undefined, () => {});
});

const realNow = Date.now;

function skewClock(ms: number): void {
	Date.now = () => realNow() + ms;
}

afterEach(async () => {
	Date.now = realNow;
	await closeWindows();
});

describe("passkey page routes", () => {
	test("no fragment shows the steps and the reload line", async () => {
		const page = await openPage("");
		await page.render();
		expect(page.text()).toContain(TEXT.reload);
		expect(page.replaceState.calls).toHaveLength(0);
	});

	test.each(["v1.", "v1.MFRGG===", "x1.MFRGG", "garbage", "v1.NOTVALID1"])(
		"the fragment %s shows the invalid text and nothing else to do",
		async (fragment) => {
			const page = await openPage(fragment);
			await page.render();
			expect(page.text()).toContain(TEXT.invalid);
			expect(page.doc.querySelectorAll("button")).toHaveLength(0);
			expect(page.doc.location.hash).toBe("");
		},
	);

	test("a link of valid base32 that is not a request shows the invalid text", async () => {
		const bad = base32Of("not a request");
		const page = await openPage(`v1.${bad}`);
		await page.render();
		expect(page.text()).toContain(TEXT.invalid);
	});

	test("each view shows the note word for word and links the source", async () => {
		const note = (await Bun.file(`${import.meta.dir}/../dist/site/index.html`).text())
			.match(/<p id="note">([^<]*)<\/p>/)?.[1];
		const views = [
			"",
			"garbage",
			requestFragment(makeRequest()),
			enrollFragment(enrollBytes()),
		];
		for (const fragment of views) {
			const page = await openPage(fragment);
			await page.render();
			expect(page.text()).toContain(note ?? "missing");
			const link = page.doc.querySelector("a") as HTMLAnchorElement;
			expect(link.textContent).toBe(TEXT.sourceCode);
			expect(link.href).toBe(
				"https://github.com/detailedghost/dg-ai/tree/master/pkg/pages/src/passkey",
			);
		}
	});
});

function base32Of(value: string): string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
	let bits = "";
	for (const byte of new TextEncoder().encode(value)) bits += byte.toString(2).padStart(8, "0");
	let out = "";
	for (let i = 0; i < bits.length; i += 5) {
		out += alphabet[Number.parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
	}
	return out;
}

describe("passkey page fragment handling", () => {
	test("the fragment is read once and cleared before any await", async () => {
		const mock = await createMock();
		const page = await openPage(requestFragment(makeRequest()), {
			mock,
			search: "?a=1",
		});
		const pending = page.render();
		expect(page.replaceState.calls).toHaveLength(1);
		expect(page.doc.location.hash).toBe("");
		expect(String(page.doc.location.href)).toBe(
			"https://passkey.thundermane.io/?a=1",
		);
		const [, , url] = page.replaceState.calls[0] as unknown[];
		expect(url).toBe("/?a=1");
		await pending;
		expect(page.replaceState.calls).toHaveLength(1);
	});
});

describe("passkey request view", () => {
	test("shows the site, reach, access, verbs, session, code and end time", async () => {
		const request = makeRequest();
		const page = await openPage(requestFragment(request), { mock: await createMock() });
		await page.render();
		const text = page.text();
		expect(text).toContain("https://example.org");
		expect(text).toContain("example.org and its subdomains");
		expect(text).toContain("Read-only for 15 minutes");
		expect(text).toContain("ab12cd34");
		expect(text).toContain(TEXT.reach);
		expect(text).toContain(await requestCode(encodeRequest(request) as Uint8Array));
		expect(text).toContain(new Date(request.expiresAt).toLocaleString());
		const verbs = [...page.doc.querySelectorAll("#request-verbs li")].map(
			(node) => node.textContent,
		);
		expect(verbs).toEqual(["open", "snapshot", "console"]);
	});

	test("shows the agent name and the reason under the agent label and as text", async () => {
		const request = makeRequest({
			agent: "<b>bot</b>",
			reason: "<img src=x onerror=1>",
		});
		const page = await openPage(requestFragment(request), { mock: await createMock() });
		await page.render();
		expect(page.doc.querySelectorAll("img")).toHaveLength(0);
		expect(page.doc.querySelectorAll("b")).toHaveLength(0);
		expect(page.text()).toContain("<img src=x onerror=1>");
		const labels = [...page.doc.querySelectorAll(".label")].filter(
			(node) => node.textContent === TEXT.fromAgent,
		);
		expect(labels).toHaveLength(2);
	});

	test("a request past its end time shows no Approve button", async () => {
		const issuedAt = Date.now() - 700000;
		const page = await openPage(
			requestFragment(makeRequest({ issuedAt, expiresAt: issuedAt + 600000 })),
			{ mock: await createMock() },
		);
		await page.render();
		expect(page.text()).toContain(TEXT.ended);
		expect(page.doc.querySelectorAll("button")).toHaveLength(0);
	});

	test("Approve asks the passkey for the answer challenge and shows one valid token", async () => {
		const mock = await createMock();
		const request = makeRequest();
		const bytes = encodeRequest(request) as Uint8Array;
		const page = await openPage(requestFragment(request), { mock });
		await page.render();
		await page.click(TEXT.approve);
		expect(mock.gets).toHaveLength(1);
		const options = mock.gets[0]?.publicKey as Record<string, unknown>;
		expect(options.rpId).toBe(REMOTE_APPROVAL_HOST);
		expect(options.userVerification).toBe("required");
		expect(base64urlEncode(options.challenge as Uint8Array)).toBe(
			base64urlEncode(await answerChallenge(bytes)),
		);
		const box = field(page, "answer-token");
		const token = decodeAnswerToken(box.value);
		expect(token?.rid).toBe(RID);
		const verdict = await verifyRemoteAnswer({
			purpose: "answer",
			spki: mock.auth.spki,
			bytes,
			...(token as NonNullable<typeof token>),
		});
		expect(verdict).toEqual({ ok: true });
		const other = encodeRequest(makeRequest({ rid: "AAECAwQFBgcICQoLDA0OCw" })) as Uint8Array;
		expect(
			await verifyRemoteAnswer({
				purpose: "answer",
				spki: mock.auth.spki,
				bytes: other,
				...(token as NonNullable<typeof token>),
			}),
		).toEqual({ ok: false });
	});

	test("after an approval the token is in a labeled read-only textarea and has focus", async () => {
		const mock = await createMock();
		const page = await openPage(requestFragment(makeRequest()), { mock });
		await page.render();
		await page.click(TEXT.approve);
		const box = field(page, "answer-token");
		expect(box.readOnly).toBe(true);
		const label = page.doc.querySelector(`label[for="answer-token"]`);
		expect(label?.textContent).toBe(TEXT.answerLabel);
		expect(page.doc.activeElement).toBe(box);
	});

	test("the status text sits in an aria-live region", async () => {
		const page = await openPage(requestFragment(makeRequest()), { mock: await createMock() });
		await page.render();
		const status = page.doc.getElementById("status") as HTMLElement;
		expect(status.getAttribute("aria-live")).toBe("polite");
		expect(status.getAttribute("role")).toBe("status");
	});

	test("the heading takes focus when a view shows", async () => {
		const page = await openPage(requestFragment(makeRequest()), { mock: await createMock() });
		await page.render();
		expect(page.doc.activeElement?.tagName).toBe("H1");
	});
});

describe("passkey errors", () => {
	async function approveWith(setup: (mock: Awaited<ReturnType<typeof createMock>>) => void) {
		const mock = await createMock();
		setup(mock);
		const page = await openPage(requestFragment(makeRequest()), { mock });
		await page.render();
		await page.click(TEXT.approve);
		return page;
	}

	test("a browser without WebAuthn shows its text and no token", async () => {
		const mock = await createMock();
		const page = await openPage(requestFragment(makeRequest()), {
			mock,
			webauthn: false,
		});
		await page.render();
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.noWebAuthn);
		await page.click(TEXT.approve);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.noWebAuthn);
		expect(page.doc.getElementById("answer-token")).toBeNull();
	});

	test("NotAllowedError shows the no-passkey text", async () => {
		const page = await approveWith((mock) => {
			mock.failGet = Object.assign(new Error("x"), { name: "NotAllowedError" });
		});
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.notAllowed);
		expect(page.doc.getElementById("answer-token")).toBeNull();
	});

	test("another error shows the general text", async () => {
		const page = await approveWith((mock) => {
			mock.failGet = new Error("boom");
		});
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.failed);
		expect(page.doc.getElementById("answer-token")).toBeNull();
	});

	test("a null public key shows its text and no token", async () => {
		const mock = await createMock();
		mock.publicKey = "null";
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.noPublicKey);
		expect(page.doc.getElementById("pin-token")).toBeNull();
		expect(mock.gets).toHaveLength(0);
	});

	test("a browser that cannot read the public key creates no passkey", async () => {
		const mock = await createMock();
		mock.publicKey = "unsupported";
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(mock.creates).toHaveLength(0);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.noPublicKey);
	});

	test("an algorithm other than -7 shows its text and no token", async () => {
		const mock = await createMock();
		mock.algorithm = -257;
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.wrongKeyType);
		expect(page.doc.getElementById("pin-token")).toBeNull();
	});
});

describe("passkey enrollment", () => {
	test("shows the where-to-save and other-site texts", async () => {
		const page = await openPage(enrollFragment(enrollBytes()), { mock: await createMock() });
		await page.render();
		expect(page.text()).toContain(TEXT.enrollWhere);
		expect(page.text()).toContain(TEXT.enrollSite);
	});

	test("a new passkey calls create, getPublicKey and get in order with the fixed options", async () => {
		const mock = await createMock();
		const bytes = enrollBytes();
		const page = await openPage(enrollFragment(bytes), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(mock.order).toEqual(["create", "getPublicKey", "get"]);
		const create = mock.creates[0]?.publicKey as Record<string, any>;
		expect(create.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
		expect(create.authenticatorSelection).toEqual({
			residentKey: "required",
			userVerification: "required",
		});
		expect(create.attestation).toBe("none");
		expect(create.rp.id).toBe(REMOTE_APPROVAL_HOST);
		expect(create.user.name).toMatch(/^dg approval \d{4}-\d{2}-\d{2} \d{2}:\d{2} [A-HJKMNP-Z2-9]{4}$/);
		expect(create.user.displayName).toBe(create.user.name);
		expect((create.user.id as Uint8Array).length).toBe(16);
		const get = mock.gets[0]?.publicKey as Record<string, any>;
		expect(get.allowCredentials).toHaveLength(1);
		expect(new Uint8Array(get.allowCredentials[0].id)).toEqual(Uint8Array.from([9, 9, 9]));
		expect(get.userVerification).toBe("required");
		expect(base64urlEncode(get.challenge)).toBe(base64urlEncode(await enrollChallenge(bytes)));
		const pin = decodePinToken(field(page, "pin-token").value);
		expect(pin?.rid).toBe(RID);
		expect(pin?.spki).toEqual(mock.auth.spki);
		expect(
			await verifyRemoteAnswer({
				purpose: "enroll",
				bytes,
				...(pin as NonNullable<typeof pin>),
			}),
		).toEqual({ ok: true });
	});

	test("a new passkey shows the card, the fingerprint and the save text", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(decodeDeviceCard(field(page, "device-card").value)).toEqual(mock.auth.spki);
		expect(page.text()).toContain(await fingerprintOf(mock.auth.spki));
		expect(page.text()).toContain(TEXT.saveCard);
		expect(page.doc.activeElement).toBe(field(page, "pin-token"));
	});

	test("two runs use two different user ids", async () => {
		const mock = await createMock();
		for (let run = 0; run < 2; run++) {
			const page = await openPage(enrollFragment(enrollBytes()), { mock });
			await page.render();
			await page.click(TEXT.newPasskey);
		}
		const ids = mock.creates.map((call) =>
			base64urlEncode((call.publicKey.user as { id: Uint8Array }).id),
		);
		expect(new Set(ids).size).toBe(2);
	});

	test("the text between the two prompts shows while the second prompt is open", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		let seen = "";
		const credentials = page.win.navigator.credentials as unknown as {
			get(options: unknown): Promise<unknown>;
		};
		const get = credentials.get.bind(credentials);
		credentials.get = (options) => {
			seen = page.doc.getElementById("status")?.textContent ?? "";
			return get(options);
		};
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(seen).toContain(TEXT.saved);
	});

	test("the existing passkey path gives a pin token and no new passkey", async () => {
		const mock = await createMock();
		const bytes = enrollBytes();
		const page = await openPage(enrollFragment(bytes), { mock });
		await page.render();
		field(page, "existing-card").value = encodeDeviceCard(mock.auth.spki);
		await page.click(TEXT.existingPasskey);
		expect(mock.creates).toHaveLength(0);
		const pin = decodePinToken(field(page, "pin-token").value);
		expect(
			await verifyRemoteAnswer({
				purpose: "enroll",
				bytes,
				...(pin as NonNullable<typeof pin>),
			}),
		).toEqual({ ok: true });
		expect(page.text()).toContain(await fingerprintOf(mock.auth.spki));
	});

	test("a card of another key shows the mismatch text and no pin token", async () => {
		const mock = await createMock();
		const other = await createTestAuthenticator();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		field(page, "existing-card").value = encodeDeviceCard(other.spki);
		await page.click(TEXT.existingPasskey);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.cardMismatch);
		expect(page.doc.getElementById("pin-token")).toBeNull();
	});

	test("a card that is not a card shows the mismatch text and asks for no passkey", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		field(page, "existing-card").value = "dgdev1.AAAA";
		await page.click(TEXT.existingPasskey);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.cardMismatch);
		expect(mock.gets).toHaveLength(0);
	});

	test("an enroll link past its end shows no buttons", async () => {
		const page = await openPage(
			enrollFragment(enrollBytes({ issuedAt: 1000, expiresAt: 2000 })),
			{ mock: await createMock() },
		);
		await page.render();
		expect(page.text()).toContain(TEXT.ended);
		expect(page.doc.querySelectorAll("button")).toHaveLength(0);
	});
});

describe("passkey expiry and recovery", () => {
	test("an approval whose request ends during the prompt shows the ended text and no token", async () => {
		const mock = await createMock();
		const page = await openPage(requestFragment(makeRequest()), { mock });
		await page.render();
		mock.afterGet = () => skewClock(700000);
		await page.click(TEXT.approve);
		expect(page.text()).toContain(TEXT.ended);
		expect(page.doc.getElementById("answer-token")).toBeNull();
	});

	test("an enroll link that ends while the tab is open starts no passkey", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		skewClock(700000);
		await page.click(TEXT.newPasskey);
		expect(mock.creates).toHaveLength(0);
		expect(page.text()).toContain(TEXT.ended);
	});

	test("a failed confirmation keeps the card so the person can retry with the new passkey", async () => {
		const mock = await createMock();
		mock.failGet = Object.assign(new Error("x"), { name: "NotAllowedError" });
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.notAllowed);
		expect(decodeDeviceCard(field(page, "existing-card").value)).toEqual(mock.auth.spki);
		expect(page.doc.getElementById("pin-token")).toBeNull();
		mock.failGet = undefined;
		await page.click(TEXT.existingPasskey);
		expect(mock.creates).toHaveLength(1);
		expect(field(page, "pin-token").value.startsWith("dgp1.")).toBe(true);
		expect(decodeDeviceCard(field(page, "device-card").value)).toEqual(mock.auth.spki);
	});

	test("an enroll link that ends during the first prompt keeps the card and opens no second prompt", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		const credentials = page.win.navigator.credentials as unknown as {
			create(options: unknown): Promise<unknown>;
		};
		const create = credentials.create.bind(credentials);
		credentials.create = async (options) => {
			skewClock(700000);
			return create(options);
		};
		await page.click(TEXT.newPasskey);
		expect(mock.gets).toHaveLength(0);
		expect(page.text()).toContain(TEXT.ended);
		expect(decodeDeviceCard(field(page, "device-card").value)).toEqual(mock.auth.spki);
	});

	test("a new link in the same page replaces the view and an older prompt shows nothing in it", async () => {
		const mock = await createMock();
		let release: () => void = () => {};
		mock.holdGet = new Promise((resolve) => {
			release = resolve;
		});
		const first = makeRequest({ session: "11111111" });
		const second = makeRequest({ session: "22222222", site: "https://example.com" });
		const page = await openPage(requestFragment(first), { mock });
		await page.render();
		const clicked = page.click(TEXT.approve);
		page.win.location.hash = requestFragment(second);
		await page.render();
		expect(page.doc.location.hash).toBe("");
		expect(page.text()).toContain("22222222");
		release();
		await clicked;
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(page.doc.getElementById("answer-token")).toBeNull();
		expect(page.text()).toContain("22222222");
		expect(page.text()).not.toContain("11111111");
	});

	test("an old enrollment opens no second prompt after a new link replaced its view", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		const credentials = page.win.navigator.credentials as unknown as {
			create(options: unknown): Promise<unknown>;
		};
		const create = credentials.create.bind(credentials);
		credentials.create = async (options) => {
			await new Promise((resolve) => setTimeout(resolve, 150));
			return create(options);
		};
		const clicked = page.click(TEXT.newPasskey);
		page.win.location.hash = requestFragment(makeRequest());
		await page.render();
		await clicked;
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(mock.creates).toHaveLength(1);
		expect(mock.gets).toHaveLength(0);
		expect(page.text()).toContain(TEXT.approve);
	});

	test("the new passkey is named with the local creation time and the page says the name", async () => {
		const mock = await createMock();
		let release: () => void = () => {};
		mock.holdGet = new Promise((resolve) => {
			release = resolve;
		});
		Date.now = () => new Date(2026, 11, 23, 14, 5).getTime();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		const pending = page.click(TEXT.newPasskey);
		await settle();
		const create = mock.creates[0]?.publicKey as Record<string, any>;
		const name = create.user.name as string;
		expect(name).toMatch(/^dg approval 2026-12-23 14:05 [A-HJKMNP-Z2-9]{4}$/);
		expect(create.user.displayName).toBe(name);
		expect(page.doc.getElementById("status")?.textContent).toContain(name);
		release();
		await pending;
		expect(page.text()).toContain(`Your passkey is named ${name}.`);
	});

	test("the name shows with the card when the link ends while the passkey is being made", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		const credentials = page.win.navigator.credentials as unknown as {
			create(options: unknown): Promise<unknown>;
		};
		const create = credentials.create.bind(credentials);
		credentials.create = async (options) => {
			const made = await create(options);
			skewClock(700000);
			return made;
		};
		await page.click(TEXT.newPasskey);
		const name = (mock.creates[0]?.publicKey as Record<string, any>).user.name as string;
		expect(page.text()).toContain(TEXT.ended);
		expect(page.text()).toContain(`Your passkey is named ${name}.`);
		expect(decodeDeviceCard(field(page, "device-card").value)).toEqual(mock.auth.spki);
	});

	test("two passkeys made in the same minute get different names", async () => {
		const names = new Set<string>();
		for (let run = 0; run < 6; run++) {
			const mock = await createMock();
			Date.now = () => new Date(2026, 11, 23, 14, 5).getTime();
			const page = await openPage(enrollFragment(enrollBytes()), { mock });
			await page.render();
			await page.click(TEXT.newPasskey);
			names.add((mock.creates[0]?.publicKey as Record<string, any>).user.name);
		}
		expect(names.size).toBeGreaterThan(1);
	});

	test("the name stays with the card after a failed confirmation and shows on the retry result", async () => {
		const mock = await createMock();
		mock.failGet = Object.assign(new Error("x"), { name: "NotAllowedError" });
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		const name = (mock.creates[0]?.publicKey as Record<string, any>).user.name as string;
		expect(page.text()).toContain(`Your passkey is named ${name}.`);
		mock.failGet = undefined;
		await page.click(TEXT.existingPasskey);
		expect(page.text()).toContain(`Your passkey is named ${name}.`);
		expect(field(page, "pin-token").value.startsWith("dgp1.")).toBe(true);
	});

	test("a card of another key gives no token and the right card then shows the name", async () => {
		const mock = await createMock();
		mock.failGet = Object.assign(new Error("x"), { name: "NotAllowedError" });
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		mock.failGet = undefined;
		const other = await createTestAuthenticator();
		field(page, "existing-card").value = encodeDeviceCard(other.spki);
		await page.click(TEXT.existingPasskey);
		expect(page.text()).toContain(TEXT.cardMismatch);
		expect(page.doc.getElementById("pin-token")).toBeNull();
		field(page, "existing-card").value = encodeDeviceCard(mock.auth.spki);
		await page.click(TEXT.existingPasskey);
		expect(page.text()).toContain("Your passkey is named");
	});

	test("a retry that ends keeps the card on screen", async () => {
		const mock = await createMock();
		mock.failGet = Object.assign(new Error("x"), { name: "NotAllowedError" });
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		mock.failGet = undefined;
		skewClock(700000);
		await page.click(TEXT.existingPasskey);
		expect(page.text()).toContain(TEXT.ended);
		expect(decodeDeviceCard(field(page, "device-card").value)).toEqual(mock.auth.spki);
	});

	test("an answer token above the size limit shows the failure text and no token", async () => {
		const mock = await createMock();
		mock.authenticatorDataBytes = 2000;
		const page = await openPage(requestFragment(makeRequest()), { mock });
		await page.render();
		await page.click(TEXT.approve);
		expect(page.doc.getElementById("status")?.textContent).toBe(TEXT.failed);
		expect(page.doc.getElementById("answer-token")).toBeNull();
	});

	test("a new-passkey retry that starts after the end keeps the card on screen", async () => {
		const mock = await createMock();
		mock.failGet = Object.assign(new Error("x"), { name: "NotAllowedError" });
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		skewClock(700000);
		await page.click(TEXT.newPasskey);
		expect(mock.creates).toHaveLength(1);
		expect(page.text()).toContain(TEXT.ended);
		expect(decodeDeviceCard(field(page, "device-card").value)).toEqual(mock.auth.spki);
	});

	test("an approval whose view was replaced before the prompt opens no prompt", async () => {
		const mock = await createMock();
		const page = await openPage(requestFragment(makeRequest({ session: "11111111" })), { mock });
		await page.render();
		const approve = [...page.doc.querySelectorAll("button")].find(
			(node) => node.textContent === TEXT.approve,
		) as HTMLButtonElement;
		approve.dispatchEvent(new page.win.Event("click") as unknown as Event);
		page.win.location.hash = requestFragment(makeRequest({ session: "22222222" }));
		await page.render();
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(mock.gets).toHaveLength(0);
	});

	test("a pending approval prompt is aborted when a new link replaces its view", async () => {
		const mock = await createMock();
		mock.holdGet = new Promise<void>(() => {});
		const page = await openPage(requestFragment(makeRequest({ session: "11111111" })), { mock });
		await page.render();
		void page.click(TEXT.approve);
		await settle();
		expect(mock.gets).toHaveLength(1);
		const first = (mock.gets[0] as unknown as { signal: AbortSignal }).signal;
		expect(first.aborted).toBe(false);
		page.win.location.hash = requestFragment(makeRequest({ session: "22222222" }));
		await page.render();
		expect(first.aborted).toBe(true);
	});

	test("a pending enrollment prompt is aborted when the link changes", async () => {
		const mock = await createMock();
		mock.holdGet = new Promise<void>(() => {});
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		field(page, "existing-card").value = encodeDeviceCard(mock.auth.spki);
		void page.click(TEXT.existingPasskey);
		await settle();
		const first = (mock.gets[0] as unknown as { signal: AbortSignal }).signal;
		page.win.location.hash = "garbage";
		await page.render();
		expect(first.aborted).toBe(true);
	});

	test("each prompt gets its own signal and the earlier one ends first", async () => {
		const mock = await createMock();
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		await page.click(TEXT.newPasskey);
		const signals = [...mock.creates, ...mock.gets].map(
			(call) => (call as unknown as { signal: AbortSignal }).signal,
		);
		expect(signals).toHaveLength(2);
		expect(signals[0]).not.toBe(signals[1]);
		expect(signals[0]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
	});

	test("both enrollment buttons stay disabled while one passkey action is pending", async () => {
		const mock = await createMock();
		let release: () => void = () => {};
		mock.holdGet = new Promise((resolve) => {
			release = resolve;
		});
		const page = await openPage(enrollFragment(enrollBytes()), { mock });
		await page.render();
		field(page, "existing-card").value = encodeDeviceCard(mock.auth.spki);
		const pending = page.click(TEXT.existingPasskey);
		const buttons = [...page.doc.querySelectorAll("#app button")] as HTMLButtonElement[];
		expect(buttons).toHaveLength(2);
		expect(buttons.every((node) => node.disabled)).toBe(true);
		release();
		await pending;
	});
});

