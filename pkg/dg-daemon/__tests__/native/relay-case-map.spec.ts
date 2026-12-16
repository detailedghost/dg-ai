import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type CaseMap = Record<string, Record<string, string>>;

const HERE = import.meta.dir;
const SERVER_TESTS = join(HERE, "..", "server");
const REPO = join(HERE, "..", "..", "..", "..");
const RELAY_TESTS = join(REPO, "native", "tests", "Dg.Daemon.Tests", "Relay");
const MAPPED_SPECS = ["browser-relay.spec.ts", "pw-ext-revoked.spec.ts"] as const;
const NONE_PREFIX = "none:";
const caseMap = JSON.parse(readFileSync(join(HERE, "relay-case-map.json"), "utf8")) as CaseMap;

function titlesOf(spec: string): string[] {
	const lines = readFileSync(join(SERVER_TESTS, spec), "utf8").split("\n");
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

const csharp = readdirSync(RELAY_TESTS)
	.filter((name) => name.endsWith(".cs"))
	.map((name) => ({ cls: name.replace(/\.cs$/, ""), text: readFileSync(join(RELAY_TESTS, name), "utf8") }));

function hasTest(target: string): boolean {
	const [cls, method] = target.split(".") as [string, string];
	return csharp.some((file) => file.cls === cls && new RegExp(`public (?:async Task|void) ${method}\\(`).test(file.text));
}

describe("the Bun relay cases and the native tests", () => {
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
