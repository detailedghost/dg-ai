import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { headlessShell, SECRET, type Sites, startSites } from "./phi-sites-fixture";
import { openRig, type Rig, type RigOptions, savedBytes } from "./phi-rig-fixture";

const executablePath = headlessShell();

describe.skipIf(executablePath === undefined)("round 3 of the PHI block in dg's own browser (real Chromium)", () => {
	let root: string;
	let sites: Sites;
	let counter = 0;

	beforeAll(async () => {
		root = mkdtempSync(path.join(tmpdir(), "ph3-"));
		sites = await startSites();
	});

	afterAll(() => {
		sites.stop();
		rmSync(root, { recursive: true, force: true });
	});

	const ok = () => `http://ok.localhost:${sites.port}`;
	const listedUrl = () => `http://ehr.localhost:${sites.listedPort}`;
	const settle = (ms = 700) => Bun.sleep(ms);
	const rig = (initial: string[], options: Partial<RigOptions> = {}): Promise<Rig> => openRig(root, counter++, initial, { executable: executablePath as string, ...options });

	describe("N1: a list that cannot be read in a running browser", () => {
		test("a page of a site that the person just added with a typo does not open and no verb reads it", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				r.fail("bad toml at line 2");
				const opened = await r.run("goto", `${listedUrl()}/`);
				const read = await r.run("eval", "document.body.innerText");
				const title = await r.run("snapshot");
				for (const reply of [opened, read, title]) {
					expect(reply).not.toContain(SECRET);
					expect(reply).toContain("bad toml at line 2");
				}
				expect(savedBytes(r)).not.toContain(SECRET);
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a trace that runs while the list cannot be read is stopped and deleted", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				await r.run("tracing-start");
				expect(r.session.ctx.state.tracing).toBe(true);
				r.fail("bad toml");
				await r.run("snapshot");
				expect(r.session.ctx.state.tracing).toBe(false);
			} finally {
				await r.close();
			}
		}, 60_000);

		test("the verbs work again after the file is fixed", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				r.fail("bad toml");
				expect(await r.run("snapshot")).toContain("bad toml");
				r.fail(undefined);
				expect(await r.run("snapshot")).not.toContain("bad toml");
			} finally {
				await r.close();
			}
		}, 60_000);
	});

	describe("N5: an entry that is an IPv4-mapped IPv6 address", () => {
		test("pw stays usable and the listed server sees nothing in either spelling", async () => {
			const r = await rig(["http://[::ffff:7f00:1]"]);
			try {
				const opened = await r.run("goto", `${ok()}/x`);
				expect(opened).not.toContain("close this browser and open it again");
				expect(opened).toContain("ok /x");
				for (const host of ["127.0.0.1", "[::ffff:7f00:1]"]) {
					const target = `http://${host}:${sites.listedPort}/file`;
					await r.run("goto", `${ok()}/c/fetch?to=${encodeURIComponent(target)}`);
					await settle();
				}
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);
	});
});
