import { homedir } from "node:os";
import { join } from "node:path";
import { phiHostListed } from "@dg/common";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import { assertNotBlocked } from "@dg/common/node/layout";
import { MESSAGES_URL, askSendApproval, createScriptedMessagesBrowser, runSsms } from "@dg/ssms";
import { launchCdpBrowser } from "../utils/cdp-harness";
import { readPhiSites } from "../utils/phi-config";

function ssmsPaths(env: NodeJS.ProcessEnv): DgPaths {
	return resolveDgPaths({ env, homeDir: env.HOME || homedir() });
}

const asksForHelp = (args: readonly string[]): boolean =>
	args.length === 0 || args.includes("--help") || args.includes("-h");

export function ssmsCommandRuntime(stdin: {
	isTTY?: boolean;
	resume?: () => void;
	pause?: () => void;
	once: (event: "data", listener: (chunk: Uint8Array) => void) => void;
} = process.stdin): { stdinIsTTY: boolean; ask?: (draftId: string) => Promise<boolean> } {
	const stdinIsTTY = stdin.isTTY === true;
	return {
		stdinIsTTY,
		ask: stdinIsTTY
			? (draftId) => askSendApproval(draftId, stdin, (line) => process.stderr.write(line))
			: undefined,
	};
}

export const SSMS_LISTED_ERROR = "ssms opens messages.google.com, which is listed in [pw] phi_sites, so dg's own browser does not open it.";

/** The refusal when the one address that ssms opens is on the PHI site list, or undefined. */
export const ssmsPhiRefusal = (sites: readonly string[]): string | undefined =>
	phiHostListed(new URL(MESSAGES_URL).hostname, sites) ? SSMS_LISTED_ERROR : undefined;

export async function runSsmsCommand(args: string[]): Promise<number> {
	const needsBrowser =
		args[0] === "google" && !args.includes("--help") && !args.includes("-h");
	const paths = ssmsPaths(process.env);
	if (!asksForHelp(args)) assertNotBlocked(paths, "ssms");
	const refused = needsBrowser ? ssmsPhiRefusal(readPhiSites(process.env)) : undefined;
	if (refused) {
		console.error(refused);
		return 1;
	}
	const home = paths.stateDir;
	const result = await runSsms(args, {
		stdio: "inherit",
		env: process.env,
		home,
		...ssmsCommandRuntime(),
		openBrowser: needsBrowser
			? async () => {
					const page = await launchCdpBrowser({
						profileDir: join(home, "ssms", "google-profile"),
						url: MESSAGES_URL,
						headless: process.env.DG_SSMS_HEADLESS === "1",
					});
					return createScriptedMessagesBrowser(page);
				}
			: undefined,
	});
	return result.code;
}
