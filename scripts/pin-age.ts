import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pinDiff } from "./pin-wormhole";

export const AGE_VERSION = "1.4.0";
export const AGE_RELEASE_URL = `https://github.com/FiloSottile/age/releases/download/v${AGE_VERSION}/`;
export const AGE_BINARIES = ["age", "age-keygen"] as const;

export const AGE_PINS: Readonly<Record<string, string>> = {
	"linux-x64": "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd",
};

const AGE_ASSETS: Readonly<Record<string, string>> = {
	"linux-x64": `age-v${AGE_VERSION}-linux-amd64.tar.gz`,
};

export type AgeDeps = { fetch?: typeof fetch; pins?: Readonly<Record<string, string>>; assets?: Readonly<Record<string, string>>; baseUrl?: string };

async function download(asset: string, deps: AgeDeps): Promise<Buffer> {
	const url = `${deps.baseUrl ?? AGE_RELEASE_URL}${asset}`;
	const response = await (deps.fetch ?? fetch)(url);
	if (!response.ok) throw new Error(`could not download ${url}: ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export async function checkAge(deps: AgeDeps = {}): Promise<string[]> {
	const pins = deps.pins ?? AGE_PINS;
	const assets = deps.assets ?? AGE_ASSETS;
	const downloaded = new Map<string, string>();
	for (const platform of Object.keys(pins)) downloaded.set(platform, sha256(await download(assets[platform], deps)));
	return pinDiff(pins, downloaded);
}

export async function installAge(platform: string, dir: string, deps: AgeDeps = {}): Promise<string[]> {
	const pin = (deps.pins ?? AGE_PINS)[platform];
	const asset = (deps.assets ?? AGE_ASSETS)[platform];
	if (!pin || !asset) throw new Error(`no pinned age ${AGE_VERSION} for ${platform}`);
	const bytes = await download(asset, deps);
	const actual = sha256(bytes);
	if (actual !== pin) throw new Error(`${asset}: pinned ${pin}, downloaded ${actual}`);
	const work = mkdtempSync(join(tmpdir(), "age-pin-"));
	try {
		const archive = join(work, asset);
		writeFileSync(archive, bytes);
		const unpacked = join(work, "out");
		mkdirSync(unpacked);
		const tar = Bun.spawnSync(["tar", "-xzf", archive, "-C", unpacked, "--strip-components=1", ...AGE_BINARIES.map((name) => `age/${name}`)]);
		if (tar.exitCode !== 0) throw new Error(`could not unpack ${asset}: ${tar.stderr.toString().trim()}`);
		const found = readdirSync(unpacked);
		for (const name of AGE_BINARIES) if (!found.includes(name)) throw new Error(`${asset} has no ${name}`);
		mkdirSync(dir, { recursive: true });
		return AGE_BINARIES.map((name) => {
			const target = join(dir, name);
			copyFileSync(join(unpacked, name), target);
			chmodSync(target, 0o755);
			return target;
		});
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export async function run(argv: readonly string[], deps: AgeDeps = {}): Promise<number> {
	try {
		const { values } = parseArgs({
			args: [...argv],
			options: { check: { type: "boolean" }, install: { type: "string" }, platform: { type: "string" } },
		});
		const platform = values.platform ?? `${process.platform}-${process.arch}`;
		if (values.install !== undefined) {
			for (const file of await installAge(platform, resolve(values.install), deps)) console.log(file);
			return 0;
		}
		const diff = await checkAge(deps);
		for (const line of diff) console.error(line);
		if (diff.length === 0) console.log(`age ${AGE_VERSION}: ${Object.keys(deps.pins ?? AGE_PINS).join(", ")} match the pin table`);
		return values.check && diff.length > 0 ? 1 : 0;
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		return 1;
	}
}

if (import.meta.main) process.exitCode = await run(Bun.argv.slice(2));
