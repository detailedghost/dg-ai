import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BIN_RUN, makeFolder, readRegistry, runJob, type Sandbox, sandbox, withBun } from "./job-source-kit";

const box = sandbox(["tool", "sh"]);
let sb: Sandbox;
afterEach(() => box.cleanup());

const block = { jobs: { a: { argv: ["./bin/run"], continuous: true } }, requires: ["tool"] };

describe("job update of a folder job whose record changes during the command", () => {
	it("refuses when the record changed between the first read and the config lock", async () => {
		sb = box.create();
		const dir = makeFolder({ name: "toolkit", dg: block, files: { "bin/run": BIN_RUN } });
		const added = await runJob(["add", dir], withBun(sb));
		if (added.code !== 0) throw new Error(added.stderr);
		writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", dg: block }));
		const record = readRegistry(sb).toolkit;
		const before = readFileSync(sb.paths.daemonConfigPath);

		const result = await runJob(
			["update", "a"],
			sb.deps({
				which: (name) => {
					writeFileSync(
						sb.paths.jobSourcesPath,
						JSON.stringify({ toolkit: { ...record, jobs: ["a", "zz"] } }),
					);
					return sb.tools.which(name);
				},
			}),
		);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("changed — nothing was changed");
		expect(readFileSync(sb.paths.daemonConfigPath).equals(before)).toBe(true);
	});
});
