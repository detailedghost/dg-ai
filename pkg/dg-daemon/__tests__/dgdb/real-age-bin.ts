import { existsSync } from "node:fs";
import { join } from "node:path";

export const REQUIRED_AGE = "1.4.0";

export type RealAge = {
	run(bin: "age" | "age-keygen", args: readonly string[], stdin?: Uint8Array | string): Uint8Array;
};

const required = (): boolean => process.env.DG_REQUIRE_AGE === "1";

function locate(bin: string): string | undefined {
	const dir = process.env.DG_AGE_DIR;
	if (!dir) return Bun.which(bin) ?? undefined;
	const candidate = join(dir, bin);
	return existsSync(candidate) ? candidate : undefined;
}

function versionOk(path: string): boolean {
	const result = Bun.spawnSync([path, "--version"], { stdout: "pipe", stderr: "pipe" });
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(result.stdout.toString());
	if (result.exitCode !== 0 || !match) return false;
	const [major, minor] = [Number(match[1]), Number(match[2])];
	return major > 1 || (major === 1 && minor >= 4);
}

/** Returns the real age, undefined when it is absent and not required; throws when DG_REQUIRE_AGE=1 and age is missing or older than 1.4.0. */
export function findRealAge(): RealAge | undefined {
	const paths = { age: locate("age"), "age-keygen": locate("age-keygen") };
	if (!paths.age || !paths["age-keygen"] || !versionOk(paths.age)) {
		if (required()) throw new Error(`DG_REQUIRE_AGE=1 but age ${REQUIRED_AGE} or later and age-keygen were not found`);
		return undefined;
	}
	return {
		run(bin, args, stdin) {
			const path = paths[bin] as string;
			const result = Bun.spawnSync([path, ...args], {
				stdin: stdin === undefined ? "ignore" : typeof stdin === "string" ? Buffer.from(stdin) : Buffer.from(stdin),
				stdout: "pipe",
				stderr: "pipe",
			});
			if (result.exitCode !== 0) throw new Error(`${bin} exit ${result.exitCode}: ${result.stderr.toString().split("\n")[0]}`);
			return new Uint8Array(result.stdout);
		},
	};
}

export const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
