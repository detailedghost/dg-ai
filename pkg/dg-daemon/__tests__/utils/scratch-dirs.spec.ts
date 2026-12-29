import { afterEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { freshTempDir, removeAllScratchDirs, removeScratchDirs, sweepOtherFiles } from "./scratch-dirs";

const OTHER = "/other.spec.ts";

afterEach(() => removeScratchDirs());

describe("scratch folders", () => {
	it("removes the folders of the current spec file only", () => {
		const own = freshTempDir("dg-scratch");

		removeScratchDirs(OTHER);
		expect(existsSync(own)).toBe(true);

		removeScratchDirs();
		expect(existsSync(own)).toBe(false);
	});

	it("sweeps the folders that another spec file left", () => {
		const left = freshTempDir("dg-scratch");

		sweepOtherFiles();
		expect(existsSync(left)).toBe(true);

		sweepOtherFiles(Number.POSITIVE_INFINITY, OTHER);
		expect(existsSync(left)).toBe(false);
	});

	it("stops the sweep when the time is used up and keeps the rest for later", () => {
		const left = [freshTempDir("dg-scratch"), freshTempDir("dg-scratch")];

		sweepOtherFiles(0, OTHER);
		expect(left.every((dir) => existsSync(dir))).toBe(true);

		sweepOtherFiles(Number.POSITIVE_INFINITY, OTHER);
		expect(left.some((dir) => existsSync(dir))).toBe(false);
	});

	it("removes everything at the end of the run", () => {
		const left = freshTempDir("dg-scratch");

		removeAllScratchDirs();

		expect(existsSync(left)).toBe(false);
	});
});
