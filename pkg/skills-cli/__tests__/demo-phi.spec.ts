import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import type { TourScript } from "@dg/common";
import { playLocal } from "../src/demo/local";
import { localPhiSites } from "../src/demo/local-phi-sites";
import { listedUrl } from "../src/demo/phi";
import type { PlayerJob } from "../src/demo/player-job";
import { runPlayer } from "../src/demo/player-process";
import type { DemoResult } from "../src/demo/result";
import { holdProfile } from "../src/demo/trial-profile";
import { demoWorld, type DemoWorld } from "./demo-local-fixtures";
import { fakeBrowser, fakeEncode } from "./demo-run-fakes";
import { isolatedHome } from "./demo-run-fixtures";

const LISTED = "https://chart.phi.test";
const SITES = ["https://phi.test"];
const START = "https://example.test/";

let world: DemoWorld;
let dir: string;
let home: ReturnType<typeof isolatedHome>;
let log: ReturnType<typeof spyOn>;
let error: ReturnType<typeof spyOn>;

beforeEach(() => {
	world = demoWorld();
	dir = mkdtempSync(join(tmpdir(), "dg-demo-phi-"));
	home = isolatedHome();
	log = spyOn(console, "log").mockImplementation(() => undefined);
	error = spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	log.mockRestore();
	error.mockRestore();
	home.restore();
	world.cleanup();
	rmSync(dir, { recursive: true, force: true });
	rmSync(home.dir, { recursive: true, force: true });
});

const script = (over: Partial<TourScript> = {}): TourScript => ({
	startUrl: START,
	steps: [{ title: "One", body: "first", advance: 0 }],
	...over,
});

const errors = () => error.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");
const deps = (over: Record<string, unknown> = {}) => world.localDeps({ phiSites: () => SITES, ...over } as never);

describe("the local demo recorder on a PHI site", () => {
	test("refuses a plan that starts on a listed site and starts no player", async () => {
		const code = await playLocal(script({ startUrl: `${LISTED}/chart` }), {}, deps());

		expect(code).toBe(1);
		expect(world.spawned).toHaveLength(0);
		expect(errors()).toContain("phi_sites");
		expect(errors()).toContain("--ext");
	});

	test("refuses a plan with a step that navigates to a listed site", async () => {
		const code = await playLocal(script({ steps: [{ body: "go", navigate: `${LISTED}/chart` }] }), {}, deps());

		expect(code).toBe(1);
		expect(world.spawned).toHaveLength(0);
	});

	test("refuses a plan whose setup steps open a listed site", async () => {
		const code = await playLocal(
			script({ setup: { includeInTour: false, steps: [{ body: "sign in", navigate: `${LISTED}/login` }] } }),
			{},
			deps(),
		);

		expect(code).toBe(1);
		expect(world.spawned).toHaveLength(0);
	});

	test("refuses when the config cannot be read, since it cannot tell which sites are PHI", async () => {
		const code = await playLocal(script(), {}, deps({ phiSites: () => { throw new Error("bad toml"); } }));

		expect(code).toBe(1);
		expect(world.spawned).toHaveLength(0);
		expect(errors()).toContain("cannot tell which sites are PHI");
	});

	test.skipIf(process.platform === "win32")("refuses when config.toml is a link to a file that is gone", async () => {
		const config = resolveDgPaths().configTomlPath;
		mkdirSync(dirname(config), { recursive: true });
		symlinkSync(join(dirname(config), "gone.toml"), config);

		const code = await playLocal(script(), {}, deps({ phiSites: localPhiSites }));

		expect(code).toBe(1);
		expect(world.spawned).toHaveLength(0);
		expect(errors()).toContain("cannot tell which sites are PHI");
	});

	test.each([`blob:${LISTED}/5f1c`, `view-source:${LISTED}/chart`, `filesystem:${LISTED}/temporary/a`])("counts %s by the site it belongs to", (url) => {
		expect(listedUrl(url, SITES)).toBe(true);
	});

	test("records a plan that touches no listed site", async () => {
		const code = await playLocal(script(), {}, deps());

		expect(code).toBe(0);
		expect(world.spawned).toHaveLength(1);
	});
});

describe("a local recording that reaches a PHI site", () => {
	const job = (over: Partial<PlayerJob> = {}): PlayerJob => ({
		slug: "phi-tour",
		planPath: join(dir, "phi-tour.demo.md"),
		dir,
		startUrl: START,
		script: script({ steps: [{ title: "Open", body: "x", selector: "#go", action: { do: "click" as const }, advance: 0 }, { title: "Look", body: "y", advance: 0 }] }),
		...over,
	});
	const result = (): DemoResult => JSON.parse(readFileSync(join(dir, "phi-tour.result.json"), "utf8"));

	test("stops, keeps no video and says why when a step moves the page onto a listed site", async () => {
		const browser = fakeBrowser({ dir, clickNavigates: { "#go": `${LISTED}/chart` } });
		const encode = fakeEncode();

		const code = await runPlayer(job(), { launch: browser.launch, encode: encode.deps, phiSites: () => SITES } as never);

		expect(code).toBe(1);
		expect(result().outcome).toBe("error");
		expect(result().error).toContain("phi_sites");
		expect(result().video).toBeUndefined();
		expect(encode.commands).toHaveLength(0);
		expect(existsSync(join(dir, "rec"))).toBe(false);
	});

	test.each([
		["passes through a listed page", { clickPasses: { "#go": [`${LISTED}/chart`, START] } }],
		["loads a frame on a listed site", { clickPasses: { "#go": [`${LISTED}/embed`] } }],
		["opens a new page on a listed site", { clickOpens: { "#go": `${LISTED}/chart` } }],
		["opens a page that already shows a listed site", { clickOpensLoaded: { "#go": `${LISTED}/chart` } }],
	])("keeps no video when a step %s between two checks", async (_, moves) => {
		const browser = fakeBrowser({ dir, ...moves });
		const encode = fakeEncode();

		const code = await runPlayer(job(), { launch: browser.launch, encode: encode.deps, phiSites: () => SITES });

		expect(code).toBe(1);
		expect(result().error).toContain("phi_sites");
		expect(result().video).toBeUndefined();
		expect(encode.commands).toHaveLength(0);
		expect(existsSync(join(dir, "rec"))).toBe(false);
	});

	test("records nothing when a setup step that is not recorded passes through a listed page", async () => {
		const browser = fakeBrowser({ dir, clickPasses: { "#login": [`${LISTED}/login`, START] } });
		const setup = { includeInTour: false, steps: [{ body: "sign in", selector: "#login", action: { do: "click" as const } }] };

		const code = await runPlayer(job({ script: script({ setup }) }), { launch: browser.launch, encode: fakeEncode().deps, phiSites: () => SITES });

		expect(code).toBe(1);
		expect(browser.opens.map(({ record }) => record)).toEqual([false]);
		expect(browser.snapshots).toHaveLength(0);
		expect(result().error).toContain("phi_sites");
	});

	test.each(["setup", "tour"])("does no more actions once a step of the %s reaches a listed page", async (part) => {
		const browser = fakeBrowser({ dir, clickPasses: { "#login": [`${LISTED}/login`, START] } });
		const steps = ["#login", "#next"].map((selector) => ({ body: "go", selector, action: { do: "click" as const }, advance: 0 }));
		const plan = part === "setup" ? script({ setup: { includeInTour: false, steps } }) : script({ steps });

		const code = await runPlayer(job({ script: plan }), { launch: browser.launch, encode: fakeEncode().deps, phiSites: () => SITES });

		expect(code).toBe(1);
		expect(browser.locators.get("#login")?.clicked).toBe(1);
		expect(browser.locators.get("#next")).toBeUndefined();
		expect(result().error).toContain("phi_sites");
	});

	test("records nothing when the setup reaches a listed page after its sign-in state was read", async () => {
		const browser = fakeBrowser({ dir, setupClosePasses: `${LISTED}/late` });
		const setup = { includeInTour: false, steps: [{ body: "sign in", selector: "#login", action: { do: "click" as const } }] };

		const code = await runPlayer(job({ script: script({ setup }) }), { launch: browser.launch, encode: fakeEncode().deps, phiSites: () => SITES });

		expect(code).toBe(1);
		expect(browser.opens.map(({ record }) => record)).toEqual([false]);
		expect(result().error).toContain("phi_sites");
	});

	test.each([
		["the setup reaches a listed page", { clickPasses: { "#login": [`${LISTED}/login`, START] } }],
		["the setup reaches a listed page as it closes", { setupClosePasses: `${LISTED}/late` }],
		["the tour reaches a listed page", { clickPasses: { "#go": [`${LISTED}/embed`] } }],
	])("lets the profile keep nothing of a run when %s", async (_, moves) => {
		const browser = fakeBrowser({ dir, ...moves });
		const setup = { includeInTour: false, steps: [{ body: "sign in", selector: "#login", action: { do: "click" as const } }] };

		await runPlayer(job({ script: { ...job().script, setup } }), { launch: browser.launch, encode: fakeEncode().deps, phiSites: () => SITES });

		expect(browser.log.at(-1)).toBe("session dropped");
	});

	test.each([[SITES, true], [[], false]])("works on a copy of the profile only when sites are listed (%p)", async (sites, trial) => {
		const browser = fakeBrowser({ dir });
		const jobs: PlayerJob[] = [];

		await runPlayer(job(), { launch: async (given) => (jobs.push(given), browser.session), encode: fakeEncode().deps, phiSites: () => sites });

		expect(jobs.map((given) => given.trial)).toEqual([trial]);
		expect(browser.log.at(-1)).toBe("session closed");
	});

	test("reads the listed sites itself, whatever the job says", async () => {
		const config = resolveDgPaths().configTomlPath;
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, `[pw]\nphi_sites = ["${SITES[0]}"]\n`);
		const browser = fakeBrowser({ dir });

		const code = await runPlayer(job({ script: script({ startUrl: `${LISTED}/chart` }), phiSites: [] } as never), { launch: browser.launch, phiSites: localPhiSites });

		expect(code).toBe(1);
		expect(browser.opens).toHaveLength(0);
		expect(result().error).toContain("phi_sites");
	});

	test("opens no browser when the listed sites cannot be read", async () => {
		const config = resolveDgPaths().configTomlPath;
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, "[pw\nphi_sites = ");
		const browser = fakeBrowser({ dir });

		expect(await runPlayer(job(), { launch: browser.launch, phiSites: localPhiSites })).toBe(1);

		expect(browser.opens).toHaveLength(0);
		expect(result().error).toContain("cannot tell which sites are PHI");
	});

	test("opens no browser when it is not told how to read the listed sites", async () => {
		const browser = fakeBrowser({ dir });

		expect(await runPlayer(job(), { launch: browser.launch })).toBe(1);

		expect(browser.opens).toHaveLength(0);
	});

	test("opens no browser when the plan starts on a listed site", async () => {
		const browser = fakeBrowser({ dir });

		await runPlayer(job({ startUrl: `${LISTED}/chart`, script: script({ startUrl: `${LISTED}/chart` }) }), { launch: browser.launch, phiSites: () => SITES } as never);

		expect(browser.opens).toHaveLength(0);
		expect(result().outcome).toBe("error");
	});

	test("records as before when no site is listed", async () => {
		const browser = fakeBrowser({ dir });
		const encode = fakeEncode();

		expect(await runPlayer(job(), { launch: browser.launch, encode: encode.deps, phiSites: () => [] } as never)).toBe(0);
		expect(result().outcome).toBe("done");
	});
});

describe("the profile copy of a run", () => {
	const seed = (): string => {
		const profile = join(dir, "demo-profile");
		mkdirSync(join(profile, "Default", "Cache"), { recursive: true });
		writeFileSync(join(profile, "Default", "Cookies"), "before");
		writeFileSync(join(profile, "Default", "Cache", "page"), "page");
		return profile;
	};
	const work = () => join(dir, ".demo-profile-trial");
	const killed = async (profile: string) => {
		const run = await holdProfile(profile, true);
		renameSync(work(), join(dir, "left"));
		await run.end(false);
		renameSync(join(dir, "left"), work());
	};
	const cookies = (profile: string) => readFileSync(join(profile, "Default", "Cookies"), "utf8");
	const names = () => readdirSync(dir).filter((name) => name.includes("demo-profile"));

	test.each([[true, "after"], [false, "before"]])("ends with keep %p and leaves one profile", async (keep, held) => {
		const profile = seed();
		const trial = await holdProfile(profile, true);
		expect(cookies(trial.path)).toBe("before");
		expect(existsSync(join(trial.path, "Default", "Cache"))).toBe(false);
		writeFileSync(join(trial.path, "Default", "Cookies"), "after");
		expect(cookies(profile)).toBe("before");

		await trial.end(keep);

		expect(cookies(profile)).toBe(held);
		expect(names()).toEqual(["demo-profile"]);
	});

	test("is the profile itself when no site is listed", async () => {
		const profile = seed();
		const run = await holdProfile(profile, false);

		expect(run.path).toBe(profile);
		await run.end(false);
		expect(cookies(profile)).toBe("before");
		expect(names()).toEqual(["demo-profile"]);
	});

	test("starts from an empty profile when there is none", async () => {
		const trial = await holdProfile(join(dir, "demo-profile"), true);

		expect(readdirSync(trial.path)).toEqual([]);
		await trial.end(true);
	});

	test("lets a second run start only after the first one ended, from the state that it kept", async () => {
		const profile = seed();
		const first = await holdProfile(profile, true);
		const second = holdProfile(profile, true);
		writeFileSync(join(first.path, "Default", "Cookies"), "first");
		await first.end(true);

		const later = await second;

		expect(cookies(later.path)).toBe("first");
		await later.end(false);
	});

	test("refuses a second run while the first one goes on", async () => {
		const first = await holdProfile(seed(), true);

		await expect(holdProfile(join(dir, "demo-profile"), true)).rejects.toThrow("another demo uses the browser profile");

		await first.end(false);
	}, 15_000);

	test("removes the copy that a killed run left, and no other folder", async () => {
		const profile = seed();
		await killed(profile);
		mkdirSync(join(dir, "demo-profile-trial-backup"));

		await (await holdProfile(profile, false)).end(false);

		expect(names().sort()).toEqual(["demo-profile", "demo-profile-trial-backup"]);
	});

	test("never deletes a folder of that name that dg did not make", async () => {
		const profile = seed();
		mkdirSync(work());
		writeFileSync(join(work(), "mine"), "mine");

		await (await holdProfile(profile, false)).end(false);
		await expect(holdProfile(profile, true)).rejects.toThrow(work());

		expect(readFileSync(join(work(), "mine"), "utf8")).toBe("mine");
		await (await holdProfile(profile, false)).end(false);
	});

	test.skipIf(process.platform === "win32")("leaves the mode of the parent folder alone", async () => {
		const profile = seed();
		chmodSync(dir, 0o755);

		await (await holdProfile(profile, true)).end(true);

		expect(statSync(dir).mode & 0o777).toBe(0o755);
		expect(statSync(profile).mode & 0o777).toBe(0o700);
	});

	test.skipIf(process.platform === "win32")("keeps a profile that is a link to a folder", async () => {
		const profile = seed();
		const link = join(dir, "linked");
		symlinkSync(profile, link);
		const run = await holdProfile(link, true);
		writeFileSync(join(run.path, "Default", "Cookies"), "after");

		await run.end(true);

		expect(cookies(profile)).toBe("after");
		expect(cookies(link)).toBe("after");
	});

	test("puts the old profile back when the copy cannot take its place, and frees the lock", async () => {
		const profile = seed();
		const run = await holdProfile(profile, true);
		rmSync(run.path, { recursive: true });

		await expect(run.end(true)).rejects.toThrow();

		expect(cookies(profile)).toBe("before");
		expect(names()).toEqual(["demo-profile"]);
	});

	test("keeps the old profile when it can neither be replaced nor put back", async () => {
		const profile = seed();
		const run = await holdProfile(profile, true);
		let moves = 0;
		const move: typeof renameSync = (from, to) => {
			if (++moves > 1) throw new Error("the disk is busy");
			renameSync(from, to);
		};

		await expect(run.end(true, move)).rejects.toThrow("busy");
		expect(existsSync(profile)).toBe(false);

		await (await holdProfile(profile, false)).end(false);
		expect(cookies(profile)).toBe("before");
	});

	test("keeps the old profile when another program made the folder again", async () => {
		const profile = seed();
		const run = await holdProfile(profile, true);
		const old = join(work(), "old");
		const move: typeof renameSync = (from, to) => {
			renameSync(from, to);
			if (from !== profile) return;
			mkdirSync(profile);
			writeFileSync(join(profile, "theirs"), "theirs");
		};

		await expect(run.end(true, move)).rejects.toThrow(old);

		expect(cookies(old)).toBe("before");
		await (await holdProfile(profile, false)).end(false);
		await expect(holdProfile(profile, true)).rejects.toThrow(old);
		expect(cookies(old)).toBe("before");
	});

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("leaves no part of a copy that failed, and frees the lock", async () => {
		const profile = seed();
		const locked = join(profile, "Default", "Locked");
		writeFileSync(locked, "locked");
		chmodSync(locked, 0o000);

		await expect(holdProfile(profile, true)).rejects.toThrow();

		expect(names()).toEqual(["demo-profile"]);
		chmodSync(locked, 0o600);
		await (await holdProfile(profile, true)).end(false);
	});

	test("takes the old profile back when a run was killed while it put the new one in place", async () => {
		const profile = seed();
		await killed(profile);
		renameSync(profile, join(dir, ".demo-profile-trial", "old"));

		await (await holdProfile(profile, true)).end(false);

		expect(cookies(profile)).toBe("before");
	});
});
