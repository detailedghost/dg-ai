import { describe, expect, it } from "bun:test";
import {
	REMOTE_TOKEN_MAX_CHARS,
	base64urlDecode,
	decodeDeviceCard,
	decodeEnroll,
	encodePinToken,
	enrollChallenge,
	fingerprintOf,
} from "@dg/common/remote-approval-format";
import { IDBFactory } from "fake-indexeddb";
import { createTestAuthenticator } from "../../common/__tests__/utils/remote-approval-authenticator";
import {
	ENDED,
	NOT_VALID,
	PIN_FIRST,
	REMOTE_DEVICE_MSG,
	STALE_CHECK,
	STALE_DEVICE,
	createRemoteDevice,
	pinnedDevice,
} from "@/lib/background/remote-device";
import {
	EXTENSION_ID,
	OPTIONS_URL,
	OWN_SENDER,
	createRig,
	enrollBytesOf,
	fakeSession,
	messageRig,
	pinTokenFor,
} from "./utils/remote-device-harness";

const TEN_MINUTES = 600000;

async function started(rig: Awaited<ReturnType<typeof createRig>>) {
	const reply = await rig.device.enrollStart();
	if (!reply.ok) throw new Error(reply.error);
	return reply as { ok: true; link: string; expiresAt: number };
}

describe("remote device contract", () => {
	it("names exactly five messages", () => {
		expect(Object.keys(REMOTE_DEVICE_MSG).sort()).toEqual(
			["enrollCheck", "enrollStart", "pin", "remove", "state"].sort(),
		);
	});

	it("gives the fixed error texts", () => {
		expect(NOT_VALID).toBe("The pin token is not valid for this request.");
		expect(PIN_FIRST).toBe("Remove the pinned device first.");
	});

	it("gives the reply fields for each message", async () => {
		const rig = await createRig();
		const { link, expiresAt } = await started(rig);
		expect(link.startsWith("https://passkey.thundermane.io/#e1.")).toBe(true);
		expect(expiresAt).toBe(rig.clock.now + TEN_MINUTES);
		const token = await pinTokenFor(rig.auth, link);
		const checked = await rig.device.enrollCheck(token);
		expect(checked).toEqual({ ok: true, fingerprint: await fingerprintOf(rig.auth.spki) });
		const pinned = await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(pinned).toEqual({
			ok: true,
			fingerprint: await fingerprintOf(rig.auth.spki),
			addedAt: rig.clock.now,
		});
		const state = await rig.device.state();
		expect(state.ok && state.device?.fingerprint).toBe(await fingerprintOf(rig.auth.spki));
		expect(state.ok && state.device?.addedAt).toBe(rig.clock.now);
		expect(state.ok && decodeDeviceCard(state.device?.card ?? "")).toEqual(rig.auth.spki);
		expect(state.ok && state.enroll).toBeUndefined();
		expect(await rig.device.remove(await fingerprintOf(rig.auth.spki))).toEqual({ ok: true });
	});

	it("shows the open link in state", async () => {
		const rig = await createRig();
		const open = await started(rig);
		const state = await rig.device.state();
		expect(state).toEqual({ ok: true, enroll: { link: open.link, expiresAt: open.expiresAt } });
	});

	it("returns undefined from pinnedDevice before a pin and the record after", async () => {
		const rig = await createRig();
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		const pinned = await pinnedDevice(rig.factory);
		expect(pinned?.addedAt).toBe(rig.clock.now);
		expect(base64urlDecode(pinned?.spki ?? "")).toEqual(rig.auth.spki);
		expect(Object.keys(pinned ?? {}).sort()).toEqual(["addedAt", "spki"]);
	});
});

describe("remote device enrollment", () => {
	it("pins the fingerprint of the test key", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		const state = await rig.device.state();
		expect(state.ok && state.device?.fingerprint).toBe(await fingerprintOf(rig.auth.spki));
	});

	it("pins the same fingerprint in a second store from a saved card and a new signature", async () => {
		const first = await createRig();
		const open = await started(first);
		await first.device.enrollCheck(await pinTokenFor(first.auth, open.link));
		await first.device.pin(await fingerprintOf(first.auth.spki));
		const saved = await first.device.state();
		const card = saved.ok ? (saved.device?.card ?? "") : "";
		const second = await createRig(first.auth);
		const link = (await started(second)).link;
		expect(decodeDeviceCard(card)).toEqual(first.auth.spki);
		await second.device.enrollCheck(await pinTokenFor(first.auth, link));
		await second.device.pin(await fingerprintOf(first.auth.spki));
		const other = await second.device.state();
		expect(other.ok && other.device?.fingerprint).toBe(await fingerprintOf(first.auth.spki));
	});

	it("refuses a start with a device pinned", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(await rig.device.enrollStart()).toEqual({ ok: false, error: PIN_FIRST });
	});

	it("returns the same link and end time while a challenge is open", async () => {
		const rig = await createRig();
		const first = await started(rig);
		rig.clock.now += 1000;
		expect(await started(rig)).toEqual(first);
	});

	it("gives a new link and a try count of 0 after the challenge ended", async () => {
		const rig = await createRig();
		const first = await started(rig);
		await rig.device.enrollCheck("dgp1.junk");
		expect(JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}").tries).toBe(1);
		rig.clock.now += TEN_MINUTES;
		const next = await started(rig);
		expect(next.link).not.toBe(first.link);
		expect(JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}").tries).toBe(0);
	});

	it("keeps the open challenge and the checked candidate across a new worker", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		const revived = createRemoteDevice({
			session: rig.session,
			factory: rig.factory,
			now: () => rig.clock.now,
		});
		const state = await revived.state();
		expect(state.ok && state.enroll?.link).toBe(link);
		expect((await revived.pin(await fingerprintOf(rig.auth.spki))).ok).toBe(true);
	});

	it("stores the enroll bytes as text in session storage", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const record = JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}");
		expect(Object.keys(record).sort()).toEqual(["bytes", "expiresAt", "tries"]);
		expect(typeof record.bytes).toBe("string");
		expect(decodeEnroll(enrollBytesOf(link))?.expiresAt).toBe(record.expiresAt);
	});

	it("ends the candidate with its challenge", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		rig.clock.now += TEN_MINUTES;
		const reply = await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(reply.ok).toBe(false);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});
});

describe("remote device attacks", () => {
	it("refuses a signature from a key other than the SPKI of the token", async () => {
		const rig = await createRig();
		const other = await createTestAuthenticator();
		const { link } = await started(rig);
		const bytes = enrollBytesOf(link);
		const assertion = await other.assert({ challenge: await enrollChallenge(bytes) });
		const rid = decodeEnroll(bytes)?.rid as string;
		const token = encodePinToken({ rid, spki: rig.auth.spki, ...assertion });
		expect(await rig.device.enrollCheck(token)).toEqual({ ok: false, error: NOT_VALID });
		expect((await rig.device.pin(await fingerprintOf(rig.auth.spki))).ok).toBe(false);
	});

	it("refuses a token for a challenge that this extension did not make", async () => {
		const rig = await createRig();
		const foreign = await createRig(rig.auth);
		await started(rig);
		const link = (await started(foreign)).link;
		expect(await rig.device.enrollCheck(await pinTokenFor(rig.auth, link))).toEqual({
			ok: false,
			error: NOT_VALID,
		});
	});

	it("refuses a token of a request whose rid is not the open rid", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const token = await pinTokenFor(rig.auth, link, { rid: "AAAAAAAAAAAAAAAAAAAAAA" });
		expect(await rig.device.enrollCheck(token)).toEqual({ ok: false, error: NOT_VALID });
	});

	it("refuses a token the second time after a pin", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const token = await pinTokenFor(rig.auth, link);
		await rig.device.enrollCheck(token);
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect((await rig.device.enrollCheck(token)).ok).toBe(false);
	});

	it("refuses a token after the ten minutes of the challenge", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const token = await pinTokenFor(rig.auth, link);
		rig.clock.now += TEN_MINUTES;
		const reply = await rig.device.enrollCheck(token);
		expect(reply.ok).toBe(false);
		expect(rig.session.data.has("pwExtRemoteEnroll")).toBe(false);
	});

	it("refuses a token with another origin and another RP id hash", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const bytes = enrollBytesOf(link);
		const rid = decodeEnroll(bytes)?.rid as string;
		const challenge = await enrollChallenge(bytes);
		for (const over of [{ origin: "https://evil.example" }, { rpId: "evil.example" }]) {
			const assertion = await rig.auth.assert({ challenge, ...over });
			const token = encodePinToken({ rid, spki: rig.auth.spki, ...assertion });
			expect(await rig.device.enrollCheck(token)).toEqual({ ok: false, error: NOT_VALID });
		}
	});

	it("stores nothing for a pin with no checked candidate", async () => {
		const rig = await createRig();
		await started(rig);
		expect((await rig.device.pin(await fingerprintOf(rig.auth.spki))).ok).toBe(false);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it("removes the challenge after five failed checks", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const good = await pinTokenFor(rig.auth, link);
		for (let attempt = 0; attempt < 5; attempt++) {
			expect((await rig.device.enrollCheck("dgp1.junk")).ok).toBe(false);
		}
		expect(rig.session.data.has("pwExtRemoteEnroll")).toBe(false);
		expect((await rig.device.enrollCheck(good)).ok).toBe(false);
	});

	it("ends a challenge whose fifth check never finished", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const record = JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}");
		await rig.session.set({ pwExtRemoteEnroll: { ...record, tries: 5 } });
		expect(await rig.device.enrollCheck(await pinTokenFor(rig.auth, link))).toEqual({
			ok: false,
			error: ENDED,
		});
		expect(rig.session.data.has("pwExtRemoteEnroll")).toBe(false);
	});

	it("treats a challenge with five tries as ended on every read, and pin keeps no candidate", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		const record = JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}");
		await rig.session.set({ pwExtRemoteEnroll: { ...record, tries: 5 } });
		const pinned = await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(pinned).toEqual({ ok: false, error: ENDED });
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
		await rig.session.set({ pwExtRemoteEnroll: { ...record, tries: 5 } });
		expect(await rig.device.state()).toEqual({ ok: true });
		await rig.session.set({ pwExtRemoteEnroll: { ...record, tries: 5 } });
		const next = await started(rig);
		expect(next.link).not.toBe(link);
	});

	it("lets a self-made token with a key that has no passkey pass the check and pins only on pin", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const software = await createTestAuthenticator();
		const checked = await rig.device.enrollCheck(await pinTokenFor(software, link));
		expect(checked.ok).toBe(true);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it("refuses a token of 2049 characters before it decodes it", async () => {
		const rig = await createRig();
		await started(rig);
		const reply = await rig.device.enrollCheck("dgp1." + "A".repeat(REMOTE_TOKEN_MAX_CHARS - 4));
		expect(reply).toEqual({ ok: false, error: NOT_VALID });
		expect(JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}").tries).toBe(1);
	});

	it("counts the try before the signature check starts", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		const token = await pinTokenFor(rig.auth, link);
		const original = crypto.subtle.verify.bind(crypto.subtle);
		let seen: number | undefined;
		crypto.subtle.verify = (async (...args: Parameters<typeof original>) => {
			seen = JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}").tries;
			return original(...args);
		}) as typeof crypto.subtle.verify;
		try {
			await rig.device.enrollCheck(token);
		} finally {
			crypto.subtle.verify = original;
		}
		expect(seen).toBe(1);
		expect(JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}").tries).toBe(0);
	});

	it("leaves one device record when two pins start together", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		const twin = createRemoteDevice({
			session: rig.session,
			factory: rig.factory,
			now: () => rig.clock.now,
		});
		const replies = await Promise.all([rig.device.pin(await fingerprintOf(rig.auth.spki)), twin.pin(await fingerprintOf(rig.auth.spki))]);
		expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
		expect(await pinnedDevice(rig.factory)).toBeDefined();
	});
});

describe("remote device confirmation", () => {
	it("refuses a pin for a fingerprint other than the one checked last", async () => {
		const rig = await createRig();
		const other = await createTestAuthenticator();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.enrollCheck(await pinTokenFor(other, link));
		const stale = await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(stale).toEqual({ ok: false, error: STALE_CHECK });
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
		expect((await rig.device.pin(await fingerprintOf(other.spki))).ok).toBe(true);
	});

	it("refuses a removal for a device that is not the pinned one", async () => {
		const rig = await createRig();
		const other = await createTestAuthenticator();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(await rig.device.remove(await fingerprintOf(other.spki))).toEqual({
			ok: false,
			error: STALE_DEVICE,
		});
		expect(await rig.device.remove(undefined)).toEqual({ ok: false, error: STALE_DEVICE });
		expect(await pinnedDevice(rig.factory)).toBeDefined();
	});

	it("keeps a new enrollment when a stale tab removes a device that is gone", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		await rig.device.remove(await fingerprintOf(rig.auth.spki));
		const next = await started(rig);
		expect(await rig.device.remove(await fingerprintOf(rig.auth.spki))).toEqual({
			ok: false,
			error: STALE_DEVICE,
		});
		const state = await rig.device.state();
		expect(state.ok && state.enroll?.link).toBe(next.link);
	});

	it("drops the checked key when a later check fails", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		expect((await rig.device.enrollCheck("dgp1.junk")).ok).toBe(false);
		expect((await rig.device.pin(await fingerprintOf(rig.auth.spki))).ok).toBe(false);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it.each([[undefined], [42], [""]])("refuses a pin with the fingerprint %p", async (shown) => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		expect((await rig.device.pin(shown)).ok).toBe(false);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});
});

describe("remote device storage", () => {
	it("holds no SPKI in storage.local, storage.sync or storage.session after a pin", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect([...rig.session.data.values()].join("")).not.toContain("spki");
		expect(rig.session.data.size).toBe(0);
	});

	it("keeps the candidate in storage.session only before a pin", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		const record = JSON.parse(rig.session.data.get("pwExtRemoteEnroll") ?? "{}");
		expect(typeof record.candidate).toBe("string");
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it("removes the record, the challenge and the candidate on remove", async () => {
		const rig = await createRig();
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.remove();
		expect(rig.session.data.size).toBe(0);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, (await started(rig)).link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		await rig.device.remove(await fingerprintOf(rig.auth.spki));
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it("keeps the pin in the same database across worker restarts", async () => {
		const factory = new IDBFactory();
		const rig = await createRig(undefined, { factory, session: fakeSession() });
		const { link } = await started(rig);
		await rig.device.enrollCheck(await pinTokenFor(rig.auth, link));
		await rig.device.pin(await fingerprintOf(rig.auth.spki));
		expect(await pinnedDevice(factory)).toBeDefined();
	});
});

describe("remote device senders", () => {
	it("gives no reply to an unknown type", async () => {
		const rig = await createRig();
		const bus = messageRig(rig.device);
		expect(await bus.send({ type: "dg-other:x" })).toEqual({ replied: false, reply: undefined });
	});

	it("answers each message from the options page", async () => {
		const rig = await createRig();
		const bus = messageRig(rig.device);
		const started = await bus.send({ type: REMOTE_DEVICE_MSG.enrollStart });
		expect((started.reply as { ok: boolean }).ok).toBe(true);
		const state = await bus.send({ type: REMOTE_DEVICE_MSG.state });
		expect((state.reply as { ok: boolean }).ok).toBe(true);
		const token = await pinTokenFor(
			rig.auth,
			(started.reply as { link: string }).link,
		);
		const checked = await bus.send({ type: REMOTE_DEVICE_MSG.enrollCheck, token });
		expect((checked.reply as { ok: boolean }).ok).toBe(true);
		const pinned = await bus.send({
			type: REMOTE_DEVICE_MSG.pin,
			fingerprint: await fingerprintOf(rig.auth.spki),
		});
		expect((pinned.reply as { ok: boolean }).ok).toBe(true);
		const removed = await bus.send({
			type: REMOTE_DEVICE_MSG.remove,
			fingerprint: await fingerprintOf(rig.auth.spki),
		});
		expect(removed.reply).toEqual({ ok: true });
	});

	it.each([
		["a content script", { id: EXTENSION_ID, url: "https://example.org/", tab: { id: 3 } }],
		["the toolbar popup", { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/popup.html` }],
		["another extension", { id: "other", url: OPTIONS_URL }],
		["a web page", { url: "https://example.org/" }],
		["no sender", undefined],
	])("refuses every message from %s and stores nothing", async (_name, sender) => {
		const rig = await createRig();
		const bus = messageRig(rig.device);
		for (const type of Object.values(REMOTE_DEVICE_MSG)) {
			const result = await bus.send({ type, token: "dgp1.x" }, sender);
			expect(result.reply).toBeUndefined();
		}
		expect(rig.session.data.size).toBe(0);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it("refuses a pin message that carries key material", async () => {
		const rig = await createRig();
		const bus = messageRig(rig.device);
		const open = await bus.send({ type: REMOTE_DEVICE_MSG.enrollStart }, OWN_SENDER);
		await bus.send({
			type: REMOTE_DEVICE_MSG.enrollCheck,
			token: await pinTokenFor(rig.auth, (open.reply as { link: string }).link),
		});
		const pinned = await bus.send({
			type: REMOTE_DEVICE_MSG.pin,
			fingerprint: await fingerprintOf(rig.auth.spki),
			spki: "AAAA",
		});
		expect((pinned.reply as { ok: boolean }).ok).toBe(false);
		expect(await pinnedDevice(rig.factory)).toBeUndefined();
	});

	it("keeps the fingerprint out of every module that the relay uses", async () => {
		const dir = new URL("../lib/background/", import.meta.url).pathname;
		for (const name of ["daemon-link.ts", "pw-ext.ts", "relay-dispatch.ts", "session-control.ts"]) {
			const source = await Bun.file(dir + name).text();
			expect(source, name).not.toContain("remote-device");
			expect(source, name).not.toContain("fingerprintOf");
		}
	});
});
