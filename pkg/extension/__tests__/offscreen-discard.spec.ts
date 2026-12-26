import { beforeEach, describe, expect, it, mock } from "bun:test";
import { MSG } from "@/lib/demo-messages";

type Listener = (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;

const saveRecording = mock(async (_entry: unknown) => undefined);
mock.module("@/utils/recording-db", () => ({ saveRecording, removeRecording: async () => undefined, getRecording: async () => undefined }));
mock.module("@/utils/kokoro", () => ({ loadKokoro: async () => undefined, narrationLoaded: () => false }));

const listeners: Listener[] = [];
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
			sendMessage: (message: Record<string, unknown>) => void sent.push(message),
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
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: true }]);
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
