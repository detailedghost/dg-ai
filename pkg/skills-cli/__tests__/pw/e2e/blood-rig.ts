import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";

export const BLOOD_PIN = {
	version: "0.1.1",
	sha256: "6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b",
} as const;

export const PAGE_TEXT = "Blood fixture ready";

const ENTRY = path.resolve(import.meta.dir, "../../../src/index.ts");

function sha256Of(file: string): string | undefined {
	try {
		return createHash("sha256").update(readFileSync(file)).digest("hex");
	} catch {
		return undefined;
	}
}

export function bloodGate(env: NodeJS.ProcessEnv = process.env): boolean {
	const program = env["DG_BLOOD_BROWSER"];
	return env["BLOOD_E2E"] === "1" && !!program && sha256Of(program) === BLOOD_PIN.sha256;
}

export function runningAs(program: string): number[] {
	return readdirSync("/proc")
		.filter((name) => /^\d+$/.test(name))
		.filter((name) => {
			try {
				return readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0")[0] === program;
			} catch {
				return false;
			}
		})
		.map(Number);
}

export type Served = { method: string; path: string; userAgent: string };
export type Run = { code: number; out: string; err: string };

export function startBloodRig() {
	const root = mkdtempSync(path.join(tmpdir(), "blood-e2e-"));
	const home = path.join(root, "home");
	const dgHome = path.join(root, "dg");
	const cache = path.join(root, "cache");
	const temp = path.join(root, "tmp");
	for (const dir of [home, dgHome, cache, temp]) mkdirSync(dir, { recursive: true });
	const requests: Served[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			const { pathname } = new URL(request.url);
			requests.push({ method: request.method, path: pathname, userAgent: request.headers.get("user-agent") ?? "" });
			const html = (body: string, status = 200) =>
				new Response(`<!doctype html><html><head><title>fixture</title></head><body>${body}</body></html>`, {
					status,
					headers: { "content-type": "text/html; charset=utf-8" },
				});
			const fromBlood = (request.headers.get("user-agent") ?? "").includes("blood-browser");
			const page = () => html(`<h1>${PAGE_TEXT}</h1>`);
			if (pathname === "/") return page();
			if (pathname === "/refused-dialog") return fromBlood ? html("<script>alert(1)</script>", 403) : page();
			if (pathname === "/refused") return fromBlood ? html("<h1>refused</h1>", 403) : page();
			if (pathname === "/limited") return fromBlood ? html("<h1>limited</h1>", 429) : page();
			if (pathname === "/big") {
				const rows = Array.from({ length: 20_000 }, (_, index) => `<tr><td>row ${index}</td><td>value ${index}</td></tr>`).join("");
				return html(`<h1>${PAGE_TEXT}</h1><table>${rows}</table>`);
			}
			if (pathname === "/form") return html(`<h1>${PAGE_TEXT}</h1><button onclick="fetch('/count', { method: 'POST' })">Count</button>`);
			if (pathname === "/count") return new Response(null, { status: 204 });
			return new Response("not found", { status: 404 });
		},
	});
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		HOME: home,
		DG_HOME: dgHome,
		XDG_CACHE_HOME: cache,
		AI_STATE_DIR: path.join(root, "state"),
		AI_SCRATCH_DIR: path.join(root, "scratch"),
		TMPDIR: temp,
		DG_PW_BLOOD: "1",
	};
	for (const name of ["DG_BROWSER", "DG_VERIFY_BROWSER", "DG_PW_MODE"]) delete env[name];
	env["DG_PW_MODE"] = "local";

	const run = async (extra: Record<string, string>, args: string[]): Promise<Run> => {
		const proc = Bun.spawn([process.execPath, "run", ENTRY, "pw", ...args], { cwd: root, env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
		const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		return { code, out, err };
	};
	const pw = (...args: string[]): Promise<Run> => run({}, args);
	const pwEnv = (extra: Record<string, string>, ...args: string[]): Promise<Run> => run(extra, args);
	const closedPort = (): number => {
		const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
		const { port } = probe;
		probe.stop(true);
		return port as number;
	};

	return {
		root,
		cache,
		temp,
		configFile: resolveDgPaths({ env }).configTomlPath,
		url: `http://127.0.0.1:${server.port}/`,
		requests,
		pw,
		pwEnv,
		closedPort,
		clear: () => void requests.splice(0),
		stop: () => {
			server.stop(true);
			rmSync(root, { recursive: true, force: true });
		},
	};
}
