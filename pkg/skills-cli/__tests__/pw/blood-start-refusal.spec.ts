import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BLOOD_START_ERROR } from "../../src/pw/core/blood";

const ENTRY = path.resolve(import.meta.dir, "../../src/index.ts");

let root: string;
let env: Record<string, string>;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "blood-refusal-"));
	const dgHome = path.join(root, "dg");
	mkdirSync(path.join(dgHome, "config"), { recursive: true });
	writeFileSync(path.join(dgHome, "config", "config.toml"), '[pw]\nphi_sites = ["https://ehr.test"]\n');
	const program = path.join(root, "blood-browser");
	writeFileSync(program, "#!/bin/sh\necho 'blood-browser 0.1.1'\n");
	chmodSync(program, 0o755);
	env = {
		...(process.env as Record<string, string>),
		HOME: path.join(root, "home"),
		DG_HOME: dgHome,
		XDG_CACHE_HOME: path.join(root, "cache"),
		AI_STATE_DIR: path.join(root, "state"),
		AI_SCRATCH_DIR: path.join(root, "scratch"),
		DG_BLOOD_BROWSER: program,
		DG_PW_MODE: "local",
		DG_PW_BLOOD: "1",
	};
	mkdirSync(env["HOME"] as string, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("pw open --browser=blood while pw.phi_sites is not empty", () => {
	test("exits 1 with the Blood start text and starts no browser", async () => {
		const proc = Bun.spawn([process.execPath, "run", ENTRY, "pw", "open", "--browser=blood", "http://127.0.0.1:1/"], {
			cwd: root,
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		expect(code).toBe(1);
		expect(`${out}${err}`).toContain(BLOOD_START_ERROR);
		expect(out).not.toContain("opened with pid");
	}, 60_000);
});
