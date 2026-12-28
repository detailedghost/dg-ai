import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readRepoFile, REPO_ROOT } from "./test-support";

const NOTICES = readRepoFile("THIRD_PARTY_NOTICES.md");
const PACKAGE_JSON = JSON.parse(readRepoFile("pkg", "dg-daemon", "package.json")) as { dependencies: Record<string, string> };
const BUN_LOCK = readRepoFile("bun.lock");
const PROPS = readRepoFile("native", "Directory.Packages.props");

const LIBRARIES = [
	{
		name: "BouncyCastle.Cryptography",
		license: "MIT",
		source: "https://github.com/bcgit/bc-csharp",
		fromNuGet: true,
		installed: (version: string) => join(process.env["NUGET_PACKAGES"] ?? join(homedir(), ".nuget", "packages"), "bouncycastle.cryptography", version, "LICENSE.md"),
	},
	{
		name: "age-encryption",
		license: "BSD-3-Clause",
		source: "https://github.com/FiloSottile/typage",
		fromNuGet: false,
		installed: () => join(REPO_ROOT, "node_modules", "age-encryption", "LICENSE"),
	},
	{
		name: "@noble/post-quantum",
		license: "MIT",
		source: "https://github.com/paulmillr/noble-post-quantum",
		fromNuGet: false,
		installed: () => join(REPO_ROOT, "node_modules", "@noble", "post-quantum", "LICENSE"),
	},
] as const;

function pinned(name: string): string[] {
	if (name === "BouncyCastle.Cryptography") {
		return [new RegExp(`<PackageVersion Include="${name}" Version="([^"]+)"`).exec(PROPS)?.[1] ?? ""];
	}
	const lock = new RegExp(`"${name}": \\["${name}@([^"]+)"`).exec(BUN_LOCK)?.[1] ?? "";
	return name === "age-encryption" ? [PACKAGE_JSON.dependencies[name] ?? "", lock] : [lock];
}

function sectionOf(name: string): string {
	const parts = NOTICES.split(/^### /m).slice(1);
	return parts.find((part) => part.startsWith(`${name} `)) ?? "";
}

function versionOf(name: string): string {
	return /^(\S+) (\d+\.\d+\.\d+) \(/.exec(sectionOf(name))?.[2] ?? "";
}

describe("THIRD_PARTY_NOTICES.md linked libraries", () => {
	test("has a Linked libraries section", () => {
		expect(NOTICES).toMatch(/^## Linked libraries$/m);
	});

	test.each(LIBRARIES)("$name has one entry with its license, source and a version that equals every pin", (library) => {
		const section = sectionOf(library.name);
		const versions = pinned(library.name);
		const version = versionOf(library.name);

		expect(section).not.toBe("");
		expect(section).toContain(`(${library.license})`);
		expect(section).toContain(library.source);
		expect(version).not.toBe("");
		for (const pin of versions) expect([library.name, pin]).toEqual([library.name, version]);
	});

	for (const library of LIBRARIES) {
		const file = library.installed(versionOf(library.name));
		const absentOutsideCi = library.fromNuGet && !existsSync(file) && process.env["CI"] === undefined;
		const title = `${library.name} carries the license text of the installed package without change`;

		test.skipIf(absentOutsideCi)(absentOutsideCi ? `${title} (skipped: ${file} is not in the local NuGet cache; CI requires it)` : title, () => {
			expect([file, existsSync(file)]).toEqual([file, true]);
			const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "");

			expect(sectionOf(library.name)).toContain(`\`\`\`text\n${text}\n\`\`\``);
		});
	}
});
