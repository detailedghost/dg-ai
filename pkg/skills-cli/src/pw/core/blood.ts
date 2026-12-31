import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setting } from "@dg/common/node/dg-toml";
import type { Page } from "playwright-core";
import { stringFlag } from "./args";
import type { ParsedArgs } from "./spec";

export type BloodProgram = { path: string; version: string };

export type BloodSeams = {
	env: Record<string, string | undefined>;
	platform: NodeJS.Platform;
	home: string;
	which(name: string): string | null;
	exists(file: string): boolean;
	versionOf(file: string): string | undefined;
};

const VERSION_LINE = /^blood-browser (\d+\.\d+\.\d+)$/;
const VERSION_TIMEOUT_MS = 2_000;
const PROGRAM = "blood-browser";

export const BLOOD_START_ERROR =
	"Blood Browser does not start while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: use Chromium, Chrome or Edge.";
export const BLOOD_CONFIG_ERROR = (failure: string): string =>
	`${failure}. Blood Browser does not start when dg cannot read [pw] phi_sites. Next: ask the person to fix config.toml.`;
export const BLOOD_RUNNING_ERROR =
	"pw runs nothing in this Blood Browser session while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: run pw close, then use Chromium, Chrome or Edge.";
export const BLOOD_STATE_LOAD_ERROR =
	"pw state-load is refused in a Blood Browser session: dg puts no saved login into Blood Browser.";
export const BLOOD_NO_WINDOW_NOTICE = "Blood Browser has no window: this session runs headless.";

export class BloodMissingError extends Error {
	readonly exitCode = 3;
}

/** A program was named or found, and dg cannot use it. */
export class BloodInvalidError extends BloodMissingError {}

export function versionOf(file: string): string | undefined {
	const run = spawnSync(file, ["--version"], { encoding: "utf8", timeout: VERSION_TIMEOUT_MS, killSignal: "SIGKILL", shell: false });
	if (run.error || run.status !== 0) return undefined;
	return VERSION_LINE.exec(run.stdout.split("\n")[0] ?? "")?.[1];
}

export function bloodEnabled(env: Record<string, string | undefined> = process.env): boolean {
	try {
		return setting<boolean>("pw.blood", { envVar: "DG_PW_BLOOD", env });
	} catch (error) {
		if (env["DG_PW_BLOOD"] === undefined) return false;
		throw error;
	}
}

function realSeams(): BloodSeams {
	return {
		env: process.env,
		platform: process.platform,
		home: homedir(),
		which: (name) => Bun.which(name, { PATH: process.env["PATH"] ?? "" }),
		exists: existsSync,
		versionOf,
	};
}

function accepted(file: string, seams: BloodSeams): BloodProgram {
	const version = seams.versionOf(file);
	if (version === undefined)
		throw new BloodInvalidError(
			`${file} is not Blood Browser: the first line of its --version output is not 'blood-browser <version>'. Next: set DG_BLOOD_BROWSER to the blood-browser program, or remove the other program from PATH.`,
		);
	return { path: file, version };
}

export function resolveBlood(overrides: Partial<BloodSeams> = {}): BloodProgram {
	const seams = { ...realSeams(), ...overrides };
	if (seams.platform === "win32")
		throw new BloodMissingError("Blood Browser has no Windows build. Next: use --browser=chrome, chromium or msedge, or run dg in WSL.");
	const set = seams.env["DG_BLOOD_BROWSER"];
	if (set) {
		const file = path.resolve(set);
		if (!seams.exists(file))
			throw new BloodInvalidError(`DG_BLOOD_BROWSER is set to ${set}, but no file is there. Next: correct the path or unset DG_BLOOD_BROWSER.`);
		return accepted(file, seams);
	}
	const installed = path.join(seams.home, ".local", "bin", PROGRAM);
	const found = seams.which(PROGRAM) ?? (seams.exists(installed) ? installed : null);
	if (found) return accepted(found, seams);
	throw new BloodMissingError(
		[
			"Blood Browser not found. Tried:",
			"  DG_BLOOD_BROWSER (unset)",
			`  ${PROGRAM} on PATH`,
			`  ${installed}`,
			"dg does not download Blood Browser. Next: ask the person to install it from https://bloodbrowser.context.dev/ , or set DG_BLOOD_BROWSER to the path of the blood-browser program.",
		].join("\n"),
	);
}

/** The PHI list for a start of Blood Browser. A list that cannot be read throws. */
export function bloodSites(read: () => readonly string[]): readonly string[] {
	try {
		return read();
	} catch (error) {
		throw new Error(BLOOD_CONFIG_ERROR(String(error instanceof Error ? error.message : error).split("\n")[0] ?? ""));
	}
}

export type PickDeps = {
	env: Record<string, string | undefined>;
	bloodEnabled(): boolean;
	phiSites(): readonly string[];
	resolveBlood(): BloodProgram;
};

const EXCLUDED_FLAGS = ["browser", "from", "profile"] as const;

/** The Blood Browser program for a headless scratch open that names no browser, or nothing. */
export function pickBlood(args: ParsedArgs, headless: boolean, deps: PickDeps): BloodProgram | undefined {
	if (!headless || args.flags["scratch"] !== true || args.flags["wsl-headed"] !== undefined) return undefined;
	if (EXCLUDED_FLAGS.some((name) => stringFlag(args, name) !== undefined)) return undefined;
	if (deps.env["DG_BROWSER"] || deps.env["DG_VERIFY_BROWSER"]) return undefined;
	if (!deps.bloodEnabled()) return undefined;
	if (listedSites(deps) !== 0) return undefined;
	try {
		return deps.resolveBlood();
	} catch (error) {
		if (error instanceof BloodMissingError) return undefined;
		throw error;
	}
}

function listedSites(deps: PickDeps): number {
	try {
		return deps.phiSites().length;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

export async function bloodStartCheck(page: Page): Promise<void> {
	try {
		await page.ariaSnapshot();
		return;
	} catch {}
	try {
		await page.goto("about:blank");
		await page.ariaSnapshot();
	} catch (error) {
		throw new Error(`Blood Browser start check failed: ${String(error).split("\n")[0]}`);
	}
}
