import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildHelper, EXACT_RSS_FLAG, fencedEnv, measureCase, median, overBudget, runsLinkedCase, stageBinary } from "../../../scripts/native-ram-budget";
import { makeTempDir, removeTempDirs, REPO_ROOT } from "./test-support";
import { parseWorkflow } from "./workflow-support";

const SCRIPT = join(REPO_ROOT, "scripts", "native-ram-budget.ts");

const THREADS_SOURCE = `#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <sys/mman.h>
#include <unistd.h>
#define THREADS 16
#define PAGES 31
static void *touch(void *arg) {
	long cpus = sysconf(_SC_NPROCESSORS_ONLN);
	cpu_set_t set;
	CPU_ZERO(&set);
	CPU_SET((long)arg % cpus, &set);
	sched_setaffinity(0, sizeof set, &set);
	char *memory = mmap(0, PAGES * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	for (int i = 0; i < PAGES; i++) memory[i * 4096] = 1;
	return 0;
}
int main(void) {
	pthread_t threads[THREADS];
	for (long i = 0; i < THREADS; i++) pthread_create(&threads[i], 0, touch, (void *)i);
	for (int i = 0; i < THREADS; i++) pthread_join(threads[i], 0);
	char line[256];
	long kb = 0;
	FILE *rollup = fopen("/proc/self/smaps_rollup", "r");
	while (rollup && fgets(line, sizeof line, rollup))
		if (sscanf(line, "Rss: %ld", &kb) == 1) break;
	FILE *out = fopen("rss-kb", "w");
	fprintf(out, "%ld", kb);
	fclose(out);
	puts("ok");
	return 0;
}
`;

function canTrace(): boolean {
	if (!Bun.which("cc")) return false;
	const root = makeTempDir("native-ram-trace-");
	mkdirSync(root, { recursive: true });
	const helper = buildHelper(root);
	return !!helper && Bun.spawnSync([helper, "/bin/true"], { env: { [EXACT_RSS_FLAG]: "1" } }).exitCode === 0;
}

const skipExactRss = process.platform !== "linux" || (!process.env.CI && !canTrace());

afterEach(removeTempDirs);

describe("native ram budget", () => {
	test("a failed RSS gate still publishes its measurements for the base comparison", () => {
		const steps = parseWorkflow("native.yml").jobs.native.steps ?? [];
		const gate = steps.find((step) =>
			step.run?.includes("scripts/native-ram-budget.ts"),
		);
		const upload = steps.find(
			(step) =>
				step.with?.name === "native-budget-measurements-${{ matrix.rid }}",
		);
		expect(gate?.run).toContain("--gate");
		expect(gate).not.toHaveProperty("continue-on-error");
		expect(upload?.if).toContain("success() || failure()");
		expect(upload?.with?.path).toBe("native-measurements/*.json");
	});

	test("takes the upper middle value as the p50 for an even count", () => {
		expect(median([40, 10, 30, 20])).toBe(30);
	});

	test("reports a measured case that has no budget entry", () => {
		const failures = overBudget({ version: { p50Ms: 1 }, extra: { p50Ms: 1 } }, { version: { p50Ms: 5 } });
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("extra");
		expect(failures[0]).toContain("no budget");
	});

	test("runs the linked listener case in CI only", () => {
		expect(runsLinkedCase({})).toBe(false);
		expect(runsLinkedCase({ CI: "" })).toBe(false);
		expect(runsLinkedCase({ CI: "true" })).toBe(true);
	});

	test("exits with a usage error when the budget file is missing", () => {
		const dir = makeTempDir("native-ram-");
		mkdirSync(dir, { recursive: true });
		const fake = join(dir, "dg");
		writeFileSync(fake, "#!/bin/sh\necho 1\n", { mode: 0o755 });
		const proc = Bun.spawnSync(["bun", SCRIPT, "--dg", fake, "--rid", "no-such-rid", "--gate", "--runs", "1"], {
			env: { ...process.env, NO_COLOR: "1" },
		});
		expect(proc.exitCode).toBe(process.platform === "linux" ? 2 : 0);
		if (process.platform !== "linux") return;
		expect(proc.stderr.toString()).toContain("native-ram-no-such-rid.json");
	});

	test.skipIf(skipExactRss)("refuses the memory of a traced run that fails", async () => {
		const root = makeTempDir("native-ram-traced-");
		mkdirSync(root, { recursive: true });
		const bin = join(root, "fails-when-traced");
		writeFileSync(bin, `#!/bin/sh\necho ok\n[ -z "$${EXACT_RSS_FLAG}" ]\n`, { mode: 0o755 });

		const probe = { name: "traced", args: [], expect: /ok/ };

		expect(await measureCase(bin, probe, 1, root, fencedEnv(root), buildHelper(root))).toBeUndefined();
	});

	test.skipIf(skipExactRss)("counts every page that threads on several CPUs touch", async () => {
		const root = makeTempDir("native-ram-threads-");
		mkdirSync(root, { recursive: true });
		const source = join(root, "threads.c");
		const bin = join(root, "threads");
		writeFileSync(source, THREADS_SOURCE);
		expect(Bun.spawnSync(["cc", "-O1", "-pthread", "-o", bin, source]).exitCode).toBe(0);

		const probe = { name: "threads", args: [], expect: /ok/ };
		const measured = await measureCase(bin, probe, 1, root, fencedEnv(root), buildHelper(root));

		const mappedBytes = Number(readFileSync(join(root, "rss-kb"), "utf8")) * 1024;
		expect(mappedBytes).toBeGreaterThan(0);
		expect(measured?.peakRssBytes).toBeGreaterThanOrEqual(mappedBytes);
	});

	describe("stageBinary", () => {
		const PAGE = 4096;

		function published(): { dir: string; bin: string; library: string } {
			const dir = makeTempDir("native-ram-published-");
			mkdirSync(dir, { recursive: true });
			const bin = join(dir, "dg");
			const library = join(dir, "libe_sqlite3.so");
			writeFileSync(bin, Buffer.from(Array.from({ length: PAGE * 3 + 17 }, (_, i) => i % 251)), { mode: 0o755 });
			writeFileSync(library, "sqlite library", { mode: 0o744 });
			writeFileSync(join(dir, "dg.pdb"), "symbols");
			return { dir, bin, library };
		}

		test("copies the binary and its SQLite library byte for byte and keeps the mode", () => {
			const { bin, library } = published();
			const root = makeTempDir("native-ram-root-");

			const staged = stageBinary(bin, root, "linux");

			expect(staged).not.toBe(bin);
			expect(dirname(staged).startsWith(root)).toBe(true);
			expect(readFileSync(staged).equals(readFileSync(bin))).toBe(true);
			expect(statSync(staged).mode & 0o777).toBe(0o755);
			expect(readFileSync(join(dirname(staged), "libe_sqlite3.so"), "utf8")).toBe(readFileSync(library, "utf8"));
			expect(statSync(join(dirname(staged), "libe_sqlite3.so")).mode & 0o777).toBe(0o744);
		});

		test("copies nothing else from the folder of the binary", () => {
			const { bin } = published();
			const root = makeTempDir("native-ram-root-");

			const staged = stageBinary(bin, root, "linux");

			expect(readdirSync(dirname(staged)).sort()).toEqual(["dg", "libe_sqlite3.so"]);
		});

		test("stages a binary that has no SQLite library beside it", () => {
			const { bin, library } = published();
			rmSync(library);
			const root = makeTempDir("native-ram-root-");

			const staged = stageBinary(bin, root, "linux");

			expect(readdirSync(dirname(staged))).toEqual(["dg"]);
		});

		test("measures the binary where it is on a platform that has no gate", () => {
			const { bin } = published();
			const root = makeTempDir("native-ram-root-");

			expect(stageBinary(bin, root, "darwin")).toBe(bin);
			expect(stageBinary(bin, root, "win32")).toBe(bin);
			expect(readdirSync(root)).toEqual([]);
		});
	});
});
