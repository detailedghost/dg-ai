import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addItem,
	listItems,
	markDone,
	markSeen,
	readSession,
	setAsk,
	setPinned,
	setStatus,
	type WriteContext,
} from "../src/stat/ledger";
import { openLedger } from "../src/stat/ledger-db";
import { toLegacyModel } from "../src/stat/project-json";
import { formatDuration, formatTime, renderEmoji, renderLog } from "../src/stat/render-emoji";
import { renderLong } from "../src/stat/render-long";
import { renderPlain } from "../src/stat/render-plain";
import { assembleView, readEvents } from "../src/stat/view";

const savedTz = process.env.TZ;
process.env.TZ = "UTC";

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures", "stat-board-f.md"), "utf8");

function block(heading: string): string {
	const start = FIXTURE.indexOf(heading);
	if (start === -1) throw new Error(`missing ${heading}`);
	const open = FIXTURE.indexOf("```text\n", start) + "```text\n".length;
	const close = FIXTURE.indexOf("\n```", open);
	return `${FIXTURE.slice(open, close)}\n`;
}

const at = (hm: string, day = 8) => {
	const [h, m] = hm.split(":").map(Number);
	return Date.UTC(2026, 11, day, h as number, m as number);
};
const NOW = at("16:30");
const SESSION = "s-sample";
const REPO = "/home/u/code/dg-ai";

let dir: string;
let db: Database;

function ctx(hm: string): WriteContext {
	return { sessionId: SESSION, now: at(hm), repo: () => REPO };
}

function seedSample(target: Database): void {
	const go = (hm: string) => ctx(hm);
	addItem(target, go("09:45"), { text: "Reload dg-ai-extension" });
	addItem(target, go("09:50"), { text: "Clean up 4 worktrees, close bundle 030", after: ["1"] });
	addItem(target, go("09:55"), { text: "#288 Outlook zone + #289 mcas.ms snapshot" });
	addItem(target, go("10:00"), { text: "Pick a stat design on the canvas", ask: { action: "Pick a stat design on the canvas, or comment there", reply: "picked", blocking: false } });
	addItem(target, go("10:05"), { text: "C# phone listener, slice 4 of 6", kind: "workflow" });
	addItem(target, go("10:10"), { text: "Push C# listener branch, open draft PR", after: ["5"] });
	addItem(target, go("13:00"), { text: "dg:foreman stat options", kind: "agent" });
	addItem(target, go("13:10"), { text: "Publish canvas with 5 options" });
	setAsk(target, go("14:20"), "1", { action: "Reload dg-ai-extension in chrome://extensions", reply: "go", blocking: true });
	markSeen(target, SESSION, at("14:20"));
	setStatus(target, go("14:25"), "5", "running");
	setPinned(target, go("14:25"), "5", true);
	markDone(target, go("14:31"), "7");
	markDone(target, go("14:40"), "8");
	addItem(target, go("15:10"), { text: "Merge #273 (Dependabot)", ask: { action: "Merge #273 (Dependabot)", reply: "merge 273", blocking: false } });
	addItem(target, go("16:21"), { text: "dg:arch stat options", kind: "agent", status: "running" });
	addItem(target, go("16:22"), { text: "Rebase the docs branch", after: ["6"] });
	setStatus(target, go("16:24"), "11", "parked");
	addItem(target, go("16:26"), { text: "Run the e2e suite" });
	setStatus(target, go("16:28"), "12", "failed");
}

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "stat-render-"));
	db = openLedger("write", join(dir, "stat.db"));
	seedSample(db);
});
afterAll(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
	if (savedTz === undefined) delete process.env.TZ;
	else process.env.TZ = savedTz;
});

const view = () => assembleView(db, SESSION, NOW, [], () => REPO);

describe("board F golden sample", () => {
	test("the default view matches the fixture", () => {
		expect(renderEmoji(view(), NOW)).toBe(block("## Expected: `dg stat checklist`\n"));
	});

	test("--plain matches the fixture and is ASCII", () => {
		const plain = renderPlain(view(), NOW);
		expect(plain).toBe(block("## Expected: `dg stat checklist --plain`"));
		expect([...plain].every((ch) => (ch.codePointAt(0) ?? 0) < 0x80)).toBe(true);
		expect(plain.split("\n").length).toBe(renderEmoji(view(), NOW).split("\n").length);
	});

	test("--long matches the fixture", () => {
		expect(renderLong(toLegacyModel(listItems(db, SESSION)))).toBe(block("## Expected: `dg stat checklist --long`"));
	});

	test("log matches the fixture and prints all 17 events", () => {
		const out = renderLog(readEvents(db, SESSION, null), NOW);
		expect(out).toBe(block("## Expected: `dg stat log`"));
		expect(out.trim().split("\n")).toHaveLength(17);
	});

	test("assembleView writes nothing", () => {
		const before = readSession(db, SESSION);
		view();
		expect(readSession(db, SESSION)).toEqual(before);
	});
});

describe("format rules", () => {
	test("durations", () => {
		expect([20_000, 59 * 60_000, 60 * 60_000, 1565 * 60_000, -5].map(formatDuration)).toEqual(["0 m", "59 m", "1 h 00 m", "26 h 05 m", "0 m"]);
	});

	test("times on the current day are HH:MM and earlier days carry the date", () => {
		expect(formatTime(at("09:05"), NOW)).toBe("09:05");
		expect(formatTime(at("23:10", 7), NOW)).toBe("2026-12-07 23:10");
	});

	test("an empty log prints No events yet.", () => {
		expect(renderLog([], NOW)).toBe("No events yet.\n");
	});
});
