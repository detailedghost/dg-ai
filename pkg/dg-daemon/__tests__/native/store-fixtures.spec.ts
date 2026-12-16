import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { ChatStore } from "../../src/store";
import { FILE_ONLY_SEAMS } from "../utils/daemon-harness";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const SCENARIO_DIR = join(ROOT, "pkg", "common", "fixtures", "daemon", "db", "scenarios");
const TEST_PROJECT = join(ROOT, "native", "tests", "Dg.Daemon.Tests");
const INTEROP_VARIABLE = "DG_DAEMON_INTEROP_DIR";

type SessionJson = {
	sessionId: string;
	token: string;
	cwd: string;
	agentIdentity: string;
	friendlyName?: string | null;
	workset?: string | null;
	role: string;
	state: string;
	cliAttached: boolean;
	createdAt: number;
	lastActivityAt: number;
	cliQuietSince?: number | null;
	cliDetachedAt?: number | null;
	closedAt?: number | null;
};
type MessageJson = {
	seq: number;
	id: string;
	role: string;
	body: string;
	createdAt: string;
	attachmentId?: string | null;
	subagentName?: string | null;
};
type EventJson = { seq: number; state: string; createdAt: string };
type Scenario = {
	name: string;
	reads: {
		sessions: SessionJson[];
		messages: Record<string, MessageJson[]>;
		statusEvents: Record<string, EventJson[]>;
		agentMessages?: Array<{ identity: string; sessionId: string; id: string; from: string; to: string; body: string }>;
		manifests?: Record<string, { commands: unknown; subagents: string[] }>;
	};
};

const names = readdirSync(SCENARIO_DIR)
	.filter((file) => file.endsWith(".json"))
	.map((file) => file.slice(0, -".json".length))
	.sort();
const load = (name: string): Scenario => JSON.parse(readFileSync(join(SCENARIO_DIR, `${name}.json`), "utf8")) as Scenario;

const dropNull = <T extends object>(value: T): Partial<T> =>
	Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null && entry !== undefined)) as Partial<T>;

const preset = process.env[INTEROP_VARIABLE];
const presetUsable = Boolean(preset && existsSync(preset));
const dotnetPath = Bun.which("dotnet");
const interopAvailable = presetUsable || dotnetPath !== null;
const SKIP_REASON = `skipped: set ${INTEROP_VARIABLE} to a prepared interop directory or put dotnet on PATH`;

let interopRoot = "";
let ownsInterop = false;
const homes: string[] = [];

beforeAll(async () => {
	if (presetUsable) {
		interopRoot = preset as string;
		return;
	}
	if (!dotnetPath) return;
	interopRoot = mkdtempSync(join(tmpdir(), "dg-interop-"));
	ownsInterop = true;
	const child = Bun.spawn(
		[dotnetPath, "run", "-c", "Release", "--", "-class", "Dg.Daemon.Tests.Store.StoreInteropWriterTests"],
		{ cwd: TEST_PROJECT, env: { ...process.env, [INTEROP_VARIABLE]: interopRoot }, stdout: "pipe", stderr: "pipe" },
	);
	const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	if (code !== 0) throw new Error(`the C# interop writer failed with ${code}\n${out}\n${err}`);
}, 600_000);

afterAll(() => {
	for (const home of homes) rmSync(home, { recursive: true, force: true });
	if (ownsInterop) rmSync(interopRoot, { recursive: true, force: true });
});

function csharpHome(name: string): ReturnType<typeof resolveDgPaths> {
	const dgHome = mkdtempSync(join(tmpdir(), `dg-csharp-db-${name}-`));
	homes.push(dgHome);
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(paths.keyPath), { recursive: true });
	copyFileSync(join(interopRoot, name, "daemon.db"), paths.dbPath);
	copyFileSync(join(interopRoot, name, "key"), paths.keyPath);
	chmodSync(paths.keyPath, 0o600);
	return paths;
}

describe("the store scenario fixtures", () => {
	it("has at least one scenario", () => {
		expect(names.length).toBeGreaterThan(0);
	});

	it("records agent messages and command manifests from the Bun store", () => {
		expect(names).toContain("agent-messages");
		expect(names).toContain("command-manifests");
		expect(load("agent-messages").reads.agentMessages?.length ?? 0).toBeGreaterThan(0);
		expect(Object.keys(load("command-manifests").reads.manifests ?? {}).length).toBeGreaterThan(0);
	});
});

describe.skipIf(!interopAvailable)(`a database that the C# store created and wrote${interopAvailable ? "" : ` (${SKIP_REASON})`}`, () => {
	for (const name of names) {
		it(`is opened by the Bun ChatStore, which reads every row of scenario ${name}`, async () => {
			const scenario = load(name);
			const paths = csharpHome(name);
			const store = await ChatStore.open(paths, FILE_ONLY_SEAMS);
			try {
				const sessions = store
					.loadSessions()
					.map((session) => dropNull(session))
					.sort((a, b) => a.sessionId!.localeCompare(b.sessionId!));
				const expected = scenario.reads.sessions
					.map((session) => dropNull(session))
					.sort((a, b) => a.sessionId!.localeCompare(b.sessionId!));
				expect<unknown>(sessions).toEqual(expected);
				for (const [sessionId, messages] of Object.entries(scenario.reads.messages)) {
					expect<unknown>(store.peekAll(sessionId).map((message) => dropNull(message))).toEqual(messages.map((message) => dropNull(message)));
				}
				for (const [sessionId, events] of Object.entries(scenario.reads.statusEvents)) {
					expect<unknown>(store.peekStatusEvents(sessionId)).toEqual(events);
				}
				for (const row of scenario.reads.agentMessages ?? []) {
					const claimed = store.claimNextAgentMessage(row.identity, row.sessionId);
					expect(claimed).toMatchObject({ id: row.id, from: row.from, to: row.to, body: row.body, role: "agent" });
				}
				for (const [sessionId, manifest] of Object.entries(scenario.reads.manifests ?? {})) {
					expect(store.getCommandManifest(sessionId)).toEqual(manifest.commands as never);
					expect(store.getSubagentNames(sessionId)).toEqual(manifest.subagents);
				}
			} finally {
				store.close();
			}
		});
	}
});
