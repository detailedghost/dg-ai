import { DgCliError } from "@dg/common";
import { scratchRoot, stateRoot } from "@dg/common/node";
import {
	allowRuleCheck,
	extOnlyChecks,
	noAllowRuleCheck,
	skillFilesCheck,
} from "../doctor/checks";
import { rootCheck } from "../doctor/shared";
import { type DoctorCheck, ok, warn } from "../doctor/types";
import { isWSL } from "@dg/common/node";
import { BloodInvalidError, BloodMissingError, type BloodProgram, bloodEnabled, resolveBlood } from "./core/blood";
import { type SystemChannel, systemBrowserPresent } from "./core/browser";
import { exePath } from "./core/windows";
import { downloadedChromium } from "./core/downloaded";
import { findInstalledChromium } from "../utils/find-browser";
import { readPhiSites } from "../utils/phi-config";

const SYSTEM_CHANNELS: SystemChannel[] = ["chrome", "msedge"];

export interface BrowserPresentDeps {
	isWSL(): boolean;
	system(channel: SystemChannel): boolean;
	windows(channel: SystemChannel): boolean;
}

const BROWSER_DEPS: BrowserPresentDeps = {
	isWSL,
	system: systemBrowserPresent,
	windows: (channel) => exePath(channel) !== null,
};

/** Matches pw open: on WSL a Windows Chrome or Edge counts as present. */
export function browserPresent(
	channel: SystemChannel,
	deps: BrowserPresentDeps = BROWSER_DEPS,
): boolean {
	return deps.system(channel) || (deps.isWSL() && deps.windows(channel));
}

export function createBrowserCheck(
	system: (channel: SystemChannel) => boolean,
	installed: () => string | null = () => null,
): DoctorCheck {
	return {
		id: "browser",
		run(ctx) {
			const channel = SYSTEM_CHANNELS.find((candidate) => system(candidate));
			if (channel) return ok(`browser: ${channel} (system)`);
			let binary: string | null;
			try {
				binary = installed();
			} catch (error) {
				if (error instanceof DgCliError) return warn(error.message);
				throw error;
			}
			if (binary) return ok(`browser: ${binary} (installed)`);
			const downloaded = downloadedChromium(
				ctx.paths.browsersDir,
			);
			if (downloaded)
				return ok(`browser: chromium ${downloaded.version} (downloaded)`);
			return warn(
				"browser: none found, pw cannot open a page",
				"dg pw install-browser",
			);
		},
	};
}

export const browserStatusCheck = createBrowserCheck(
	(channel) => browserPresent(channel),
	() => findInstalledChromium(),
);

export function createBloodCheck(seams: {
	resolveBlood(): BloodProgram;
	bloodEnabled(): boolean;
	phiSites(): readonly string[];
}): DoctorCheck {
	return {
		id: "blood",
		run({ env }) {
			let program: BloodProgram;
			try {
				program = seams.resolveBlood();
			} catch (error) {
				if (error instanceof BloodInvalidError) return warn(`blood browser: not in use: ${error.message}`);
				if (!(error instanceof BloodMissingError)) throw error;
				return ok("blood browser: not installed (optional; dg does not download it)");
			}
			const found = `blood browser: ${program.path} (${program.version})`;
			const override = ["DG_BROWSER", "DG_VERIFY_BROWSER"].find((name) => env[name]);
			if (override) return ok(`${found}, not in use: ${override} is set`);
			if (!seams.bloodEnabled()) return ok(`${found}, not in use: pw.blood is off`);
			try {
				if (seams.phiSites().length > 0) return ok(`${found}, not in use: [pw] phi_sites is not empty`);
			} catch {
				return ok(`${found}, not in use: [pw] phi_sites cannot be read`);
			}
			return ok(`${found}, first for a headless --scratch open`);
		},
	};
}

export const bloodStatusCheck = createBloodCheck({
	resolveBlood: () => resolveBlood(),
	bloodEnabled: () => bloodEnabled(),
	phiSites: () => readPhiSites(),
});

export const pwChecks: DoctorCheck[] = [
	skillFilesCheck(["pw"]),
	browserStatusCheck,
	bloodStatusCheck,
	rootCheck("scratch-root", "scratch", ({ env }) => scratchRoot(env)),
	rootCheck("state-root", "state", ({ env, home }) => stateRoot(env, home)),
	allowRuleCheck("pw"),
	...extOnlyChecks,
];

export const pwCodeChecks: DoctorCheck[] = [
	skillFilesCheck(["pw"]),
	noAllowRuleCheck("pw-code"),
];
