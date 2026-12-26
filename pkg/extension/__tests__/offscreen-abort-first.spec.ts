import { beforeEach, describe, expect, it, mock } from "bun:test";
import { MSG } from "@/lib/demo-messages";

type Listener = (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;

const saveRecording = mock(async (_entry: unknown) => undefined);
mock.module("@/utils/recording-db", () => ({ saveRecording, getRecording: async () => undefined }));
mock.module("@/utils/kokoro", () => ({ loadKokoro: async () => undefined, narrationLoaded: () => false }));

const listeners: Listener[] = [];
const sent: Record<string, unknown>[] = [];
const recorders: FakeRecorder[] = [];
const streams: unknown[] = [];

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
Object.defineProperty(globalThis.navigator, "mediaDevices", {
	value: {
		getUserMedia: async () => {
			streams.push(1);
			return new FakeStream();
		},
	},
	configurable: true,
});

await import("../entrypoints/offscreen/main");

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const send = (message: Record<string, unknown>) => {
	for (const listener of [...listeners]) listener({ target: "offscreen", ...message }, {}, () => undefined);
};
const saved = () => sent.filter((message) => message.type === MSG.recordingSaved);
const start = (takeId?: string) =>
	send({ type: MSG.startRecording, streamId: "stream", steps: [], narrate: false, tabId: 5, slug: "tour", ...(takeId === undefined ? {} : { takeId }) });

beforeEach(() => {
	sent.length = 0;
	recorders.length = 0;
	streams.length = 0;
	saveRecording.mockClear();
});

describe("an abort that arrives before its start message", () => {
	it("keeps the take from ever starting, and reports why", async () => {
		send({ type: MSG.abortRecording, reason: "The page became PHI.", takeId: "take-1" });
		start("take-1");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();

		expect(recorders).toEqual([]);
		expect(streams).toEqual([]);
		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: false, error: "The page became PHI." }]);
	});

	it("keeps the take from starting when the start is sent again after a delay", async () => {
		send({ type: MSG.abortRecording, reason: "gone", takeId: "take-2" });
		await settle();
		start("take-2");
		await settle();
		start("take-2");
		await settle();

		expect(recorders).toEqual([]);
		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved().every((message) => message.saved === false)).toBe(true);
	});

	it("does not stop a later take with another id", async () => {
		send({ type: MSG.abortRecording, reason: "gone", takeId: "take-3" });
		start("take-4");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();

		expect(recorders).toHaveLength(1);
		expect(saveRecording).toHaveBeenCalledTimes(1);
		expect(saved().map((message) => message.saved)).toEqual([true]);
	});

	it("does not stop a take that has no id, as an older background sends it", async () => {
		send({ type: MSG.abortRecording, reason: "gone", takeId: "take-5" });
		start();
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(1);
	});

	it("is not carried into a take when the abort has no id", async () => {
		send({ type: MSG.abortRecording, reason: "gone" });
		start("take-6");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(1);
	});

	it("keeps a live take when the abort names another take", async () => {
		start("take-9");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.abortRecording, reason: "Another take became PHI.", takeId: "take-other" });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(1);
		expect(saved().map((message) => message.saved)).toEqual([true]);
	});

	it("keeps a take that is being prepared when the abort names another take", async () => {
		start("take-10");
		await settle();
		send({ type: MSG.abortRecording, reason: "Another take became PHI.", takeId: "take-other" });
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(1);
	});

	it("still drops a take that is live when its own id is aborted", async () => {
		start("take-7");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.abortRecording, reason: "The allowance ended.", takeId: "take-7" });
		await settle();

		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved().map((message) => message.error)).toEqual(["The allowance ended."]);
	});

	it("still drops a take that is being prepared when its own id is aborted", async () => {
		start("take-8");
		await settle();
		send({ type: MSG.abortRecording, reason: "The allowance ended.", takeId: "take-8" });
		send({ type: MSG.captureCleared });
		await settle();

		expect(recorders).toEqual([]);
		expect(saveRecording).not.toHaveBeenCalled();
	});

	it("remembers many aborted takes without growing without bound", async () => {
		for (let i = 0; i < 200; i++) send({ type: MSG.abortRecording, reason: "gone", takeId: `many-${i}` });
		send({ type: MSG.abortRecording, reason: "latest", takeId: "latest" });
		start("latest");
		await settle();

		expect(recorders).toEqual([]);
	});
});
