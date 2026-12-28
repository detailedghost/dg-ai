import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeDeviceCard, fingerprintOf } from "@dg/common/remote-approval-format";
import { Window } from "happy-dom";
import {
	ENDED,
	NOT_VALID,
	PIN_FIRST,
	REMOTE_DEVICE_MSG,
	STALE_CHECK,
	STALE_DEVICE,
} from "@/lib/background/remote-device";
import {
	REMOTE_APPROVAL_TEXT,
	mountRemoteApprovalSection,
} from "../entrypoints/options/remote-approval-section";
import { createTestAuthenticator } from "../../common/__tests__/utils/remote-approval-authenticator";
import {
	type Rig,
	createRig,
	pinTokenFor,
} from "./utils/remote-device-harness";

const windows = new Set<Window>();

afterEach(async () => {
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

type Mounted = {
	container: HTMLElement;
	copied: string[];
	sent: string[];
	messages: Array<{ type: string; [key: string]: unknown }>;
	ready: Promise<void>;
};

function mount(rig: Rig, container?: HTMLElement, options: { refuseCopy?: boolean } = {}): Mounted {
	const window = new Window();
	windows.add(window);
	const host =
		container ?? (window.document.createElement("div") as unknown as HTMLElement);
	if (!container) window.document.body.append(host as never);
	const copied: string[] = [];
	const sent: string[] = [];
	const messages: Mounted["messages"] = [];
	const { ready } = mountRemoteApprovalSection(host, {
		writeText: async (text) => {
			if (options.refuseCopy) throw new Error("denied");
			copied.push(text);
		},
		request: async (message) => {
			sent.push(message.type);
			messages.push(message);
			switch (message.type) {
				case REMOTE_DEVICE_MSG.state:
					return rig.device.state();
				case REMOTE_DEVICE_MSG.enrollStart:
					return rig.device.enrollStart();
				case REMOTE_DEVICE_MSG.enrollCheck:
					return rig.device.enrollCheck(message.token);
				case REMOTE_DEVICE_MSG.pin:
					return rig.device.pin(message.fingerprint);
				default:
					return rig.device.remove(message.fingerprint);
			}
		},
	});
	return { container: host, copied, sent, messages, ready };
}

async function settle(container: HTMLElement): Promise<void> {
	let last = "";
	let steady = 0;
	for (let turn = 0; turn < 100 && steady < 6; turn++) {
		await new Promise((resolve) => setTimeout(resolve, 10));
		const now = `${container.textContent}|${container.querySelectorAll("textarea,button").length}`;
		steady = now === last ? steady + 1 : 0;
		last = now;
	}
}

const buttonOf = (container: HTMLElement, label: string) =>
	[...container.querySelectorAll("button")].find(
		(node) => node.textContent === label,
	) as HTMLButtonElement | undefined;

async function click(container: HTMLElement, label: string): Promise<void> {
	const node = buttonOf(container, label);
	if (!node) throw new Error(`no button ${label}`);
	node.click();
	await settle(container);
}

function tokenBox(container: HTMLElement): HTMLTextAreaElement {
	return container.querySelector("#remote-pin-token") as HTMLTextAreaElement;
}

async function paste(container: HTMLElement, token: string): Promise<void> {
	tokenBox(container).value = token;
	await click(container, REMOTE_APPROVAL_TEXT.check);
}

const status = (container: HTMLElement) =>
	container.querySelector("[role=status]")?.textContent ?? "";

describe("options remote approval section", () => {
	it("shows the not-pinned state with the address, Add device and the notes", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		const text = container.textContent ?? "";
		expect(text).toContain("https://passkey.thundermane.io");
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.add)).toBeDefined();
		expect(text).toContain(
			"A passkey of another site does not work here. A passkey is tied to its site.",
		);
		expect(text).toContain(
			"Do not save the passkey in a password manager that this computer can unlock.",
		);
		expect(tokenBox(container)).toBeNull();
	});

	it("shows the link with Copy, the end time and the token field after Add device", async () => {
		const rig = await createRig();
		const { container, copied, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = container.querySelector("#remote-enroll-link") as HTMLTextAreaElement;
		expect(link.value.startsWith("https://passkey.thundermane.io/#e1.")).toBe(true);
		expect(link.readOnly).toBe(true);
		expect(container.textContent).toContain(
			new Date(rig.clock.now + 600000).toLocaleTimeString(),
		);
		expect(tokenBox(container)).not.toBeNull();
		expect(container.querySelector('label[for="remote-pin-token"]')?.textContent).toBe(
			REMOTE_APPROVAL_TEXT.pasteLabel,
		);
		await click(container, REMOTE_APPROVAL_TEXT.copy);
		expect(copied).toEqual([link.value]);
	});

	it("shows the open link after a reload", async () => {
		const rig = await createRig();
		const first = mount(rig);
		await first.ready;
		await click(first.container, REMOTE_APPROVAL_TEXT.add);
		const link = (first.container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		const second = mount(rig);
		await second.ready;
		expect((second.container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value).toBe(link);
	});

	it("keeps Pin this device out of the page until the fingerprint line shows", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.pin)).toBeUndefined();
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		const fingerprint = await fingerprintOf(rig.auth.spki);
		const text = container.textContent ?? "";
		expect(text).toContain(fingerprint);
		expect(text).toContain("Compare this with the fingerprint on your phone.");
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.pin)).toBeDefined();
		expect(text.indexOf(fingerprint)).toBeLessThan(text.indexOf("Compare this"));
	});

	it("pins only after a click and shows the pinned state with the card", async () => {
		const rig = await createRig();
		const { container, copied, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		const before = await rig.device.state();
		expect(before.ok && before.device).toBeUndefined();
		await click(container, REMOTE_APPROVAL_TEXT.pin);
		const text = container.textContent ?? "";
		expect(text).toContain(await fingerprintOf(rig.auth.spki));
		expect(text).toContain(new Date(rig.clock.now).toLocaleDateString());
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.add)).toBeUndefined();
		await click(container, REMOTE_APPROVAL_TEXT.copyCard);
		expect(copied[0]?.startsWith("dgdev1.")).toBe(true);
		expect(decodeDeviceCard(copied[0] ?? "")).toEqual(rig.auth.spki);
		expect(text).toContain("A passkey of another site does not work here.");
		expect(text).toContain("Do not save the passkey in a password manager");
	});

	it("shows a selectable device card when the clipboard refuses", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig, undefined, { refuseCopy: true });
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		await click(container, REMOTE_APPROVAL_TEXT.pin);
		expect(container.querySelector("#remote-device-card")).toBeNull();
		await click(container, REMOTE_APPROVAL_TEXT.copyCard);
		const card = container.querySelector("#remote-device-card") as HTMLTextAreaElement;
		expect(card.readOnly).toBe(true);
		expect(decodeDeviceCard(card.value)).toEqual(rig.auth.spki);
		await click(container, REMOTE_APPROVAL_TEXT.copyCard);
		expect(container.querySelectorAll("#remote-device-card")).toHaveLength(1);
	});

	it("keeps an old Pin button bound to the fingerprint it showed", async () => {
		const rig = await createRig();
		const other = await createTestAuthenticator();
		const { container, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		const old = buttonOf(container, REMOTE_APPROVAL_TEXT.pin) as HTMLButtonElement;
		await paste(container, await pinTokenFor(other, link));
		old.click();
		await settle(container);
		const state = await rig.device.state();
		expect(state.ok && state.device).toBeUndefined();
		expect(status(container)).toBe(STALE_CHECK);
	});

	it("drops a checked fingerprint when a new enroll link replaces the old one", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.pin)).toBeDefined();
		rig.clock.now += 600000;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		expect((container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value).not.toBe(link);
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.pin)).toBeUndefined();
		expect(container.textContent).not.toContain(REMOTE_APPROVAL_TEXT.compare);
	});

	it("sends the shown fingerprint with the remove message and shows a stale device refusal", async () => {
		const rig = await createRig();
		const { container, ready, messages } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		await click(container, REMOTE_APPROVAL_TEXT.pin);
		const fingerprint = await fingerprintOf(rig.auth.spki);
		await rig.device.remove(fingerprint);
		const again = await createRig(undefined, { session: rig.session, factory: rig.factory, clock: rig.clock });
		const other = await createTestAuthenticator();
		const open = await again.device.enrollStart();
		await again.device.enrollCheck(await pinTokenFor(other, (open as { link: string }).link));
		await again.device.pin(await fingerprintOf(other.spki));
		await click(container, REMOTE_APPROVAL_TEXT.remove);
		expect(messages.at(-2)).toEqual({ type: REMOTE_DEVICE_MSG.remove, fingerprint });
		expect(status(container)).toBe(STALE_DEVICE);
	});

	it("sends the fingerprint that it showed with the pin message", async () => {
		const rig = await createRig();
		const { container, ready, messages } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		await click(container, REMOTE_APPROVAL_TEXT.pin);
		const pin = messages.find((message) => message.type === REMOTE_DEVICE_MSG.pin);
		expect(pin).toEqual({ type: REMOTE_DEVICE_MSG.pin, fingerprint: await fingerprintOf(rig.auth.spki) });
	});

	it("removes the device and offers Add device again", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(container, await pinTokenFor(rig.auth, link));
		await click(container, REMOTE_APPROVAL_TEXT.pin);
		await click(container, REMOTE_APPROVAL_TEXT.remove);
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.add)).toBeDefined();
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.remove)).toBeUndefined();
	});

	it("shows a refused token and offers no pin", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		await paste(container, "dgp1.junk");
		expect(status(container)).toBe(NOT_VALID);
		expect(buttonOf(container, REMOTE_APPROVAL_TEXT.pin)).toBeUndefined();
	});

	it("shows the ended text and drops the old link when the challenge ended", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		await click(container, REMOTE_APPROVAL_TEXT.add);
		const link = (container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		const token = await pinTokenFor(rig.auth, link);
		rig.clock.now += 600000;
		await paste(container, token);
		expect(status(container)).toBe(ENDED);
		expect(container.querySelector("#remote-enroll-link")).toBeNull();
	});

	it("shows Remove the pinned device first when a device is already pinned elsewhere", async () => {
		const rig = await createRig();
		const { container, ready } = mount(rig);
		await ready;
		const other = mount(rig);
		await other.ready;
		await click(other.container, REMOTE_APPROVAL_TEXT.add);
		const link = (other.container.querySelector("#remote-enroll-link") as HTMLTextAreaElement).value;
		await paste(other.container, await pinTokenFor(rig.auth, link));
		await click(other.container, REMOTE_APPROVAL_TEXT.pin);
		await click(container, REMOTE_APPROVAL_TEXT.add);
		expect(status(container)).toBe(PIN_FIRST);
	});

	it("shows the unanswered text when the background cannot be reached", async () => {
		const window = new Window();
		windows.add(window);
		const host = window.document.createElement("div") as unknown as HTMLElement;
		const { ready } = mountRemoteApprovalSection(host, {
			request: async () => {
				throw new Error("Extension context invalidated.");
			},
		});
		await ready;
		expect(status(host)).toBe(REMOTE_APPROVAL_TEXT.unanswered);
	});

	it("shows a failed request as text and never as markup", async () => {
		const rig = await createRig();
		const window = new Window();
		windows.add(window);
		const host = window.document.createElement("div") as unknown as HTMLElement;
		const { ready } = mountRemoteApprovalSection(host, {
			request: async () => ({ ok: false, error: "<img src=x onerror=1>" }),
		});
		await ready;
		expect(host.querySelector("img")).toBeNull();
		expect(status(host)).toBe("<img src=x onerror=1>");
		void rig;
	});

	it("sits beside the agents section in the options page", () => {
		const html = readFileSync(
			fileURLToPath(new URL("../entrypoints/options/index.html", import.meta.url)),
			"utf8",
		);
		const window = new Window();
		windows.add(window);
		window.document.documentElement.innerHTML = html;
		const section = window.document.getElementById("remoteApprovalSection");
		const agents = window.document.getElementById("agentsSection");
		expect(section).not.toBeNull();
		expect(section?.parentElement).toBe(agents?.parentElement);
		expect(agents?.contains(section as never)).toBe(false);
	});
});
