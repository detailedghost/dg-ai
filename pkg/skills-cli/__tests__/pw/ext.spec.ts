import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
	PW_EXT_READ_VERBS,
	PW_EXT_WRITE_VERBS,
	type PwExtCliRequest,
	type PwExtRequest,
} from "@dg/common";
import { main } from "../../src/pw/cli";
import { type ExtClient, type ExtDeps, runExt } from "../../src/pw/ext";
import { clientEnv, useTempScratch } from "../../src/pw/test-support";

const scratch = useTempScratch();

function deps(
	reply: (frame: PwExtCliRequest) => Record<string, unknown>,
	overrides: Partial<ExtDeps> = {},
) {
	const sent: PwExtCliRequest[] = [];
	const cancels: unknown[] = [];
	const posted: { name: string; bytes: string }[] = [];
	let closed = false;
	let interrupt: (() => void) | undefined;
	const client: ExtClient = {
		send(frame) {
			cancels.push(frame);
		},
		async postAsset(name, bytes) {
			posted.push({ name, bytes: bytes.toString() });
			return "123e4567-e89b-42d3-a456-426614174000";
		},
		async request(frame, accept) {
			sent.push(frame as PwExtCliRequest);
			const answer = {
				type: "cli-pw-ext-result",
				sessionId: "s1",
				requestId: (frame as PwExtCliRequest).requestId,
				...reply(frame as PwExtCliRequest),
			};
			if (!accept(answer)) throw new Error("reply not accepted");
			return answer;
		},
		close() {
			closed = true;
		},
	};
	const value: ExtDeps = {
		connect: async () => client,
		cliOnly: () => false,
		phiSites: () => [],
		onInterrupt: (handler) => {
			interrupt = handler;
			return () => {
				interrupt = undefined;
			};
		},
		...overrides,
	};
	return {
		value,
		sent,
		cancels,
		posted,
		closed: () => closed,
		interrupt: () => interrupt?.(),
	};
}

describe("pw --ext phi_sites", () => {
	const ok = () => ({ ok: true, data: { text: "done" } });

	test("sends the configured phi_sites with the request", async () => {
		const d = deps(ok, { phiSites: () => ["https://ehr.example.org"] });
		expect(await runExt(["snapshot"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "snapshot", phiSites: ["https://ehr.example.org"] });
	});

	test("leaves phiSites off the request when the list is empty", async () => {
		const d = deps(ok, { phiSites: () => [] });
		expect(await runExt(["snapshot"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "snapshot" });
	});

	test("stops with the config error when config.toml does not load", async () => {
		const d = deps(ok, {
			phiSites: () => {
				throw new Error("dg config: broken");
			},
		});
		const env = clientEnv();
		expect(await runExt(["snapshot"], env, d.value)).toBe(1);
		expect(env.stderr.join("")).toContain("dg config: broken");
		expect(d.sent).toEqual([]);
	});

	test("prints the thrown text when the config read throws a non-Error", async () => {
		const d = deps(ok, {
			phiSites: () => {
				throw "disk gone";
			},
		});
		const env = clientEnv();
		expect(await runExt(["snapshot"], env, d.value)).toBe(1);
		expect(env.stderr.join("")).toContain("disk gone");
	});
});

describe("pw --ext", () => {
	test("sends one verb and prints the redacted text", async () => {
		const env = clientEnv();
		const d = deps(() => ({
			ok: true,
			data: { text: "### Page\n- Page URL: https://x.test/?token=zzzzzzzzzzzz" },
		}));
		expect(await runExt(["--ext", "snapshot"], env, d.value)).toBe(0);
		expect(d.sent).toEqual([
			{
				type: "cli-pw-ext-request",
				requestId: expect.any(String),
				request: { verb: "snapshot" },
			},
		]);
		expect(env.stdout.join("\n")).toContain("### Page");
		expect(env.stdout.join("\n")).not.toContain("zzzzzzzzzzzz");
		expect(d.closed()).toBe(true);
	});

	test.each([
		[["open", "https://example.test/"], { verb: "open", url: "https://example.test/" }],
		[["click", "e3"], { verb: "click", target: "e3" }],
		[["fill", "#q", "cats"], { verb: "fill", target: "#q", value: "cats" }],
		[["count", "input[type=file]"], { verb: "count", target: "input[type=file]" }],
		[["press", "enter"], { verb: "press", key: "Enter" }],
		[["press", "shift+tab"], { verb: "press", key: "Shift+Tab" }],
		[["press", "a"], { verb: "press", key: "a" }],
		[["current"], { verb: "current" }],
		[["selection"], { verb: "selection" }],
		[["console"], { verb: "console" }],
	])("maps %p to %p", async (argv, request) => {
		const d = deps(() => ({ ok: true, data: { text: "ok" } }));
		expect(await runExt(["--ext", ...argv], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual(request as never);
	});

	test.each([
		[["--session", "abc", "current"]],
		[["--session=abc", "current"]],
	])("passes --session to the session lookup: %p", async (argv) => {
		const asked: (string | undefined)[] = [];
		const d = deps(() => ({ ok: true, data: { text: "ok" } }));
		const connect = d.value.connect;
		d.value.connect = (sessionId) => {
			asked.push(sessionId);
			return connect(sessionId);
		};
		expect(await runExt(["--ext", ...argv], clientEnv(), d.value)).toBe(0);
		expect(asked).toEqual(["abc"]);
	});

	test("leaves the session choice to the lookup without --session", async () => {
		const asked: (string | undefined)[] = [];
		const d = deps(() => ({ ok: true, data: { text: "ok" } }));
		const connect = d.value.connect;
		d.value.connect = (sessionId) => {
			asked.push(sessionId);
			return connect(sessionId);
		};
		await runExt(["--ext", "current"], clientEnv(), d.value);
		expect(asked).toEqual([undefined]);
	});

	test("documents --session, DG_SESSION_ID and count in the help", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "--help"], env, deps(() => ({})).value)).toBe(0);
		const help = env.stdout.join("\n");
		expect(help).toContain("--session <id>");
		expect(help).toContain("DG_SESSION_ID");
		expect(help).toContain("count <ref|selector>");
		expect(help).toContain("press <key>");
	});

	test.each([[["press"]], [["press", "Enter", "e3"]], [["press", "Bogus"]], [["press", "--key", "Enter"]]])(
		"refuses %p before it connects",
		async (argv) => {
			const env = clientEnv();
			const d = deps(() => ({ ok: true, data: { text: "ok" } }));
			expect(await runExt(["--ext", ...argv], env, d.value)).toBe(2);
			expect(d.sent).toEqual([]);
		},
	);

	test("saves a screenshot to the pw scratch dir and prints the path", async () => {
		const env = clientEnv();
		const d = deps(() => ({
			ok: true,
			data: { text: "### Page", image: "data:image/jpeg;base64,/9j/4AAQ" },
		}));
		expect(await runExt(["--ext", "screenshot"], env, d.value)).toBe(0);
		const out = env.stdout.join("\n");
		const file = out.match(/\[Screenshot of visible tab\]\(([^)]+)\)/)?.[1];
		expect(file).toBeDefined();
		expect(file!.startsWith(scratch.dir)).toBe(true);
		expect(file!.endsWith(".jpg")).toBe(true);
		expect(readFileSync(file!)).toEqual(Buffer.from("/9j/4AAQ", "base64"));
		expect(statSync(file!).mode & 0o777).toBe(0o600);
	});

	test.each([
		[["nope"]],
		[["eval"]],
		[["run-code", "x"]],
		[["open"]],
		[["open", "chrome://settings"]],
		[["open", "javascript:alert(1)"]],
		[["click"]],
		[["fill", "#q"]],
		[["current", "extra"]],
		[["-s=web", "current"]],
		[["current", "--approved"]],
	])("refuses %p with exit 2 and sends nothing", async (argv) => {
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: "x" } }));
		expect(await runExt(["--ext", ...argv], env, d.value)).toBe(2);
		expect(d.sent).toEqual([]);
		expect(env.stderr.join("\n")).not.toBe("");
	});

	test("prints a denial as an error", async () => {
		const env = clientEnv();
		const d = deps(() => ({
			ok: false,
			error: "The request was denied in the browser.",
		}));
		expect(await runExt(["--ext", "click", "e1"], env, d.value)).toBe(1);
		expect(env.stderr).toEqual(["The request was denied in the browser."]);
	});

	test("refuses on a CLI-only install", async () => {
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: "x" } }), {
			cliOnly: () => true,
		});
		expect(await runExt(["--ext", "current"], env, d.value)).toBe(1);
		expect(env.stderr.join("\n")).toContain("CLI-only install");
		expect(d.sent).toEqual([]);
	});

	test("explains how to pair when no session is reachable", async () => {
		const env = clientEnv();
		const d = deps(() => ({}), {
			connect: async () => {
				throw new Error("no dg session");
			},
		});
		expect(await runExt(["--ext", "current"], env, d.value)).toBe(1);
		expect(env.stderr.join("\n")).toContain("dg doctor pw");
	});

	test("rejects an invalid reply from the daemon", async () => {
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: "x", cookies: "a" } }));
		expect(await runExt(["--ext", "current"], env, d.value)).toBe(1);
		expect(env.stderr.join("\n")).toContain("Invalid reply");
	});

	test("prints help for --ext", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "--help"], env, deps(() => ({})).value)).toBe(0);
		expect(env.stdout.join("\n")).toContain("snapshot");
		expect(env.stdout.join("\n")).toContain("once per site in each session");
		expect(env.stdout.join("\n")).toContain("Stop ends the session's control");
		expect(env.stdout.join("\n")).not.toContain("approve every call");
	});
});

describe("pw --ext tab verbs and --tab", () => {
	const TAB_USAGE = "pw --ext --tab takes a tab id from pw --ext tabs.";

	test.each([
		[["--tab", "12", "snapshot"], { verb: "snapshot", tabId: 12 }],
		[["snapshot", "--tab", "12"], { verb: "snapshot", tabId: 12 }],
		[["--tab", "0", "snapshot"], { verb: "snapshot", tabId: 0 }],
		[["--tab", "12", "click", "e4"], { verb: "click", target: "e4", tabId: 12 }],
		[["--tab", "12", "screenshot"], { verb: "screenshot", tabId: 12 }],
		[["tabs"], { verb: "tabs" }],
		[["new"], { verb: "new" }],
		[["new", "https://a.example"], { verb: "new", url: "https://a.example" }],
		[["select", "12"], { verb: "select", tabId: 12 }],
		[["close"], { verb: "close" }],
		[["close", "--group"], { verb: "close", group: true }],
		[["groups"], { verb: "groups" }],
		[["close", "--kept", "kept-group-1"], { verb: "close", keptKey: "kept-group-1" }],
		[["close", "--kept", "--all"], { verb: "close", keptAll: true }],
		[["close", "12"], { verb: "close", tabId: 12 }],
		[["--tab", "12", "close"], { verb: "close", tabId: 12 }],
	])("maps %p to %p", async (argv, request) => {
		const d = deps(() => ({ ok: true, data: { text: "ok" } }));

		expect(await runExt(["--ext", ...argv], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual(request as never);
	});

	test("points to the --tab=<value> form for a negative --tab in the space form", async () => {
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: "x" } }));

		expect(await runExt(["--ext", "--tab", "-1", "snapshot"], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("--tab=-XYZ");
		expect(d.sent).toEqual([]);
	});

	test("prints the tab usage text for a --tab value that is not an id", async () => {
		for (const value of ["x", "-1", "1.5", ""]) {
			const env = clientEnv();
			const d = deps(() => ({ ok: true, data: { text: "x" } }));

			expect(await runExt(["--ext", `--tab=${value}`, "snapshot"], env, d.value)).toBe(2);
			expect(env.stderr.join("\n")).toContain(TAB_USAGE);
			expect(d.sent).toEqual([]);
		}
	});

	test.each([
		[["select", "abc"]],
		[["select", "1.5"]],
		[["close", "abc"]],
		[["select"]],
		[["--tab", "3", "tabs"]],
		[["--tab", "3", "new"]],
		[["--tab", "3", "new", "https://a.example"]],
		[["select", "3", "--tab", "4"]],
		[["select", "--tab", "4"]],
		[["close", "3", "--tab", "4"]],
		[["tabs", "extra"]],
		[["new", "https://a.example", "extra"]],
		[["select", "1", "2"]],
		[["close", "1", "2"]],
		[["new", "chrome://settings"]],
		[["new", "javascript:alert(1)"]],
	])("refuses %p with exit 2 and sends nothing", async (argv) => {
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: "x" } }));

		expect(await runExt(["--ext", ...argv], env, d.value)).toBe(2);
		expect(d.sent).toEqual([]);
		expect(env.stderr.join("\n")).not.toBe("");
	});

	test.each([
		[["--tab", "3", "tabs"], "pw --ext tabs does not take --tab."],
		[["--tab", "3", "new"], "pw --ext new does not take --tab."],
		[
			["select", "3", "--tab", "4"],
			"pw --ext select takes a tab id, not --tab.",
		],
		[["select", "--tab", "4"], "pw --ext select takes a tab id, not --tab."],
		[["--tab", "4", "select"], "pw --ext select takes a tab id, not --tab."],
		[
			["close", "3", "--tab", "4"],
			"pw --ext close takes a tab id or --tab, not both.",
		],
		[["close", "--group", "3"], "pw --ext close --group closes the whole group; it takes no tab id and no --tab."],
		[["close", "--group", "--tab", "4"], "pw --ext close --group closes the whole group; it takes no tab id and no --tab."],
		[["tabs", "--group"], "pw --ext --group works only with close."],
		[["tabs", "--kept"], "pw --ext --kept and --all work only with close."],
		[["groups", "--all"], "pw --ext --kept and --all work only with close."],
		[["close", "--all"], "pw --ext close --all needs --kept."],
		[["close", "--kept"], "pw --ext close --kept takes a group key or --all."],
		[["close", "--kept", "abc", "--all"], "pw --ext close --kept takes a group key or --all."],
		[["close", "--kept", "--all", "--group"], "pw --ext close --kept takes no --group, no tab id and no --tab."],
		[["close", "--kept", "abc", "--tab", "4"], "pw --ext close --kept takes no --group, no tab id and no --tab."],
	])("prints the exact usage text for %p", async (argv, text) => {
		const env = clientEnv();
		await runExt(["--ext", ...argv], env, deps(() => ({})).value);

		expect(env.stderr.join("\n")).toContain(text);
	});

	test("states the optional and required positionals in the arity message", async () => {
		const env = clientEnv();
		await runExt(["--ext", "new", "a", "b"], env, deps(() => ({})).value);

		expect(env.stderr.join("\n")).toContain("pw --ext new takes [<url>].");
	});

	test("lists every verb for an unknown verb", async () => {
		const env = clientEnv();
		await runExt(["--ext", "nope"], env, deps(() => ({})).value);
		const verbs = [...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS];

		expect(verbs).toHaveLength(50);
		for (const verb of verbs) expect(env.stderr.join("\n")).toContain(verb);
		expect(env.stderr.join("\n")).toContain(`Use one of: ${verbs.join(", ")}.`);
	});

	test("does not tell a user with an unknown flag that no other flags exist", async () => {
		const env = clientEnv();
		await runExt(["--ext", "--bogus", "snapshot"], env, deps(() => ({})).value);

		expect(env.stderr.join("\n")).not.toContain("takes no other flags");
	});

	test("lists the four tab verbs and --tab in help", async () => {
		const env = clientEnv();
		await runExt(["--ext", "--help"], env, deps(() => ({})).value);
		const help = env.stdout.join("\n");

		for (const verb of ["tabs", "new", "select", "close"]) expect(help).toContain(verb);
		expect(help).toContain("--tab");
		expect(help).toContain("the agent's selected tab");
		expect(help).not.toContain("active tab");
		expect(help).not.toContain("takes no other flags");
	});
});

describe("pw main routes --ext", () => {
	test("never starts a local browser session for --ext", async () => {
		const env = clientEnv();
		expect(await main(["--ext", "cookie-list"], env)).toBe(2);
		expect(env.stderr.join("\n")).toContain("cookie-list");
	});
});

const VISIBLE_TMP = "/tmp";

describe("pw --ext round 3", () => {
	function workdir(): string {
		const dir = mkdtempSync(join(VISIBLE_TMP, "pw-ext-cwd-"));
		dirs.push(dir);
		return dir;
	}
	const dirs: string[] = [];
	afterEachCleanup(dirs);

	test("stages a file from the working directory and sends an upload", async () => {
		const cwd = workdir();
		writeFileSync(join(cwd, "demo.txt"), "hello");
		const env = clientEnv(cwd);
		const d = deps(() => ({ ok: true, data: { text: "uploaded" } }));
		expect(await runExt(["--ext", "upload", "#file", "demo.txt"], env, d.value)).toBe(0);
		expect(d.posted).toEqual([{ name: "demo.txt", bytes: "hello" }]);
		expect(d.sent[0]?.request).toEqual({
			verb: "upload",
			target: "#file",
			assetId: "123e4567-e89b-42d3-a456-426614174000",
			fileName: "demo.txt",
			fileSize: 5,
			fileType: "text/plain",
			filePath: join(cwd, "demo.txt").replace(homedir(), "~"),
		});
	});

	test("stages a file from the pw scratch directory", async () => {
		writeFileSync(join(scratch.dir, "shot.png"), "png");
		const d = deps(() => ({ ok: true, data: { text: "uploaded" } }));
		expect(
			await runExt(["--ext", "upload", "#f", join(scratch.dir, "shot.png")], clientEnv(workdir()), d.value),
		).toBe(0);
		expect(d.sent[0]?.request).toMatchObject({ fileName: "shot.png", fileType: "image/png" });
	});

	test("stages a recorded demo from the dg demos directory", async () => {
		const { demosDir } = await import("../../src/demo/paths");
		mkdirSync(join(demosDir(), "tour"), { recursive: true });
		writeFileSync(join(demosDir(), "tour", "tour.webm"), "webm");
		const d = deps(() => ({ ok: true, data: { text: "uploaded" } }));
		expect(
			await runExt(
				["--ext", "upload", "#f", join(demosDir(), "tour", "tour.webm")],
				clientEnv(workdir()),
				d.value,
			),
		).toBe(0);
		expect(d.sent[0]?.request).toMatchObject({ fileName: "tour.webm", fileSize: 4 });
	});

	test.each([
		["outside", (cwd: string, outside: string) => join(outside, "x.txt")],
		["a directory", (cwd: string) => cwd],
		["a symlink", (cwd: string, outside: string) => {
			symlinkSync(join(outside, "x.txt"), join(cwd, "link.txt"));
			return join(cwd, "link.txt");
		}],
		["a symlinked folder", (cwd: string, outside: string) => {
			symlinkSync(outside, join(cwd, "out"));
			return join(cwd, "out", "x.txt");
		}],
		["missing", (cwd: string) => join(cwd, "nope.txt")],
	])("refuses a file that is %s and sends nothing", async (_label, pick) => {
		const cwd = workdir();
		const outside = workdir();
		writeFileSync(join(outside, "x.txt"), "secret");
		mkdirSync(join(cwd, "sub"));
		const env = clientEnv(cwd);
		const d = deps(() => ({ ok: true, data: { text: "x" } }));
		expect(await runExt(["--ext", "upload", "#f", pick(cwd, outside)], env, d.value)).toBe(2);
		expect(d.posted).toEqual([]);
		expect(d.sent).toEqual([]);
	});

	test("refuses hidden files and folders such as .ssh or .env", async () => {
		const cwd = workdir();
		mkdirSync(join(cwd, ".ssh"));
		writeFileSync(join(cwd, ".ssh", "id_ed25519"), "key");
		writeFileSync(join(cwd, ".env"), "TOKEN=x");
		for (const file of [".ssh/id_ed25519", ".env"]) {
			const d = deps(() => ({ ok: true, data: { text: "x" } }));
			expect(await runExt(["--ext", "upload", "#f", file], clientEnv(cwd), d.value)).toBe(2);
			expect(d.posted).toEqual([]);
		}
	});

	test("does not treat the home directory as an upload root", async () => {
		const fencedHome = process.env.HOME as string;
		expect(fencedHome).not.toBe(homedir());
		writeFileSync(join(fencedHome, "notes.txt"), "x");
		const d = deps(() => ({ ok: true, data: { text: "x" } }));
		expect(
			await runExt(["--ext", "upload", "#f", "notes.txt"], clientEnv(fencedHome), d.value),
		).toBe(2);
		expect(d.posted).toEqual([]);
	});

	test("refuses a working directory inside a hidden folder of the home", async () => {
		const fencedHome = process.env.HOME as string;
		const hidden = join(fencedHome, ".ssh");
		mkdirSync(hidden, { recursive: true });
		writeFileSync(join(hidden, "id_ed25519"), "key");
		const d = deps(() => ({ ok: true, data: { text: "x" } }));
		expect(
			await runExt(["--ext", "upload", "#f", "id_ed25519"], clientEnv(hidden), d.value),
		).toBe(2);
		expect(d.posted).toEqual([]);
	});

	test("refuses a hidden working directory outside the home", async () => {
		const hidden = join(workdir(), ".private");
		mkdirSync(hidden);
		writeFileSync(join(hidden, "notes.txt"), "x");
		const d = deps(() => ({ ok: true, data: { text: "x" } }));
		expect(
			await runExt(["--ext", "upload", "#f", "notes.txt"], clientEnv(hidden), d.value),
		).toBe(2);
		expect(d.posted).toEqual([]);
	});

	test("maps tools and call", async () => {
		const d = deps(() => ({ ok: true, data: { text: "ok" } }));
		expect(await runExt(["--ext", "tools"], clientEnv(), d.value)).toBe(0);
		expect(await runExt(["--ext", "call", "search", '{"q":"bug"}'], clientEnv(), d.value)).toBe(0);
		expect(d.sent.map((frame) => frame.request)).toEqual([
			{ verb: "tools" },
			{ verb: "call", tool: "search", args: { q: "bug" } },
		]);
	});

	test.each([["not json"], ["[1]"], ['"x"'], ["null"]])(
		"refuses call args %p",
		async (args) => {
			const d = deps(() => ({ ok: true, data: { text: "ok" } }));
			expect(await runExt(["--ext", "call", "search", args], clientEnv(), d.value)).toBe(2);
			expect(d.sent).toEqual([]);
		},
	);

	test("sends a cancel and exits 130 when interrupted", async () => {
		const env = clientEnv();
		let release: (() => void) | undefined;
		const d = deps(() => ({ ok: true, data: { text: "late" } }));
		const pending = deps(() => ({}));
		const client: ExtClient = {
			request: () =>
				new Promise((_, reject) => {
					release = () => reject(new Error("closed"));
				}),
			send: (frame) => d.cancels.push(frame),
			postAsset: async () => "",
			close: () => release?.(),
		};
		const run = runExt(["--ext", "click", "e1"], env, {
			...d.value,
			connect: async () => client,
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		d.interrupt();
		expect(await run).toBe(130);
		expect(d.cancels).toEqual([
			{ type: "cli-pw-ext-cancel", requestId: expect.any(String) },
		]);
		expect(pending.sent).toEqual([]);
	});
});

function afterEachCleanup(dirs: string[]) {
	const { afterEach } = require("bun:test") as typeof import("bun:test");
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});
}

describe("pw --ext dialog", () => {
	const ok = () => ({ ok: true, data: { text: "done" } });

	test.each([
		[["dialog"], { verb: "dialog" }],
		[["dialog", "dismiss"], { verb: "dialog", answer: "dismiss" }],
		[["dialog", "accept"], { verb: "dialog", answer: "accept" }],
		[["dialog", "accept", "--text", "Grace Hopper"], { verb: "dialog", answer: "accept", text: "Grace Hopper" }],
		[["--tab", "4", "dialog", "accept", "--text", ""], { verb: "dialog", answer: "accept", text: "", tabId: 4 }],
	] as [string[], PwExtRequest][])("sends %p", async (args, request) => {
		const d = deps(ok);
		expect(await runExt(["--ext", ...args], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual(request);
	});

	test.each([
		[["dialog", "maybe"], "pw --ext dialog takes accept or dismiss."],
		[["dialog", "dismiss", "--text", "x"], "--text works only with pw --ext dialog accept."],
		[["dialog", "--text", "x"], "--text works only with pw --ext dialog accept."],
		[["snapshot", "--text", "x"], "--text works only with pw --ext dialog accept."],
	])("rejects %p", async (args, message) => {
		const env = clientEnv();
		const d = deps(ok);
		expect(await runExt(["--ext", ...args], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain(message);
		expect(d.sent).toHaveLength(0);
	});

	test("lists dialog in the help", async () => {
		const env = clientEnv();
		await runExt(["--ext", "--help"], env, deps(ok).value);
		expect(env.stdout.join("\n")).toContain("dialog accept [--text <answer>]");
	});
});

describe("pw --ext network", () => {
	const ok = () => ({ ok: true, data: { text: "done" } });

	test.each([
		[["network"], { verb: "network" }],
		[["network", "--filter", "service.svc", "--limit", "20"], { verb: "network", filter: "service.svc", limit: 20 }],
		[["network", "--since", "1731500000123", "--values"], { verb: "network", since: 1731500000123, values: true }],
		[["network", "--since", "clear"], { verb: "network", since: "clear" }],
		[["--tab", "4", "network"], { verb: "network", tabId: 4 }],
	] as [string[], PwExtRequest][])("sends %p", async (args, request) => {
		const d = deps(ok);
		expect(await runExt(["--ext", ...args], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual(request);
	});

	test.each([
		[["network", "--limit", "0"], "--limit takes a whole number from 1 to 200"],
		[["network", "--limit", "2x"], "--limit takes a whole number from 1 to 200"],
		[["network", "--since", "soon"], "--since takes a time in ms or clear"],
		[["network", "--since", "clear", "--values"], "--since clear takes no other option"],
		[["network", "extra"], "pw --ext network takes no arguments."],
		[["snapshot", "--values"], "--values works only with pw --ext network, storage or fetch."],
		[["snapshot", "--filter", "x"], "--filter, --limit and --since work only with pw --ext network."],
	])("rejects %p", async (args, message) => {
		const env = clientEnv();
		const d = deps(ok);
		expect(await runExt(["--ext", ...args], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain(message);
		expect(d.sent).toHaveLength(0);
	});

	test("lists network in the help", async () => {
		const env = clientEnv();
		await runExt(["--ext", "--help"], env, deps(ok).value);
		expect(env.stdout.join("\n")).toContain("network [--filter <text>] [--limit N] [--since <ms>|clear] [--values]");
	});
});

describe("pw --ext storage, fetch and credential save", () => {
	const ok = () => ({ ok: true, data: { text: "done" } });

	test.each([
		[["storage"], { verb: "storage" }],
		[["storage", "session", "--key", "note", "--values"], { verb: "storage", area: "session", key: "note", values: true }],
		[["storage", "--keys"], { verb: "storage", keysOnly: true }],
		[["fetch", "/api/me"], { verb: "fetch", url: "/api/me" }],
		[
			["fetch", "/api/x", "--json", '{"a":1}', "--header", "X-Req-Source: Mail", "--auth", "page", "--values"],
			{ verb: "fetch", url: "/api/x", method: "POST", body: '{"a":1}', contentType: "application/json", headers: [["X-Req-Source", "Mail"]], auth: "page", values: true },
		],
		[["fetch", "/api/x", "--method", "delete"], { verb: "fetch", url: "/api/x", method: "DELETE" }],
		[["credential", "save", "owa-token", "--from", "header:Authorization"], { verb: "credential", name: "owa-token", source: "header", key: "Authorization" }],
		[["credential", "save", "msal", "--from", "local:msal.account", "--path", "accessToken"], { verb: "credential", name: "msal", source: "local", key: "msal.account", path: "accessToken" }],
	] as [string[], PwExtRequest][])("sends %p", async (args, request) => {
		const d = deps(ok);
		expect(await runExt(["--ext", ...args], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual(request);
	});

	test.each([
		[["storage", "disk"], "pw --ext storage takes local or session."],
		[["fetch", "/x", "--json", "{bad"], "--json needs valid JSON"],
		[["fetch", "/x", "--auth", "token"], "--auth takes page"],
		[["fetch", "/x", "--header", "NoColon"], "--header takes Name:Value"],
		[["credential", "save", "x"], "needs --from"],
		[["credential", "save", "x", "--from", "disk:y"], "needs --from"],
		[["credential", "load", "x", "--from", "cookie:y"], "takes save"],
		[["credential", "save", "Bad/Name", "--from", "cookie:y"], "name must be"],
		[["snapshot", "--from", "cookie:y"], "--from and --path work only with pw --ext credential."],
		[["snapshot", "--auth", "page"], "work only with pw --ext fetch."],
	])("rejects %p", async (args, message) => {
		const env = clientEnv();
		const d = deps(ok);
		expect(await runExt(["--ext", ...args], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain(message);
		expect(d.sent).toHaveLength(0);
	});

	test("sends no value in a credential save request", async () => {
		const marker = "fake-marker-value-for-tests";
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: `### Result\nSaved pw/live.com/owa-token. ${marker}` } }));
		expect(await runExt(["--ext", "credential", "save", "owa-token", "--from", "cookie:S"], env, d.value)).toBe(0);
		expect(JSON.stringify(d.sent)).not.toContain(marker);
		expect(env.stdout.join("\n")).toContain("Saved pw/live.com/owa-token.");
	});
});

describe("pw --ext unmask and secret fill", () => {
	const ok = () => ({ ok: true, data: { text: "done" } });

	test("asks for 15 minutes by default", async () => {
		const d = deps(ok);
		expect(await runExt(["--ext", "unmask"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "unmask", minutes: 15 });
	});

	test("sends --off alone", async () => {
		const d = deps(ok);
		expect(await runExt(["--ext", "unmask", "--off"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "unmask", off: true });
	});

	for (const minutes of ["0", "61", "1.5", "x"])
		test(`rejects --minutes ${minutes}`, async () => {
			const env = clientEnv();
			const d = deps(ok);
			expect(await runExt(["--ext", "unmask", "--minutes", minutes], env, d.value)).toBe(2);
			expect(env.stderr.join("\n")).toContain("a whole number from 1 to 60");
			expect(d.sent).toHaveLength(0);
		});

	test("rejects --minutes with --off and on other verbs", async () => {
		const both = clientEnv();
		expect(await runExt(["--ext", "unmask", "--off", "--minutes", "5"], both, deps(ok).value)).toBe(2);
		const other = clientEnv();
		expect(await runExt(["--ext", "snapshot", "--off"], other, deps(ok).value)).toBe(2);
		expect(other.stderr.join("\n")).toContain("only with pw --ext unmask");
	});

	test("reads a secret from --value-env and keeps it out of the output", async () => {
		const env = clientEnv();
		const d = deps(() => ({ ok: true, data: { text: "filled e5 hunter2-secret-x" } }), {
			env: { PW_SECRET: "hunter2-secret-x" },
		});
		expect(await runExt(["--ext", "fill", "e5", "--value-env", "PW_SECRET"], env, d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({
			verb: "fill",
			target: "e5",
			value: "hunter2-secret-x",
			secret: true,
		});
		expect(env.stdout.join("\n")).not.toContain("hunter2-secret-x");
	});

	test("masks a short secret on output and on error", async () => {
		const out = clientEnv();
		const shown = deps(() => ({ ok: true, data: { text: "cvv 7391 set" } }), { env: { CVV: "7391" } });
		expect(await runExt(["--ext", "fill", "e5", "--value-env", "CVV"], out, shown.value)).toBe(0);
		expect(out.stdout.join("\n")).not.toContain("7391");
		const err = clientEnv();
		const failed = deps(() => ({ ok: false, error: "bad cvv 7391" }), { env: { CVV: "7391" } });
		expect(await runExt(["--ext", "fill", "e5", "--value-env", "CVV"], err, failed.value)).toBe(1);
		expect(err.stderr.join("\n")).not.toContain("7391");
	});

	test.each([
		["x", { env: { PW_SECRET: "x" } }, ["--value-env", "PW_SECRET"]],
		["two-letter stdin", { readStdin: () => "ab\n" }, ["--value-stdin"]],
		["white space", { env: { PW_SECRET: "a \t\n " } }, ["--value-env", "PW_SECRET"]],
	] as const)("refuses a secret shorter than 4 characters (%s) and sends nothing", async (_name, source, flags) => {
		const env = clientEnv();
		const d = deps(ok, source);
		expect(await runExt(["--ext", "fill", "e5", ...flags], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("at least 4 characters");
		expect(d.sent).toHaveLength(0);
	});

	test("reads a secret from --value-stdin without the trailing newline", async () => {
		const d = deps(ok, { readStdin: () => "from-stdin-123\n" });
		expect(await runExt(["--ext", "fill", "e5", "--value-stdin"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toMatchObject({ value: "from-stdin-123", secret: true });
	});

	test("sends only a credential name for fill --credential and never reads env or stdin", async () => {
		const env = clientEnv();
		let touched = false;
		const d = deps(() => ({ ok: true, data: { text: '### Result\nfilled textbox "Password"' } }), {
			env: new Proxy({}, { get: () => ((touched = true), "x") }) as Record<string, string>,
			readStdin: () => ((touched = true), "x"),
		});

		expect(await runExt(["--ext", "fill", "f1e2", "--credential", "pw/example.org/login"], env, d.value)).toBe(0);

		expect(d.sent[0]?.request).toEqual({ verb: "fill", target: "f1e2", credential: "pw/example.org/login" });
		expect(touched).toBe(false);
		expect(env.stdout.join("\n")).toContain("filled");
	});

	test.each([
		[["fill", "e5", "text", "--credential", "pw/example.org/login"], "takes a target only"],
		[["fill", "e5", "--credential", "pw/example.org/login", "--value-env", "X"], "not both"],
		[["fill", "e5", "--credential", "pw/example.org/login", "--value-stdin"], "not both"],
		[["fill", "e5", "--credential", "login"], "stored name"],
		[["fill", "e5", "--credential", "extension/example.org/login"], "stored name"],
		[["click", "e5", "--credential", "pw/example.org/login"], "only with pw --ext fill"],
	])("refuses %o", async (args, message) => {
		const env = clientEnv();
		const d = deps(ok);

		expect(await runExt(["--ext", ...args], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain(message);
		expect(d.sent).toHaveLength(0);
	});

	test.each([
		[["click", "e5"], { verb: "click", target: "e5" }],
		[["hover", "e5"], { verb: "hover", target: "e5" }],
		[["dblclick", "#row"], { verb: "dblclick", target: "#row" }],
		[["type", "hello"], { verb: "type", text: "hello" }],
		[["press", "Enter"], { verb: "press", key: "Enter" }],
	] as [string[], Record<string, unknown>][])("adds trusted to %o when --trusted is given, and not otherwise", async (args, expected) => {
		const plain = deps(ok);
		expect(await runExt(["--ext", ...args], clientEnv(), plain.value)).toBe(0);
		expect(plain.sent[0]?.request).toEqual(expected as never);

		const flagged = deps(ok);
		expect(await runExt(["--ext", ...args, "--trusted"], clientEnv(), flagged.value)).toBe(0);
		expect(flagged.sent[0]?.request).toEqual({ ...expected, trusted: true } as never);
	});

	test.each([
		[["fill", "e5", "x", "--trusted"]],
		[["check", "e5", "--trusted"]],
		[["snapshot", "--trusted"]],
		[["drag", "e1", "e2", "--trusted"]],
	])("refuses --trusted on %o", async (args) => {
		const env = clientEnv();
		const d = deps(ok);

		expect(await runExt(["--ext", ...args], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("--trusted works only with");
		expect(d.sent).toHaveLength(0);
	});

	test("sends a trusted mousewheel with an optional element to aim at", async () => {
		const plain = deps(ok);
		expect(await runExt(["--ext", "mousewheel", "0", "120", "--trusted"], clientEnv(), plain.value)).toBe(0);
		expect(plain.sent[0]?.request).toEqual({ verb: "mousewheel", dx: 0, dy: 120, trusted: true });

		const aimed = deps(ok);
		expect(await runExt(["--ext", "mousewheel", "0", "-120", "--trusted", "--on", "e4"], clientEnv(), aimed.value)).toBe(0);
		expect(aimed.sent[0]?.request).toEqual({ verb: "mousewheel", dx: 0, dy: -120, trusted: true, target: "e4" });

		const env = clientEnv();
		expect(await runExt(["--ext", "click", "e1", "--on", "e4"], env, deps(ok).value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("--on works only with pw --ext mousewheel");
	});

	test.each([
		[["click", "--trusted", "--at", "1371,622"], { verb: "click", at: [1371, 622], trusted: true }],
		[["hover", "--trusted", "--at", "10.5,20"], { verb: "hover", at: [10.5, 20], trusted: true }],
		[["dblclick", "--trusted", "--at", "5,6"], { verb: "dblclick", at: [5, 6], trusted: true }],
		[["mousewheel", "0", "120", "--trusted", "--at", "300,200"], { verb: "mousewheel", dx: 0, dy: 120, at: [300, 200], trusted: true }],
	] as [string[], Record<string, unknown>][])("aims %o at a position", async (args, expected) => {
		const d = deps(ok);

		expect(await runExt(["--ext", ...args], clientEnv(), d.value)).toBe(0);

		expect(d.sent[0]?.request).toEqual(expected as never);
	});

	test.each([
		[["click", "--at", "1,2"], "--at works only with --trusted"],
		[["click", "e1", "--trusted", "--at", "1,2"], "--at takes no ref or selector"],
		[["mousewheel", "0", "1", "--trusted", "--at", "1,2", "--on", "e1"], "--at takes no ref or selector"],
		[["click", "--trusted", "--at", "nope"], "--at takes x,y"],
		[["type", "x", "--trusted", "--at", "1,2"], "--at works only with"],
	])("refuses %o", async (args, message) => {
		const env = clientEnv();
		const d = deps(ok);

		expect(await runExt(["--ext", ...args], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain(message);
		expect(d.sent).toHaveLength(0);
	});

	test("sends pick with trusted when asked", async () => {
		const d = deps(ok);
		expect(await runExt(["--ext", "pick", "e4", "Shared folder", "--trusted"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "pick", target: "e4", value: "Shared folder", trusted: true });
	});

	test("sends pick with a target and the option text, and refuses a missing option", async () => {
		const d = deps(ok);
		expect(await runExt(["--ext", "pick", "e4", "Shared folder"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "pick", target: "e4", value: "Shared folder" });

		const env = clientEnv();
		expect(await runExt(["--ext", "pick", "e4"], env, deps(ok).value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("pick takes");
	});

	test("sends trusted --off, and refuses trusted without --off", async () => {
		const d = deps(ok);
		expect(await runExt(["--ext", "trusted", "--off"], clientEnv(), d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "trusted", off: true });

		const env = clientEnv();
		expect(await runExt(["--ext", "trusted"], env, deps(ok).value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("trusted takes --off");
	});

	test("refuses a secret value in argv", async () => {
		const env = clientEnv();
		const d = deps(ok, { env: { PW_SECRET: "abc" } });
		expect(
			await runExt(["--ext", "fill", "e5", "plain", "--value-env", "PW_SECRET"], env, d.value),
		).toBe(2);
		expect(env.stderr.join("\n")).toContain("never as an argument");
		expect(d.sent).toHaveLength(0);
	});

	test("refuses an unset variable and empty stdin", async () => {
		const unset = clientEnv();
		expect(
			await runExt(["--ext", "fill", "e5", "--value-env", "NOPE"], unset, deps(ok, { env: {} }).value),
		).toBe(2);
		expect(unset.stderr.join("\n")).toContain("not set or is empty");
		const empty = clientEnv();
		expect(
			await runExt(["--ext", "fill", "e5", "--value-stdin"], empty, deps(ok, { readStdin: () => "" }).value),
		).toBe(2);
	});

	test("keeps emails an unmask shows, but still masks tokens", async () => {
		const env = clientEnv();
		const d = deps(() => ({
			ok: true,
			data: { text: "ann@example.com token ghp_abcdefghijklmnopqrstuvwxyz0123456789" },
		}));
		await runExt(["--ext", "snapshot"], env, d.value);
		expect(env.stdout.join("\n")).toContain("ann@example.com");
		expect(env.stdout.join("\n")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
	});
});

describe("pw --ext snapshot --depth", () => {
	const tree = [
		"### Page",
		"- Page URL: https://x.test/",
		"### Snapshot",
		'- main [ref=e1]',
		'  - navigation',
		'    - link "Home" [ref=e2]',
		'      - text: deep',
		'- footer',
		"### Visible text",
		"  indented page text",
	].join("\n");
	const reply = () => ({ ok: true, data: { text: tree } });

	test("keeps only the first N levels of the tree and leaves the request and the other sections alone", async () => {
		const env = clientEnv();
		const d = deps(reply);
		expect(await runExt(["--ext", "snapshot", "--depth", "2"], env, d.value)).toBe(0);
		expect(d.sent[0]?.request).toEqual({ verb: "snapshot" });
		expect(env.stdout).toEqual([
			["### Page", "- Page URL: https://x.test/", "### Snapshot", "- main [ref=e1]", "  - navigation", "- footer", "### Visible text", "  indented page text"].join("\n"),
		]);
	});

	test("trims only the tree, even when the visible text holds a heading line", async () => {
		const text = ["### Snapshot", "- main", "  - deep", "### Visible text", "    deep text", "### Snapshot", "      still text"].join("\n");
		const env = clientEnv();
		expect(await runExt(["--ext", "snapshot", "--depth", "1"], env, deps(() => ({ ok: true, data: { text } })).value)).toBe(0);
		expect(env.stdout).toEqual([["### Snapshot", "- main", "### Visible text", "    deep text", "### Snapshot", "      still text"].join("\n")]);
	});

	test("takes --depth before the verb and treats 0 as no limit", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "--depth", "0", "snapshot"], env, deps(reply).value)).toBe(0);
		expect(env.stdout).toEqual([tree]);
	});

	test.each([["abc"], ["1.5"]])("refuses --depth %s", async (value) => {
		const env = clientEnv();
		const d = deps(reply);
		expect(await runExt(["--ext", "snapshot", "--depth", value], env, d.value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("--depth takes a non-negative integer");
		expect(d.sent).toHaveLength(0);
	});

	test("refuses --depth on another verb", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "tabs", "--depth", "2"], env, deps(reply).value)).toBe(2);
		expect(env.stderr.join("\n")).toContain("--depth works only with pw --ext snapshot");
	});

	test("documents --depth in help", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "--help"], env, deps(reply).value)).toBe(0);
		expect(env.stdout.join("\n")).toContain("snapshot [--depth N]");
	});
});

describe("pw --ext --raw", () => {
	const reply = (text: string) => () => ({ ok: true, data: { text } });

	test.each([
		[["--ext", "--raw", "eval", "document.title"]],
		[["--raw", "--ext", "eval", "document.title"]],
		[["--ext", "eval", "--raw", "document.title"]],
	])("prints only the eval value for %j", async (argv) => {
		const env = clientEnv();
		const d = deps(reply('### Result\n"Cat photos"'));
		expect(await runExt(argv, env, d.value)).toBe(0);
		expect(env.stdout).toEqual(['"Cat photos"']);
		expect(env.stderr).toEqual([]);
		expect(d.sent[0]?.request).toEqual({ verb: "eval", expression: "document.title" });
	});

	test("keeps every line of a multi-line result, including a blank line and a mid-line heading", async () => {
		const env = clientEnv();
		const d = deps(
			reply(
				[
					"### Unmask",
					"unmasked on https://x.test until 12:00 (approved in the browser)",
					"### Result",
					"line 1",
					"",
					"prefix ### Page",
					"line 3",
					"### Page",
					"- Page URL: https://x.test/?token=zzzzzzzzzzzz",
				].join("\n"),
			),
		);
		expect(await runExt(["--ext", "--raw", "eval", "document.body.innerText"], env, d.value)).toBe(0);
		expect(env.stdout).toEqual(["line 1\n\nprefix ### Page\nline 3"]);
		expect(env.stdout.join("\n")).not.toContain("### Result");
		expect(env.stdout.join("\n")).not.toContain("### Unmask");
		expect(env.stdout.join("\n")).not.toContain("Page URL");
		expect(env.stdout.join("\n")).not.toContain("zzzzzzzzzzzz");
	});

	test("prints a reply with no ### Result heading whole", async () => {
		const text = ["### Page", "- Page URL: https://x.test/", "### Snapshot", "- button \"Search\""].join("\n");
		const env = clientEnv();
		expect(await runExt(["--ext", "--raw", "snapshot"], env, deps(reply(text)).value)).toBe(0);
		expect(env.stdout).toEqual([text]);
	});

	test("keeps a selection that holds a ### Result line whole", async () => {
		const text = ["### Page", "- Page URL: https://x.test/", "### Selection", "before", "### Result", "after"].join("\n");
		const env = clientEnv();
		expect(await runExt(["--ext", "--raw", "selection"], env, deps(reply(text)).value)).toBe(0);
		expect(env.stdout).toEqual([text]);
	});

	test("keeps headings inside the value and drops only the closing page status", async () => {
		const value = ["intro", "### Details", "more", "### Page", "not a page status", "### Result", "end"].join("\n");
		const env = clientEnv();
		const text = `### Result\n${value}\n### Page\n- Page URL: https://x.test/\n- Page Title: Cats`;
		expect(await runExt(["--ext", "--raw", "eval", "x"], env, deps(reply(text)).value)).toBe(0);
		expect(env.stdout).toEqual([value]);
	});

	test("keeps the fixed hidden text of a PHI reply and drops its closing page status", async () => {
		const text = "### Result\nclicked button (name hidden: PHI site)\n### Page\n- Page URL: https://chart.phi.test\n- Page Title: (hidden: PHI site)";
		const env = clientEnv();
		expect(await runExt(["--ext", "--raw", "click", "e1"], env, deps(reply(text)).value)).toBe(0);
		expect(env.stdout).toEqual(["clicked button (name hidden: PHI site)"]);
	});

	test("prints nothing when the result section is empty", async () => {
		const env = clientEnv();
		const d = deps(reply("### Result\n### Page\n- Page URL: https://x.test/"));
		expect(await runExt(["--ext", "--raw", "eval", "undefined"], env, d.value)).toBe(0);
		expect(env.stdout).toEqual([""]);
	});

	test("prints nothing for a bare ### Result heading", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "--raw", "eval", "undefined"], env, deps(reply("### Result")).value)).toBe(0);
		expect(env.stdout).toEqual([""]);
	});

	test("leaves the ### Result heading in place without --raw", async () => {
		const env = clientEnv();
		expect(await runExt(["--ext", "eval", "document.title"], env, deps(reply('### Result\n"Cat photos"')).value)).toBe(0);
		expect(env.stdout).toEqual(['### Result\n"Cat photos"']);
	});

	test("prints only the result line of a non-eval verb and drops the page status", async () => {
		const env = clientEnv();
		const d = deps(
			reply(["### Result", 'clicked button "Go"', "### Page", "- Page URL: https://x.test/", "- Page Title: Cats"].join("\n")),
		);
		expect(await runExt(["--ext", "--raw", "click", "e4"], env, d.value)).toBe(0);
		expect(env.stdout).toEqual(['clicked button "Go"']);
		expect(d.sent[0]?.request).toEqual({ verb: "click", target: "e4" });
	});

	test("still redacts a secret inside the raw value", async () => {
		const env = clientEnv();
		const d = deps(reply("### Result\ntoken ghp_abcdefghijklmnopqrstuvwxyz0123456789\n### Page\n- Page URL: https://x.test/"));
		expect(await runExt(["--ext", "--raw", "eval", "document.title"], env, d.value)).toBe(0);
		expect(env.stdout.join("\n")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
		expect(env.stdout.join("\n")).not.toContain("### Page");
		expect(env.stdout.join("\n")).toContain("token");
	});

	test("saves a screenshot and prints only its link", async () => {
		const env = clientEnv();
		const d = deps(() => ({
			ok: true,
			data: { text: "### Page\n- Page URL: https://x.test/", image: "data:image/jpeg;base64,/9j/4AAQ" },
		}));
		expect(await runExt(["--ext", "--raw", "screenshot"], env, d.value)).toBe(0);
		const out = env.stdout.join("\n");
		expect(out).not.toContain("### ");
		const file = out.match(/^- \[Screenshot of visible tab\]\(([^)]+)\)$/)?.[1];
		expect(file).toBeDefined();
		expect(file!.startsWith(scratch.dir)).toBe(true);
		expect(readFileSync(file!)).toEqual(Buffer.from("/9j/4AAQ", "base64"));
	});

	test("sends an eval error to stderr and prints no value", async () => {
		const env = clientEnv();
		const d = deps(() => ({ ok: false, error: "pw --ext: example.test is not on this session's allowed sites; eval did not run." }));
		expect(await runExt(["--ext", "--raw", "eval", "document.title"], env, d.value)).toBe(1);
		expect(env.stdout).toEqual([]);
		expect(env.stderr).toEqual(["pw --ext: example.test is not on this session's allowed sites; eval did not run."]);
	});

	test("documents --raw in help and still prints help when --raw is also set", async () => {
		for (const argv of [
			["--ext", "--help"],
			["--ext", "--raw", "--help"],
			["--raw", "--help", "eval"],
		]) {
			const env = clientEnv();
			const d = deps(() => ({ ok: true, data: { text: "should not run" } }));
			expect(await runExt(argv, env, d.value)).toBe(0);
			const help = env.stdout.join("\n");
			expect(help).toContain("Usage: dg pw --ext [--session <id>] [--tab <id>] [--raw] <verb> [args]");
			expect(help).toContain("--raw prints only the result value");
			expect(help).toContain("eval <expression>");
			expect(help).toContain("--raw prints only the value");
			expect(d.sent).toEqual([]);
			expect(env.stderr).toEqual([]);
		}
	});

	test("main routes --ext --raw eval to the extension and prints the value", async () => {
		const env = clientEnv();
		const d = deps(reply('### Result\n"Cat photos"\n### Page\n- Page URL: https://x.test/\n- Page Title: Cats'));
		expect(await main(["--ext", "--raw", "eval", "document.title"], env, undefined, async () => true, d.value)).toBe(0);
		expect(env.stdout).toEqual(['"Cat photos"']);
		expect(d.sent[0]?.request).toEqual({ verb: "eval", expression: "document.title" });
	});
});
