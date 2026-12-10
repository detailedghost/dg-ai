import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	activitySeconds,
	chooseSessionName,
	discoverAgents,
	fallbackHandle,
	slugDropsText,
	slugHandle,
	tailLines,
	type AgentRuntime,
	type NameSeams,
} from "../pkg/dg-agent/src/phone/names";

const NOW = 1_800_000_000;
const ROOT = "@ROOT@";
const HOUR = 3600;

type VirtualFile = { path: string; content?: string; pad?: number; symlinkTo?: string; mtime?: number };
type DaemonRow = { id: string; cwd: string; agent_identity: string | null; state: string; friendly_name?: string | null };
type Scenario = {
	name: string;
	now?: number;
	env?: Record<string, string>;
	sessionId?: string;
	files?: VirtualFile[];
	daemon?: { columns: "full" | "no-friendly" | "missing"; rows: DaemonRow[] };
	cwd?: string;
};

const j = (value: unknown): string => JSON.stringify(value);
const claudeFile = (id: string, fields: Record<string, unknown>, mtime = NOW - HOUR): VirtualFile => ({
	path: `home/.claude/sessions/${id}.json`,
	content: j({ id, ...fields }),
	mtime,
});
const codexIndex = (...rows: Record<string, unknown>[]): VirtualFile => ({
	path: "home/.codex/session_index.jsonl",
	content: `${rows.map(j).join("\n")}\n`,
});
const grokFile = (name: string, fields: Record<string, unknown>, mtime = NOW - HOUR): VirtualFile => ({
	path: `home/.grok/agents/${name}.json`,
	content: j(fields),
	mtime,
});
const dgFile = (id: string, identity: unknown, cwd = `${ROOT}/work`, mtime = NOW - HOUR): VirtualFile => ({
	path: `dg/sessions/${id}.json`,
	content: j({ sessionId: id, token: "t", cwd, agentIdentity: identity }),
	mtime,
});

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
const COLLATION_PAIRS: [string, string][] = [
	["a b", "a-b"],
	["a-b", "ab"],
	["aB", "Ab"],
	["Ab", "aB"],
	["alpha", "Beta"],
	["Beta", "alpha"],
	["abc", "ab"],
	["", "a"],
	["a", ""],
	["", ""],
	["Zed", "zed"],
	["x1", "x10"],
	["x2", "x10"],
];

const SLUG_INPUTS: (string | undefined)[] = [
	undefined,
	"",
	"   ",
	"Agent",
	"DEFAULT",
	" default ",
	"Release Captain",
	"  Mixed CASE  Name ",
	"--dashes--",
	"a--b",
	"a_b",
	"x".repeat(32),
	"x".repeat(33),
	`${"x".repeat(31)}-y`,
	`${"x".repeat(31)} y`,
	"\u00e9",
	"Caf\u00e9",
	"\u0130stanbul",
	"\u212aelvin",
	"tab\tname",
	"\u00a0nbsp\u00a0",
	"\ufefffeff\ufeff",
	"\u0085nel\u0085",
	"\u2028ls\u2029",
	"\u180emongol\u180e",
	"1st",
	"-lead",
	"\u65e5\u672c\u8a9e",
];

const SEPARATOR_INPUTS = ["a b", "a  b", "!!foo", "foo!!", "Caf\u00e9", "x".repeat(40), "a\u2003b"];

const FALLBACK_CASES: { runtime: AgentRuntime; id: string | undefined; used: string[] }[] = [
	{ runtime: "codex", id: "019a3f2c-1111-7abc", used: [] },
	{ runtime: "codex", id: "019a3f2c-1111-7abc", used: ["codex-019a3f2c1111"] },
	{ runtime: "codex", id: "019a3f2c-1111-7abc", used: ["codex-019a3f2c1111", "codex-019a3f2c11117"] },
	{ runtime: "claude", id: "abc", used: [] },
	{ runtime: "claude", id: "ABCD", used: [] },
	{ runtime: "grok", id: undefined, used: [] },
	{ runtime: "grok", id: "  ", used: [] },
	{ runtime: "dg", id: "!!!!!!", used: [] },
	{ runtime: "codex", id: "x".repeat(40), used: [] },
	{ runtime: "codex", id: "x".repeat(40), used: [`codex-${"x".repeat(12)}`] },
];

type ChooseInput = Parameters<typeof chooseSessionName>[0];
const CHOOSE_CASES: ChooseInput[] = [
	{ runtime: "claude", id: "s1", titles: ["Release Captain"] },
	{ runtime: "claude", id: "s1", titles: ["agent", "Real Title"] },
	{ runtime: "claude", id: "s1", titles: [undefined, "  "], label: "ship it" },
	{ runtime: "claude", id: "s1abcd", titles: ["one two three four five six seven"], prompt: "x" },
	{ runtime: "claude", id: "s1abcd", label: "fix the failing build please", prompt: "fix the failing build please now" },
	{ runtime: "claude", id: "s1abcd", label: "fix the failing", prompt: "fix the failing build please now" },
	{ runtime: "claude", id: "s1abcd", label: "fix the", prompt: "fix the failing build please now" },
	{ runtime: "claude", id: "s1abcd", label: "default" },
	{ runtime: "claude", id: "s1abcd", label: "Agent", titles: ["default"] },
	{ runtime: "codex", id: "019a3f2c-1111", label: "continue", bareWordIsPrompt: true },
	{ runtime: "codex", id: "019a3f2c-1111", label: "Continue", bareWordIsPrompt: true },
	{ runtime: "codex", id: "019a3f2c-1111", label: "continue", bareWordIsPrompt: false },
	{ runtime: "codex", id: "019a3f2c-1111", label: "caf\u00e9 au lait" },
	{ runtime: "codex", id: "019a3f2c-1111", label: "x".repeat(40) },
	{ runtime: "grok", id: undefined, label: "continue", bareWordIsPrompt: true },
	{ runtime: "grok", id: "zz", label: "continue", bareWordIsPrompt: true },
	{ runtime: "dg", titles: [], label: undefined },
];

const ACTIVITY_VALUES: unknown[] = [
	0,
	-5,
	1,
	1.9,
	9_999_999_999,
	10_000_000_000,
	10_000_000_001,
	1_800_000_000_123,
	1_800_000_000.7,
	1e21,
	"2026-01-01T00:00:00Z",
	"2026-01-01T00:00:00z",
	"2026-01-01t00:00:00Z",
	"2026-01-01 00:00:00Z",
	"2026-01-01T00:00:00.5Z",
	"2026-01-01T00:00:00.123456Z",
	"2026-01-01T00:00Z",
	"2026-01-01",
	"2026-01",
	"2026",
	"2026-01-01T00:00:00+02:00",
	"2026-01-01T00:00:00-0530",
	"2026-01-01T24:00:00Z",
	"2026-02-30T00:00:00Z",
	"2026-13-01",
	"2026-01-01T00:00:60Z",
	"2026-01-01T00:00:00+24:00",
	"  2026-01-01T00:00:00Z  ",
	"1970-01-01T00:00:00Z",
	"1969-12-31T23:59:59Z",
	"",
	"   ",
	"not a time",
	null,
	true,
	{},
	[],
];

const TAIL_CASES: { text: string; max: number }[] = [
	{ text: "a\nb\nc\n", max: 2 },
	{ text: "a\r\nb\r\n\r\n  \r\nc", max: 5 },
	{ text: "a\nb", max: 0 },
	{ text: "a\nb", max: -1 },
	{ text: "\n\n", max: 3 },
	{ text: "x\u2028y\nz", max: 3 },
	{ text: "a\rb\nc\r", max: 5 },
];

function rulesFile() {
	return {
		source: "slugHandle, slugDropsText, fallbackHandle, chooseSessionName, activitySeconds, tailLines and String.prototype.localeCompare from pkg/dg-agent/src/phone/names.ts under Bun",
		slug: SLUG_INPUTS.map((input) => ({ input: input ?? null, handle: slugHandle(input) ?? null })),
		slugDrops: SEPARATOR_INPUTS.map((name) => {
			const handle = slugHandle(name) ?? null;
			return { name, handle, drops: handle === null ? null : slugDropsText(name, handle) };
		}),
		fallback: FALLBACK_CASES.map((item) => ({ ...item, handle: fallbackHandle(item.runtime, item.id, new Set(item.used)) ?? null })),
		choose: CHOOSE_CASES.map((input) => ({ input, name: chooseSessionName(input) ?? null })),
		activity: ACTIVITY_VALUES.map((value) => ({ value, seconds: activitySeconds(value) ?? null })),
		tail: TAIL_CASES.map((item) => ({ ...item, lines: tailLines(item.text, item.max) })),
		asciiOrder: [...ASCII].sort((left, right) => left.localeCompare(right)).join(""),
		collation: COLLATION_PAIRS.map(([left, right]) => ({ left, right, sign: Math.sign(left.localeCompare(right)) })),
	};
}

const SCENARIOS: Scenario[] = [
	{ name: "empty machine" },
	{
		name: "claude current session with a custom title",
		env: { CLAUDE_CODE_SESSION_ID: "c-1" },
		files: [claudeFile("c-1", { customTitle: "Release Captain", summary: "ignored" }), claudeFile("c-2", { summary: "Docs Pass" })],
	},
	{
		name: "claude session id from the older variable",
		env: { CLAUDE_SESSION_ID: "c-2" },
		files: [claudeFile("c-1", { name: "alpha" }), claudeFile("c-2", { name: "beta" })],
	},
	{
		name: "claude CLAUDE_CONFIG_DIR absolute and relative",
		env: { CLAUDE_CONFIG_DIR: `${ROOT}/claude-config` },
		files: [
			{ path: "claude-config/sessions/a.json", content: j({ id: "a", name: "from-config" }), mtime: NOW - HOUR },
			claudeFile("home-one", { name: "from-home" }),
		],
	},
	{
		name: "claude relative CLAUDE_CONFIG_DIR is ignored",
		env: { CLAUDE_CONFIG_DIR: "relative/config" },
		files: [claudeFile("home-one", { name: "from-home" })],
	},
	{
		name: "claude prompt-like name falls back to the session id",
		env: {},
		files: [claudeFile("sess-abcdef123456789", { name: "please fix the broken build in packages", prompt: "please fix the broken build in packages today" })],
	},
	{
		name: "claude record without an id uses the process session id for the fallback",
		env: { CLAUDE_CODE_SESSION_ID: "proc-session-77" },
		files: [{ path: "home/.claude/sessions/x.json", content: j({ name: "a long prompt like label that is too wordy for title", prompt: "a long prompt like label that is too wordy for title x" }), mtime: NOW - HOUR }],
	},
	{
		name: "claude stale session is dropped unless current",
		env: { CLAUDE_CODE_SESSION_ID: "old-current" },
		files: [
			claudeFile("old-current", { name: "veteran" }, NOW - 40 * HOUR),
			claudeFile("old-other", { name: "forgotten" }, NOW - 40 * HOUR),
			claudeFile("edge", { name: "edge-in" }, NOW - 24 * HOUR),
			claudeFile("edge-out", { name: "edge-out" }, NOW - 24 * HOUR - 1),
		],
	},
	{
		name: "claude activity from updatedAt beats the file mtime",
		files: [claudeFile("a", { name: "newer", updatedAt: NOW - 5 }, NOW - 30 * HOUR), claudeFile("b", { name: "older", updated_at: "2026-01-01T00:00:00Z" }, NOW - 10)],
	},
	{
		name: "claude activity from lastActivity in milliseconds",
		files: [claudeFile("a", { name: "ms-clock", lastActivity: (NOW - 20) * 1000 }, NOW - 30 * HOUR)],
	},
	{
		name: "claude files that must be skipped",
		files: [
			{ path: "home/.claude/sessions/bad.json", content: "{not json", mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/bom.json", content: `\ufeff${j({ id: "bom", name: "bom-name" })}`, mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/array.json", content: "[1,2]", mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/big.json", content: j({ id: "big", name: "too-big" }), pad: 65_537, mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/exact.json", content: j({ id: "exact", name: "exact-size" }), pad: 65_536, mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/notes.txt", content: j({ id: "txt", name: "wrong-ext" }), mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/link.json", symlinkTo: "home/.claude/sessions/exact.json" },
			{ path: "home/.claude/sessions/nested/deep/er/est/est/five.json", content: j({ id: "five", name: "too-deep" }), mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/nested/deep/er/est/four.json", content: j({ id: "four", name: "depth-four" }), mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/nested/ok.json", content: j({ id: "ok", name: "nested-ok" }), mtime: NOW - HOUR },
		],
	},
	{
		name: "claude duplicate keys keep the last",
		files: [{ path: "home/.claude/sessions/dup.json", content: '{"id":"dup","name":"first","name":"second"}', mtime: NOW - HOUR }],
	},
	{
		name: "claude handle clash goes to the newer session",
		files: [claudeFile("a", { name: "Shared Name" }, NOW - 100), claudeFile("b", { name: "shared-name" }, NOW - 50)],
	},
	{
		name: "claude names that differ only in case order by the collator",
		files: [claudeFile("a", { name: "beta one" }, NOW - 100), claudeFile("b", { name: "Alpha One" }, NOW - 100), claudeFile("c", { name: "alpha one" }, NOW - 100)],
	},
	{
		name: "codex index with an appended row and a stale row",
		env: { CODEX_THREAD_ID: "t-2" },
		files: [
			codexIndex(
				{ id: "t-1", thread_name: "Docs Pass", updated_at: "2026-01-01T00:00:00Z" },
				{ id: "t-2", thread_name: "Build Bot", updated_at: NOW - 60 },
				{ id: "t-2", thread_name: "Build Bot Two", updated_at: NOW - 30 },
				{ id: "t-3", title: "Old Work", updated_at: NOW - 48 * HOUR },
				{ id: "t-4", thread_name: "continue", preview: "continue with the refactor of the parser", updated_at: NOW - HOUR },
			),
		],
	},
	{
		name: "codex CODEX_HOME absolute",
		env: { CODEX_HOME: `${ROOT}/codex-home` },
		files: [{ path: "codex-home/session_index.jsonl", content: `${j({ id: "z", thread_name: "Zed Agent", updated_at: NOW - 5 })}\n` }, codexIndex({ id: "h", thread_name: "from-home" })],
	},
	{
		name: "codex malformed lines and CRLF",
		files: [
			{
				path: "home/.codex/session_index.jsonl",
				content: `${j({ id: "a", thread_name: "Line One", updated_at: NOW - 5 })}\r\nnot json\r\n\r\n  \r\n${j({ id: "b", title: "Line Two", updated_at: NOW - 6 })}`,
			},
		],
	},
	{
		name: "codex rows beyond the 500 line tail are not read",
		files: [
			{
				path: "home/.codex/session_index.jsonl",
				content: `${Array.from({ length: 502 }, (_, i) => j({ id: `t${i}`, title: `Agent ${String(i).padStart(3, "0")}`, updated_at: i < 2 || i > 498 ? NOW - 10 : NOW - 48 * HOUR })).join("\n")}\n`,
			},
		],
	},
	{
		name: "codex index over the size cap is ignored",
		files: [{ path: "home/.codex/session_index.jsonl", content: `${j({ id: "a", title: "Hidden" })}\n`, pad: 1_048_577 }],
	},
	{
		name: "codex rows without an id stay separate",
		files: [codexIndex({ title: "No Id One", updated_at: NOW - 5 }, { title: "No Id Two", updated_at: NOW - 6 }, { id: "", title: "Empty Id", updated_at: NOW - 7 })],
	},
	{
		name: "codex same id with equal times keeps the later row",
		files: [codexIndex({ id: "a", title: "First Take", updated_at: NOW - 5 }, { id: "a", title: "Second Take", updated_at: NOW - 5 })],
	},
	{
		name: "codex later row without a time loses to an earlier timed row",
		files: [codexIndex({ id: "a", title: "Timed Row", updated_at: NOW - 5 }, { id: "a", title: "Untimed Row" })],
	},
	{
		name: "grok environment names and agent files",
		env: { GROK_AGENT_NAME: "Warren", GROK_BOT_NAME: "Warren" },
		files: [grokFile("w", { name: "Warren" }), grokFile("o", { name: "Other Bot", updatedAt: NOW - 20 }), grokFile("n", { title: "Titled", name: "ignored name" })],
	},
	{
		name: "grok bot name only is current",
		env: { GROK_BOT_NAME: "Botty" },
		files: [grokFile("b", { name: "Botty" }), grokFile("c", { name: "Second" })],
	},
	{
		name: "grok agent and bot both set",
		env: { GROK_AGENT_NAME: "Agent Smith", GROK_BOT_NAME: "Bot Jones" },
		files: [],
	},
	{
		name: "grok GROK_HOME absolute and file id fallback",
		env: { GROK_HOME: `${ROOT}/grok-home` },
		files: [{ path: "grok-home/agents/idle-agent-id.json", content: j({ name: "continue the long running migration work for me", prompt: "continue the long running migration work for me now" }), mtime: NOW - HOUR }],
	},
	{
		name: "dg session files name the sessions",
		sessionId: "d-2",
		files: [dgFile("d-1", "alpha-agent"), dgFile("d-2", "beta-agent"), dgFile("d-3", "agent"), dgFile("d-4", 12)],
	},
	{
		name: "dg sole session by working directory is current",
		cwd: "work",
		files: [dgFile("d-1", "alpha-agent", `${ROOT}/work`), dgFile("d-2", "beta-agent", `${ROOT}/elsewhere`)],
	},
	{
		name: "dg two sessions in the working directory pick none",
		cwd: "work",
		files: [dgFile("d-1", "alpha-agent", `${ROOT}/work`), dgFile("d-2", "beta-agent", `${ROOT}/work`)],
	},
	{
		name: "dg session cwd reached through a symlink",
		cwd: "work",
		files: [{ path: "linked", symlinkTo: "work" }, dgFile("d-1", "alpha-agent", `${ROOT}/linked`)],
	},
	{
		name: "dg stale file session dropped unless current",
		sessionId: "d-1",
		files: [dgFile("d-1", "old-current", `${ROOT}/work`, NOW - 50 * HOUR), dgFile("d-2", "old-other", `${ROOT}/work`, NOW - 50 * HOUR)],
	},
	{
		name: "dg daemon rows add sessions with no file",
		files: [dgFile("d-1", "from-file")],
		daemon: {
			columns: "full",
			rows: [
				{ id: "d-1", cwd: "/x", agent_identity: "dup-of-file", state: "active", friendly_name: "dup" },
				{ id: "d-9", cwd: "/x", agent_identity: "from-db", state: "active", friendly_name: null },
				{ id: "d-8", cwd: "/x", agent_identity: "gone", state: "stopped" },
				{ id: "d-7", cwd: "/x", agent_identity: null, state: "active" },
			],
		},
	},
	{
		name: "dg daemon table without friendly_name",
		daemon: { columns: "no-friendly", rows: [{ id: "d-9", cwd: "/x", agent_identity: "from-db", state: "active" }] },
	},
	{
		name: "dg daemon table missing the identity columns",
		daemon: { columns: "missing", rows: [{ id: "d-9", cwd: "/x", agent_identity: "ignored", state: "active" }] },
	},
	{
		name: "dg identity claims a handle before a stale claude title",
		sessionId: "d-1",
		files: [dgFile("d-1", "shared-name"), claudeFile("c-1", { name: "Shared Name" }, NOW - 100)],
	},
	{
		name: "claude fallback handle skips a taken handle",
		files: [
			claudeFile("abcdef012345-x", { name: "a prompt style label that has too many words for a title", prompt: "a prompt style label that has too many words for a title and more" }, NOW - 10),
			claudeFile("abcdef012345-y", { name: "another prompt style label with far too many words in it", prompt: "another prompt style label with far too many words in it as well" }, NOW - 20),
		],
	},
	{
		name: "lone surrogate escapes in names and keys",
		sessionId: "d-1",
		files: [
			{ path: "home/.claude/sessions/s1.json", content: '{"id":"s1","name":"Ada\\ud83d"}', mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/s2.json", content: '{"\\ud83d":1,"id":"s2","name":"keyed"}', mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/s3.json", content: '{"id":"s3","name":"pair \\ud83d\\ude00 ok"}', mtime: NOW - HOUR },
			{ path: "home/.claude/sessions/s4.json", content: '{"id":"s4","name":"low\\ude00 half"}', mtime: NOW - HOUR },
			{ path: "home/.codex/session_index.jsonl", content: `${'{"id":"t1","thread_name":"Bob\\ud83d Bot","updated_at":' + (NOW - 5) + "}"}\n${j({ id: "t2", thread_name: "Fine Row", updated_at: NOW - 6 })}\n` },
			{ path: "home/.grok/agents/g1.json", content: '{"name":"Grok\\ud83d One"}', mtime: NOW - HOUR },
			{ path: "dg/sessions/d-1.json", content: '{"sessionId":"d-1","token":"t","cwd":"@ROOT@/work","agentIdentity":"dg\\ud83dagent"}', mtime: NOW - HOUR },
			{ path: "dg/sessions/d-2.json", content: '{"sessionId":"d-2","token":"t","cwd":"@ROOT@/work","agentIdentity":"plain-dg"}', mtime: NOW - HOUR },
		],
	},
	{
		name: "mixed runtimes cap per handle across runtimes",
		env: { CLAUDE_CODE_SESSION_ID: "c-1", CODEX_THREAD_ID: "t-1", GROK_AGENT_NAME: "Groky" },
		files: [
			claudeFile("c-1", { name: "Team Lead" }),
			codexIndex({ id: "t-1", thread_name: "Team Lead", updated_at: NOW - 5 }, { id: "t-2", thread_name: "Reviewer", updated_at: NOW - 6 }),
			grokFile("g", { name: "Scribe" }),
			dgFile("d-1", "Team Lead"),
		],
	},
];

async function capture(scenario: Scenario) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "phone-names-")));
	const previous = process.cwd();
	try {
		const resolve = (text: string): string => text.replaceAll(ROOT, root);
		for (const file of scenario.files ?? []) {
			const path = join(root, file.path);
			mkdirSync(dirname(path), { recursive: true });
			if (file.symlinkTo !== undefined) {
				symlinkSync(join(root, file.symlinkTo), path);
				continue;
			}
			let content = resolve(file.content ?? "");
			if (file.pad !== undefined) content = content.padEnd(file.pad, " ");
			writeFileSync(path, content);
			if (file.mtime !== undefined) utimesSync(path, file.mtime, file.mtime);
		}
		mkdirSync(join(root, "work"), { recursive: true });
		mkdirSync(join(root, "home"), { recursive: true });
		const daemonDb = join(root, "dg", "daemon.db");
		if (scenario.daemon) {
			mkdirSync(dirname(daemonDb), { recursive: true });
			const db = new Database(daemonDb, { strict: true });
			const columns =
				scenario.daemon.columns === "full"
					? "id TEXT, cwd TEXT, agent_identity TEXT, state TEXT, friendly_name TEXT"
					: scenario.daemon.columns === "no-friendly"
						? "id TEXT, cwd TEXT, agent_identity TEXT, state TEXT"
						: "id TEXT, state TEXT";
			db.run(`CREATE TABLE sessions (${columns})`);
			for (const row of scenario.daemon.rows) {
				if (scenario.daemon.columns === "full") {
					db.query("INSERT INTO sessions VALUES ($id, $cwd, $agent, $state, $friendly)").run({
						id: row.id,
						cwd: row.cwd,
						agent: row.agent_identity,
						state: row.state,
						friendly: row.friendly_name ?? null,
					});
				} else if (scenario.daemon.columns === "no-friendly") {
					db.query("INSERT INTO sessions VALUES ($id, $cwd, $agent, $state)").run({ id: row.id, cwd: row.cwd, agent: row.agent_identity, state: row.state });
				} else {
					db.query("INSERT INTO sessions VALUES ($id, $state)").run({ id: row.id, state: row.state });
				}
			}
			db.close();
		}
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(scenario.env ?? {})) env[key] = resolve(value);
		process.chdir(join(root, scenario.cwd ?? "work"));
		const seams: NameSeams = {
			env,
			homeDir: join(root, "home"),
			sessionsDir: join(root, "dg", "sessions"),
			daemonDb,
			now: scenario.now ?? NOW,
			...(scenario.sessionId !== undefined ? { sessionId: scenario.sessionId } : {}),
		};
		return discoverAgents(seams);
	} finally {
		process.chdir(previous);
		rmSync(root, { recursive: true, force: true });
	}
}

export async function namesFixtureFiles(): Promise<Record<string, string>> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	const scenarios = [];
	for (const scenario of SCENARIOS) scenarios.push({ ...scenario, now: scenario.now ?? NOW, agents: await capture(scenario) });
	return {
		"names/rules.json": render(rulesFile()),
		"names/discovery.json": render({
			source: "discoverAgents from pkg/dg-agent/src/phone/names.ts under Bun against a temp tree built from `files`; @ROOT@ stands for the tree root, `cwd` is relative to it, and `pad` grows a file with spaces to that many bytes",
			now: NOW,
			scenarios,
		}),
	};
}
