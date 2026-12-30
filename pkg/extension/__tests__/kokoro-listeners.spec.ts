import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import type { KokoroLoader } from "@/utils/kokoro";

type Progress = (info: { status: string }) => void;

const captured: { progress?: Progress } = {};

mock.module("kokoro-js", () => ({
	env: {},
	KokoroTTS: {
		from_pretrained: async (
			_id: string,
			options: { progress_callback: Progress },
		) => {
			captured.progress = options.progress_callback;
			options.progress_callback({ status: "initiate" });
			return { generate: async () => ({}) };
		},
	},
}));

const { createKokoroLoader } = await import("@/utils/kokoro");

const globals = globalThis as { chrome?: unknown };
let savedChrome: unknown;
let loader: KokoroLoader;

beforeEach(() => {
	captured.progress = undefined;
	loader = createKokoroLoader();
	savedChrome = globals.chrome;
	globals.chrome = {
		runtime: { getURL: (path: string) => `chrome-extension://x/${path}` },
	};
});

afterEach(() => {
	globals.chrome = savedChrome;
});

describe("loadKokoro progress listeners", () => {
	it("keeps no listener from a caller that arrives after the model loaded", async () => {
		let first = 0;
		await loader.load(() => void first++);
		await Promise.resolve();
		expect(loader.loaded()).toBe(true);

		const calls = 5_000;
		let delivered = 0;
		for (let i = 0; i < calls; i++) await loader.load(() => void delivered++);
		expect(captured.progress).toBeDefined();
		captured.progress?.({ status: "progress" });
		expect(first).toBe(1);

		console.log(
			`kokoro retained listeners after ${calls} warm calls: ${delivered}`,
		);
		expect(delivered).toBe(0);
	});

	it("reports the cold load's progress to its first caller", async () => {
		expect(loader.loaded()).toBe(false);

		const seen: string[] = [];
		await loader.load((info) => void seen.push(info.status));

		expect(seen).toEqual(["initiate"]);
	});
});
