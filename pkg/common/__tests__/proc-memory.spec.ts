import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSmapsRollup } from "../src/node/proc-memory";

const root = mkdtempSync(join(tmpdir(), "dg-proc-memory-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function rollup(pid: number, text: string): void {
	mkdirSync(join(root, String(pid)), { recursive: true });
	writeFileSync(join(root, String(pid), "smaps_rollup"), text);
}

describe("readSmapsRollup", () => {
	test("reads the proportional and anonymous sizes in kilobytes", () => {
		rollup(1, "55d0-7ffc ---p 00000000 00:00 0 [rollup]\nRss:               44544 kB\nPss:               26316 kB\nShared_Clean:      35000 kB\nAnonymous:          8800 kB\n");
		expect(readSmapsRollup(1, root)).toEqual({ pssKb: 26316, anonKb: 8800 });
	});

	test("is undefined when the file is missing", () => {
		expect(readSmapsRollup(2, root)).toBeUndefined();
	});

	test("is undefined when a field is missing", () => {
		rollup(3, "Rss: 100 kB\nPss: 50 kB\n");
		expect(readSmapsRollup(3, root)).toBeUndefined();
	});
});
