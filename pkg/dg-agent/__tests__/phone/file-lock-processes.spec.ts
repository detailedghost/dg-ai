import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { tryFileLock } from "../../src/phone/file-lock";

const NAME = "test.lock";
const CHILD = join(import.meta.dir, "lock-child.ts");

let root: string;
let children: Bun.Subprocess[];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "file-lock-processes-"));
	children = [];
});

afterEach(async () => {
	for (const child of children) child.kill("SIGKILL");
	await Promise.all(children.map((child) => child.exited));
	rmSync(root, { recursive: true, force: true });
});

function start(mode: string, label: string): Bun.Subprocess {
	const child = Bun.spawn([process.execPath, CHILD, root, NAME, mode, label], { stdout: "ignore", stderr: "inherit" });
	children.push(child);
	return child;
}

const has = (file: string) => existsSync(join(root, file));
const signal = (file: string) => writeFileSync(join(root, file), "");

async function waitFor(...files: string[]): Promise<string> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		const found = files.find(has);
		if (found) return found;
		if (Date.now() > deadline) throw new Error(`none of ${files.join(", ")} appeared`);
		await Bun.sleep(5);
	}
}

function plantDeadLock(): void {
	const { pid } = Bun.spawnSync([process.execPath, "-e", ""]);
	writeFileSync(join(root, NAME), JSON.stringify({ pid, host: hostname(), id: "dead" }));
}

describe("file lock between processes", () => {
	it("gives one owner when a slow process moves a lock that it judged stale before two others came", async () => {
		plantDeadLock();
		start("break", "slow");
		await waitFor("slow.before");
		start("hold", "first");
		const first = await waitFor("first.owner", "first.refused");
		signal("slow.before.go");
		await waitFor("slow.after", "slow.done");
		start("hold", "second");
		const second = await waitFor("second.owner", "second.refused");
		signal("slow.after.go");
		await waitFor("slow.done");

		expect([first, second].filter((result) => result.endsWith(".owner")).length).toBeLessThanOrEqual(1);
	}, 60_000);

	it("never has two owners while eight processes take turns and each one exits without a release", async () => {
		const turns = 8;
		await Promise.all(
			Array.from({ length: 8 }, async (_, lane) => {
				for (let turn = 0; turn < turns; turn += 1) expect(await start("crash", `lane-${lane}`).exited).toBe(0);
			}),
		);

		expect(has("overlaps")).toBe(false);
		expect(readFileSync(join(root, "turns"), "utf8").trim().split("\n")).toHaveLength(8 * turns);
	}, 120_000);

	it("frees the lock as soon as its owner is killed", async () => {
		const owner = start("hold", "owner");
		expect(await waitFor("owner.owner", "owner.refused")).toBe("owner.owner");
		expect(tryFileLock(root, NAME)).toBeUndefined();

		owner.kill("SIGKILL");
		await owner.exited;
		tryFileLock(root, NAME);
		const release = tryFileLock(root, NAME);

		expect(release).toBeFunction();
		release?.();
	}, 60_000);
});
