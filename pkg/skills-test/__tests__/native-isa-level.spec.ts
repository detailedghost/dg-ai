import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { neededIsaLevel, run } from "../../../scripts/native-isa-level";
import { makeTempDir, readRepoFile, removeTempDirs } from "./test-support";
import { parseWorkflow, type WorkflowStep } from "./workflow-support";

const PT_GNU_PROPERTY = 0x6474e553;
const PT_LOAD = 1;
const BASELINE = 1;
const V2 = 2;
const V3 = 4;

function elfWithIsa(bits: number | null, extraProperty = false): Uint8Array {
	const properties: number[][] = [];
	if (extraProperty) properties.push([0xc0000002, 4, 3, 0]);
	if (bits !== null) properties.push([0xc0008002, 4, bits, 0]);
	const desc = properties.flat();
	const note = [4, desc.length * 4, 5, 0x00554e47, ...desc];
	const noteOffset = 0x40 + 56;
	const buffer = new Uint8Array(noteOffset + note.length * 4);
	const view = new DataView(buffer.buffer);
	view.setUint32(0, 0x7f454c46, false);
	buffer[4] = 2;
	buffer[5] = 1;
	view.setBigUint64(0x20, 0x40n, true);
	view.setUint16(0x36, 56, true);
	view.setUint16(0x38, 1, true);
	view.setUint32(0x40, bits === null && !extraProperty ? PT_LOAD : PT_GNU_PROPERTY, true);
	view.setBigUint64(0x40 + 8, BigInt(noteOffset), true);
	view.setBigUint64(0x40 + 32, BigInt(note.length * 4), true);
	note.forEach((word, i) => view.setUint32(noteOffset + i * 4, word, true));
	return buffer;
}

afterEach(removeTempDirs);

function fileWith(name: string, bytes: Uint8Array): string {
	const path = join(makeTempDir("isa-level-"), name);
	writeFileSync(path, bytes);
	return path;
}

describe("the ELF ISA level reader", () => {
	test("reports the highest level in the cumulative needed mask", () => {
		expect(neededIsaLevel(elfWithIsa(BASELINE))).toBe("x86-64-baseline");
		expect(neededIsaLevel(elfWithIsa(BASELINE | V2))).toBe("x86-64-v2");
		expect(neededIsaLevel(elfWithIsa(BASELINE | V2 | V3))).toBe("x86-64-v3");
	});

	test("skips other properties and reports no level when the note is missing", () => {
		expect(neededIsaLevel(elfWithIsa(BASELINE | V2 | V3, true))).toBe("x86-64-v3");
		expect(neededIsaLevel(elfWithIsa(null))).toBeNull();
	});

	test("rejects a file that is not a 64-bit ELF", () => {
		expect(() => neededIsaLevel(new TextEncoder().encode("#!/bin/sh\n".repeat(20)))).toThrow("not a 64-bit");
	});
});

describe("the ISA level gate", () => {
	test("passes a binary that needs x86-64-v2 or less", () => {
		expect(run([fileWith("good", elfWithIsa(BASELINE | V2))])).toBe(0);
		expect(run([fileWith("none", elfWithIsa(null))])).toBe(0);
	});

	test("fails a binary that needs x86-64-v3, as the published 9.20.2 front door did", () => {
		expect(run([fileWith("bad", elfWithIsa(BASELINE | V2 | V3))])).toBe(1);
	});

	test("lets the floor move up and rejects an unknown floor", () => {
		expect(run([fileWith("v3", elfWithIsa(BASELINE | V2 | V3)), "--max", "x86-64-v3"])).toBe(0);
		expect(run([fileWith("v3", elfWithIsa(BASELINE)), "--max", "v9"])).toBe(1);
	});
});

describe("the workflows that publish the linux-x64 front door", () => {
	const ACTION = "./.github/actions/check-isa-level";
	const jobs = [
		{ file: "native.yml", job: "native", build: /dotnet publish/, after: "Report the binary size and check that it runs" },
		{ file: "release.yml", job: "build-front", build: /dotnet publish/, after: "Name the front door asset and check that it reports the release version" },
	];

	for (const { file, job, build, after } of jobs) {
		const definition = parseWorkflow(file).jobs[job];
		const steps = definition?.steps ?? [];

		test(`${file} builds linux-x64 on ubuntu-24.04, whose glibc has no amd64v3 variant`, () => {
			const entry = (definition?.strategy?.matrix?.include ?? []).find((candidate) => candidate.rid === "linux-x64");
			expect(entry?.os).toBe("ubuntu-24.04");
		});

		test(`${file} gates the published file right after the publish step and before it is used`, () => {
			const gateAt = steps.findIndex((step: WorkflowStep) => step.uses === ACTION);
			const publishAt = steps.findIndex((step) => build.test(step.run ?? ""));
			const usedAt = steps.findIndex((step) => step.name === after);
			expect(gateAt).toBeGreaterThan(publishAt);
			expect(gateAt).toBeLessThan(usedAt);
			expect(steps[gateAt]?.if).toBe("matrix.rid == 'linux-x64'");
			expect(steps[gateAt]?.with?.binary).toBe("native/publish/linux-x64/dg");
		});
	}

	test("the gate action checks the ELF note, then runs the binary on a Nehalem CPU model", () => {
		const action = readRepoFile(".github/actions/check-isa-level/action.yml");
		expect(action).toContain("bun scripts/native-isa-level.ts");
		expect(action).toContain("--max x86-64-v2");
		expect(action).toContain("qemu-x86_64 -cpu Nehalem");
		expect(action.indexOf("native-isa-level.ts")).toBeLessThan(action.indexOf("qemu-x86_64"));
	});
});
