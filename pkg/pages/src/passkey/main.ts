import {
	REMOTE_APPROVAL_HOST,
	REMOTE_TOKEN_MAX_CHARS,
	type RemoteEnroll,
	type RemoteRequest,
	answerChallenge,
	decodeDeviceCard,
	decodeEnroll,
	decodeLink,
	decodeRequest,
	encodeAnswerToken,
	encodeDeviceCard,
	encodePinToken,
	enrollChallenge,
	fingerprintOf,
	requestCode,
	verifyRemoteAnswer,
} from "@dg/common/remote-approval-format";
import { TEXT } from "./text";

const PASSKEY_TIMEOUT_MS = 120000;
const NAME_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

class Notice extends Error {}

let pendingPrompt: AbortController | undefined;

function endPendingPrompt(): void {
	pendingPrompt?.abort();
	pendingPrompt = undefined;
}

function nextPromptSignal(): AbortSignal {
	endPendingPrompt();
	pendingPrompt = new AbortController();
	return pendingPrompt.signal;
}

type Assertion = {
	authenticatorData: Uint8Array;
	clientDataJSON: Uint8Array;
	signature: Uint8Array;
};

type Ui = {
	active(): boolean;
	doc: Document;
	win: Window;
	show(title: string, ...nodes: Node[]): void;
	say(text: string): void;
	focus(node: HTMLElement): void;
	made?: { card: string; name: string };
};

function element<K extends keyof HTMLElementTagNameMap>(
	doc: Document,
	tag: K,
	text?: string,
	className?: string,
): HTMLElementTagNameMap[K] {
	const node = doc.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (className !== undefined) node.className = className;
	return node;
}

function button(
	ui: Ui,
	label: string,
	onClick: () => Promise<void>,
	className = "button",
): HTMLButtonElement {
	const node = element(ui.doc, "button", label, className);
	node.type = "button";
	node.addEventListener("click", () => {
		const peers = [...ui.doc.querySelectorAll("#app button")] as HTMLButtonElement[];
		for (const peer of peers) peer.disabled = true;
		void guarded(ui, onClick).finally(() => {
			for (const peer of peers) peer.disabled = false;
		});
	});
	return node;
}

async function guarded(ui: Ui, action: () => Promise<void>): Promise<void> {
	try {
		await action();
	} catch (error) {
		ui.say(failureText(error));
	}
}

function failureText(error: unknown): string {
	if (error instanceof Notice) return error.message;
	const name = (error as { name?: unknown } | null)?.name;
	return name === "NotAllowedError" ? TEXT.notAllowed : TEXT.failed;
}

function passkeyLabel(): string {
	const at = new Date(Date.now());
	const two = (value: number) => String(value).padStart(2, "0");
	const suffix = Array.from(
		crypto.getRandomValues(new Uint8Array(4)),
		(byte) => NAME_ALPHABET[byte % NAME_ALPHABET.length],
	).join("");
	return `${TEXT.passkeyName} ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())} ${suffix}`;
}

function hasWebAuthn(win: Window): boolean {
	return "PublicKeyCredential" in win;
}

function canReadPublicKey(win: Window): boolean {
	const response: unknown = Reflect.get(win, "AuthenticatorAttestationResponse");
	const prototype = (response as { prototype?: object } | undefined)?.prototype;
	return typeof (prototype as { getPublicKey?: unknown } | undefined)?.getPublicKey === "function";
}

function credentialsOf(win: Window): CredentialsContainer {
	const credentials = hasWebAuthn(win) ? win.navigator.credentials : undefined;
	if (!credentials) throw new Notice(TEXT.noWebAuthn);
	return credentials;
}

type Field = { box: HTMLTextAreaElement; wrap: HTMLElement };

function field(
	ui: Ui,
	id: string,
	label: string,
	value: string,
	readOnly: boolean,
): Field {
	const box = element(ui.doc, "textarea", undefined, "field");
	box.id = id;
	box.readOnly = readOnly;
	box.rows = 4;
	box.value = value;
	box.spellcheck = false;
	box.setAttribute("autocomplete", "off");
	const caption = element(ui.doc, "label", label, "label");
	caption.htmlFor = id;
	const wrap = element(ui.doc, "div", undefined, "group");
	wrap.append(caption, box);
	return { box, wrap };
}

function copyButton(ui: Ui, { box }: Field): HTMLButtonElement {
	return button(ui, TEXT.copy, async () => {
		try {
			await ui.win.navigator.clipboard.writeText(box.value);
			ui.say(TEXT.copied);
		} catch {
			box.select();
			ui.say(TEXT.copyFailed);
		}
	}, "button button--quiet");
}

function row(ui: Ui, label: string, value: string): HTMLElement {
	const wrap = element(ui.doc, "div", undefined, "row");
	wrap.append(element(ui.doc, "dt", label), element(ui.doc, "dd", value));
	return wrap;
}

function agentText(ui: Ui, heading: string, value: string): HTMLElement {
	const wrap = element(ui.doc, "section", undefined, "agent-text");
	wrap.append(
		element(ui.doc, "h2", heading),
		element(ui.doc, "p", TEXT.fromAgent, "label"),
		element(ui.doc, "p", value === "" ? "(none)" : value, "agent-text__value"),
	);
	return wrap;
}

function bytesOf(buffer: ArrayBuffer): Uint8Array {
	return new Uint8Array(buffer);
}

function assertionOf(credential: Credential | null): Assertion {
	const response = (credential as PublicKeyCredential | null)?.response;
	if (!response || !("signature" in response)) throw new Notice(TEXT.failed);
	const assertion = response as AuthenticatorAssertionResponse;
	return {
		authenticatorData: bytesOf(assertion.authenticatorData),
		clientDataJSON: bytesOf(assertion.clientDataJSON),
		signature: bytesOf(assertion.signature),
	};
}

async function sign(
	ui: Ui,
	challenge: Uint8Array,
	allow?: ArrayBuffer,
): Promise<Assertion> {
	const credentials = credentialsOf(ui.win);
	if (!ui.active()) throw new Notice("");
	const credential = await credentials.get({
		signal: nextPromptSignal(),
		publicKey: {
			challenge: new Uint8Array(challenge),
			rpId: REMOTE_APPROVAL_HOST,
			userVerification: "required",
			timeout: PASSKEY_TIMEOUT_MS,
			...(allow ? { allowCredentials: [{ type: "public-key", id: allow }] } : {}),
		},
	});
	return assertionOf(credential);
}

function fitToken(token: string): string {
	if (token.length > REMOTE_TOKEN_MAX_CHARS) throw new Notice(TEXT.failed);
	return token;
}

function endedView(ui: Ui, title: string): void {
	ui.show(title, element(ui.doc, "p", TEXT.ended));
}

async function showRequest(
	ui: Ui,
	request: RemoteRequest,
	bytes: Uint8Array,
): Promise<void> {
	const { doc } = ui;
	const code = await requestCode(bytes);
	const facts = element(doc, "dl", undefined, "facts");
	facts.append(
		row(ui, "Site", request.site),
		row(ui, "Reach", request.named),
		row(ui, "Access", TEXT.readOnly),
		row(ui, "Session", request.session),
		row(ui, "Code", code),
		row(ui, "Ends at", new Date(request.expiresAt).toLocaleString()),
	);
	const verbs = element(doc, "ul", undefined, "verbs");
	verbs.id = "request-verbs";
	for (const verb of request.verbs) verbs.append(element(doc, "li", verb));
	const nodes: Node[] = [
		facts,
		element(doc, "h2", "What the agent can do"),
		verbs,
		element(doc, "p", TEXT.reach),
		agentText(ui, "Agent name", request.agent),
		agentText(ui, "Reason", request.reason),
	];
	if (Date.now() >= request.expiresAt) {
		nodes.push(element(doc, "p", TEXT.ended));
		ui.show(TEXT.requestTitle, ...nodes);
		return;
	}
	const approve = button(ui, TEXT.approve, async () => {
		if (Date.now() >= request.expiresAt) {
			endedView(ui, TEXT.requestTitle);
			return;
		}
		const assertion = await sign(ui, await answerChallenge(bytes));
		if (Date.now() >= request.expiresAt) {
			endedView(ui, TEXT.requestTitle);
			return;
		}
		const token = fitToken(encodeAnswerToken({ rid: request.rid, ...assertion }));
		const answer = field(ui, "answer-token", TEXT.answerLabel, token, true);
		ui.show(
			TEXT.requestTitle,
			element(doc, "p", TEXT.answerHint),
			answer.wrap,
			copyButton(ui, answer),
		);
		ui.focus(answer.box);
	});
	nodes.push(approve);
	ui.show(TEXT.requestTitle, ...nodes);
	if (!hasWebAuthn(ui.win)) ui.say(TEXT.noWebAuthn);
}

async function showPinResult(
	ui: Ui,
	pin: string,
	spki: Uint8Array,
	name?: string,
): Promise<void> {
	const { doc } = ui;
	const print = await fingerprintOf(spki);
	const card = field(ui, "device-card", TEXT.cardLabel, encodeDeviceCard(spki), true);
	const token = field(ui, "pin-token", TEXT.pinLabel, pin, true);
	ui.show(
		TEXT.enrollTitle,
		element(doc, "p", `${TEXT.fingerprint}: ${print}`, "fingerprint"),
		...(name === undefined
			? []
			: [element(doc, "p", `${TEXT.savedName} ${name}.`, "passkey-name")]),
		element(doc, "p", TEXT.saveCard),
		card.wrap,
		copyButton(ui, card),
		element(doc, "p", TEXT.pinHint),
		token.wrap,
		copyButton(ui, token),
	);
	ui.focus(token.box);
}

async function enrollNew(ui: Ui, enroll: RemoteEnroll, bytes: Uint8Array) {
	if (Date.now() >= enroll.expiresAt) {
		const typed = ui.doc.getElementById("existing-card");
		const kept = decodeDeviceCard((typed as HTMLTextAreaElement | null)?.value ?? "");
		return showEnroll(ui, enroll, bytes, kept ? encodeDeviceCard(kept) : "");
	}
	const credentials = credentialsOf(ui.win);
	if (!canReadPublicKey(ui.win)) throw new Notice(TEXT.noPublicKey);
	const label = passkeyLabel();
	const created = await credentials.create({
		signal: nextPromptSignal(),
		publicKey: {
			rp: { id: REMOTE_APPROVAL_HOST, name: TEXT.relyingPartyName },
			user: {
				id: crypto.getRandomValues(new Uint8Array(16)),
				name: label,
				displayName: label,
			},
			challenge: crypto.getRandomValues(new Uint8Array(32)),
			pubKeyCredParams: [{ type: "public-key", alg: -7 }],
			authenticatorSelection: {
				residentKey: "required",
				userVerification: "required",
			},
			attestation: "none",
			timeout: PASSKEY_TIMEOUT_MS,
		},
	});
	const credential = created as PublicKeyCredential | null;
	const response = credential?.response as
		| AuthenticatorAttestationResponse
		| undefined;
	if (!credential || !response) throw new Notice(TEXT.failed);
	const algorithm =
		typeof response.getPublicKeyAlgorithm === "function"
			? response.getPublicKeyAlgorithm()
			: -7;
	if (algorithm !== -7) throw new Notice(TEXT.wrongKeyType);
	const key = response.getPublicKey();
	if (key === null || key === undefined) throw new Notice(TEXT.noPublicKey);
	const spki = bytesOf(key);
	if (!decodeDeviceCard(encodeDeviceCard(spki))) throw new Notice(TEXT.wrongKeyType);
	const card = encodeDeviceCard(spki);
	if (!ui.active()) return;
	if (Date.now() >= enroll.expiresAt) return showEnroll(ui, enroll, bytes, card);
	ui.made = { card, name: label };
	ui.say(`${TEXT.saved} ${TEXT.savedName} ${label}.`);
	try {
		await confirmNew(ui, enroll, bytes, spki, credential.rawId, label);
	} catch (error) {
		showEnroll(ui, enroll, bytes, card);
		ui.say(failureText(error));
	}
}

async function confirmNew(
	ui: Ui,
	enroll: RemoteEnroll,
	bytes: Uint8Array,
	spki: Uint8Array,
	rawId: ArrayBuffer,
	name: string,
) {
	const assertion = await sign(ui, await enrollChallenge(bytes), rawId);
	const verdict = await verifyRemoteAnswer({
		purpose: "enroll",
		spki,
		bytes,
		...assertion,
	});
	if (!verdict.ok) throw new Notice(TEXT.failed);
	if (Date.now() >= enroll.expiresAt) {
		return showEnroll(ui, enroll, bytes, encodeDeviceCard(spki));
	}
	const pin = fitToken(encodePinToken({ rid: enroll.rid, spki, ...assertion }));
	await showPinResult(ui, pin, spki, name);
}

async function enrollExisting(
	ui: Ui,
	enroll: RemoteEnroll,
	bytes: Uint8Array,
	cardText: string,
) {
	const spki = decodeDeviceCard(cardText);
	const card = spki ? encodeDeviceCard(spki) : "";
	if (Date.now() >= enroll.expiresAt) return showEnroll(ui, enroll, bytes, card);
	if (!spki) throw new Notice(TEXT.cardMismatch);
	const assertion = await sign(ui, await enrollChallenge(bytes));
	const verdict = await verifyRemoteAnswer({
		purpose: "enroll",
		spki,
		bytes,
		...assertion,
	});
	if (!verdict.ok) throw new Notice(TEXT.cardMismatch);
	if (Date.now() >= enroll.expiresAt) return showEnroll(ui, enroll, bytes, card);
	const pin = fitToken(encodePinToken({ rid: enroll.rid, spki, ...assertion }));
	await showPinResult(ui, pin, spki, ui.made?.card === card ? ui.made.name : undefined);
}

function nameFor(ui: Ui, card: string): HTMLElement[] {
	return ui.made && card !== "" && ui.made.card === card
		? [element(ui.doc, "p", `${TEXT.savedName} ${ui.made.name}.`, "passkey-name")]
		: [];
}

function showEnroll(
	ui: Ui,
	enroll: RemoteEnroll,
	bytes: Uint8Array,
	savedCard = "",
): void {
	const { doc } = ui;
	const intro = [
		element(doc, "p", TEXT.enrollWhere),
		element(doc, "p", TEXT.enrollSite),
	];
	if (Date.now() >= enroll.expiresAt) {
		const kept = field(ui, "device-card", TEXT.cardLabel, savedCard, true);
		const saved =
			savedCard === ""
				? []
				: [element(doc, "p", TEXT.saveCard), kept.wrap, copyButton(ui, kept)];
		ui.show(TEXT.enrollTitle, ...intro, element(doc, "p", TEXT.ended), ...nameFor(ui, savedCard), ...saved);
		return;
	}
	const card = field(ui, "existing-card", TEXT.cardInput, savedCard, false);
	const named = nameFor(ui, savedCard);
	const fresh = button(ui, TEXT.newPasskey, () => enrollNew(ui, enroll, bytes));
	const existing = button(ui, TEXT.existingPasskey, () =>
		enrollExisting(ui, enroll, bytes, card.box.value),
	);
	ui.show(TEXT.enrollTitle, ...intro, ...named, fresh, card.wrap, existing);
	if (!hasWebAuthn(ui.win)) ui.say(TEXT.noWebAuthn);
}

function createUi(win: Window, root: HTMLElement): Ui {
	const doc = win.document;
	const view = element(doc, "div", undefined, "view");
	const status = element(doc, "p", undefined, "status");
	status.id = "status";
	status.setAttribute("role", "status");
	status.setAttribute("aria-live", "polite");
	root.replaceChildren(view, status);
	return {
		active: () => view.isConnected,
		doc,
		win,
		show(title, ...nodes) {
			const heading = element(doc, "h1", title);
			heading.tabIndex = -1;
			view.replaceChildren(heading, ...nodes);
			status.textContent = "";
			heading.focus();
		},
		say(text) {
			status.textContent = text;
		},
		focus(node) {
			node.focus();
		},
	};
}

export async function renderPasskeyPage(win: Window): Promise<void> {
	endPendingPrompt();
	const hash = win.location.hash;
	if (hash !== "") {
		win.history.replaceState(
			win.history.state,
			"",
			win.location.pathname + win.location.search,
		);
	}
	const root = win.document.getElementById("app");
	if (!root) return;
	const ui = createUi(win, root);
	if (hash === "") {
		ui.show(TEXT.homeTitle, element(ui.doc, "p", TEXT.homeSteps), element(ui.doc, "p", TEXT.reload));
		return;
	}
	const link = decodeLink(hash);
	const request = link?.kind === "request" ? decodeRequest(link.bytes) : undefined;
	const enroll = link?.kind === "enroll" ? decodeEnroll(link.bytes) : undefined;
	if (link && request) await showRequest(ui, request, link.bytes);
	else if (link && enroll) showEnroll(ui, enroll, link.bytes);
	else ui.show(TEXT.homeTitle, element(ui.doc, "p", TEXT.invalid));
}
