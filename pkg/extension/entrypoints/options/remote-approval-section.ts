import { REMOTE_APPROVAL_ORIGIN } from "@dg/common/remote-approval-format";
import { browser } from "wxt/browser";
import { REMOTE_DEVICE_MSG, type RemoteDeviceState } from "@/lib/background/remote-device";
import { button, element } from "@/lib/features/dom";
import { failStatus, flashStatus } from "@/lib/ui-helpers";

export const REMOTE_APPROVAL_TEXT = {
	heading: "Remote approval",
	page: "Approval page",
	add: "Add device",
	copy: "Copy",
	enrollLabel: "Enroll link",
	pasteLabel: "Paste the pin token",
	check: "Check token",
	compare: "Compare this with the fingerprint on your phone.",
	pin: "Pin this device",
	copyCard: "Copy device card",
	cardLabel: "Device card",
	remove: "Remove",
	otherSite: "A passkey of another site does not work here. A passkey is tied to its site.",
	noManager: "Do not save the passkey in a password manager that this computer can unlock.",
	unanswered: "The extension background did not answer",
} as const;

type Message = { type: string; [key: string]: unknown };
type Request = (message: Message) => Promise<unknown>;
type Failed = { ok: false; error: string };

export type MountRemoteApprovalSectionOptions = {
	request?: Request;
	writeText?: (text: string) => Promise<void>;
};

export function mountRemoteApprovalSection(
	container: HTMLElement,
	{
		request = (message) => browser.runtime.sendMessage(message),
		writeText = (text) => navigator.clipboard.writeText(text),
	}: MountRemoteApprovalSectionOptions = {},
): { ready: Promise<void> } {
	const doc = container.ownerDocument;
	const root = element(doc, "section", "panel");
	root.setAttribute("data-verify-root", "remote-approval");
	const body = element(doc, "div");
	const status = element(doc, "div", "status");
	status.setAttribute("role", "status");
	root.append(element(doc, "h2", "sec-h", REMOTE_APPROVAL_TEXT.heading), body, status);
	container.append(root);
	let checked: { fingerprint: string; link: string } | undefined;

	async function call<T extends { ok: boolean }>(message: Message): Promise<Exclude<T, Failed> | Failed> {
		const reply = (await request(message).catch(() => undefined)) as T | Failed | undefined;
		if (!reply) return { ok: false, error: REMOTE_APPROVAL_TEXT.unanswered };
		return reply as Exclude<T, Failed> | Failed;
	}

	async function refuse(error: string): Promise<void> {
		checked = undefined;
		await render();
		failStatus(status, error);
	}

	async function act<T extends { ok: boolean }>(
		message: Message,
		done: (reply: Exclude<T, Failed>) => void | Promise<void>,
	): Promise<void> {
		const reply = await call<T>(message);
		if (!reply.ok) return refuse((reply as Failed).error);
		await done(reply as Exclude<T, Failed>);
	}

	async function copy(text: string, onFail?: () => void): Promise<void> {
		try {
			await writeText(text);
			flashStatus(status, "Copied ✓");
		} catch {
			failStatus(status, "Copy failed. Select the text and copy it.");
			onFail?.();
		}
	}

	function textField(id: string, label: string, value: string, readOnly: boolean): HTMLTextAreaElement {
		const caption = element(doc, "label", "lbl", label);
		caption.setAttribute("for", id);
		const box = element(doc, "textarea", "field mono");
		box.id = id;
		box.readOnly = readOnly;
		box.rows = 4;
		box.value = value;
		box.spellcheck = false;
		box.setAttribute("autocomplete", "off");
		body.append(caption, box);
		return box;
	}

	function notes(): void {
		body.append(
			element(doc, "p", "note", REMOTE_APPROVAL_TEXT.otherSite),
			element(doc, "p", "note", REMOTE_APPROVAL_TEXT.noManager),
		);
	}

	function pinned(device: NonNullable<Extract<RemoteDeviceState, { ok: true }>["device"]>): void {
		body.append(
			element(doc, "p", "mono rd-print", device.fingerprint),
			element(doc, "p", "note", `Pinned on ${new Date(device.addedAt).toLocaleDateString()}`),
		);
		const row = element(doc, "div", "row");
		row.append(
			button(doc, "btn", REMOTE_APPROVAL_TEXT.copyCard, () => {
				void copy(device.card, () => {
					if (!body.querySelector("#remote-device-card")) {
						const card = textField("remote-device-card", REMOTE_APPROVAL_TEXT.cardLabel, device.card, true);
						card.select();
					}
				});
			}),
			button(doc, "btn", REMOTE_APPROVAL_TEXT.remove, () => {
				void act({ type: REMOTE_DEVICE_MSG.remove, fingerprint: device.fingerprint }, () => render());
			}),
		);
		body.append(row);
		notes();
	}

	function enrolling(open: { link: string; expiresAt: number } | undefined): void {
		body.append(element(doc, "p", "note", `${REMOTE_APPROVAL_TEXT.page}: ${REMOTE_APPROVAL_ORIGIN}`));
		body.append(
			button(doc, "btn", REMOTE_APPROVAL_TEXT.add, () => {
				void act({ type: REMOTE_DEVICE_MSG.enrollStart }, () => render());
			}),
		);
		if (open) {
			textField("remote-enroll-link", REMOTE_APPROVAL_TEXT.enrollLabel, open.link, true);
			body.append(
				button(doc, "btn", REMOTE_APPROVAL_TEXT.copy, () => void copy(open.link)),
				element(doc, "p", "note", `Ends at ${new Date(open.expiresAt).toLocaleTimeString()}`),
			);
			const token = textField("remote-pin-token", REMOTE_APPROVAL_TEXT.pasteLabel, "", false);
			body.append(
				button(doc, "btn", REMOTE_APPROVAL_TEXT.check, () => {
					checked = undefined;
					void act<{ ok: true; fingerprint: string }>(
						{ type: REMOTE_DEVICE_MSG.enrollCheck, token: token.value },
						async (reply) => {
							checked = { fingerprint: reply.fingerprint, link: open.link };
							await render();
						},
					);
				}),
			);
		}
		const shown = open && checked?.link === open.link ? checked.fingerprint : undefined;
		if (open && shown !== undefined) {
			body.append(
				element(doc, "p", "mono rd-print", shown),
				element(doc, "p", "note", REMOTE_APPROVAL_TEXT.compare),
				button(doc, "btn", REMOTE_APPROVAL_TEXT.pin, () => {
					void act({ type: REMOTE_DEVICE_MSG.pin, fingerprint: shown }, async () => {
						checked = undefined;
						await render();
					});
				}),
			);
		}
		notes();
	}

	async function render(): Promise<void> {
		status.textContent = "";
		status.classList.remove("err");
		const state = await call<Extract<RemoteDeviceState, { ok: true }>>({ type: REMOTE_DEVICE_MSG.state });
		body.replaceChildren();
		if (!state.ok) {
			failStatus(status, (state as Failed).error);
			return;
		}
		if (state.device) pinned(state.device);
		else enrolling(state.enroll);
	}

	return { ready: render() };
}
