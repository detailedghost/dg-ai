import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readdirSync, writeFileSync } from "node:fs";
import type { BrowserContext } from "playwright-core";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { attach } from "../../../src/pw/core/events";
import type { PhiList } from "../../../src/pw/core/phi-guard";
import { openSession, prepareVerb, type Session } from "../../../src/pw/core/session";
import { fakeEvents, useTempScratch } from "../../../src/pw/test-support";

const scratch = useTempScratch();

const list: PhiList = { get: () => [], refresh: () => [], failure: () => undefined };

const sessionWith = (blood: Session["blood"]): Session =>
	({
		ctx: { state: {}, phiSites: [] },
		events: fakeEvents(),
		state: {},
		guard: undefined,
		unguarded: true,
		blood,
		launchSites: [],
	}) as unknown as Session;

describe("openSession", () => {
	test("starts no Blood Browser when the list cannot be read, also when the last list was empty", async () => {
		const spec = { mode: "local", browser: "blood", executablePath: "/nope/blood-browser", headless: true, scratch: true, profileDir: null } as LaunchSpec;
		const opening = openSession(spec, { ...list, failure: () => "config.toml cannot be read: bad" });
		await expect(opening).rejects.toThrow("config.toml cannot be read: bad. Blood Browser does not start when dg cannot read [pw] phi_sites. Next: ask the person to fix config.toml.");
	});
});

describe("prepareVerb", () => {
	test("hands the Blood facts of the session to the verb gate", async () => {
		const gate = await prepareVerb(sessionWith({ fallback: true }), list);
		expect(gate.blood).toEqual({ fallback: true });
	});

	test("a session with no guard keeps no download of a site that joined the list, before or after the change", async () => {
		const page = new EventEmitter();
		const context = Object.assign(new EventEmitter(), { pages: () => [page] });
		const events = attach(context as unknown as BrowserContext, scratch.dir);
		let sites: string[] = [];
		const live: PhiList = { get: () => sites, refresh: () => sites, failure: () => undefined };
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
