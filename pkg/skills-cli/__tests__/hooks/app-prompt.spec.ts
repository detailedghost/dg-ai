import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	APP_PROMPT_MARKER_MAX_AGE_MS,
	type AppPromptAdapter,
	type AppPromptState,
	appPromptAdapters,
	appPromptOffer,
	appPromptReady,
} from "../../src/hooks/app-prompt";
import { remoteApproveHook } from "../../src/hooks/defs/pw-remote-approve";
import { hooksScratchDir } from "../../src/hooks/run";
import { scratchFixtures } from "../git-repo-fixtures";
import { stubContext } from "./hook-fixtures";

const SITE = "https://example.org";
const CODE = "ABCD-EFGH";
const NO_PROMPT =
	"This command did not pass an installed approval prompt. Use the link from remote-ask.";
const WARNING =
	"Warning: dg cannot see every Codex setting. If an AI reviewer answers approval prompts in this session, no person sees this request. Use the link when you are not sure.";

const fixtures = scratchFixtures();
let home: string;
let scratch: string;
let env: Record<string, string | undefined>;

beforeEach(() => {
	home = fixtures.tmp("app-prompt-home-");
	scratch = fixtures.tmp("app-prompt-scratch-");
	env = { HOME: home, AI_SCRATCH_DIR: scratch, PATH: "/usr/bin:/bin" };
});
afterEach(() => fixtures.cleanup());

function fake(
	app: string,
	state: AppPromptState = { kind: "ready" },
): AppPromptAdapter {
	return {
		app,
		hookId: `pw-remote-approve-${app}`,
		add: async () => {},
		check: () => {},
		remove: async () => false,
		state: () => state,
	};
}

function io(extra: AppPromptAdapter[] = []) {
	return { env, home, extraAppPrompts: extra };
}

async function plant(app: string, site = SITE, code = CODE) {
	const dir = hooksScratchDir(env);
	await remoteApproveHook(app, "permission")(
		{ tool_name: "Bash", tool_input: { command: `dg pw --ext remote-approve ${site} ${code}` } },
		stubContext(dir),
	);
	return join(
		dir,
		`pw-remote-approve.${createHash("sha256").update(`${site}\n${code}`).digest("hex")}`,
	);
}

describe("appPromptAdapters", () => {
	test("gives the built-in apps and each hookId", () => {
		const adapters = appPromptAdapters(io());
		expect(adapters.map((a) => a.app).sort()).toEqual(["claude", "codex", "qwen"]);
		for (const a of adapters) expect(a.hookId).toBe(`pw-remote-approve-${a.app}`);
	});

	test("adds the extra adapters", () => {
		expect(appPromptAdapters(io([fake("fake")])).map((a) => a.app)).toContain("fake");
	});

	test("state is one of the four kinds with a clean shape", () => {
		for (const a of appPromptAdapters(io())) {
			const state = a.state();
			expect(["ready", "missing", "refused", "unverified"]).toContain(state.kind);
			expect(Object.keys(state).sort()).toEqual(
				state.kind === "refused"
					? ["kind", "text"]
					: state.kind === "unverified"
						? ["kind", "warning"]
						: ["kind"],
			);
		}
	});
});

describe("hooksScratchDir", () => {
	test("is the folder the hook writes to, with the root set", async () => {
		const file = await plant("fake");
		expect(file.startsWith(`${hooksScratchDir(env)}/`)).toBe(true);
		expect(existsSync(file)).toBe(true);
	});

	test("is under /tmp/ai with the root absent", () => {
		expect(hooksScratchDir({ HOME: home })).toBe("/tmp/ai/hooks");
	});
});

describe("appPromptReady", () => {
	test("a fake adapter and its hook pass with no other edit", async () => {
		await plant("fake");
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({
			ok: true,
			app: "fake",
		});
	});

	test("an unverified adapter gives ok with its warning", async () => {
		await plant("fake");
		expect(
			appPromptReady(io([fake("fake", { kind: "unverified", warning: WARNING })]), {
				site: SITE,
				code: CODE,
			}),
		).toEqual({ ok: true, app: "fake", warning: WARNING });
	});

	test.skipIf(process.platform === "win32")("a pipe as the marker is refused and does not wait", async () => {
		const file = await plant("fake");
		rmSync(file);
		expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0);
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({ ok: false, text: NO_PROMPT });
	});

	test.skipIf(process.platform === "win32")("a symlink as the marker is refused", async () => {
		const file = await plant("fake");
		const target = join(home, "marker");
		renameSync(file, target);
		symlinkSync(target, file);
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({ ok: false, text: NO_PROMPT });
	});

	test("a refused adapter gives its text", async () => {
		await plant("fake");
		expect(
			appPromptReady(io([fake("fake", { kind: "refused", text: "no" })]), { site: SITE, code: CODE }),
		).toEqual({ ok: false, text: "no" });
	});

	test("a missing adapter gives the no-prompt text", async () => {
		await plant("fake");
		expect(
			appPromptReady(io([fake("fake", { kind: "missing" })]), { site: SITE, code: CODE }),
		).toEqual({ ok: false, text: NO_PROMPT });
	});

	test("no marker gives the no-prompt text, also with agent variables set", () => {
		env = { ...env, CLAUDECODE: "1", CODEX_HOME: "/x", GEMINI_CLI: "1", GROK_HOOK_EVENT: "x" };
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
	});

	test("a marker older than the limit gives the no-prompt text and is deleted", async () => {
		const file = await plant("fake");
		const old = new Date(Date.now() - APP_PROMPT_MARKER_MAX_AGE_MS - 5_000);
		utimesSync(file, old, old);
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
		expect(existsSync(file)).toBe(false);
	});

	test("a marker from the future gives the no-prompt text and is deleted", async () => {
		const file = await plant("fake");
		const ahead = new Date(Date.now() + 60_000);
		utimesSync(file, ahead, ahead);
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
		expect(existsSync(file)).toBe(false);
	});

	test("the age limit is ten minutes", () => {
		expect(APP_PROMPT_MARKER_MAX_AGE_MS).toBe(600000);
	});

	test("a marker is used one time", async () => {
		await plant("fake");
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE }).ok).toBe(true);
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
	});

	test("a marker for another site or code does not serve", async () => {
		await plant("fake");
		const adapters = io([fake("fake")]);
		expect(appPromptReady(adapters, { site: "https://other.example", code: CODE }).ok).toBe(false);
		expect(appPromptReady(adapters, { site: SITE, code: "ZZZZ-ZZZZ" }).ok).toBe(false);
		expect(appPromptReady(adapters, { site: SITE, code: CODE }).ok).toBe(true);
	});

	test("a marker that names an app with no adapter gives the no-prompt text", async () => {
		await plant("grok");
		expect(appPromptReady(io(), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
	});

	test("a marker that is not valid JSON gives the no-prompt text and never throws", async () => {
		const file = await plant("fake");
		writeFileSync(file, "{not json");
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
		expect(existsSync(file)).toBe(false);
	});

	test("a marker whose JSON names another site gives the no-prompt text", async () => {
		const file = await plant("fake");
		writeFileSync(file, JSON.stringify({ app: "fake", site: "https://x.example", code: CODE }));
		expect(appPromptReady(io([fake("fake")]), { site: SITE, code: CODE }).ok).toBe(false);
	});

	test("the marker is deleted when the adapter refuses", async () => {
		const file = await plant("fake");
		appPromptReady(io([fake("fake", { kind: "refused", text: "no" })]), { site: SITE, code: CODE });
		expect(existsSync(file)).toBe(false);
	});

	test("a scratch folder that cannot be made gives the no-prompt text", () => {
		const blocker = join(scratch, "blocker");
		writeFileSync(blocker, "");
		env = { ...env, AI_SCRATCH_DIR: blocker };
		expect(appPromptReady(io(), { site: SITE, code: CODE })).toEqual({
			ok: false,
			text: NO_PROMPT,
		});
	});

	test("the marker folder holds no leftovers", async () => {
		await plant("fake");
		appPromptReady(io([fake("fake")]), { site: SITE, code: CODE });
		expect(readdirSync(hooksScratchDir(env))).toEqual([]);
	});
});

describe("appPromptOffer", () => {
	test("lists ready and unverified adapters as app and warning only", () => {
		const offer = appPromptOffer(
			io([
				fake("a"),
				fake("b", { kind: "unverified", warning: WARNING }),
				fake("c", { kind: "missing" }),
				fake("d", { kind: "refused", text: "no" }),
			]),
		);
		expect(offer).toEqual([{ app: "a" }, { app: "b", warning: WARNING }]);
	});

	test("an empty home offers nothing", () => {
		expect(appPromptOffer(io())).toEqual([]);
	});
});

describe("independence", () => {
	test("app-prompt.ts and the hook import nothing from the extension or the approval format", async () => {
		for (const file of ["app-prompt.ts", "defs/pw-remote-approve.ts"]) {
			const text = await Bun.file(join(import.meta.dir, "..", "..", "src", "hooks", file)).text();
			expect(text).not.toMatch(/pkg\/extension|remote-approval-format/);
			expect(text).not.toMatch(/process\.env|CLAUDECODE|GROK_HOOK_EVENT|GEMINI_CLI/);
			if (file !== "app-prompt.ts") expect(text).not.toContain("CODEX_HOME");
		}
	});
});
