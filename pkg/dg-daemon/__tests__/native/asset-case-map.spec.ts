import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type CaseMap = Record<string, Record<string, string>>;

const HERE = import.meta.dir;
const ASSET_TESTS = join(HERE, "..", "assets");
const REPO = join(HERE, "..", "..", "..", "..");
const CSHARP_DIRS = ["Assets", "Http"].map((name) => join(REPO, "native", "tests", "Dg.Daemon.Tests", name));
const MAPPED_SPECS = [
	"asset-store.spec.ts",
	"content-type.spec.ts",
	"safe-path.spec.ts",
	"cleanup-hook.spec.ts",
	"register-and-serve.spec.ts",
	"asset-upload.spec.ts",
] as const;
const NONE_PREFIX = "none:";
const caseMap = JSON.parse(readFileSync(join(HERE, "asset-case-map.json"), "utf8")) as CaseMap;

function titlesOf(spec: string): string[] {
	const lines = readFileSync(join(ASSET_TESTS, spec), "utf8").split("\n");
	const titles: string[] = [];
	let describeTitle = "";
	for (const line of lines) {
		const block = line.match(/^\s*describe\("(.*?)"/);
		if (block) {
			describeTitle = block[1] as string;
			continue;
		}
		const found = line.match(/^\s*it(?:\.each\(.*\))?\("(.*?)"/) ?? line.match(/^\s*it\.each\(.*\)\("(.*?)"/);
		if (found) titles.push(`${describeTitle} > ${found[1]}`);
	}
	return titles;
}

const csharp = CSHARP_DIRS.flatMap((dir) =>
	readdirSync(dir)
		.filter((name) => name.endsWith(".cs"))
		.map((name) => ({ cls: name.replace(/\.cs$/, ""), text: readFileSync(join(dir, name), "utf8") })),
);

function hasTest(target: string): boolean {
	const [cls, method] = target.split(".") as [string, string];
	return csharp.some((file) => file.cls === cls && new RegExp(`public (?:async Task|void) ${method}\\(`).test(file.text));
}

describe("the Bun asset cases and the native tests", () => {
	for (const spec of MAPPED_SPECS) {
		const mapped = caseMap[spec] ?? {};

		it(`maps every it of ${spec} and nothing else`, () => {
			expect(Object.keys(mapped).sort()).toEqual(titlesOf(spec).sort());
		});

		it(`points each case of ${spec} at an existing C# test or gives a reason`, () => {
			for (const [title, target] of Object.entries(mapped)) {
				if (target.startsWith(NONE_PREFIX)) {
					expect(target.length, title).toBeGreaterThan(NONE_PREFIX.length + 20);
					continue;
				}
				expect(hasTest(target), `${title} -> ${target}`).toBe(true);
			}
		});
	}

	it("leaves fewer than a fifth of the cases without a native analog", () => {
		const all = MAPPED_SPECS.flatMap((spec) => Object.values(caseMap[spec] ?? {}));
		const none = all.filter((target) => target.startsWith(NONE_PREFIX));

		expect(none.length / all.length).toBeLessThan(0.2);
	});
});
