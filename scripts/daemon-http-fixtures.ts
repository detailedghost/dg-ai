import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CLI_SESSION_ID_HEADER, CLI_SESSION_TOKEN_HEADER } from "../pkg/common/src/cli-wire";
import { DG_CHROME_EXTENSION_ORIGIN } from "../pkg/common/src/extension-id";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { readOwnerToken } from "../pkg/common/src/node/owner-token";
import type { FixtureArea } from "./daemon-fixtures";

const ROOT = join(import.meta.dir, "..");
const ENTRY = join(ROOT, "pkg", "dg-daemon", "src", "index.ts");
const DIST = join(ROOT, "pkg", "pages", "dist");

const LISTED = ["content-type", "x-content-type-options", "x-frame-options", "cache-control", "content-security-policy"] as const;
const OWNER = "X-Dg-Owner-Token";
const JSON_TYPE = "application/json";
const LOCAL = "http://127.0.0.1:@@port@@";
const EXTENSION = "@@extension-origin@@";

type Request = { method: string; path: string; query?: string; headers: Record<string, string>; body?: string; times?: number };
type StepDef = { name: string; request: Request; bind?: Record<string, string>; file?: string; cli?: [string, string]; statusOnly?: boolean };
type ScenarioDef = { name: string; env?: Record<string, string>; config?: Record<string, unknown>; steps: StepDef[] };
type Recorded = { name: string; request: Request; response: { status: number; compare?: "status"; headers: Record<string, string | null>; body: Record<string, unknown> }; bind?: Record<string, string>; cliAttach?: string };
type Answer = { status: number; headers: Map<string, string>; bytes: Uint8Array; text: string };

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

const owner = { [OWNER]: "@@owner-token@@" };
const json = { "Content-Type": JSON_TYPE };
const ownerJson = { ...owner, ...json };
const local = { ...json, Origin: LOCAL };
const bearer = (variable: string) => ({ Authorization: `Bearer @@var:${variable}@@` });

const step = (name: string, method: string, path: string, headers: Record<string, string> = {}, body?: string, extra: Partial<StepDef> & { query?: string; times?: number } = {}): StepDef => {
	const { query, times, ...rest } = extra;
	return { name, request: { method, path, ...(query === undefined ? {} : { query }), headers, ...(body === undefined ? {} : { body }), ...(times === undefined ? {} : { times }) }, ...rest };
};

const startOf = (name: string, idVar: string, tokenVar: string, body = '{"cwd":"@@cwd@@"}'): StepDef =>
	step(name, "POST", "/start", ownerJson, body, { bind: { [idVar]: "/sessionId", [tokenVar]: "/token" } });

const FILES: Record<string, ScenarioDef[]> = {
	start: [
		{
			name: "start-ok",
			steps: [
				startOf("start", "idA", "tokenA", '{"cwd":"@@cwd@@","role":"orchestrator","workset":" w1 ","agentIdentity":" claude "}'),
				step("list-local", "GET", "/sessions/local", owner),
			],
		},
		{
			name: "start-parser-texts",
			steps: [
				step("origin-header", "POST", "/start", { ...ownerJson, Origin: "https://evil.example" }, '{"cwd":"@@cwd@@"}'),
				step("no-owner-token", "POST", "/start", json, '{"cwd":"@@cwd@@"}'),
				step("wrong-owner-token", "POST", "/start", { [OWNER]: "not-the-owner-token", ...json }, '{"cwd":"@@cwd@@"}'),
				step("no-content-type", "POST", "/start", owner, '{"cwd":"@@cwd@@"}'),
				step("text-content-type", "POST", "/start", { ...owner, "Content-Type": "text/plain" }, '{"cwd":"@@cwd@@"}'),
				step("body-open-brace", "POST", "/start", ownerJson, "{"),
				step("body-null", "POST", "/start", ownerJson, "null"),
				step("body-number", "POST", "/start", ownerJson, "7"),
				step("body-empty-object", "POST", "/start", ownerJson, "{}"),
				step("cwd-blank", "POST", "/start", ownerJson, '{"cwd":"   "}'),
				step("cwd-number", "POST", "/start", ownerJson, '{"cwd":5}'),
				step("body-array", "POST", "/start", ownerJson, "[]"),
				step("cwd-missing", "POST", "/start", ownerJson, '{"cwd":"@@cwd-missing@@"}'),
				step("role-and-identity-defaults", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@","role":"nonsense","agentIdentity":"  "}'),
			],
		},
		{
			name: "start-capacity-429",
			env: { DG_MAX_SESSIONS: "2" },
			steps: [
				step("first", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@"}'),
				step("second", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@"}'),
				step("third-refused", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@"}'),
				step("fourth-refused", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@"}'),
			],
		},
		{
			name: "start-owner-before-capacity",
			env: { DG_MAX_SESSIONS: "1" },
			steps: [
				step("first", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@"}'),
				step("no-owner-at-capacity", "POST", "/start", json, '{"cwd":"@@cwd@@"}'),
				step("owner-at-capacity", "POST", "/start", ownerJson, '{"cwd":"@@cwd@@"}'),
			],
		},
	],
	attach: [
		{
			name: "attach-branches",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				startOf("start-b", "idB", "tokenB"),
				step("no-authorization", "POST", "/attach", json, "{}"),
				step("bearer-no-origin", "POST", "/attach", { ...json, ...bearer("tokenA") }, "{}"),
				step("bearer-foreign-origin", "POST", "/attach", { ...json, ...bearer("tokenA"), Origin: "https://evil.example" }, "{}"),
				step("local-no-session", "POST", "/attach", { ...local, ...bearer("tokenA") }, "{}"),
				step("target-idle", "POST", "/attach", { ...local, ...bearer("tokenA") }, '{"sessionId":"@@var:idB@@"}'),
				step("body-not-json", "POST", "/attach", { ...local, ...bearer("tokenA") }, "{", { statusOnly: true }),
				step("target-cli-attached", "POST", "/attach", { ...local, ...bearer("tokenA") }, '{"sessionId":"@@var:idB@@"}', { cli: ["idB", "tokenB"] }),
				step("target-is-caller", "POST", "/attach", { ...local, ...bearer("tokenA") }, '{"sessionId":"@@var:idA@@"}'),
				step("target-unknown", "POST", "/attach", { ...local, ...bearer("tokenA") }, '{"sessionId":"unknown"}'),
				step("intent-detach", "POST", "/attach", { ...local, ...bearer("tokenA") }, '{"intent":"detach"}'),
				step("stale-token", "POST", "/attach", { ...local, Authorization: "Bearer stale-token-value" }, "{}"),
			],
		},
		{
			name: "attach-limiter",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				step("thirty-answers", "POST", "/attach", { ...local, ...bearer("tokenA") }, "{}", { times: 30 }),
				step("thirty-first-refused", "POST", "/attach", { ...local, ...bearer("tokenA") }, "{}"),
			],
		},
	],
	"chat-code": [
		{
			name: "chat-code-bearer",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				step("mint", "POST", "/chat/code", { Origin: EXTENSION, ...bearer("tokenA") }, "{}", { bind: { code: "/code" } }),
				step("exchange", "POST", "/chat/exchange", local, '{"code":"@@var:code@@"}'),
				step("exchange-again", "POST", "/chat/exchange", local, '{"code":"@@var:code@@"}'),
				step("mint-no-bearer", "POST", "/chat/code", { Origin: EXTENSION }, "{}"),
				step("mint-wrong-bearer", "POST", "/chat/code", { Origin: EXTENSION, Authorization: "Bearer stale-token-value" }, "{}"),
				step("mint-foreign-origin", "POST", "/chat/code", { Origin: "https://evil.example", ...bearer("tokenA") }, "{}"),
				step("mint-no-origin", "POST", "/chat/code", bearer("tokenA"), "{}"),
				step("exchange-foreign-origin", "POST", "/chat/exchange", { ...json, Origin: "https://evil.example" }, '{"code":"x"}'),
				step("exchange-no-code", "POST", "/chat/exchange", local, "{}"),
				step("exchange-empty-code", "POST", "/chat/exchange", local, '{"code":""}'),
				step("exchange-unknown-code", "POST", "/chat/exchange", local, '{"code":"unknown"}'),
			],
		},
		{
			name: "chat-code-owner",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				step("mint-owner", "POST", "/chat/code", ownerJson, '{"sessionId":"@@var:idA@@"}'),
				step("mint-owner-origin", "POST", "/chat/code", { ...ownerJson, Origin: LOCAL }, '{"sessionId":"@@var:idA@@"}'),
				step("mint-owner-wrong", "POST", "/chat/code", { [OWNER]: "wrong-owner-token", ...json }, '{"sessionId":"@@var:idA@@"}'),
				step("mint-owner-bad-json", "POST", "/chat/code", ownerJson, "{"),
				step("mint-owner-no-session-id", "POST", "/chat/code", ownerJson, "{}"),
				step("mint-owner-unknown-session", "POST", "/chat/code", ownerJson, '{"sessionId":"unknown"}'),
			],
		},
		{
			name: "chat-exchange-limiter",
			steps: [
				step("thirty-answers", "POST", "/chat/exchange", local, '{"code":"x"}', { times: 30 }),
				step("thirty-first-refused", "POST", "/chat/exchange", local, '{"code":"x"}'),
			],
		},
		{
			name: "page-codes-cap-17",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				...Array.from({ length: 17 }, (_, index) =>
					step(`mint-${index + 1}`, "POST", "/chat/code", ownerJson, '{"sessionId":"@@var:idA@@"}', { bind: { [`c${index + 1}`]: "/code" } }),
				),
				step("exchange-first-dropped", "POST", "/chat/exchange", local, '{"code":"@@var:c1@@"}'),
				step("exchange-second-kept", "POST", "/chat/exchange", local, '{"code":"@@var:c2@@"}'),
				step("exchange-last-kept", "POST", "/chat/exchange", local, '{"code":"@@var:c17@@"}'),
			],
		},
	],
	sessions: [
		{
			name: "sessions-clear-owner",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				startOf("start-b", "idB", "tokenB"),
				step("clear-owner", "POST", "/sessions/clear", ownerJson, "{}"),
				step("list-after", "GET", "/sessions/local", owner),
				step("clear-no-credential", "POST", "/sessions/clear", json, "{}"),
			],
		},
		{
			name: "sessions-clear-pinned-origin",
			config: { pinnedOrigin: EXTENSION },
			steps: [
				startOf("start-a", "idA", "tokenA"),
				step("clear-other-origin", "POST", "/sessions/clear", { ...json, Origin: "moz-extension://other" }, "{}"),
				step("clear-pinned-origin", "POST", "/sessions/clear", { ...json, Origin: EXTENSION }, "{}"),
				step("clear-owner-and-origin", "POST", "/sessions/clear", { ...ownerJson, Origin: EXTENSION }, "{}"),
			],
		},
		{
			name: "sessions-clear-unpinned",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				step("clear-origin-unpinned", "POST", "/sessions/clear", { ...json, Origin: EXTENSION }, "{}"),
			],
		},
		{
			name: "sessions-local",
			steps: [
				startOf("start-a", "idA", "tokenA"),
				startOf("start-b", "idB", "tokenB"),
				step("list", "GET", "/sessions/local", owner),
				step("named", "GET", "/sessions/local", owner, undefined, { query: "session=@@var:idA@@" }),
				step("unknown", "GET", "/sessions/local", owner, undefined, { query: "session=nope" }),
				step("empty-name", "GET", "/sessions/local", owner, undefined, { query: "session=" }),
				step("with-origin", "GET", "/sessions/local", { ...owner, Origin: "https://evil.example" }),
				step("no-owner", "GET", "/sessions/local"),
				step("wrong-owner", "GET", "/sessions/local", { [OWNER]: "wrong-owner-token" }),
			],
		},
	],
	guards: [
		{
			name: "guards-host",
			steps: [
				step("status-foreign-host", "GET", "/status", { Host: "evil.example:@@port@@" }),
				step("start-foreign-host", "POST", "/start", { ...ownerJson, Host: "evil.example:@@port@@" }, '{"cwd":"@@cwd@@"}'),
				step("healthz-foreign-host", "GET", "/healthz", { Host: "evil.example:@@port@@" }),
				step("healthz-browser-origin", "GET", "/healthz", { Origin: "https://evil.example" }),
				step("status-loopback", "GET", "/status"),
			],
		},
		{
			name: "guards-owner",
			steps: [
				step("start-missing", "POST", "/start", json, '{"cwd":"@@cwd@@"}'),
				step("start-wrong", "POST", "/start", { [OWNER]: "wrong-owner-token", ...json }, '{"cwd":"@@cwd@@"}'),
				step("local-missing", "GET", "/sessions/local"),
				step("local-wrong", "GET", "/sessions/local", { [OWNER]: "wrong-owner-token" }),
				step("code-wrong", "POST", "/chat/code", { [OWNER]: "wrong-owner-token", ...json }, '{"sessionId":"x"}'),
				step("code-missing-header", "POST", "/chat/code", json, '{"sessionId":"x"}'),
			],
		},
	],
	pages: [
		{
			name: "local-pages",
			steps: [
				...["chat", "board", "secret"].map((page) => step(`get-${page}`, "GET", `/${page}`, {}, undefined, { file: `${page}.html` })),
				...["chat", "board", "secret"].map((page) => step(`get-${page}-js`, "GET", `/${page}.js`, {}, undefined, { file: `${page}.js` })),
				step("post-chat", "POST", "/chat", json, "{}"),
			],
		},
	],
	routes: [
		{
			name: "not-found",
			steps: [
				step("unknown-path", "GET", "/nope"),
				step("prefix-of-reserved", "GET", "/overwatch-x"),
				step("delete-start", "DELETE", "/start"),
				step("get-start", "GET", "/start"),
				step("post-status", "POST", "/status", json, "{}"),
				step("get-chat-code", "GET", "/chat/code"),
			],
		},
		{
			name: "pair-404",
			steps: ["/pair", "/pair/offer", "/pair/claim"].map((path) => step(`post-${path.slice(1).replace("/", "-")}`, "POST", path, ownerJson, "{}")),
		},
		{ name: "status-ok", steps: [step("status", "GET", "/status")] },
	],
};

const tool = (dir: string, name: string): void => {
	const file = join(dir, name);
	writeFileSync(file, "#!/bin/sh\nexit 0\n");
	chmodSync(file, 0o755);
};

async function freePort(): Promise<number> {
	return await new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			probe.close(() => resolve(port));
		});
	});
}

type Daemon = { port: number; root: string; cwd: string; owner: string; stop: () => Promise<void> };

async function boot(scenario: ScenarioDef): Promise<Daemon> {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dg-http-fixtures-")));
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	for (const name of ["systemctl", "launchctl", "loginctl", "secret-tool"]) tool(bin, name);
	const cwd = join(root, "cwd");
	mkdirSync(cwd, { recursive: true });
	const port = await freePort();
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("DG_")) env[key] = value;
	Object.assign(env, {
		HOME: join(root, "home"),
		USERPROFILE: join(root, "home"),
		DG_HOME: join(root, "dg"),
		XDG_CONFIG_HOME: join(root, "home", ".config"),
		XDG_DATA_HOME: join(root, "home", ".local", "share"),
		XDG_STATE_HOME: join(root, "home", ".local", "state"),
		XDG_CACHE_HOME: join(root, "home", ".cache"),
		XDG_RUNTIME_DIR: join(root, "run"),
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		DG_PATH_FENCE: root,
		DG_KEY_SOURCE: "file",
		DG_PORT: String(port),
		DG_IDLE_TTL_MS: "600000",
		...(scenario.env ?? {}),
	});
	for (const sub of ["home", "dg", "run"]) mkdirSync(join(root, sub), { recursive: true });
	const paths = resolveDgPaths({ env: { DG_HOME: env.DG_HOME as string } });
	if (scenario.config !== undefined) {
		mkdirSync(dirname(paths.daemonConfigPath), { recursive: true, mode: 0o700 });
		writeFileSync(paths.daemonConfigPath, JSON.stringify(scenario.config).replaceAll(EXTENSION, DG_CHROME_EXTENSION_ORIGIN));
	}
	const proc = Bun.spawn([process.execPath, ENTRY, "serve"], { env, stdout: "ignore", stderr: "ignore" });
	const deadline = Date.now() + 30_000;
	for (;;) {
		try {
			const reply = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { Host: `127.0.0.1:${port}` } });
			if (reply.ok) break;
		} catch {}
		if (Date.now() > deadline) {
			proc.kill();
			throw new Error(`the Bun daemon for ${scenario.name} never became healthy`);
		}
		await Bun.sleep(50);
	}
	const ownerToken = readOwnerToken(paths);
	if (ownerToken === undefined) throw new Error("the Bun daemon wrote no owner token");
	return {
		port,
		root,
		cwd,
		owner: ownerToken,
		stop: async () => {
			proc.kill();
			await proc.exited;
			rmSync(root, { recursive: true, force: true });
		},
	};
}

class Run {
	readonly vars = new Map<string, string>();

	constructor(readonly daemon: Daemon) {}

	resolve(text: string, jsonString = false): string {
		const put = (value: string): string => (jsonString ? JSON.stringify(value).slice(1, -1) : value);
		let out = text
			.replaceAll("@@cwd-missing@@", () => put(join(this.daemon.cwd, "does-not-exist")))
			.replaceAll("@@cwd@@", () => put(this.daemon.cwd))
			.replaceAll("@@host@@", () => put(`127.0.0.1:${this.daemon.port}`))
			.replaceAll("@@port@@", () => put(String(this.daemon.port)))
			.replaceAll("@@owner-token@@", () => put(this.daemon.owner))
			.replaceAll("@@extension-origin@@", () => put(DG_CHROME_EXTENSION_ORIGIN));
		for (const [name, value] of this.vars) out = out.replaceAll(`@@var:${name}@@`, () => put(value));
		return out;
	}

	async attachCli([idVar, tokenVar]: [string, string]): Promise<WebSocket> {
		const headers = { [CLI_SESSION_ID_HEADER]: this.vars.get(idVar) as string, [CLI_SESSION_TOKEN_HEADER]: this.vars.get(tokenVar) as string };
		const socket = new (WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket)(`ws://127.0.0.1:${this.daemon.port}/cli`, { headers });
		await new Promise<void>((resolve, reject) => {
			socket.addEventListener("open", () => resolve());
			socket.addEventListener("error", () => reject(new Error("the Bun daemon refused the cli socket")));
		});
		await Bun.sleep(100);
		return socket;
	}

	async send(request: Request): Promise<Answer> {
		const headers: Record<string, string> = { Host: `127.0.0.1:${this.daemon.port}` };
		for (const [name, value] of Object.entries(request.headers)) headers[name] = this.resolve(value);
		const query = request.query === undefined ? "" : `?${this.resolve(request.query)}`;
		const reply = await fetch(`http://127.0.0.1:${this.daemon.port}${this.resolve(request.path)}${query}`, {
			method: request.method,
			headers,
			...(request.body === undefined ? {} : { body: this.resolve(request.body, true) }),
			redirect: "manual",
		});
		const bytes = new Uint8Array(await reply.arrayBuffer());
		const seen = new Map<string, string>();
		reply.headers.forEach((value, name) => seen.set(name.toLowerCase(), value));
		return { status: reply.status, headers: seen, bytes, text: new TextDecoder().decode(bytes) };
	}

	maskText(text: string): string {
		let out = text;
		const literals: Array<[string, string]> = [
			[join(this.daemon.cwd, "does-not-exist"), "@@cwd-missing@@"],
			[this.daemon.cwd, "@@cwd@@"],
			[this.daemon.owner, "@@owner-token@@"],
			[DG_CHROME_EXTENSION_ORIGIN, "@@extension-origin@@"],
			...[...this.vars].map(([name, value]): [string, string] => [value, `@@var:${name}@@`]),
		];
		for (const [literal, mask] of literals.sort((a, b) => b[0].length - a[0].length)) out = out.replaceAll(literal, mask);
		return out.replaceAll(`127.0.0.1:${this.daemon.port}`, "127.0.0.1:@@port@@").replaceAll(`:${this.daemon.port}`, ":@@port@@");
	}

	maskJson(value: unknown, key = ""): unknown {
		if (Array.isArray(value)) return value.map((item) => this.maskJson(item, key));
		if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, this.maskJson(item, name)]));
		if (typeof value === "number") return key === "port" || key === "boundPort" ? "@@port@@" : value;
		if (typeof value !== "string") return value;
		for (const [name, bound] of this.vars) if (value === bound) return `@@var:${name}@@`;
		if (key === "version" || key === "package") return "@@version@@";
		if (key === "friendlyName") return "@@friendly-name@@";
		if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) return "@@uuid@@";
		if (/^[A-Za-z0-9_-]{43}$/.test(value)) return "@@token@@";
		if (/^[A-Za-z0-9_-]{32}$/.test(value)) return "@@code@@";
		return this.maskText(value);
	}

	record(def: StepDef, answers: Answer[]): Recorded {
		const first = answers[0] as Answer;
		const text = first.text;
		let body: Record<string, unknown>;
		let parsed: unknown;
		const isJson = (first.headers.get("content-type") ?? "").startsWith("application/json");
		if (isJson) parsed = JSON.parse(text);
		const bare = first.status === 404 && text === "not found";
		if (def.statusOnly) body = {};
		else if (def.file !== undefined) {
			const expected = readFileSync(join(DIST, def.file));
			if (!Buffer.from(first.bytes).equals(expected)) throw new Error(`step ${def.name} did not serve ${def.file} byte for byte`);
			body = { file: def.file };
		} else if (isJson) body = { json: this.maskJson(parsed) };
		else if (first.bytes.length === 0) body = { empty: true };
		else body = { text: this.maskText(text) };
		const headers: Record<string, string | null> = {};
		if (!bare) {
			for (const name of LISTED) {
				const value = first.headers.get(name);
				headers[name] = value === undefined ? null : this.maskText(value);
			}
		}
		if (def.bind !== undefined) {
			for (const [variable, pointer] of Object.entries(def.bind)) {
				let node: unknown = parsed;
				for (const segment of pointer.split("/").filter(Boolean)) node = (node as Record<string, unknown>)[segment];
				if (typeof node !== "string") throw new Error(`step ${def.name} cannot bind ${variable} from ${pointer}`);
				this.vars.set(variable, node);
			}
		}
		const request: Request = { ...def.request };
		return {
			name: def.name,
			request,
			response: { status: first.status, ...(def.statusOnly ? { compare: "status" as const } : {}), headers, body },
			...(def.bind === undefined ? {} : { bind: def.bind }),
			...(def.cli === undefined ? {} : { cliAttach: def.cli[0] }),
		};
	}
}

async function runScenario(def: ScenarioDef): Promise<Record<string, unknown>> {
	const daemon = await boot(def);
	try {
		const run = new Run(daemon);
		const steps: Recorded[] = [];
		for (const stepDef of def.steps) {
			const answers: Answer[] = [];
			const socket = stepDef.cli === undefined ? undefined : await run.attachCli(stepDef.cli);
			for (let index = 0; index < (stepDef.request.times ?? 1); index++) answers.push(await run.send(stepDef.request));
			socket?.close();
			const recorded = run.record(stepDef, answers);
			for (const [index, answer] of answers.entries()) {
				if (answers.length === 1) break;
				const again = run.record({ ...stepDef, bind: undefined }, [answer]);
				if (JSON.stringify(again.response) !== JSON.stringify(recorded.response)) throw new Error(`step ${def.name}/${stepDef.name} answered differently on request ${index + 1}`);
			}
			steps.push(recorded);
		}
		return { name: def.name, ...(def.env === undefined ? {} : { env: def.env }), ...(def.config === undefined ? {} : { config: def.config }), steps };
	} finally {
		await daemon.stop();
	}
}

const REQUIRED = Object.values(FILES).flatMap((scenarios) => scenarios.map((scenario) => scenario.name));

function validate(): void {
	if (new Set(REQUIRED).size !== REQUIRED.length) throw new Error("a scenario name repeats");
	for (const scenarios of Object.values(FILES))
		for (const scenario of scenarios) {
			const names = scenario.steps.map((def) => def.name);
			if (new Set(names).size !== names.length) throw new Error(`a step name repeats in ${scenario.name}`);
			for (const name of names) if (name.length > 40) throw new Error(`step name too long: ${name}`);
		}
}

async function files(): Promise<Record<string, string>> {
	validate();
	if (!existsSync(DIST)) throw new Error("pkg/pages/dist is missing. Run bun pkg/pages/build.ts from the repo root.");
	const out: Record<string, string> = {};
	const manifestFiles: Record<string, string[]> = {};
	for (const [file, scenarios] of Object.entries(FILES)) {
		const recorded = await Promise.all(scenarios.map(runScenario));
		out[`http/${file}.json`] = render({ scenarios: recorded });
		manifestFiles[file] = scenarios.map((scenario) => scenario.name);
	}
	assertNoRawSecrets(out);
	out["http/manifest.json"] = render({ listedHeaders: [...LISTED], required: REQUIRED, files: manifestFiles });
	return out;
}

function assertNoRawSecrets(out: Record<string, string>): void {
	const text = Object.values(out).join("\n");
	if (/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/.test(text)) throw new Error("a recorded fixture holds a raw 43 character token");
	if (/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/.test(text)) throw new Error("a recorded fixture holds a raw uuid");
	if (/127\.0\.0\.1:\d{4,5}(?!\d)/.test(text)) throw new Error("a recorded fixture holds a raw port");
}

export const httpArea: FixtureArea = { name: "http", dirs: ["http"], files };
