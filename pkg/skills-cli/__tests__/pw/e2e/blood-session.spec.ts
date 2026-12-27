import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BLOOD_RUNNING_ERROR, BLOOD_STATE_LOAD_ERROR } from "../../../src/pw/core/blood";
import { BLOOD_PIN, bloodGate, PAGE_TEXT, startBloodRig } from "./blood-rig";

const STEP_TIMEOUT_MS = 90_000;

function filesBelow(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(dir, entry.name);
		return entry.isDirectory() ? [file, ...filesBelow(file)] : [file];
	});
}

function runningAs(program: string): number[] {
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

describe.skipIf(!bloodGate())(`pw with the pinned Blood Browser ${BLOOD_PIN.version}`, () => {
	let rig: ReturnType<typeof startBloodRig>;
	const snapshotText = (out: string): string => {
		const link = /\[Snapshot\]\(([^)]+)\)/.exec(out)?.[1];
		if (!link) throw new Error(`no snapshot link in:\n${out}`);
		return readFileSync(link, "utf8");
	};

	beforeAll(() => {
		rig = startBloodRig();
	});
	afterAll(async () => {
		await rig.pw("close-all");
		rig.stop();
	});

	test(
		"opens a headless scratch session in Blood Browser with one request, then lists, snapshots and closes it",
		async () => {
			const opened = await rig.pw("open", "--scratch", "--headless", rig.url);
			expect([opened.code, opened.err]).toEqual([0, ""]);
			expect(opened.out).toContain("- Browser: blood");
			expect(opened.out).toContain(rig.url);
			expect(rig.requests.filter((request) => request.path === "/")).toHaveLength(1);

			const snapshot = await rig.pw("snapshot");
			expect(snapshot.code).toBe(0);
			expect(snapshotText(snapshot.out)).toContain(PAGE_TEXT);

			const listed = await rig.pw("list");
			expect(listed.code).toBe(0);
			expect(listed.out).toContain("browser: blood");
			expect(listed.out).toContain("profile: <in-memory>");

			const refusedLoad = await rig.pw("state-load", path.join(rig.root, "none.json"));
			expect(refusedLoad.code).toBe(1);
			expect(refusedLoad.out + refusedLoad.err).toContain(BLOOD_STATE_LOAD_ERROR);

			expect((await rig.pw("close")).code).toBe(0);
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"--browser=blood opens again on the same cache, takes a cookie and a storage item, and leaves no file",
		async () => {
			const opened = await rig.pw("open", "--browser=blood", rig.url);
			expect(opened.code).toBe(0);
			expect(opened.out).toContain("- Browser: blood");
			expect(opened.out).toContain(rig.url);
			expect(runningAs(process.env["DG_BLOOD_BROWSER"] as string).length).toBeGreaterThan(0);
			expect(readdirSync(rig.temp).filter((name) => name.startsWith("playwright")).length).toBeGreaterThan(0);

			const expires = String(Math.floor(Date.now() / 1000) + 3600);
			expect((await rig.pw("cookie-set", "blood_e2e", "1", `--expires=${expires}`)).code).toBe(0);
			expect((await rig.pw("localstorage-set", "blood_e2e", "1")).code).toBe(0);
			expect((await rig.pw("close")).code).toBe(0);

			expect(filesBelow(rig.root).filter((file) => path.basename(file) === "blood-storage.json")).toEqual([]);
			const profiles = path.join(rig.cache, "playwright-cli", "profiles");
			expect(existsSync(profiles) ? readdirSync(profiles) : []).toEqual([]);
			expect(readdirSync(rig.temp).filter((name) => name.startsWith("playwright"))).toEqual([]);
			expect(runningAs(process.env["DG_BLOOD_BROWSER"] as string)).toEqual([]);
		},
		STEP_TIMEOUT_MS,
	);

	test(
		"a listed site stops each verb but close in the open session",
		async () => {
			const opened = await rig.pw("open", "--scratch", "--headless", rig.url);
			expect(opened.code).toBe(0);
			mkdirSync(path.dirname(rig.configFile), { recursive: true });
			writeFileSync(rig.configFile, '[pw]\nphi_sites = ["http://ehr.localhost"]\n');

			const refused = await rig.pw("snapshot");
			expect(refused.code).toBe(1);
			expect(refused.out + refused.err).toContain(BLOOD_RUNNING_ERROR);
			const loaded = await rig.pw("state-load", path.join(rig.root, "none.json"));
			expect(loaded.code).toBe(1);
			expect(loaded.out + loaded.err).toContain(BLOOD_RUNNING_ERROR);

			expect((await rig.pw("close")).code).toBe(0);
			expect(runningAs(process.env["DG_BLOOD_BROWSER"] as string)).toEqual([]);
			rmSync(rig.configFile, { force: true });
		},
		STEP_TIMEOUT_MS,
	);
});
