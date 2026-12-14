import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLI_GRANT_PREFIX_HEADER, CLI_GRANT_TOKEN_HEADER, CLI_SESSION_ID_HEADER, CLI_SESSION_TOKEN_HEADER, DG_CHROME_EXTENSION_ORIGIN } from "../pkg/common/src";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { bootLive, type LiveDaemon, type Scenario } from "../pkg/dg-daemon/__tests__/native/ws-transcript";
import type { FixtureArea } from "./daemon-fixtures";

type SocketKind = "session" | "extension" | "localPage" | "none" | `grant:${string}`;
type Request = { operation: string } & Record<string, unknown>;
type Def = { name: string; steps: ReadonlyArray<{ request: Request; socket?: SocketKind }> };
type Recorded = { request: Request; socket?: SocketKind; expect: { ok: boolean; error?: string; value?: unknown } };
type Conn = { ws: WebSocket; frames: Record<string, unknown>[]; waiters: Array<() => void> };

const FRAME_WAIT_MS = 5000;
const SESSION_NAME = "A";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const URL_FORM = /^http:\/\/127\.0\.0\.1:\d+\/secret#code=[A-Za-z0-9_-]{32,}$/;
const MAC = /^[0-9a-f]{64}$/;
const BARE_PREFIX = "bare";
const BAD_MAC = "0".repeat(64);
const VALUE = "fixture-frame-credential-4e8a1c";
const SEED = {
	credentials: [
		{ name: "consumer/example", value: "fixture-interop-value-1c7e", meta: { provider: "example", scopes: ["read"] } },
		{ name: "db/pg1", value: "fixture-interop-value-9a02", meta: { engine: "postgresql" } },
	],
	grantPrefix: "interop",
};

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
const req = (operation: string, fields: Record<string, unknown> = {}): Request => ({ operation, ...fields });
const on = (socket: SocketKind, request: Request) => ({ request, socket });
const run = (request: Request) => ({ request });
const set = (name: string, value = VALUE, meta: Record<string, unknown> = {}) => run(req("set", { name, value, meta }));
const exec = (name: string, argv: string[] = ["/bin/true"]) =>
	run(req("exec", { exec: { bindings: [{ name, env: "SECRET_ENV" }], argv, cwd: "/tmp", env: {} } }));

const DEFS: Def[] = [
	{
		name: "session-roundtrip",
		steps: [
			set("consumer/example", VALUE, { provider: "example", expiresAt: "2030-01-01T00:00:00Z" }),
			run(req("get", { name: "consumer/example" })),
			run(req("get", { name: "Consumer/Example" })),
			run(req("get", { name: "consumer/missing" })),
			run(req("list")),
			run(req("delete", { name: "consumer/example" })),
			run(req("delete", { name: "consumer/example" })),
			run(req("list")),
		],
	},
	{
		name: "session-refusals",
		steps: [
			run(req("get", { name: "pw/example.org/login" })),
			run(req("set", { name: "dg/plugin-approval-key", value: VALUE, meta: {} })),
			run(req("get", { name: "dg/plugin-approval-key" })),
			run(req("intake", { name: "dg/plugin-approval-key", meta: {} })),
			exec("dg/plugin-approval-key"),
			exec("db/missing"),
			set("db/short", "abc"),
			exec("db/short"),
			run(req("set", { name: "consumer/example", value: VALUE, meta: { apiToken: VALUE } })),
			run(req("set", { value: VALUE, meta: {} })),
			run(req("list", { name: "x/y" })),
			run(req("shout")),
		],
	},
	{
		name: "grant-lifecycle",
		steps: [
			run(req("grant-list")),
			run(req("grant", { prefix: "interop" })),
			run(req("grant-list")),
			run(req("grant", { prefix: "Bad Prefix" })),
			run(req("revoke", { prefix: "interop" })),
			run(req("revoke", { prefix: "interop" })),
			run(req("grant-list")),
		],
	},
	{
		name: "grant-prefix-scope",
		steps: [
			set("interop/token", VALUE, { provider: "example" }),
			set("other/token", "fixture-other-value-77aa"),
			on("grant:interop", req("get", { name: "interop/token" })),
			on("grant:interop", req("get", { name: "interop/missing" })),
			on("grant:interop", req("get", { name: "other/token" })),
			on("grant:interop", req("list")),
			on("grant:interop", req("get", { name: "pw/example.org/login" })),
			on("grant:interop", req("get", { name: "dg/plugin-approval-key" })),
			on("grant:interop", req("set", { name: "interop/new", value: VALUE, meta: {} })),
			on("grant:interop", req("delete", { name: "interop/token" })),
			on("grant:interop", req("grant-list")),
			on("grant:interop", req("grant", { prefix: "other" })),
			on("grant:interop", req("approval-sign", { purpose: "approval", fields: ["a", "b", "c", "d", "e", "f", "g"] })),
			on("grant:interop", req("intake", { name: "interop/new", meta: {} })),
			on("grant:interop", req("exec", { exec: { bindings: [{ name: "interop/token", env: "SECRET_ENV" }], argv: ["/bin/true"], cwd: "/tmp", env: {} } })),
			run(req("revoke", { prefix: "interop" })),
			on("grant:interop", req("get", { name: "interop/token" })),
		],
	},
	{
		name: "extension-prefix",
		steps: [
			set("extension/note", VALUE, { provider: "example" }),
			set("consumer/example"),
			on("extension", req("get", { name: "extension/note" })),
			on("extension", req("get", { name: "consumer/example" })),
			on("extension", req("get", { name: "pw/example.org/login" })),
			on("extension", req("get", { name: "dg/plugin-approval-key" })),
			on("extension", req("list")),
			on("extension", req("set", { name: "extension/new", value: VALUE, meta: {} })),
			on("extension", req("delete", { name: "extension/note" })),
			on("extension", req("grant-list")),
			on("extension", req("intake", { name: "extension/new", meta: {} })),
			on("extension", req("approval-verify", { purpose: "approval", fields: ["a", "b", "c", "d", "e", "f", "g"], mac: BAD_MAC })),
			on("extension", req("exec", { exec: { bindings: [{ name: "extension/note", env: "SECRET_ENV" }], argv: ["/bin/true"], cwd: "/tmp", env: {} } })),
		],
	},
	{
		name: "page-and-bare-sockets",
		steps: [
			on("localPage", req("list")),
			on("localPage", req("get", { name: "consumer/example" })),
			on("localPage", req("set", { name: "consumer/example", value: VALUE, meta: {} })),
			on("localPage", req("grant-list")),
			on("none", req("list")),
			on("none", req("get", { name: "consumer/example" })),
			on("none", req("approval-sign", { purpose: "approval", fields: ["a", "b", "c", "d", "e", "f", "g"] })),
		],
	},
	{
		name: "approval-and-intake",
		steps: [
			run(req("approval-sign", { purpose: "approval", fields: ["demo", "skill", "https://example.org/demo.git", "commit", "0123", "aa", "aa"] })),
			run(req("approval-sign", { purpose: "statcache", fields: ["one", "two", "three"] })),
			run(req("approval-verify", { purpose: "approval", fields: ["demo", "skill", "https://example.org/demo.git", "commit", "0123", "aa", "aa"], mac: BAD_MAC })),
			run(req("approval-sign", { purpose: "nonsense", fields: [] })),
			run(req("approval-sign", { purpose: "approval", fields: ["only-one"] })),
			run(req("approval-verify", { purpose: "approval", fields: ["a", "b", "c", "d", "e", "f", "g"], mac: "NOT-A-MAC" })),
			run(req("intake", { name: "consumer/intake", meta: { provider: "example" } })),
			run(req("intake", { name: "consumer/intake", meta: { fillSites: "example.org" } })),
			run(req("intake", { name: "Bad Name", meta: {} })),
		],
	},
];

function connect(url: string, headers: Record<string, string>): Promise<Conn> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url, { headers } as unknown as string[]);
		const conn: Conn = { ws, frames: [], waiters: [] };
		ws.addEventListener("message", (event) => {
			conn.frames.push(JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8")));
			for (const wake of conn.waiters.splice(0)) wake();
		});
		ws.addEventListener("close", () => reject(new Error(`socket closed: ${url}`)));
		ws.addEventListener("error", () => reject(new Error(`socket failed: ${url}`)));
		ws.addEventListener("open", () => resolve(conn));
	});
}

async function waitFor(conn: Conn, match: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
	const deadline = Date.now() + FRAME_WAIT_MS;
	for (;;) {
		const at = conn.frames.findIndex(match);
		if (at >= 0) return conn.frames.splice(at, 1)[0] as Record<string, unknown>;
		if (Date.now() > deadline) throw new Error("timed out waiting for a frame");
		await new Promise<void>((resolve) => {
			conn.waiters.push(resolve);
			setTimeout(resolve, 50);
		});
	}
}

class Sockets {
	private readonly conns = new Map<string, Conn>();
	private readonly grants = new Map<string, string>();
	private counter = 0;

	constructor(private readonly daemon: LiveDaemon) {}

	private get session() {
		const found = this.daemon.bound.sessions.get(SESSION_NAME);
		if (!found) throw new Error("no session");
		return found;
	}

	private base(): Record<string, string> {
		return { Host: `127.0.0.1:${this.daemon.port}` };
	}

	private async open(kind: SocketKind): Promise<Conn> {
		const { port } = this.daemon;
		const { id, token } = this.session;
		const connectFrame = { type: "connect", sessionId: id, token, protocolVersion: 1 };
		if (kind === "session") return connect(`ws://127.0.0.1:${port}/cli`, { ...this.base(), [CLI_SESSION_ID_HEADER]: id, [CLI_SESSION_TOKEN_HEADER]: token });
		if (kind === "extension" || kind === "localPage") {
			const local = kind === "localPage";
			const conn = await connect(
				`ws://127.0.0.1:${port}/ws${local ? `?token=${encodeURIComponent(token)}` : ""}`,
				{ ...this.base(), Origin: local ? `http://127.0.0.1:${port}` : DG_CHROME_EXTENSION_ORIGIN },
			);
			conn.ws.send(JSON.stringify(connectFrame));
			await waitFor(conn, (frame) => frame.type === "session-list");
			return conn;
		}
		const prefix = kind === "none" ? BARE_PREFIX : kind.slice("grant:".length);
		const session = await this.get("session");
		await this.ask(session, req("grant", { prefix }));
		const text = readFileSync(join(resolveDgPaths({ env: { DG_HOME: this.daemon.dgHome } }).grantsDir, `${prefix}.token`), "utf8").trim();
		this.grants.set(prefix, text);
		return connect(`ws://127.0.0.1:${port}/cli`, { ...this.base(), [CLI_GRANT_PREFIX_HEADER]: prefix, [CLI_GRANT_TOKEN_HEADER]: text });
	}

	private async get(kind: SocketKind): Promise<Conn> {
		const held = this.conns.get(kind);
		if (held) return held;
		const conn = await this.open(kind);
		this.conns.set(kind, conn);
		return conn;
	}

	private async ask(conn: Conn, request: Request, grant?: { prefix: string; token: string }): Promise<Record<string, unknown>> {
		const requestId = `req-${++this.counter}`;
		conn.ws.send(JSON.stringify({ type: "cli-credentials-request", requestId, ...request, ...(grant ? { grant } : {}) }));
		return waitFor(conn, (frame) => frame.type === "cli-credentials-result" && frame.requestId === requestId);
	}

	async call(kind: SocketKind, request: Request): Promise<Record<string, unknown>> {
		const conn = await this.get(kind);
		if (!kind.startsWith("grant:")) return this.ask(conn, request);
		const prefix = kind.slice("grant:".length);
		return this.ask(conn, request, { prefix, token: this.grants.get(prefix) ?? "" });
	}

	close(): void {
		for (const conn of this.conns.values()) conn.ws.close();
	}
}

function shape(value: unknown): unknown {
	if (typeof value === "string") {
		if (ISO.test(value)) return "@@time@@";
		if (URL_FORM.test(value)) return "@@url@@";
		if (MAC.test(value) && value !== BAD_MAC) return "@@mac@@";
		if (value.endsWith(".token") && value.startsWith("/")) return "@@path@@";
		return value;
	}
	if (Array.isArray(value)) return value.map((item) => shape(item));
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
	return value;
}

async function record(def: Def): Promise<unknown> {
	const scenario: Scenario = {
		name: def.name,
		randomSeed: 1,
		clockStart: "2026-03-14T09:00:00.000Z",
		env: { DG_KEY_SOURCE: "file" },
		sessions: [{ name: SESSION_NAME, cwd: "@@cwd@@/a" }],
		steps: [],
	};
	const daemon = await bootLive(scenario);
	const sockets = new Sockets(daemon);
	try {
		const steps: Recorded[] = [];
		for (const step of def.steps) {
			const answer = await sockets.call(step.socket ?? "session", step.request);
			const expect: Recorded["expect"] = answer.ok === true ? { ok: true, value: shape(answer.value) } : { ok: false, error: String(answer.error) };
			steps.push({ request: step.request, ...(step.socket ? { socket: step.socket } : {}), expect });
		}
		return { name: def.name, steps };
	} finally {
		sockets.close();
		await daemon.stop();
	}
}

export const credentialsArea: FixtureArea = {
	name: "credentials",
	dirs: ["credentials"],
	async files() {
		const scenarios = [];
		for (const def of DEFS) scenarios.push(await record(def));
		return {
			"credentials/frames.json": render({ scenarios }),
			"credentials/interop-seed.json": render(SEED),
		};
	},
};
