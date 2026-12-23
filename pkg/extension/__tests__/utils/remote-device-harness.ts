import {
	REMOTE_APPROVAL_ORIGIN,
	decodeEnroll,
	decodeLink,
	encodePinToken,
	enrollChallenge,
} from "@dg/common/remote-approval-format";
import { IDBFactory } from "fake-indexeddb";
import {
	type TestAuthenticator,
	createTestAuthenticator,
} from "../../../common/__tests__/utils/remote-approval-authenticator";
import {
	REMOTE_DEVICE_MSG,
	type RemoteDeviceStorage,
	createRemoteDevice,
	registerRemoteDevice,
} from "@/lib/background/remote-device";

export const EXTENSION_ID = "extid";
export const OPTIONS_URL = `chrome-extension://${EXTENSION_ID}/options.html`;
export const OWN_SENDER = { id: EXTENSION_ID, url: OPTIONS_URL };

export type FakeSession = RemoteDeviceStorage & { data: Map<string, string> };

export function fakeSession(): FakeSession {
	const data = new Map<string, string>();
	return {
		data,
		async get(key) {
			const raw = data.get(key);
			return raw === undefined ? {} : { [key]: JSON.parse(raw) };
		},
		async set(items) {
			for (const [key, value] of Object.entries(items)) data.set(key, JSON.stringify(value));
		},
		async remove(key) {
			data.delete(key);
		},
	};
}

export type Rig = {
	clock: { now: number };
	session: FakeSession;
	factory: IDBFactory;
	device: ReturnType<typeof createRemoteDevice>;
	auth: TestAuthenticator;
};

export async function createRig(auth?: TestAuthenticator, over: Partial<Rig> = {}): Promise<Rig> {
	const clock = over.clock ?? { now: 1_800_000_000_000 };
	const session = over.session ?? fakeSession();
	const factory = over.factory ?? new IDBFactory();
	const device = createRemoteDevice({ session, factory, now: () => clock.now });
	return { clock, session, factory, device, auth: auth ?? (await createTestAuthenticator()) };
}

export function enrollBytesOf(link: string): Uint8Array {
	const fragment = link.slice(`${REMOTE_APPROVAL_ORIGIN}/#`.length);
	return decodeLink(fragment)?.bytes as Uint8Array;
}

export async function pinTokenFor(
	auth: TestAuthenticator,
	link: string,
	over: { rid?: string } = {},
): Promise<string> {
	const bytes = enrollBytesOf(link);
	const rid = over.rid ?? (decodeEnroll(bytes)?.rid as string);
	const assertion = await auth.assert({ challenge: await enrollChallenge(bytes) });
	return encodePinToken({ rid, spki: auth.spki, ...assertion });
}

export function messageRig(device: Rig["device"]): {
	send(message: unknown, ...sender: unknown[]): Promise<{ replied: boolean; reply: unknown }>;
} {
	const listeners: Array<
		(message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => unknown
	> = [];
	registerRemoteDevice({
		device,
		runtime: {
			id: EXTENSION_ID,
			getURL: (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`,
			onMessage: { addListener: (listener) => void listeners.push(listener) },
		},
	});
	return {
		send(message, ...rest) {
			const sender = rest.length === 0 ? OWN_SENDER : rest[0];
			return new Promise((resolve) => {
				let replied = false;
				const sendResponse = (reply: unknown) => {
					replied = true;
					resolve({ replied, reply });
				};
				const keep = listeners[0]?.(message, sender, sendResponse);
				if (keep !== true) setTimeout(() => resolve({ replied, reply: undefined }), 20);
			});
		},
	};
}

export { REMOTE_DEVICE_MSG };
