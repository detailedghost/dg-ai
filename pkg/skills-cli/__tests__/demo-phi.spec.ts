import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import type { TourScript } from "@dg/common";
import { playLocal, servePlayer } from "../src/demo/local";
import { localPhiSites } from "../src/demo/local-phi-sites";
import { listedUrl } from "../src/demo/phi";
import type { PlayerJob } from "../src/demo/player-job";
import { runPlayer } from "../src/demo/player-process";
import { fakePhiList } from "../src/pw/test-support";
import { configPhiList } from "../src/utils/phi-config";
import type { DemoResult } from "../src/demo/result";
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
		phiSites: SITES,
		script: script({ steps: [{ title: "Open", body: "x", selector: "#go", action: { do: "click" as const }, advance: 0 }, { title: "Look", body: "y", advance: 0 }] }),
		...over,
	});
	const list = fakePhiList(() => SITES);
	const result = (): DemoResult => JSON.parse(readFileSync(join(dir, "phi-tour.result.json"), "utf8"));

	test("stops, keeps no video and says why when a step moves the page onto a listed site", async () => {
		const browser = fakeBrowser({ dir, clickNavigates: { "#go": `${LISTED}/chart` } });
		const encode = fakeEncode();

		const code = await runPlayer(job(), { launch: browser.launch, encode: encode.deps, list });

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

		const code = await runPlayer(job(), { launch: browser.launch, encode: encode.deps, list });

		expect(code).toBe(1);
		expect(result().error).toContain("phi_sites");
		expect(result().video).toBeUndefined();
		expect(encode.commands).toHaveLength(0);
		expect(existsSync(join(dir, "rec"))).toBe(false);
	});

	test("records nothing when a setup step that is not recorded passes through a listed page", async () => {
		const browser = fakeBrowser({ dir, clickPasses: { "#login": [`${LISTED}/login`, START] } });
		const setup = { includeInTour: false, steps: [{ body: "sign in", selector: "#login", action: { do: "click" as const } }] };

		const code = await runPlayer(job({ script: script({ setup }) }), { launch: browser.launch, encode: fakeEncode().deps, list });

		expect(code).toBe(1);
		expect(browser.opens.map(({ record }) => record)).toEqual([false]);
		expect(browser.snapshots).toHaveLength(0);
		expect(result().error).toContain("phi_sites");
	});

	test.each(["setup", "tour"])("does no more actions once a step of the %s reaches a listed page", async (part) => {
		const browser = fakeBrowser({ dir, clickPasses: { "#login": [`${LISTED}/login`, START] } });
		const steps = ["#login", "#next"].map((selector) => ({ body: "go", selector, action: { do: "click" as const }, advance: 0 }));
		const plan = part === "setup" ? script({ setup: { includeInTour: false, steps } }) : script({ steps });

		const code = await runPlayer(job({ script: plan }), { launch: browser.launch, encode: fakeEncode().deps, list });

		expect(code).toBe(1);
		expect(browser.locators.get("#login")?.clicked).toBe(1);
		expect(browser.locators.get("#next")).toBeUndefined();
		expect(result().error).toContain("phi_sites");
	});

	test("records nothing when the setup reaches a listed page after its sign-in state was read", async () => {
		const browser = fakeBrowser({ dir, setupClosePasses: `${LISTED}/late` });
		const setup = { includeInTour: false, steps: [{ body: "sign in", selector: "#login", action: { do: "click" as const } }] };

		const code = await runPlayer(job({ script: script({ setup }) }), { launch: browser.launch, encode: fakeEncode().deps, list });

		expect(code).toBe(1);
		expect(browser.opens.map(({ record }) => record)).toEqual([false]);
		expect(result().error).toContain("phi_sites");
	});

	test("reads the listed sites itself, whatever the job says", async () => {
		const config = resolveDgPaths().configTomlPath;
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, `[pw]\nphi_sites = ["${SITES[0]}"]\n`);
		const planPath = join(dir, "phi-tour.json");
		writeFileSync(planPath, JSON.stringify(script({ startUrl: `${LISTED}/chart` })));

		const code = await servePlayer(JSON.stringify(job({ planPath, phiSites: [] })), configPhiList);

		expect(code).toBe(1);
		expect(result().error).toContain("phi_sites");
	});

	test("opens no browser when the listed sites cannot be read", async () => {
		const config = resolveDgPaths().configTomlPath;
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, "[pw\nphi_sites = ");
		const planPath = join(dir, "phi-tour.json");
		writeFileSync(planPath, JSON.stringify(script()));

		expect(await servePlayer(JSON.stringify(job({ planPath })), configPhiList)).toBe(1);

		expect(result()).toMatchObject({ outcome: "error", steps: 0 });
		expect(result().error).toContain("config.toml");
	});

	test("opens no browser when it is not told how to read the listed sites", async () => {
		const browser = fakeBrowser({ dir });

		expect(await runPlayer(job(), { launch: browser.launch })).toBe(1);

		expect(browser.opens).toHaveLength(0);
		expect(result().error).toContain("cannot tell which sites are PHI");
	});

	test("counts a listed host on another scheme and port, as the block of the browser does", () => {
		expect(listedUrl("http://chart.phi.test:8080/chart", SITES)).toBe(true);
	});

	test("does not name the address that a page of the run reached", async () => {
		const browser = fakeBrowser({ dir, clickNavigates: { "#go": `${LISTED}/chart` } });

		await runPlayer(job(), { launch: browser.launch, encode: fakeEncode().deps, list });

		expect(result().error).toContain("a site that the recording reached");
		expect(result().error).not.toContain("chart.phi.test");
	});

	test("opens no browser when the plan starts on a listed site", async () => {
		const browser = fakeBrowser({ dir });

		await runPlayer(job({ startUrl: `${LISTED}/chart`, script: script({ startUrl: `${LISTED}/chart` }) }), { launch: browser.launch, list });

		expect(browser.opens).toHaveLength(0);
		expect(result().outcome).toBe("error");
	});

	test("records as before when no site is listed", async () => {
		const browser = fakeBrowser({ dir });
		const encode = fakeEncode();

		expect(await runPlayer(job({ phiSites: [] }), { launch: browser.launch, encode: encode.deps, list: fakePhiList(() => []) })).toBe(0);
		expect(result().outcome).toBe("done");
	});
});
