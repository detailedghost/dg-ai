import { type BoardOptions, type Glyphs, renderBoard } from "./render-emoji";
import type { LedgerView } from "./view";

export function toAscii(text: string): string {
	return Array.from(text)
		.map((ch) => ((ch.codePointAt(0) ?? 0) < 0x80 ? ch : "?"))
		.join("");
}

export const PLAIN_GLYPHS: Glyphs = {
	dot: "-",
	must: "must",
	can: "can",
	star: "*",
	added: "added",
	status: { queued: "queued", running: "running", parked: "parked", failed: "failed", done: "done" },
};

export function renderPlain(view: LedgerView, now: number, opts: Omit<BoardOptions, "ascii"> = {}): string {
	return toAscii(renderBoard(view, now, PLAIN_GLYPHS, { ...opts, ascii: toAscii }));
}
