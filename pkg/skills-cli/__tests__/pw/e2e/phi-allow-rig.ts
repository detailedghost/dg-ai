import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { call } from "../../../src/pw/core/socket";
import type { StorageState } from "../../../src/pw/core/states";
import { headlessShell, SECRET } from "./phi-sites-fixture";

export type Call = { mode: string; url?: string; site?: string; agentSession?: string; session?: string };

export type RigOptions = { cdp?: boolean; sites: "listed" | "none" | "two"; savedState?: StorageState; serve?: (request: Request, hits: { host: string; path: string; cookie: string }[]) => Response | undefined };

export async function startRig(options: RigOptions, executablePath: string) {
	const root = mkdtempSync(path.join(process.env["TMPDIR"] ?? "/tmp", "phi-allow-rig-"));
	const hits: string[] = [];
	const detailed: { host: string; path: string; cookie: string }[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			const url = new URL(request.url);
			hits.push(url.hostname);
			detailed.push({ host: url.hostname, path: url.pathname, cookie: request.headers.get("cookie") ?? "" });
			const custom = options.serve?.(request, detailed);
			if (custom) return custom;
			return new Response(`<!doctype html><title>t</title><p>${url.hostname.endsWith(".clinic.localhost") ? SECRET : "open"}</p>`, { headers: { "content-type": "text/html" } });
		},
	});
	const port = server.port as number;
	const listed = `http://ehr.clinic.localhost:${port}`;
	const second = `http://lab.clinic.localhost:${port}`;
	const home = path.join(root, "home");
	mkdirSync(home, { recursive: true });
	const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), DG_HOME: path.join(root, "dg"), AI_SCRATCH_DIR: path.join(root, "scratch"), AI_STATE_DIR: path.join(root, "state") } as Record<string, string>;
	const configToml = resolveDgPaths({ env }).configTomlPath;
	mkdirSync(path.dirname(configToml), { recursive: true });
	const setConfig = (text: string) => writeFileSync(configToml, text);
	setConfig(options.sites === "none" ? "" : `[pw]\nphi_sites = [${(options.sites === "two" ? [listed, second] : [listed]).map((site) => `"${site}"`).join(", ")}]\n`);
	const files = { answers: path.join(root, "answers.json"), calls: path.join(root, "calls.jsonl"), socket: path.join(root, "s.sock") };
	writeFileSync(files.answers, "{}");

	let browser: ReturnType<typeof Bun.spawn> | undefined;
	let cdpUrl: string | undefined;
	if (options.cdp) {
		const debugPort = 20000 + Math.floor(Math.random() * 20000);
		browser = Bun.spawn([executablePath, `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(root, "cdp-profile")}`, "--no-sandbox", "about:blank"], { stdout: "ignore", stderr: "ignore" });
		cdpUrl = `http://127.0.0.1:${debugPort}`;
		for (let tries = 0; tries < 50; tries += 1) {
			if (await fetch(`${cdpUrl}/json/version`).then((r) => r.ok, () => false)) break;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}

	const stateFile = path.join(root, "state.json");
	if (options.savedState) writeFileSync(stateFile, JSON.stringify(options.savedState));
	const spec: LaunchSpec = {
		name: "rig",
		key: "rig",
		socketPath: files.socket,
		cwd: root,
		outputDir: path.join(root, "out"),
		mode: options.cdp ? "cdp" : "local",
		browser: "chromium",
		headless: true,
		scratch: options.savedState !== undefined,
		codegen: false,
		profileDir: options.cdp || options.savedState ? null : path.join(root, "profile"),
		...(options.savedState ? { storageState: stateFile } : {}),
		...(options.cdp ? { cdpUrl } : { executablePath }),
	};
	mkdirSync(spec.outputDir, { recursive: true });
	writeFileSync(path.join(root, "spec.json"), JSON.stringify(spec));
	const launch = async () => {
	const child = Bun.spawn(["bun", path.join(import.meta.dir, "phi-allow-daemon-fixture.ts"), path.join(root, "spec.json"), files.answers, files.calls], { env, stdout: "pipe", stderr: "ignore" });
	const reader = child.stdout.getReader();
	let seen = "";
	const decoder = new TextDecoder();
	while (!seen.includes("READY")) {
		const { value, done } = await reader.read();
		if (done) throw new Error(`daemon did not start: ${seen}`);
		seen += decoder.decode(value);
	}
	return child;
	};
	let child = await launch();

	return {
		root,
		profile: path.join(root, "profile"),
		record: path.join(root, "scratch", "pw", "sessions", "rig.json"),
		exited: (): Promise<number> => child.exited,
		/** The programs that still run with a path of this rig in their arguments. */
		running: (): string => Bun.spawnSync(["pgrep", "-af", "--", `${root}/`]).stdout.toString(),
		port,
		get daemonPid(): number {
			return child.pid;
		},
		/** Ends the daemon and its browser with SIGKILL. */
		async killHard(): Promise<void> {
			const found = Bun.spawnSync(["pgrep", "-f", "--", `user-data-dir=${path.join(root, "profile")}`]).stdout.toString().split("\n").filter(Boolean);
			for (const pid of [String(child.pid), ...found]) Bun.spawnSync(["kill", "-9", pid]);
			await child.exited;
			await Bun.sleep(1_000);
			rmSync(files.socket, { force: true });
		},
		async startAgain(): Promise<void> {
			child = await launch();
		},
		detailed,
		listed,
		second,
		hits,
		setConfig,
		configSites: (sites: string[]) => setConfig(`[pw]\nphi_sites = [${sites.map((site) => `"${site}"`).join(", ")}]\n`),
		answer: (value: Record<string, string>) => writeFileSync(files.answers, JSON.stringify(value)),
		calls: (): Call[] => (existsSync(files.calls) ? readFileSync(files.calls, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call) : []),
		pw(...argv: string[]): Promise<string> {
			return this.as("agent-1", ...argv);
		},
		async ping(): Promise<string> {
			const response = await call({ socketPath: files.socket }, { id: "ping", method: "ping" });
			if ("error" in response) throw new Error(response.error);
			return response.result.text;
		},
		async as(agentSession: string, ...argv: string[]): Promise<string> {
			const response = await call({ socketPath: files.socket }, { id: "1", method: "run", params: { argv, cwd: root, raw: false, agentSession } }, 90_000);
			if ("error" in response) throw new Error(response.error);
			const text = response.result.text;
			const snapshot = /\[Snapshot\]\(([^)]+)\)/.exec(text)?.[1];
			return snapshot && existsSync(snapshot) ? `${text}\n${readFileSync(snapshot, "utf8")}` : text;
		},
		async closeBrowser(): Promise<void> {
			await call({ socketPath: files.socket }, { id: "stop", method: "stop" }).catch(() => undefined);
			await Promise.race([child.exited, new Promise((resolve) => setTimeout(resolve, 8_000))]);
		},
		async stop(): Promise<void> {
			await call({ socketPath: files.socket }, { id: "stop", method: "stop" }).catch(() => undefined);
			await Promise.race([child.exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
			child.kill();
			browser?.kill();
			server.stop(true);
			rmSync(root, { recursive: true, force: true });
		},
	};
}

export { headlessShell, SECRET };
