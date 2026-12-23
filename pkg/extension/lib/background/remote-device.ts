import {
	REMOTE_REQUEST_TTL_MS,
	REMOTE_TOKEN_MAX_CHARS,
	base32Decode,
	base32Encode,
	base64urlDecode,
	base64urlEncode,
	decodeDeviceCard,
	decodeEnroll,
	decodePinToken,
	encodeDeviceCard,
	encodeEnroll,
	enrollLink,
	fingerprintOf,
	verifyRemoteAnswer,
} from "@dg/common/remote-approval-format";
import { isOwnPageSender } from "./popup-sender";

const DB_NAME = "dg-remote-approval";
const STORE = "settings";
const DEVICE_KEY = "device";
const ENROLL_KEY = "pwExtRemoteEnroll";
const OPTIONS_PAGE = "options.html";
const MAX_TRIES = 5;

export const NOT_VALID = "The pin token is not valid for this request.";
export const PIN_FIRST = "Remove the pinned device first.";
export const ENDED = "The enroll link ended. Add the device again.";
export const NO_CANDIDATE = "Check a pin token first.";
export const PIN_MESSAGE_FIELDS = "This message takes no key.";
export const STALE_DEVICE = "The pinned device changed. Reload Options.";
export const STALE_CHECK = "A newer token was checked. Check the pin token again.";

export const REMOTE_DEVICE_MSG = {
	state: "dg-remote-device:state",
	enrollStart: "dg-remote-device:enroll-start",
	enrollCheck: "dg-remote-device:enroll-check",
	pin: "dg-remote-device:pin",
	remove: "dg-remote-device:remove",
} as const;

export type PinnedDevice = { spki: string; addedAt: number };

export type RemoteDeviceStorage = {
	get(key: string): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
	remove(key: string): Promise<void>;
};

type Failure = { ok: false; error: string };
type Reply<T> = ({ ok: true } & T) | Failure;

type Challenge = {
	bytes: string;
	expiresAt: number;
	tries: number;
	candidate?: string;
};

export type RemoteDeviceState = Reply<{
	device?: { fingerprint: string; addedAt: number; card: string };
	enroll?: { link: string; expiresAt: number };
}>;

export type RemoteDevice = {
	state(): Promise<RemoteDeviceState>;
	enrollStart(): Promise<Reply<{ link: string; expiresAt: number }>>;
	enrollCheck(token: unknown): Promise<Reply<{ fingerprint: string }>>;
	pin(fingerprint: unknown): Promise<Reply<{ fingerprint: string; addedAt: number }>>;
	remove(fingerprint?: unknown): Promise<Reply<unknown>>;
};

const fail = (error: string): Failure => ({ ok: false, error });

function settled<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function withSettings<T>(
	factory: IDBFactory,
	mode: IDBTransactionMode,
	work: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
	const opening = factory.open(DB_NAME, 1);
	opening.onupgradeneeded = () => void opening.result.createObjectStore(STORE);
	const db = await settled(opening);
	try {
		const tx = db.transaction(STORE, mode);
		const committed = new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error ?? new Error("The setting was not saved"));
			tx.onerror = () => reject(tx.error ?? new Error("The setting was not saved"));
		});
		committed.catch(() => undefined);
		const result = await work(tx.objectStore(STORE));
		await committed;
		return result;
	} finally {
		db.close();
	}
}

const readSetting = (factory: IDBFactory, key: string) =>
	withSettings(factory, "readonly", (store) => settled(store.get(key)));

const isPinned = (value: unknown): value is PinnedDevice =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as PinnedDevice).spki === "string" &&
	typeof (value as PinnedDevice).addedAt === "number";

export async function pinnedDevice(factory: IDBFactory = indexedDB): Promise<PinnedDevice | undefined> {
	const value: unknown = await readSetting(factory, DEVICE_KEY);
	return isPinned(value) ? value : undefined;
}

function isChallenge(value: unknown): value is Challenge {
	if (typeof value !== "object" || value === null) return false;
	const { bytes, expiresAt, tries, candidate } = value as Challenge;
	return (
		typeof bytes === "string" &&
		typeof expiresAt === "number" &&
		typeof tries === "number" &&
		(candidate === undefined || typeof candidate === "string")
	);
}

export function createRemoteDevice({
	session,
	factory = indexedDB,
	now = () => Date.now(),
}: {
	session: RemoteDeviceStorage;
	factory?: IDBFactory;
	now?: () => number;
}): RemoteDevice {
	let tail: Promise<unknown> = Promise.resolve();
	const serial = <T>(task: () => Promise<T>): Promise<T> => {
		const run = tail.then(task, task);
		tail = run.catch(() => undefined);
		return run;
	};

	async function readChallenge(): Promise<Challenge | undefined> {
		const stored = (await session.get(ENROLL_KEY))[ENROLL_KEY];
		if (!isChallenge(stored)) return undefined;
		if (stored.expiresAt > now()) return stored;
		await session.remove(ENROLL_KEY);
		return undefined;
	}

	const linkOf = (challenge: Challenge): string | undefined => {
		const bytes = base32Decode(challenge.bytes);
		return bytes ? enrollLink(bytes) : undefined;
	};

	async function state(): Promise<RemoteDeviceState> {
		const pinned = await pinnedDevice(factory);
		const spki = pinned ? base64urlDecode(pinned.spki) : undefined;
		const device =
			pinned && spki
				? { fingerprint: await fingerprintOf(spki), addedAt: pinned.addedAt, card: encodeDeviceCard(spki) }
				: undefined;
		const challenge = device ? undefined : await readChallenge();
		const link = challenge ? linkOf(challenge) : undefined;
		return {
			ok: true,
			...(device ? { device } : {}),
			...(challenge && link ? { enroll: { link, expiresAt: challenge.expiresAt } } : {}),
		};
	}

	async function enrollStart(): Promise<Reply<{ link: string; expiresAt: number }>> {
		if (await pinnedDevice(factory)) return fail(PIN_FIRST);
		const open = await readChallenge();
		const openLink = open ? linkOf(open) : undefined;
		if (open && openLink) return { ok: true, link: openLink, expiresAt: open.expiresAt };
		const issuedAt = now();
		const expiresAt = issuedAt + REMOTE_REQUEST_TTL_MS;
		const rid = base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
		const bytes = encodeEnroll({ rid, issuedAt, expiresAt });
		if (!bytes) return fail(ENDED);
		await session.set({ [ENROLL_KEY]: { bytes: base32Encode(bytes), expiresAt, tries: 0 } satisfies Challenge });
		return { ok: true, link: enrollLink(bytes), expiresAt };
	}

	async function enrollCheck(token: unknown): Promise<Reply<{ fingerprint: string }>> {
		const challenge = await readChallenge();
		if (!challenge) return fail(ENDED);
		if (challenge.tries >= MAX_TRIES) {
			await session.remove(ENROLL_KEY);
			return fail(NOT_VALID);
		}
		const tries = challenge.tries + 1;
		await session.set({ [ENROLL_KEY]: { ...challenge, tries } satisfies Challenge });
		const refuse = async (): Promise<Failure> => {
			if (tries >= MAX_TRIES) await session.remove(ENROLL_KEY);
			return fail(NOT_VALID);
		};
		if (typeof token !== "string" || token.length > REMOTE_TOKEN_MAX_CHARS) return refuse();
		const decoded = decodePinToken(token);
		const bytes = base32Decode(challenge.bytes);
		const enroll = bytes ? decodeEnroll(bytes) : undefined;
		if (!decoded || !bytes || !enroll || decoded.rid !== enroll.rid) return refuse();
		const verdict = await verifyRemoteAnswer({
			purpose: "enroll",
			bytes,
			spki: decoded.spki,
			authenticatorData: decoded.authenticatorData,
			clientDataJSON: decoded.clientDataJSON,
			signature: decoded.signature,
		});
		if (!verdict.ok) return refuse();
		await session.set({
			[ENROLL_KEY]: { ...challenge, candidate: base64urlEncode(decoded.spki) } satisfies Challenge,
		});
		return { ok: true, fingerprint: await fingerprintOf(decoded.spki) };
	}

	async function pin(shown: unknown): Promise<Reply<{ fingerprint: string; addedAt: number }>> {
		const challenge = await readChallenge();
		if (!challenge) return fail(ENDED);
		const spki = challenge.candidate ? base64urlDecode(challenge.candidate) : undefined;
		if (!challenge.candidate || !spki || !decodeDeviceCard(encodeDeviceCard(spki))) return fail(NO_CANDIDATE);
		const fingerprint = await fingerprintOf(spki);
		if (shown !== fingerprint) return fail(STALE_CHECK);
		const record: PinnedDevice = { spki: challenge.candidate, addedAt: now() };
		const stored = await withSettings(factory, "readwrite", async (store) => {
			if (isPinned(await settled(store.get(DEVICE_KEY)))) return false;
			await settled(store.put(record, DEVICE_KEY));
			return true;
		});
		if (!stored) return fail(PIN_FIRST);
		await session.remove(ENROLL_KEY);
		return { ok: true, fingerprint, addedAt: record.addedAt };
	}

	async function remove(shown: unknown): Promise<Reply<unknown>> {
		const current = await pinnedDevice(factory);
		const spki = current ? base64urlDecode(current.spki) : undefined;
		if (spki ? (await fingerprintOf(spki)) !== shown : shown !== undefined) return fail(STALE_DEVICE);
		await withSettings(factory, "readwrite", (store) => settled(store.delete(DEVICE_KEY)));
		await session.remove(ENROLL_KEY);
		return { ok: true };
	}

	return {
		state: () => serial(state),
		enrollStart: () => serial(enrollStart),
		enrollCheck: (token) => serial(() => enrollCheck(token)),
		pin: (fingerprint) => serial(() => pin(fingerprint)),
		remove: (fingerprint) => serial(() => remove(fingerprint)),
	};
}

export type RemoteDeviceRuntime = {
	id?: string;
	getURL(path: string): string;
	onMessage: {
		addListener(
			listener: (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => unknown,
		): void;
	};
};

const KNOWN = new Set<string>(Object.values(REMOTE_DEVICE_MSG));

/** Answers the Options page only; every other sender of a known message gets no data. */
export function registerRemoteDevice({
	device,
	runtime,
}: {
	device: RemoteDevice;
	runtime: RemoteDeviceRuntime;
}): void {
	const page = runtime.getURL(OPTIONS_PAGE);
	runtime.onMessage.addListener((message, sender, sendResponse) => {
		const fields = (message ?? {}) as Record<string, unknown>;
		const { type } = fields;
		if (typeof type !== "string" || !KNOWN.has(type)) return undefined;
		if (!isOwnPageSender(sender, runtime.id, page)) {
			sendResponse(undefined);
			return undefined;
		}
		const answer = (): Promise<unknown> => {
			switch (type) {
				case REMOTE_DEVICE_MSG.state:
					return device.state();
				case REMOTE_DEVICE_MSG.enrollStart:
					return device.enrollStart();
				case REMOTE_DEVICE_MSG.enrollCheck:
					return device.enrollCheck(fields.token);
				case REMOTE_DEVICE_MSG.pin:
					return Object.keys(fields).every((key) => key === "type" || key === "fingerprint")
						? device.pin(fields.fingerprint)
						: Promise.resolve(fail(PIN_MESSAGE_FIELDS));
				default:
					return Object.keys(fields).every((key) => key === "type" || key === "fingerprint")
						? device.remove(fields.fingerprint)
						: Promise.resolve(fail(PIN_MESSAGE_FIELDS));
			}
		};
		answer().then(sendResponse, (error: unknown) =>
			sendResponse(fail(error instanceof Error ? error.message : "The device could not be saved.")),
		);
		return true;
	});
}
