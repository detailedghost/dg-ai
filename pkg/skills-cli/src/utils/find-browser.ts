import { existsSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import { DgCliError } from "@dg/common";
import { PW_MODES } from "@dg/common/node";

export type FinderSeams = {
	env: Record<string, string | undefined>;
	platform: NodeJS.Platform;
	which(name: string): string | null;
	exists(file: string): boolean;
};

export const PATH_CANDIDATES = [
	"google-chrome",
	"google-chrome-stable",
	"microsoft-edge",
	"microsoft-edge-stable",
	"brave-browser",
	"brave",
	"brave-browser-beta",
	"brave-browser-nightly",
	"chromium",
	"chromium-browser",
	"vivaldi",
	"vivaldi-stable",
	"google-chrome-for-testing",
	"chrome-for-testing",
];

const DARWIN_APPS = [
	"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
	"/Applications/Brave Browser Beta.app/Contents/MacOS/Brave Browser Beta",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
];

const WINDOWS_APPS = [
	"\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
	"\\BraveSoftware\\Brave-Browser-Beta\\Application\\brave.exe",
	"\\Chromium\\Application\\chrome.exe",
	"\\Vivaldi\\Application\\vivaldi.exe",
];

export const DEFAULT_FINDER_SEAMS: FinderSeams = {
	env: process.env,
	platform: process.platform,
	which: (name) => Bun.which(name, { PATH: process.env["PATH"] ?? "" }),
	exists: existsSync,
};

export function windowsPrefixes(
	env: Record<string, string | undefined> = process.env,
): string[] {
	const drive = env["HOMEDRIVE"];
	return [
		env["LOCALAPPDATA"],
		env["PROGRAMFILES"],
		env["PROGRAMFILES(X86)"],
		drive && `${drive}\\Program Files`,
		drive && `${drive}\\Program Files (x86)`,
	].filter((prefix): prefix is string => Boolean(prefix));
}

export function assertBrowserPath(env: Record<string, string | undefined>): void {
	const word = env["DG_BROWSER"]?.toLowerCase();
	if (word && (PW_MODES as readonly string[]).includes(word))
		throw new DgCliError(
			`dg: DG_BROWSER is the browser executable path, not a pw mode. Next: set DG_PW_MODE=${word}.`,
		);
}

type Env = Record<string, string | undefined>;

function isConfiguredBlood(file: string, env: Env): boolean {
	const configured = env["DG_BLOOD_BROWSER"];
	if (!configured) return false;
	try {
		return realpathSync(file) === realpathSync(configured);
	} catch {
		return false;
	}
}

function isBloodBrowser(file: string, env: Env = process.env): boolean {
	if (!existsSync(file)) return false;
	if (isConfiguredBlood(file, env)) return true;
	if (path.basename(file).toLowerCase() === "blood-browser") return true;
	try {
		const link = readlinkSync(file);
		return isBloodBrowser(path.isAbsolute(link) ? link : `${path.dirname(file)}/${link}`, env);
	} catch {
		return false;
	}
}

export const isChromiumFile = (file: string): boolean => existsSync(file) && !isBloodBrowser(file);

export function browserOverride(
	env: Record<string, string | undefined> = process.env,
): string | null {
	assertBrowserPath(env);
	const variable = env["DG_BROWSER"] ? "DG_BROWSER" : "DG_VERIFY_BROWSER";
	const value = env[variable];
	if (!value) return null;
	if (!isBloodBrowser(Bun.which(value, { PATH: env["PATH"] ?? "" }) ?? value, env)) return value;
	throw new DgCliError(
		`dg: ${variable} points at Blood Browser. dg starts Blood Browser by itself for a headless --scratch open, or with dg pw open --browser=blood. Next: unset ${variable}.`,
	);
}

function appPaths(seams: FinderSeams): string[] {
	if (seams.platform === "darwin") return DARWIN_APPS;
	if (seams.platform !== "win32") return [];
	return windowsPrefixes(seams.env).flatMap((prefix) =>
		WINDOWS_APPS.map((app) => path.win32.join(prefix, app)),
	);
}

export function searchedLocations(
	seams: FinderSeams = DEFAULT_FINDER_SEAMS,
): string[] {
	return [
		...PATH_CANDIDATES.map((name) => `${name} on PATH`),
		...appPaths(seams),
	];
}

/** A Chromium-family binary on PATH or in the usual app folders. */
export function findInstalledChromium(
	seams: FinderSeams = DEFAULT_FINDER_SEAMS,
): string | null {
	const override = browserOverride(seams.env);
	if (override) return override;
	for (const name of PATH_CANDIDATES) {
		const found = seams.which(name);
		if (found && !isBloodBrowser(found, seams.env)) return found;
	}
	return appPaths(seams).find((file) => seams.exists(file) && !isBloodBrowser(file, seams.env)) ?? null;
}
