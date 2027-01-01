import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readdirSync, writeFileSync } from "node:fs";
import type { BrowserContext } from "playwright-core";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { attach } from "../../../src/pw/core/events";
import { phiOrigin } from "../../../src/pw/core/phi";
import { BLOOD_RUNNING_ERROR, BLOOD_START_ERROR } from "../../../src/pw/core/blood";
import { withAllowances } from "../../../src/pw/core/phi-allow";
import { checkFiles, closeSession, openSession, ping, prepareVerb, type Session, takeOver } from "../../../src/pw/core/session";
import { fakeEvents, fakePhiList, useTempScratch } from "../../../src/pw/test-support";

const scratch = useTempScratch();

const list = fakePhiList(() => []);

const sessionWith = (blood: Session["blood"]): Session =>
	({
		ctx: { state: {}, phiSites: [] },
		events: fakeEvents(),
		state: {},
		guard: undefined,
		unguarded: true,
		blood,
		launchSites: [],
		checkedAt: 0,
	}) as unknown as Session;

describe("openSession", () => {
	const spec = { mode: "local", browser: "blood", executablePath: "/nope/blood-browser", headless: true, scratch: true, profileDir: null } as LaunchSpec;

	test("starts no Blood Browser while the list holds a site", async () => {
		await expect(openSession(spec, fakePhiList(() => ["https://ehr.test"]))).rejects.toThrow(BLOOD_START_ERROR);
	});

	test("starts no Blood Browser while the only site of the list is allowed", async () => {
		const list = withAllowances(fakePhiList(() => ["https://ehr.test"]), Object.assign(new Set(["https://ehr.test"]), { removed: 0 }));
		expect(list.get()).toEqual([]);
		await expect(openSession(spec, list)).rejects.toThrow(BLOOD_START_ERROR);
	});

	test("starts no Blood Browser when the list cannot be read, also when the last list was empty", async () => {
		const opening = openSession(spec, fakePhiList(() => [], () => "config.toml cannot be read: bad"));
		await expect(opening).rejects.toThrow("config.toml cannot be read: bad. Blood Browser does not start when dg cannot read [pw] phi_sites. Next: ask the person to fix config.toml.");
	});
});

describe("ping", () => {
	test("shows no page of a Blood session after a site joined the list or the list cannot be read", async () => {
		const listed = await ping(sessionWith({ fallback: true }), fakePhiList(() => ["https://ehr.test"]));
		expect([listed.exitCode, listed.text.includes(BLOOD_RUNNING_ERROR)]).toEqual([1, true]);
		const unreadable = await ping(sessionWith({ fallback: true }), fakePhiList(() => [], () => "bad toml"));
		expect([unreadable.exitCode, unreadable.text.includes("bad toml")]).toEqual([1, true]);
	});
});

describe("takeOver", () => {
	const counting = (left: string[], kept: string[]) => {
		const calls = { purged: 0, ended: 0 };
		const events = fakeEvents({ purgeDownloads: () => void calls.purged++, savesEnded: async () => void calls.ended++, undeleted: () => left, kept: () => kept });
		return { calls, events };
	};

	test("keeps the downloads of Blood Browser under each list check of Chromium, and names the files that stay", async () => {
		let sites: string[] = [];
		let failure: string | undefined;
		const live = fakePhiList(() => sites, () => failure);
		const [blood, chromium] = [counting(["/out/blood.pdf"], ["/out/blood-kept.pdf"]), counting([], ["/out/kept.pdf"])];
		const handle = { close: async () => undefined } as unknown as Session["handle"];
		const next = takeOver({ ...sessionWith(undefined), unguarded: false, events: chromium.events, handle }, blood.events, live);
		sites = ["https://ehr.test"];
		live.refresh();
		expect([blood.calls.purged, chromium.calls.purged]).toEqual([1, 1]);
		expect((await prepareVerb(next, live)).undeleted()).toEqual(["/out/blood.pdf"]);
		expect(blood.calls.purged).toBe(2);
		expect(checkFiles(next, live)).toContain("/out/blood.pdf");
		failure = "bad toml";
		const { left } = await closeSession(next, live);
		expect(left).toContain("/out/kept.pdf, /out/blood-kept.pdf");
		expect([blood.calls.ended, chromium.calls.ended]).toEqual([1, 1]);
	});
});

describe("prepareVerb", () => {
	test("hands the Blood facts of the session to the verb gate", async () => {
		const gate = await prepareVerb(sessionWith({ fallback: true }), list);
		expect(gate.blood).toEqual({ fallback: true });
	});

	test("a session with no guard keeps no download of a site that joined the list, before or after the change", async () => {
		const page = Object.assign(new EventEmitter(), { url: () => "https://ok.test/", frames: () => [], opener: async () => null });
		const context = Object.assign(new EventEmitter(), { pages: () => [page] });
		let sites: string[] = [];
		const live = fakePhiList(() => sites);
		const events = attach(context as unknown as BrowserContext, scratch.dir, (url) => phiOrigin(url, live.get()) !== undefined);
		const session = { ...sessionWith({ fallback: true }), events, ctx: { context, state: {}, phiSites: [] } } as unknown as Session;
		const download = async (host: string) => {
			page.emit("download", { suggestedFilename: () => "a.pdf", url: () => `https://${host}/a.pdf`, cancel: async () => undefined, saveAs: async (file: string) => writeFileSync(file, host) });
			await Bun.sleep(5);
		};
		await prepareVerb(session, live);
		await download("ehr.test");
		await download("ok.test");
		expect(readdirSync(scratch.dir)).toHaveLength(2);
		sites = ["https://ehr.test"];
		await prepareVerb(session, live);
		expect(readdirSync(scratch.dir)).toHaveLength(1);
		await download("ehr.test");
		expect(readdirSync(scratch.dir)).toHaveLength(1);
	});

	test("hands no Blood facts for a session that is not Blood Browser", async () => {
		const gate = await prepareVerb(sessionWith(undefined), list);
		expect(gate.blood).toBeUndefined();
	});
});
