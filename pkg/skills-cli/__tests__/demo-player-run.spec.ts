import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { servePlayer } from "../src/demo/local";
import { fakePhiList } from "../src/pw/test-support";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TourScript } from "@dg/common";
import { SETUP_NEEDS_PERSON, SetupRefusedError } from "../src/demo/player-job";
import type { PlayerJob } from "../src/demo/player-job";
import { runPlayer as runPlayerWith } from "../src/demo/player-process";
import type { DemoResult } from "../src/demo/result";
import { fakeBrowser, fakeEncode } from "./demo-run-fakes";
import { isolatedHome, releaseFetch } from "./demo-run-fixtures";

const runPlayer: typeof runPlayerWith = (job, hooks) => runPlayerWith(job, { list: fakePhiList(() => job.phiSites), ...hooks });

const START = "https://example.test/";

let dir: string;
let log: ReturnType<typeof spyOn>;
let error: ReturnType<typeof spyOn>;
let home: ReturnType<typeof isolatedHome>;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dg-player-run-"));
	home = isolatedHome();
	log = spyOn(console, "log").mockImplementation(() => undefined);
	error = spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	log.mockRestore();
	error.mockRestore();
	home.restore();
	delete process.env.DG_DEMO_PW;
	rmSync(dir, { recursive: true, force: true });
	rmSync(home.dir, { recursive: true, force: true });
});

const script = (over: Partial<TourScript> = {}): TourScript => ({
	startUrl: START,
	steps: [
		{ title: "One", body: "first", advance: 0 },
		{ title: "Two", body: "second", advance: 0 },
	],
	...over,
});

const job = (over: Partial<PlayerJob> = {}): PlayerJob => ({
	slug: "run-tour",
	phiSites: [],
	planPath: join(dir, "run-tour.demo.md"),
	dir,
	startUrl: START,
	script: script(),
	...over,
});

const result = (): DemoResult => JSON.parse(readFileSync(join(dir, "run-tour.result.json"), "utf8"));
const logged = (): string => log.mock.calls.map((call: unknown[]) => call.join(" ")).join("\n");

describe("runPlayer recording", () => {
	test("encodes the recording to a private MP4 and removes the raw files", async () => {
		const browser = fakeBrowser({ dir });
		const encode = fakeEncode();
		expect(await runPlayer(job(), { launch: browser.launch, encode: encode.deps })).toBe(0);
		const saved = result();
		expect(saved).toMatchObject({ outcome: "done", mode: "video", encoded: true, audio: "none", steps: 2 });
		expect(saved.video).toMatch(/run-tour-\d{8}-\d{4}\.mp4$/);
		expect(statSync(saved.video as string).mode & 0o777).toBe(0o600);
		expect(existsSync(join(dir, "rec"))).toBe(false);
		expect(browser.opens).toEqual([{ record: true, state: undefined }]);
	});

	test("writes to --out and leaves its mode alone", async () => {
		const out = join(dir, "nested", "mine.mp4");
		const code = await runPlayer(job({ out }), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(result().video).toBe(out);
		expect(readFileSync(out, "utf8")).toBe("mp4");
	});

	test.each([true, false])("keeps the mode of a private file at --out that it replaces (encoded: %p)", async (encoded) => {
		const out = join(dir, "mine.mp4");
		const target = encoded ? out : join(dir, "mine.webm");
		writeFileSync(target, "older", { mode: 0o600 });
		await runPlayer(job({ out }), { launch: fakeBrowser({ dir }).launch, encode: fakeEncode(encoded).deps });
		expect(readFileSync(target, "utf8")).not.toBe("older");
		expect(statSync(target).mode & 0o777).toBe(0o600);
	});

	test("two runs in one minute keep both videos", async () => {
		const run = async () => {
			await runPlayer(job(), { launch: fakeBrowser({ dir }).launch, encode: fakeEncode().deps });
			return result().video as string;
		};
		const first = await run();
		const second = await run();
		expect(second).not.toBe(first);
		expect(existsSync(first)).toBe(true);
	});

	test("keeps a private webm and says so when ffmpeg is missing", async () => {
		const code = await runPlayer(job(), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode(false).deps,
		});
		expect(code).toBe(0);
		const saved = result();
		expect(saved).toMatchObject({ outcome: "done", encoded: false, audio: "none" });
		expect(saved.video).toMatch(/run-tour-\d{8}-\d{4}\.webm$/);
		expect(readFileSync(saved.video as string, "utf8")).toBe("webm");
		expect(statSync(saved.video as string).mode & 0o777).toBe(0o600);
		expect(logged()).toContain(
			"demo run-tour: ffmpeg not found; kept the raw webm. Install ffmpeg to get an MP4.",
		);
	});

	test("records the lead-in offset of the first caption", async () => {
		await runPlayer(job(), { launch: fakeBrowser({ dir }).launch, encode: fakeEncode().deps });
		expect(typeof result().startOffsetMs).toBe("number");
	});

	test("ends as an error when the browser wrote no video", async () => {
		const code = await runPlayer(job(), {
			launch: fakeBrowser({ dir, noVideo: true }).launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(1);
		expect(result()).toMatchObject({ outcome: "error", encoded: false });
		expect(result().error).toContain("no video was written");
	});

	test("keeps the raw recording when the encoder fails", async () => {
		const encode = fakeEncode();
		const failing = {
			which: encode.deps.which,
			run: () => ({ status: 1, stdout: "", stderr: "bad input" }),
		};
		const code = await runPlayer(job(), { launch: fakeBrowser({ dir }).launch, encode: failing });
		expect(code).toBe(1);
		expect(result().error).toContain("could not save the video");
		expect(existsSync(join(dir, "rec"))).toBe(true);
	});

	test("skips a step's navigate when the page is already there", async () => {
		const browser = fakeBrowser({ dir });
		const steps = [
			{ body: "here", navigate: START, advance: 0 },
			{ body: "there", navigate: "https://example.test/other", advance: 0 },
		];
		expect(await runPlayer(job({ script: script({ steps }) }), { launch: browser.launch, encode: fakeEncode().deps })).toBe(0);
		expect(browser.log.filter((line) => line.startsWith("goto "))).toEqual([
			`goto ${START}`,
			"goto https://example.test/other",
		]);
	});

	test("counts a slow close of the initial page in the trim offset", async () => {
		const code = await runPlayer(job(), {
			launch: fakeBrowser({ dir, initialCloseMs: 120 }).launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(result().startOffsetMs).toBeGreaterThanOrEqual(120);
	});

	test("creates the job dir when it does not exist yet", async () => {
		const nested = join(dir, "nested", "deeper");
		await runPlayer(job({ dir: nested }), {
			launch: async () => {
				throw new Error("x");
			},
		});
		expect(existsSync(join(nested, "run-tour.result.json"))).toBe(true);
	});
});

describe("runPlayer failures and stops", () => {
	test("names the step and selector when a target never appears", async () => {
		const browser = fakeBrowser({ dir, missing: ["#gone"] });
		const code = await runPlayer(
			job({ script: script({ steps: [{ body: "a", advance: 0 }, { body: "b", selector: "#gone" }] }) }),
			{ launch: browser.launch, encode: fakeEncode().deps },
		);
		expect(code).toBe(1);
		expect(result()).toMatchObject({ outcome: "error" });
		expect(result().error).toBe("step 2: selector #gone did not resolve in 15s");
		expect(browser.log.at(-1)).toBe("session closed");
	});

	test("a launch failure writes the result and prints the reason", async () => {
		const code = await runPlayer(job(), {
			launch: async () => {
				throw new Error("ProcessSingleton: the profile is already in use");
			},
		});
		expect(code).toBe(1);
		expect(result()).toMatchObject({ outcome: "error", encoded: false, audio: "none" });
		expect(logged()).toContain("the profile is already in use");
	});

	test("a setup refusal from the launcher exits 2", async () => {
		const code = await runPlayer(job(), {
			launch: async () => {
				throw new SetupRefusedError();
			},
		});
		expect(code).toBe(2);
		expect(result().error).toBe(SETUP_NEEDS_PERSON);
	});

	test("the timeout stops the run and closes the browser", async () => {
		const browser = fakeBrowser({ dir, hang: true });
		const code = await runPlayer(job({ timeoutMin: 0.001 }), {
			launch: browser.launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(result()).toMatchObject({ outcome: "stopped", encoded: false });
		expect(result().video).toBeUndefined();
		expect(browser.log).toContain("session closed");
	});

	test("the timeout cancels a pending step hold", async () => {
		const HOLD = 600_000;
		const set = spyOn(globalThis, "setTimeout");
		const clear = spyOn(globalThis, "clearTimeout");
		try {
			const browser = fakeBrowser({ dir });
			const code = await runPlayer(
				job({ timeoutMin: 0.001, script: script({ steps: [{ body: "Wait", advance: HOLD }] }) }),
				{ launch: browser.launch, encode: fakeEncode().deps },
			);
			expect(code).toBe(0);
			expect(result().outcome).toBe("stopped");
			const holds = set.mock.calls.flatMap((call, i) => (call[1] === HOLD ? [set.mock.results[i]?.value as ReturnType<typeof setTimeout>] : []));
			expect(holds).toHaveLength(1);
			expect(clear.mock.calls.map((call) => call[0])).toContain(holds[0]);
		} finally {
			set.mockRestore();
			clear.mockRestore();
		}
	});

	test("a launch that resolves after the timeout is closed and drives nothing", async () => {
		const browser = fakeBrowser({ dir });
		let late: Promise<void> = Promise.resolve();
		const code = await runPlayer(job({ timeoutMin: 0.001 }), {
			launch: () => {
				const session = new Promise<typeof browser.session>((r) => setTimeout(() => r(browser.session), 200));
				late = session.then(() => new Promise((r) => setTimeout(r, 50)));
				return session;
			},
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(result().outcome).toBe("stopped");
		await late;
		expect(browser.opens).toEqual([]);
		expect(browser.log).toEqual(["session closed"]);
	});

	test("closing the browser mid-run ends as stopped", async () => {
		const browser = fakeBrowser({ dir, hang: true });
		setTimeout(() => browser.closeBrowser(), 20);
		const code = await runPlayer(job(), { launch: browser.launch, encode: fakeEncode().deps });
		expect(code).toBe(0);
		expect(result().outcome).toBe("stopped");
	});
});

describe("runPlayer credentials", () => {
	const login = (value: string): TourScript =>
		script({
			steps: [{ title: "Password", body: "Type it.", selector: "#pass", action: { do: "fill", value }, advance: 0 }],
		});

	test("refuses an unset variable in a recorded step before opening a browser", async () => {
		delete process.env.DG_DEMO_PW;
		const browser = fakeBrowser({ dir });
		const code = await runPlayer(job({ script: login("$DG_DEMO_PW") }), { launch: browser.launch });
		expect(code).toBe(2);
		expect(error).toHaveBeenCalledWith("demo: set $DG_DEMO_PW or move the login to ## Setup");
		expect(browser.opens).toEqual([]);
		expect(result()).toMatchObject({ outcome: "error", error: "demo: set $DG_DEMO_PW or move the login to ## Setup" });
	});

	test("types the variable's value and writes it nowhere", async () => {
		process.env.DG_DEMO_PW = "s3cret-pw-value";
		const browser = fakeBrowser({ dir });
		const code = await runPlayer(job({ script: login("$DG_DEMO_PW") }), {
			launch: browser.launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(browser.locators.get("#pass")?.typed).toEqual(["s3cret-pw-value"]);
		const everything = [
			readFileSync(join(dir, "run-tour.result.json"), "utf8"),
			logged(),
			error.mock.calls.join(" "),
			readdirSync(dir).join(" "),
		].join("\n");
		expect(everything).not.toContain("s3cret-pw-value");
	});
});

describe("runPlayer password-only env fills", () => {
	test("refuses to type a variable into a field that is not a password", async () => {
		process.env.DG_DEMO_PW = "s3cret";
		const browser = fakeBrowser({ dir, notPassword: ["#user"] });
		const code = await runPlayer(
			job({
				script: script({
					steps: [{ body: "Type.", selector: "#user", action: { do: "fill", value: "$DG_DEMO_PW" }, advance: 0 }],
				}),
			}),
			{ launch: browser.launch, encode: fakeEncode().deps },
		);
		expect(code).toBe(1);
		expect(result().error).toBe("step 1: $DG_DEMO_PW can only be typed into a password field");
		expect(browser.locators.get("#user")?.typed).toEqual([]);
		expect(browser.locators.get("#user")?.filled).toEqual([]);
	});

	test("clears the field before typing", async () => {
		const browser = fakeBrowser({ dir });
		await runPlayer(
			job({
				script: script({
					steps: [{ body: "Type.", selector: "#user", action: { do: "fill", value: "dante" }, advance: 0 }],
				}),
			}),
			{ launch: browser.launch, encode: fakeEncode().deps },
		);
		expect(browser.locators.get("#user")).toMatchObject({ filled: [""], typed: ["dante"] });
	});
});

describe("runPlayer setup", () => {
	const withSetup = (value: string): TourScript =>
		script({
			setup: {
				includeInTour: false,
				steps: [
					{ title: "Password", body: "Sign in.", selector: "#pass", action: { do: "fill", value } },
					{ title: "Home", body: "Landed.", selector: "#home" },
				],
			},
		});

	test("signs in on an unrecorded context, then records with its storage state", async () => {
		process.env.DG_DEMO_PW = "pw";
		const browser = fakeBrowser({ dir });
		const code = await runPlayer(job({ script: withSetup("$DG_DEMO_PW") }), {
			launch: browser.launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(browser.opens.map((call) => call.record)).toEqual([false, true]);
		expect(browser.opens[1]?.state).toEqual({ cookies: [{ name: "sid" }], origins: [] });
		expect(browser.snapshots).toEqual([{ indexedDB: true }]);
		expect(browser.log.indexOf("close setup")).toBeLessThan(browser.log.lastIndexOf("goto https://example.test/"));
		expect(browser.locators.get("#pass")?.typed).toEqual(["pw"]);
	});

	test("carries the setup tab's session storage into the recording", async () => {
		process.env.DG_DEMO_PW = "pw";
		const tabStorage = { origin: "https://example.test", items: [["token", "t1"]] as [string, string][] };
		const browser = fakeBrowser({ dir, tabStorage });
		const code = await runPlayer(job({ script: withSetup("$DG_DEMO_PW") }), {
			launch: browser.launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		expect(browser.initScripts).toEqual([{ record: true, state: tabStorage }]);
	});

	test("skips setup steps that never appear after the person's sign-in moved the page", async () => {
		delete process.env.DG_DEMO_PW;
		const browser = fakeBrowser({ dir, navigatesOnPrompt: true, missing: ["#gone"] });
		const steps = [
			{ title: "Password", body: "Sign in.", selector: "#pass", action: { do: "fill" as const, value: "$DG_DEMO_PW" } },
			{ title: "Submit", body: "Go.", selector: "#gone", action: { do: "click" as const } },
			{ title: "Home", body: "Landed.", selector: "#home" },
		];
		const code = await runPlayer(
			job({ script: script({ setup: { includeInTour: false, steps } }) }),
			{ launch: browser.launch, encode: fakeEncode().deps },
		);
		expect(code).toBe(0);
		expect(logged()).toContain("demo run-tour: skipped setup step 2 after the sign-in");
		expect(logged()).not.toContain("skipped setup step 3");
		expect(browser.locators.get("#gone")?.clicked).toBe(0);
	});

	test("asks a person to type an unset variable and does not type it", async () => {
		delete process.env.DG_DEMO_PW;
		const browser = fakeBrowser({ dir, visible: { "#home": false } });
		const code = await runPlayer(job({ script: withSetup("$DG_DEMO_PW") }), {
			launch: browser.launch,
			encode: fakeEncode().deps,
		});
		expect(code).toBe(0);
		const field = browser.locators.get("#pass");
		expect(field?.focused).toBe(1);
		expect(field?.typed).toEqual([]);
		expect(JSON.stringify(browser.evaluated)).toContain("Type it here, then continue.");
		expect(browser.log.indexOf("load networkidle")).toBeGreaterThan(-1);
		expect(browser.log.indexOf("load networkidle")).toBeLessThan(browser.log.indexOf("close setup"));
		expect(result().outcome).toBe("done");
	});
});

describe("runPlayer narration", () => {
	const clip = { sampleRate: 24_000, pcm: new Float32Array(2_400) };
	const narrated = () => job({ narration: true });

	test("muxes the voice into the MP4 and removes the WAV", async () => {
		const encode = fakeEncode();
		let spoken: string[] = [];
		const code = await runPlayer(narrated(), {
			launch: fakeBrowser({ dir }).launch,
			encode: encode.deps,
			fetch: releaseFetch(),
			synthesize: async (_context, texts) => {
				spoken = texts;
				return texts.map(() => clip);
			},
		});
		expect(code).toBe(0);
		expect(spoken).toEqual(["first", "second"]);
		expect(result()).toMatchObject({ encoded: true, audio: "muxed" });
		const ffmpeg = encode.commands.find((cmd) => cmd[0]?.endsWith("ffmpeg")) ?? [];
		expect(ffmpeg).toContain(join(dir, "voice.wav"));
		expect(existsSync(join(dir, "voice.wav"))).toBe(false);
	});

	test("keeps a sidecar WAV beside the webm when ffmpeg is missing", async () => {
		await runPlayer(narrated(), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode(false).deps,
			fetch: releaseFetch(),
			synthesize: async (_context, texts) => texts.map(() => clip),
		});
		const saved = result();
		expect(saved).toMatchObject({ encoded: false, audio: "sidecar" });
		expect(existsSync((saved.video as string).replace(/\.webm$/, ".wav"))).toBe(true);
	});

	test("keeps the WAV beside the raw recording when the encoder fails", async () => {
		const encode = fakeEncode();
		const code = await runPlayer(narrated(), {
			launch: fakeBrowser({ dir }).launch,
			encode: { which: encode.deps.which, run: () => ({ status: 1, stdout: "", stderr: "no libx264" }) },
			fetch: releaseFetch(),
			synthesize: async (_context, texts) => texts.map(() => clip),
		});
		expect(code).toBe(1);
		expect(result().error).toContain(`the narration in ${join(dir, "voice.wav")}`);
		expect(existsSync(join(dir, "voice.wav"))).toBe(true);
	});

	test("records captions only and prints one line when the assets cannot download", async () => {
		const offline = (async () => {
			throw new TypeError("fetch failed");
		}) as unknown as typeof fetch;
		const code = await runPlayer(narrated(), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode().deps,
			fetch: offline,
		});
		expect(code).toBe(0);
		expect(logged()).toContain("narration assets are not downloaded; running captions-only");
		expect(result()).toMatchObject({ outcome: "done", audio: "none" });
	});

	test("records captions only when the voice engine fails", async () => {
		const code = await runPlayer(narrated(), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode().deps,
			fetch: releaseFetch(),
			synthesize: async () => {
				throw new Error("wasm crashed");
			},
		});
		expect(code).toBe(0);
		expect(logged()).toContain("narration failed (wasm crashed); recorded without voice");
		expect(result().audio).toBe("none");
	});

	test("keeps absolute offsets in the sidecar WAV so it lines up with the untrimmed webm", async () => {
		const run = async (present: boolean, deps = fakeEncode(present).deps) => {
			await runPlayer(narrated(), {
				launch: fakeBrowser({ dir, gotoDelayMs: 300 }).launch,
				encode: deps,
				fetch: releaseFetch(),
				synthesize: async (_context, texts) => texts.map(() => clip),
			});
			return result();
		};
		let muxedBytes = 0;
		const inner = fakeEncode();
		await run(true, {
			which: inner.deps.which,
			run: (cmd) => {
				if (cmd[0]?.endsWith("ffmpeg")) muxedBytes = readFileSync(cmd[cmd.indexOf(join(dir, "voice.wav"))] as string).length;
				return inner.deps.run(cmd);
			},
		});
		const sidecar = await run(false);
		const wav = readFileSync((sidecar.video as string).replace(/\.webm$/, ".wav"));
		expect(wav.length - muxedBytes).toBeGreaterThan(24_000 * 2 * 0.2);
	});

	test("does not fetch assets without --narration", async () => {
		let fetched = 0;
		await runPlayer(job(), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode().deps,
			fetch: (async () => void fetched++) as unknown as typeof fetch,
		});
		expect(fetched).toBe(0);
	});
});


describe("servePlayer", () => {
	const argv = (planPath: string) => JSON.stringify({ ...job(), slug: "given", planPath, dir });
	const recorded = () => JSON.parse(readFileSync(join(dir, "given.result.json"), "utf8"));

	test("records a list that cannot be read at the start as the result of the run", async () => {
		const code = await servePlayer(argv("plan.json"), () => {
			throw new Error("config.toml: bad toml at line 3");
		});
		expect(code).toBe(1);
		expect(recorded()).toMatchObject({ slug: "given", outcome: "error", error: "config.toml: bad toml at line 3" });
	});

	test("starts no browser when the list broke after the first read", async () => {
		const plan = join(dir, "plan.json");
		writeFileSync(plan, JSON.stringify({ startUrl: START, steps: [{ body: "Hi" }] }));
		expect(await servePlayer(argv(plan), () => fakePhiList(() => [], () => "config.toml cannot be read: bad toml"))).toBe(1);
		expect(recorded()).toMatchObject({ outcome: "error", steps: 0, error: "config.toml cannot be read: bad toml" });
	});

	test("gives the run a reader of the list, so a plan that touches no listed site gets past the list check", async () => {
		const plan = join(dir, "plan.json");
		writeFileSync(plan, JSON.stringify({ startUrl: START, steps: [{ body: "Hi", selector: "#q", action: { do: "fill", value: "$DG_DEMO_PW" } }] }));
		expect(await servePlayer(argv(plan), () => fakePhiList(() => []))).not.toBe(0);
		expect(recorded().error).toContain("DG_DEMO_PW");
	});

	test("records a plan that cannot be read as the result of the run", async () => {
		expect(await servePlayer(argv(join(dir, "gone.json")), () => fakePhiList(() => []))).toBe(1);
		expect(recorded()).toMatchObject({ outcome: "error" });
	});
});

describe("runPlayer and an error of the browser", () => {
	test("hides the text when it names a listed site, in the result and in the log", async () => {
		const launch = fakeBrowser({ dir, gotoError: 'navigated to "https://ehr.example.org/chart?name=jane"' }).launch;
		expect(await runPlayer(job({ phiSites: ["https://ehr.example.org"] }), { launch, encode: fakeEncode().deps })).toBe(1);
		expect(result().outcome).toBe("error");
		expect(`${JSON.stringify(result())}${logged()}`).not.toMatch(/jane|ehr\.example/);
	});

	test("still names the site of a plan that it refuses", async () => {
		const plan = job({ phiSites: ["https://example.test"] });
		expect(await runPlayer(plan, { launch: fakeBrowser({ dir }).launch, encode: fakeEncode().deps })).toBe(1);
		expect(result().error).toContain("https://example.test is listed");
	});
});

describe("runPlayer and a list that changes during the recording", () => {
	const listed = ["https://ehr.example.org"];
	const changing = (after: () => { sites: string[]; failure?: string }) => {
		let polls = 0;
		return {
			refresh: () => (++polls > 1 ? after().sites : []),
			failure: () => (polls > 1 ? after().failure : undefined),
		};
	};

	test("stops the recording and keeps no video when a host joins the list", async () => {
		const code = await runPlayer(job({ timeoutMin: 1 }), {
			launch: fakeBrowser({ dir, hang: true }).launch,
			encode: fakeEncode().deps,
			list: changing(() => ({ sites: listed })),
			listPollMs: 20,
		});
		expect(code).not.toBe(0);
		expect(result()).toMatchObject({ outcome: "error", encoded: false });
		expect(result().error).toContain("phi_sites");
		expect(result().video).toBeUndefined();
		expect(existsSync(join(dir, "rec"))).toBe(false);
	});

	test("stops the recording when the list cannot be read", async () => {
		await runPlayer(job({ timeoutMin: 1 }), {
			launch: fakeBrowser({ dir, hang: true }).launch,
			encode: fakeEncode().deps,
			list: changing(() => ({ sites: [], failure: "config.toml cannot be read: bad toml" })),
			listPollMs: 20,
		});
		expect(result().outcome).toBe("error");
		expect(result().error).toContain("bad toml");
	});

	test("keeps no video when a host joined the list after the last poll and before the video was kept", async () => {
		const code = await runPlayer(job(), {
			launch: fakeBrowser({ dir }).launch,
			encode: fakeEncode().deps,
			list: { refresh: () => listed, failure: () => undefined },
			listPollMs: 600_000,
		});
		expect(code).not.toBe(0);
		expect(result()).toMatchObject({ outcome: "error", encoded: false });
		expect(result().error).toContain("phi_sites");
		expect(result().video).toBeUndefined();
	});

	test.each([
		["ends", 0],
		["fails", 1],
	])("keeps no video, and leaves an older file at --out alone, when a host joined the list while an encode that %s ran", async (_name, status) => {
		const out = join(dir, "mine.mp4");
		writeFileSync(out, "older");
		let current: string[] = [];
		const { deps } = fakeEncode();
		const code = await runPlayer(job({ out }), {
			launch: fakeBrowser({ dir }).launch,
			encode: {
				...deps,
				run: (command) => {
					current = listed;
					return status === 0 ? deps.run(command) : { status, stdout: "", stderr: "boom" };
				},
			},
			list: { refresh: () => current, failure: () => undefined },
			listPollMs: 600_000,
		});
		expect(code).not.toBe(0);
		expect(result().error).toContain("phi_sites");
		expect(result().video).toBeUndefined();
		expect(readFileSync(out, "utf8")).toBe("older");
		expect(existsSync(join(dir, "rec"))).toBe(false);
	});

	test("deletes the recording and writes its result also when the browser does not close", async () => {
		const code = await runPlayer(job({ timeoutMin: 1 }), {
			launch: async () => {
				const session = await fakeBrowser({ dir, hang: true }).launch();
				return {
					open: async (...input) => Object.assign(await session.open(...input), { close: () => new Promise<void>(() => undefined) }),
					close: () => new Promise<void>(() => undefined),
				};
			},
			encode: fakeEncode().deps,
			list: changing(() => ({ sites: listed })),
			listPollMs: 20,
			closeMs: 30,
		});
		expect(code).not.toBe(0);
		expect(result()).toMatchObject({ outcome: "error", encoded: false });
		expect(existsSync(join(dir, "rec"))).toBe(false);
		expect(logged()).toContain("did not close");
	});

	test.each([
		["does not end", () => new Promise<void>(() => undefined)],
		["fails", async () => Promise.reject(new Error("stuck"))],
	])("records nothing when the close of the setup browser %s", async (_name, close) => {
		const browser = fakeBrowser({ dir });
		const opened: boolean[] = [];
		const code = await runPlayer(job({ script: script({ setup: { includeInTour: false, steps: [{ body: "Sign in", advance: 0 }] } }) }), {
			launch: async () => {
				const session = await browser.launch();
				return {
					...session,
					open: async (record, state) => {
						opened.push(record);
						return Object.assign(await session.open(record, state), { close });
					},
				};
			},
			encode: fakeEncode().deps,
			closeMs: 30,
		});
		expect(code).toBe(1);
		expect(opened).toEqual([false]);
		expect(result()).toMatchObject({ outcome: "error" });
		expect(result().error).toContain("did not close");
		expect(logged().match(/did not close;/g)).toHaveLength(1);
	});

	test("keeps recording when the list does not change", async () => {
		const code = await runPlayer(job(), { launch: fakeBrowser({ dir }).launch, encode: fakeEncode().deps, list: { refresh: () => [], failure: () => undefined }, listPollMs: 20 });
		expect(code).toBe(0);
		expect(result().outcome).toBe("done");
	});
});
