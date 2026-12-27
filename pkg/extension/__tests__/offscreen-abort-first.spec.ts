import { beforeEach, describe, expect, it, mock } from "bun:test";
import { MSG } from "@/lib/demo-messages";

type Listener = (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;

const saveRecording = mock(async (_entry: unknown) => undefined);
const removeRecording = mock(async (_tabId: number) => undefined);
mock.module("@/utils/recording-db", () => ({ saveRecording, removeRecording, getRecording: async () => undefined }));
mock.module("@/utils/kokoro", () => ({ loadKokoro: async () => undefined, narrationLoaded: () => false }));

const listeners: Listener[] = [];
let keepAnswer: () => unknown = () => ({ ok: true });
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
	start(): void {
		this.state = "recording";
	}
	static deferStop = false;
	static pending: FakeRecorder[] = [];
	state = "inactive";
	finish(): void {
		this.state = "inactive";
		this.ondataavailable?.({ data: new Blob(["final chunk"]) });
		this.onstop?.();
	}
	stop(): void {
		if (FakeRecorder.deferStop) FakeRecorder.pending.push(this);
		else this.finish();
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
	removeRecording.mockClear();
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
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: false, takeId: "take-1", error: "The page became PHI." }]);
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

	it("drops the live take when the abort names another id, as after two quick starts in one tab", async () => {
		start("take-9");
		start("take-9b");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.abortRecording, reason: "The page became PHI.", takeId: "take-9b" });
		await settle();

		expect(recorders).toHaveLength(1);
		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved().map((message) => message.error)).toEqual(["The page became PHI."]);
	});

	it("drops a take that is being prepared when the abort names another id", async () => {
		start("take-10");
		start("take-10b");
		await settle();
		send({ type: MSG.abortRecording, reason: "The page became PHI.", takeId: "take-10b" });
		send({ type: MSG.captureCleared });
		await settle();

		expect(recorders).toEqual([]);
		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved().map((message) => message.error)).toEqual(["The page became PHI."]);
	});

	it("keeps the abort of a finished take from touching the next take", async () => {
		start("take-11");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();
		send({ type: MSG.abortRecording, reason: "late", takeId: "take-11" });
		start("take-12");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.stopRecording });
		await settle();

		expect(saveRecording).toHaveBeenCalledTimes(2);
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

describe("the capture waits for the PHI check of the background", () => {
	it("records nothing before the answer, however long it takes, and starts after a yes", async () => {
		let answer: (value: unknown) => void = () => undefined;
		keepAnswer = () => new Promise((resolve) => (answer = resolve));
		const before = recorders.length;
		start("take-30");
		send({ type: MSG.captureCleared });
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		expect(sent.filter(({ type }) => type === MSG.keepRecording).at(-1)).toMatchObject({ takeId: "take-30", tabId: 5 });
		expect(recorders).toHaveLength(before);

		answer({ ok: true });
		await settle();

		expect(recorders).toHaveLength(before + 1);
		keepAnswer = () => ({ ok: true });
		send({ type: MSG.stopRecording });
		await settle();
	});

	it.each([["a refusal", { ok: false, error: "The page became PHI." }], ["no answer", undefined]])("records nothing after %s", async (_, reply) => {
		keepAnswer = () => reply;
		const before = recorders.length;
		start("take-31");
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
		keepAnswer = () => ({ ok: true });

		expect(recorders).toHaveLength(before);
		expect(sent.filter(({ type }) => type === MSG.recordingSaved).at(-1)).toMatchObject({ saved: false, takeId: "take-31" });
	});
});

describe("an abort that arrives just after a normal stop", () => {
	const stopped = async (takeId: string) => {
		start(takeId);
		await settle();
		send({ type: MSG.captureCleared });
		await settle();
	};

	it("drops the take while the write is not finished", async () => {
		let finish: () => void = () => undefined;
		saveRecording.mockImplementationOnce(() => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
		await stopped("take-13");
		send({ type: MSG.stopRecording });
		await settle();
		send({ type: MSG.abortRecording, reason: "The page became PHI.", takeId: "take-13" });
		finish();
		await settle();

		expect(removeRecording).toHaveBeenCalledWith(5);
		expect(saved()).toEqual([{ type: MSG.recordingSaved, target: "background", saved: false, tabId: 5, takeId: "take-13", error: "The page became PHI." }]);
	});

	it("writes nothing when the abort comes before the write begins", async () => {
		await stopped("take-14");
		send({ type: MSG.stopRecording });
		send({ type: MSG.abortRecording, reason: "The page became PHI.", takeId: "take-14" });
		await settle();

		expect(saveRecording).not.toHaveBeenCalled();
		expect(saved().map((message) => message.saved)).toEqual([false]);
	});

	it("keeps the take when no abort arrives", async () => {
		await stopped("take-15");
		send({ type: MSG.stopRecording });
		await settle();

		expect(removeRecording).not.toHaveBeenCalled();
		expect(saved().map((message) => message.saved)).toEqual([true]);
	});
});

describe("a start that arrives between the stop of a recorder and its onstop", () => {
	it("does not clear the abort of the take that is stopping", async () => {
		FakeRecorder.deferStop = true;
		try {
			start("take-16");
			await settle();
			send({ type: MSG.captureCleared });
			await settle();
			send({ type: MSG.abortRecording, reason: "The page became PHI.", takeId: "take-16" });
			start("take-17");
			await settle();
			for (const recorder of FakeRecorder.pending.splice(0)) recorder.finish();
			await settle();

			expect(saveRecording).not.toHaveBeenCalled();
			expect(recorders).toHaveLength(1);
			expect(saved().map((message) => message.error)).toEqual(["The page became PHI."]);
		} finally {
			FakeRecorder.deferStop = false;
			FakeRecorder.pending.length = 0;
		}
	});
});
