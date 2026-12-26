import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
			if (pathname !== "/") return new Response("not found", { status: 404 });
			return new Response(`<!doctype html><html><head><title>fixture</title></head><body><h1>${PAGE_TEXT}</h1></body></html>`, {
				headers: { "content-type": "text/html; charset=utf-8" },
			});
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

	const pw = async (...args: string[]): Promise<Run> => {
		const proc = Bun.spawn([process.execPath, "run", ENTRY, "pw", ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
		const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		return { code, out, err };
	};

	return {
		root,
		cache,
		temp,
		configFile: resolveDgPaths({ env }).configTomlPath,
		url: `http://127.0.0.1:${server.port}/`,
		requests,
		pw,
		stop: () => {
			server.stop(true);
			rmSync(root, { recursive: true, force: true });
		},
	};
}
