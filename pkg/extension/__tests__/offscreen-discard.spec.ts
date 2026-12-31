import { beforeEach, describe, expect, it, mock } from "bun:test";
import { MSG } from "@/lib/demo-messages";

type Listener = (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;

const saveRecording = mock(async (_entry: unknown) => undefined);
mock.module("@/utils/recording-db", () => ({ saveRecording, removeRecording: async () => undefined, getRecording: async () => ({ takeId: "stored", blob: new Blob(["v"]) }) }));
mock.module("@/utils/kokoro", () => ({ loadKokoro: async () => undefined, narrationLoaded: () => false }));

const listeners: Listener[] = [];
let keepAnswer: () => unknown = () => ({ ok: true });
let openAnswer: () => unknown = () => ({ takeId: "stored" });
const sent: Record<string, unknown>[] = [];
const recorders: FakeRecorder[] = [];

class FakeRecorder {
	static isTypeSupported = () => true;
	ondataavailable: ((event: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor() {
		recorders.push(this);
	}
	start(): void {}
	stop(): void {
		this.ondataavailable?.({ data: new Blob(["final chunk"]) });
		this.onstop?.();
	}
}

class FakeStream {
	constructor(private readonly tracks: unknown[] = []) {}
	getTracks = () => this.tracks;
	getVideoTracks = () => [{ stop() {}, getSettings: () => ({ width: 640, height: 480 }) }];
	getAudioTracks = () => [];
}

Object.assign(globalThis, {
	chrome: {
		runtime: {
			onMessage: { addListener: (listener: Listener) => listeners.push(listener), removeListener: (listener: Listener) => void listeners.splice(listeners.indexOf(listener), 1) },
			sendMessage: async (message: Record<string, unknown>) => {
				sent.push(message);
				if (message.type === MSG.keepRecording) return await keepAnswer();
				if (message.type === MSG.openTake) return await openAnswer();
			},
		},
	},
	MediaRecorder: FakeRecorder,
	MediaStream: FakeStream,
	AudioContext: class {
		state = "running";
		close = async () => undefined;
	},
});
Object.defineProperty(globalThis.navigator, "mediaDevices", { value: { getUserMedia: async () => new FakeStream() }, configurable: true });

await import("../entrypoints/offscreen/main");

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const ask = (message: Record<string, unknown>): unknown => {
	let reply: unknown;
	for (const listener of [...listeners]) listener({ target: "offscreen", ...message }, {}, (value) => (reply = value));
	return reply;
};
const send = (message: Record<string, unknown>) => {
	for (const listener of [...listeners]) listener({ target: "offscreen", ...message }, {}, () => undefined);
};
const saved = () => sent.filter((message) => message.type === MSG.recordingSaved);

async function recording(): Promise<void> {
	send({ type: MSG.startRecording, streamId: "stream", steps: [], narrate: false, tabId: 5, slug: "tour" });
	await settle();
	send({ type: MSG.captureCleared });
	await settle();
}

beforeEach(() => {
	keepAnswer = () => ({ ok: true });
	openAnswer = () => ({ takeId: "stored" });
	sent.length = 0;
	recorders.length = 0;
	saveRecording.mockClear();
});

describe("the offscreen recorder discards a take on an abort", () => {
	it("stores the take on a normal stop", async () => {
		await recording();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(1);
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: true, tabId: 5 }]);
	});

	it("keeps no frame on an abort, even when the recorder emits a last chunk as it stops", async () => {
		await recording();
		send({ type: MSG.abortRecording, reason: "The page became PHI." });
		await settle();

		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: false, error: "The page became PHI." }]);
	});

	it("keeps no frame when the abort arrives before the recorder exists", async () => {
		send({ type: MSG.startRecording, streamId: "stream", steps: [], narrate: false, tabId: 5, slug: "tour" });
		await settle();
		send({ type: MSG.abortRecording, reason: "The allowance ended." });
		send({ type: MSG.captureCleared });
		await settle();

		expect(recorders).toEqual([]);
		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved().map((message) => message.error)).toEqual(["The allowance ended."]);
	});

	it.each([
		["the background refuses it", () => ({ ok: false, error: "The page became PHI." }), "The page became PHI."],
		["the background gives no answer", () => undefined, "could not be checked"],
		["the background cannot be reached", () => Promise.reject(new Error("no receiver")), "could not be checked"],
	])("writes no video to disk when %s", async (_, answer, text) => {
		await recording();
		sent.length = 0;
		keepAnswer = answer;
		send({ type: MSG.stopRecording });
		await settle();

		expect(sent.filter((message) => message.type === MSG.keepRecording)).toEqual([{ type: MSG.keepRecording, target: "background", tabId: 5 }]);
		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: false, tabId: 5, error: expect.stringContaining(text) }]);
	});

	it("says that it is busy from the start until the take is written or dropped", async () => {
		const busy = () => ask({ type: MSG.recorderBusy });
		expect(busy()).toEqual({ busy: false });
		let answer: (value: unknown) => void = () => undefined;
		keepAnswer = () => new Promise((resolve) => (answer = resolve));

		await recording();
		expect(busy()).toEqual({ busy: true });
		send({ type: MSG.stopRecording });
		await settle();
		expect(busy()).toEqual({ busy: true });
		answer({ ok: true });
		await settle();

		expect(busy()).toEqual({ busy: false });
	});

	it("does not carry a discard into the next take", async () => {
		await recording();
		send({ type: MSG.abortRecording, reason: "gone" });
		await settle();
		sent.length = 0;
		await recording();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(1);
		expect(saved().map((message) => message.saved)).toEqual([true]);
	});
});

describe("the object url of a stored video", () => {
	it.each([
		["the background released no take", () => ({})],
		["the background released another take", () => ({ takeId: "another" })],
		["the background gives no answer", () => undefined],
		["the background cannot be reached", () => Promise.reject(new Error("no receiver"))],
	])("is not made when %s", async (_, answer) => {
		openAnswer = answer;
		let reply: { url: string | null } | undefined;
		for (const listener of [...listeners]) listener({ target: "offscreen", type: MSG.mintBlobUrl, tabId: 5, takeId: "stored" }, {}, (value) => (reply = value as typeof reply));
		await settle();

		expect(reply).toEqual({ url: null });
		expect(sent).toEqual([{ type: MSG.openTake, target: "background", tabId: 5 }]);
	});

	it.each([["stored", true], ["another", false]])("is made for the take that was asked for (%s)", async (takeId, made) => {
		let reply: { url: string | null } | undefined;
		for (const listener of [...listeners]) listener({ target: "offscreen", type: MSG.mintBlobUrl, tabId: 5, takeId }, {}, (value) => (reply = value as typeof reply));
		await settle();

		expect(typeof reply?.url === "string").toBe(made);
	});
});
