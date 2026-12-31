import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import snapshotSpec from "../../../src/pw/commands/snapshot/spec";
import { parse } from "../../../src/pw/core/args";
import { DELETED_NOTE, dispatch } from "../../../src/pw/core/dispatch";
import { attach } from "../../../src/pw/core/events";
import { publishPrivate, writePrivate } from "../../../src/pw/core/files";
import { ENDED_ERROR } from "../../../src/pw/core/phi-allow";
import { STALE_ERROR } from "../../../src/pw/core/phi-guard";
import type { DaemonHandler } from "../../../src/pw/core/spec";
import { fakeCtx, gateOptions } from "../../../src/pw/test-support";

const ENTRY = "https://ehr.clinic.example";
let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "phi-drop-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const verb = (handler: DaemonHandler, ended: boolean, extra: Partial<Parameters<typeof gateOptions>[0]> = {}) =>
	dispatch(handler, snapshotSpec, parse(["snapshot"], snapshotSpec), fakeCtx(dir).ctx, { ...gateOptions({ phiSites: [], listedSites: [ENTRY], launchSites: [] }), afterVerb: async () => ended, ...extra });

describe("a dropped verb leaves none of its files", () => {
	test("a file from each writer is deleted, also with a chosen folder", async () => {
		const out = await verb(async () => {
			writePrivate(path.join(dir, "page.yml"), "PAGE-TEXT");
			await publishPrivate(path.join(dir, "shot.png"), (staging) => Bun.write(staging, "PIXELS"));
			return {};
		}, true);
		expect(readdirSync(dir)).toEqual([]);
		expect(out.text).toContain(ENDED_ERROR);
		expect(out.text).toContain(DELETED_NOTE);
	});

	test("a file that existed before the verb stays, with its old content", async () => {
		const file = path.join(dir, "mine.yml");
		writeFileSync(file, "MY-NOTES");
		await verb(async () => (writePrivate(file, "PAGE-TEXT"), writePrivate(file, "PAGE-TEXT-2"), {}), true);
		expect(readFileSync(file, "utf8")).toBe("MY-NOTES");
		expect(readdirSync(dir)).toEqual(["mine.yml"]);
	});

	test("a link to a missing file is put back", async () => {
		const file = path.join(dir, "link.yml");
		symlinkSync("missing.yml", file);
		await verb(async () => (writePrivate(file, "PAGE-TEXT"), {}), true);
		expect(readdirSync(dir)).toEqual(["link.yml"]);
		expect(readlinkSync(file)).toBe("missing.yml");
	});

	test("a write that comes after a kept reply leaves no copy of the old content", async () => {
		const file = path.join(dir, "mine.yml");
		writeFileSync(file, "MY-NOTES");
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let late: Promise<unknown> = Promise.resolve();
		await verb(async () => ((late = gate.then(() => writePrivate(file, "PAGE-TEXT"))), {}), false);
		release();
		await late;
		expect(readFileSync(file, "utf8")).toBe("PAGE-TEXT");
		expect(readdirSync(dir)).toEqual(["mine.yml"]);
	});

	test("a verb that is not dropped keeps its files and no backup", async () => {
		const file = path.join(dir, "mine.yml");
		writeFileSync(file, "OLD");
		await verb(async () => (writePrivate(file, "NEW"), {}), false);
		expect(readFileSync(file, "utf8")).toBe("NEW");
		expect(readdirSync(dir)).toEqual(["mine.yml"]);
	});

	test("a write that comes after the drop is refused", async () => {
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let late: Promise<unknown> = Promise.resolve();
		await verb(async () => ((late = gate.then(() => writePrivate(path.join(dir, "late.yml"), "PAGE-TEXT")).catch((error: Error) => error.message)), {}), true);
		release();
		expect(await late).toContain("dropped");
		expect(existsSync(path.join(dir, "late.yml"))).toBe(false);
	});

	test("a write that comes after a kept reply is refused once the access ended", async () => {
		let allowed = true;
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let late: Promise<unknown> = Promise.resolve();
		await verb(async () => ((late = gate.then(() => writePrivate(path.join(dir, "late.yml"), "PAGE-TEXT")).catch((error: Error) => error.message)), {}), false, { stillAllowed: () => allowed });
		allowed = false;
		release();
		expect(await late).toContain("dropped");
		expect(readdirSync(dir)).toEqual([]);
	});

	test("a download that could not be deleted is named, so the agent can delete it", async () => {
		const { ctx } = fakeCtx(dir, undefined, { dropDownloads: () => ["/out/rows.csv"] });
		const out = await dispatch(async () => ({}), snapshotSpec, parse(["snapshot"], snapshotSpec), ctx, { ...gateOptions({ phiSites: [], listedSites: [ENTRY], launchSites: [] }), afterVerb: async () => true });
		expect(out.text).toContain("dg could not undo /out/rows.csv");
	});

	test("the ended text wins over the text about a new host", async () => {
		const out = await verb(async () => ({ result: "PAGE-TEXT" }), true, { recheck: () => [ENTRY] });
		expect(out.text).toContain(ENDED_ERROR);
		expect(out.text).not.toContain(STALE_ERROR);
	});
});

describe("downloads of a dropped verb", () => {
	const rig = () => {
		const handlers = new Map<string, (value: unknown) => void>();
		const page = { on: (name: string, handler: (value: unknown) => void) => void handlers.set(name, handler), mainFrame: () => undefined, url: () => "https://open.example/", frames: () => [] } as unknown as Page;
		const events = attach({ pages: () => [page], on: () => undefined } as unknown as BrowserContext, dir, () => false);
		const download = (gate: Promise<void> = Promise.resolve()) => handlers.get("download")?.({ suggestedFilename: () => "chart.csv", url: () => "https://files.example/chart.csv", cancel: async () => undefined, delete: async () => undefined, saveAs: async (file: string) => (await gate, writeFileSync(file, "PATIENT-ROWS")) });
		const failed = (copy: string) =>
			handlers.get("download")?.({ suggestedFilename: () => "chart.csv", url: () => "https://files.example/chart.csv", cancel: async () => undefined, path: async () => copy, delete: async () => undefined, saveAs: () => Promise.reject(new Error("no space")) });
		return { events, page, download, failed };
	};

	test("one that was saved during the verb is deleted, and one from before stays", async () => {
		const { events, download } = rig();
		download();
		await Bun.sleep(5);
		const mark = events.downloadMark();
		download();
		await Bun.sleep(5);
		expect(readdirSync(dir)).toHaveLength(2);
		expect(events.dropDownloads(mark)).toEqual([]);
		expect(readdirSync(dir)).toHaveLength(1);
	});

	test.each(["before", "after"])("one that began before the verb and ends %s the drop stays", async (end) => {
		const { events, download } = rig();
		let release = (): void => undefined;
		download(new Promise<void>((resolve) => (release = resolve)));
		const mark = events.downloadMark();
		if (end === "before") release();
		await Bun.sleep(5);
		events.dropDownloads(mark);
		release();
		await Bun.sleep(5);
		expect(readdirSync(dir)).toHaveLength(1);
	});

	test("a copy of the browser that outlives a failed save during the verb is deleted", async () => {
		const { events, failed } = rig();
		const copy = path.join(dir, "copy");
		writeFileSync(copy, "PATIENT-ROWS");
		const mark = events.downloadMark();
		failed(copy);
		await Bun.sleep(5);
		expect(existsSync(copy)).toBe(true);
		expect(events.dropDownloads(mark)).toEqual([]);
		expect(existsSync(copy)).toBe(false);
	});

	test("one that is still running at the drop is deleted when it ends", async () => {
		const { events, page, download } = rig();
		let release = (): void => undefined;
		const mark = events.downloadMark();
		download(new Promise<void>((resolve) => (release = resolve)));
		events.dropDownloads(mark);
		release();
		await Bun.sleep(5);
		expect(readdirSync(dir)).toEqual([]);
		expect(events.drainNotices(page).join()).not.toContain("Downloaded");
	});
});
