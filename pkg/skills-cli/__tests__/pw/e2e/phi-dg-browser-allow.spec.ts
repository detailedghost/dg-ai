import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { call } from "../../../src/pw/core/socket";
import { headlessShell, SECRET } from "./phi-sites-fixture";

const executablePath = headlessShell();

type Calls = { mode: string; url?: string; site?: string; agentSession?: string; session?: string }[];

describe.skipIf(executablePath === undefined)("allow one PHI site in dg's own browser (real Chromium, fake extension answer)", () => {
	let root: string;
	let server: ReturnType<typeof Bun.serve>;
	let child: ReturnType<typeof Bun.spawn> | undefined;
	let port = 0;
	const hits: { host: string; path: string; cookie: string }[] = [];
	const listed = () => `http://ehr.clinic.localhost:${port}`;
	const sibling = () => `http://portal.clinic.localhost:${port}`;
	const files = () => ({ answers: path.join(root, "answers.json"), calls: path.join(root, "calls.jsonl") });
	const answer = (value: Record<string, string>) => writeFileSync(files().answers, JSON.stringify(value));
	const calls = (): Calls =>
		existsSync(files().calls)
			? readFileSync(files().calls, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Calls[number])
			: [];
	const listedHits = () => hits.filter((hit) => hit.host.endsWith("ehr.clinic.localhost"));

	const childEnv = () => ({ ...process.env, HOME: path.join(root, "home"), XDG_CONFIG_HOME: path.join(root, "home", ".config"), DG_HOME: path.join(root, "dg") }) as Record<string, string>;

	beforeAll(async () => {
		root = mkdtempSync(path.join(process.env["TMPDIR"] ?? "/tmp", "phi-allow-"));
		server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch(request) {
				const url = new URL(request.url);
				hits.push({ host: url.hostname, path: url.pathname, cookie: request.headers.get("cookie") ?? "" });
				const page = (body: string, headers: Record<string, string> = {}) => new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html", ...headers } });
				if (url.pathname === "/redir") return new Response(null, { status: 302, headers: { location: `${listed()}/redirected` } });
				if (url.pathname === "/frame") return page(`<iframe src="${listed()}/framed"></iframe>`);
				if (url.pathname === "/script") return page(`<script>fetch("${listed()}/fetched",{mode:"no-cors"}).catch(()=>{});window.open("${listed()}/opened");setTimeout(()=>{location.href="${listed()}/navigated"},300)</script>`);
				if (url.pathname === "/sso") return page("signed in", { "set-cookie": "sso=SHARED-TOKEN; Domain=.clinic.localhost; Path=/; HttpOnly" });
				if (url.hostname === "ehr.clinic.localhost") return page(`<p>${SECRET}</p>`);
				return page(`<p id="c">cookie:${request.headers.get("cookie") ?? ""}</p>`);
			},
		});
		port = server.port as number;
		mkdirSync(path.join(root, "home"), { recursive: true });
		writeFileSync(files().answers, "{}");
		const env = childEnv();
		const configToml = resolveDgPaths({ env }).configTomlPath;
		mkdirSync(path.dirname(configToml), { recursive: true });
		writeFileSync(configToml, `[pw]\nphi_sites = ["${listed()}"]\n`);
		const spec: LaunchSpec = {
			name: "allow-e2e",
			key: "allow-e2e",
			socketPath: path.join(root, "s.sock"),
			cwd: root,
			outputDir: path.join(root, "out"),
			mode: "local",
			browser: "chromium",
			executablePath: executablePath as string,
			headless: true,
			scratch: false,
			codegen: false,
			profileDir: path.join(root, "profile"),
		};
		mkdirSync(spec.outputDir, { recursive: true });
		writeFileSync(path.join(root, "spec.json"), JSON.stringify(spec));
		child = Bun.spawn(["bun", path.join(import.meta.dir, "phi-allow-daemon-fixture.ts"), path.join(root, "spec.json"), files().answers, files().calls], { env, stdout: "pipe", stderr: "pipe" });
		const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
		let seen = "";
		const decoder = new TextDecoder();
		while (!seen.includes("READY")) {
			const { value, done } = await reader.read();
			if (done) throw new Error(`daemon did not start: ${seen}`);
			seen += decoder.decode(value);
		}
	}, 60_000);

	afterAll(async () => {
		await call({ socketPath: path.join(root, "s.sock") }, { id: "stop", method: "stop" }).catch(() => undefined);
		await Promise.race([child?.exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
		child?.kill();
		server.stop(true);
		rmSync(root, { recursive: true, force: true });
	});

	const pw = async (...argv: string[]): Promise<string> => {
		const response = await call({ socketPath: path.join(root, "s.sock") }, { id: "1", method: "run", params: { argv, cwd: root, raw: false, agentSession: "agent-1" } }, 90_000);
		if ("error" in response) throw new Error(response.error);
		const text = response.result.text;
		const snapshot = /\[Snapshot\]\(([^)]+)\)/.exec(text)?.[1];
		return snapshot && existsSync(snapshot) ? `${text}\n${readFileSync(snapshot, "utf8")}` : text;
	};

	test("refused, asked, allowed, page reads work, Stop ends it, refused again", async () => {
		const refused = await pw("goto", `${listed()}/`);
		expect(refused).toContain("did not allow");
		expect(refused).not.toContain(SECRET);
		expect(listedHits()).toEqual([]);
		expect(calls().map((c) => c.mode)).toEqual(["ask"]);
		expect(calls()[0]).toMatchObject({ url: listed(), agentSession: "agent-1", session: "allow-e2e", instance: 1 });

		answer({ ask: "yes", alive: "yes" });
		const opened = await pw("goto", `${listed()}/`);
		expect(opened).toContain(SECRET);
		expect(listedHits().length).toBeGreaterThan(0);
		expect(await pw("snapshot")).toContain(SECRET);
		expect(await pw("tracing-start")).toContain("does not start a trace");
		const asksAfterAllow = calls().filter((c) => c.mode === "ask").length;
		expect(asksAfterAllow).toBe(2);
		await pw("goto", `${listed()}/again`);
		expect(calls().filter((c) => c.mode === "ask").length).toBe(asksAfterAllow);

		const record = JSON.parse(
			Bun.spawnSync(["bun", "-e", `import { read } from ${JSON.stringify(path.join(import.meta.dir, "../../../src/pw/core/registry.ts"))}; console.log(JSON.stringify(read("allow-e2e")))`], { env: childEnv() }).stdout.toString(),
		) as Record<string, unknown>;
		expect(record["name"]).toBe("allow-e2e");
		expect(JSON.stringify(record)).not.toMatch(/allowed|allowance|ehr\.clinic/i);
		expect(Object.keys(record).sort()).toEqual(["browser", "codegen", "config", "cwd", "executablePath", "guard", "headless", "key", "mode", "name", "outputDir", "pid", "profileDir", "scratch", "socketPath", "startedAt"]);

		answer({ ask: "yes", alive: "stopped" });
		await new Promise((resolve) => setTimeout(resolve, 5_500));
		const after = await pw("snapshot");
		expect(after).not.toContain(SECRET);
		expect(calls().some((c) => c.mode === "alive" && c.agentSession === "agent-1")).toBe(true);
		answer({});
		const again = await pw("goto", `${listed()}/`);
		expect(again).toContain("did not allow");
		expect(again).not.toContain(SECRET);
	}, 120_000);

	test("a shared login stays cleared until the person says yes, and its value never reaches an agent read", async () => {
		await pw("goto", `${sibling()}/sso`);
		await pw("goto", `${sibling()}/other`);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		const before = await pw("goto", `${sibling()}/read`);
		expect(before).not.toContain("SHARED-TOKEN");
		answer({ login: "deny" });
		const refusedLogin = await pw("goto", `${sibling()}/read`);
		expect(refusedLogin).not.toContain("SHARED-TOKEN");
		answer({});

		await pw("goto", `${sibling()}/sso`);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		answer({ login: "yes", alive: "yes" });
		const yes = await pw("goto", `${sibling()}/read`);
		const asked = calls().filter((c) => c.mode === "login");
		expect(asked.at(-1)).toMatchObject({ url: listed(), site: sibling() });
		const readHit = hits.filter((hit) => hit.host === "portal.clinic.localhost" && hit.path === "/read").at(-1);
		expect(readHit?.cookie).toContain("SHARED-TOKEN");
		expect(await pw("cookie-list")).not.toContain("SHARED-TOKEN");
		expect(await pw("network")).not.toContain("SHARED-TOKEN");
		expect(await pw("network", "--request-headers")).not.toContain("SHARED-TOKEN");
		expect(await pw("eval", "() => document.cookie")).not.toContain("SHARED-TOKEN");
		expect(yes).toBeDefined();
	}, 120_000);

	test("a redirect, a frame and a script never ask the person", async () => {
		const asksBefore = calls().length;
		const hitsBefore = listedHits().length;
		for (const route of ["redir", "frame", "script"]) {
			await pw("goto", `${sibling()}/${route}`);
			await new Promise((resolve) => setTimeout(resolve, 1_200));
		}
		await pw("snapshot");
		expect(calls().slice(asksBefore).filter((c) => c.mode !== "alive")).toEqual([]);
		expect(listedHits().length).toBe(hitsBefore);
	}, 120_000);
});
