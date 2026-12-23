import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import {
	REMOTE_APPROVAL_ORIGIN,
	type RemoteRequest,
	encodeEnroll,
	encodeRequest,
	enrollLink,
	requestLink,
} from "@dg/common/remote-approval-format";
import {
	type TestAuthenticator,
	createTestAuthenticator,
} from "../../../common/__tests__/utils/remote-approval-authenticator";
import { renderPasskeyPage } from "../../src/passkey/main";

export const RID = "AAECAwQFBgcICQoLDA0ODw";
export const SITE_DIR = join(import.meta.dir, "../../dist/site");

const windows: Window[] = [];

export async function closeWindows(): Promise<void> {
	await Promise.all(windows.splice(0).map((win) => win.happyDOM.close()));
}

export function makeRequest(over: Partial<RemoteRequest> = {}): RemoteRequest {
	const issuedAt = Date.now();
	return {
		rid: RID,
		site: "https://example.org",
		named: "example.org and its subdomains",
		access: "read",
		verbs: ["open", "snapshot", "console"],
		grantSeconds: 900,
		session: "ab12cd34",
		agent: "claude",
		reason: "check the page",
		issuedAt,
		expiresAt: issuedAt + 600000,
		...over,
	};
}

export function requestFragment(request: RemoteRequest): string {
	const bytes = encodeRequest(request) as Uint8Array;
	return requestLink(bytes).replace(`${REMOTE_APPROVAL_ORIGIN}/#`, "");
}

export function enrollBytes(over: { issuedAt?: number; expiresAt?: number } = {}) {
	const issuedAt = over.issuedAt ?? Date.now();
	return encodeEnroll({
		rid: RID,
		issuedAt,
		expiresAt: over.expiresAt ?? issuedAt + 600000,
	}) as Uint8Array;
}

export function enrollFragment(bytes: Uint8Array): string {
	return enrollLink(bytes).replace(`${REMOTE_APPROVAL_ORIGIN}/#`, "");
}

type Call = { publicKey: Record<string, unknown> };

export type Mock = {
	auth: TestAuthenticator;
	gets: Call[];
	creates: Call[];
	order: string[];
	failGet?: unknown;
	failCreate?: unknown;
	holdGet?: Promise<void>;
	authenticatorDataBytes?: number;
	afterGet?: () => void;
	publicKey: "spki" | "null" | "unsupported";
	algorithm: number;
};

const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

export async function createMock(): Promise<Mock> {
	return {
		auth: await createTestAuthenticator(),
		gets: [],
		creates: [],
		order: [],
		publicKey: "spki",
		algorithm: -7,
	};
}

export type Page = {
	win: Window;
	doc: Document;
	replaceState: { calls: unknown[][] };
	render(): Promise<void>;
	text(): string;
	click(label: string): Promise<void>;
};

export async function openPage(
	fragment: string,
	options: { mock?: Mock; webauthn?: boolean; search?: string } = {},
): Promise<Page> {
	const win = new Window({
		url: `${REMOTE_APPROVAL_ORIGIN}/${options.search ?? ""}${fragment === "" ? "" : `#${fragment}`}`,
		settings: {
			disableJavaScriptEvaluation: true,
			disableJavaScriptFileLoading: true,
			disableCSSFileLoading: true,
		},
	});
	windows.push(win);
	win.document.write(readFileSync(join(SITE_DIR, "index.html"), "utf8"));
	const replaceState = { calls: [] as unknown[][] };
	const original = win.history.replaceState.bind(win.history);
	win.history.replaceState = (...args: Parameters<typeof original>) => {
		replaceState.calls.push(args);
		return original(...args);
	};
	const { mock } = options;
	if (options.webauthn !== false && mock) {
		Object.defineProperty(win, "PublicKeyCredential", { value: class {} });
		if (mock.publicKey !== "unsupported") {
			Object.defineProperty(win, "AuthenticatorAttestationResponse", {
				value: class {
					getPublicKey() {
						return null;
					}
				},
			});
		}
		Object.defineProperty(win.navigator, "credentials", {
			configurable: true,
			value: credentialsFor(mock),
		});
	}
	const doc = win.document as unknown as Document;
	return {
		win,
		doc,
		replaceState,
		render: () => renderPasskeyPage(win as unknown as globalThis.Window),
		text: () => doc.body.textContent ?? "",
		async click(label) {
			const target = [...doc.querySelectorAll("button")].find(
				(node) => node.textContent === label,
			);
			if (!target) throw new Error(`no button named ${label}`);
			target.dispatchEvent(new win.Event("click", { bubbles: true }) as unknown as Event);
			await settle();
		},
	};
}

export async function settle(): Promise<void> {
	for (let turn = 0; turn < 8; turn++) await new Promise((r) => setTimeout(r, 4));
}

function credentialsFor(mock: Mock) {
	return {
		async get(options: Call) {
			mock.gets.push(options);
			mock.order.push("get");
			if (mock.failGet) throw mock.failGet;
			await mock.holdGet;
			const assertion = await mock.auth.assert({
				challenge: options.publicKey.challenge as Uint8Array,
				authenticatorDataBytes: mock.authenticatorDataBytes,
			});
			mock.afterGet?.();
			return {
				rawId: buffer(Uint8Array.from([9, 9, 9])),
				response: {
					authenticatorData: buffer(assertion.authenticatorData),
					clientDataJSON: buffer(assertion.clientDataJSON),
					signature: buffer(assertion.signature),
				},
			};
		},
		async create(options: Call) {
			mock.creates.push(options);
			mock.order.push("create");
			if (mock.failCreate) throw mock.failCreate;
			return {
				rawId: buffer(Uint8Array.from([9, 9, 9])),
				response: {
					getPublicKeyAlgorithm: () => mock.algorithm,
					getPublicKey: () => {
						mock.order.push("getPublicKey");
						return mock.publicKey === "null" ? null : buffer(mock.auth.spki);
					},
				},
			};
		},
	};
}

export function field(page: Page, id: string): HTMLTextAreaElement {
	return page.doc.getElementById(id) as HTMLTextAreaElement;
}
