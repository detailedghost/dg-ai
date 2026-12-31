import { envReference, MissingEnvError, type TourScript } from "@dg/common";
import { wslChromiumArgs } from "@dg/common/node";
import type { Page } from "playwright-core";
import { pickLaunch } from "../pw/core/browser";
import { phiBlock, phiPlanRefusal } from "../utils/phi-block";
import { proveBlock } from "../utils/phi-probe";
import { readPhiSites } from "../utils/phi-config";
import { loadCompanion } from "../install/companion";
import type { VerifyResult } from "../utils/demo-verify";
import { playbackSteps, recordTour, SelectorError, StepError, VIEWPORT } from "./recorder/drive";

export type VerifySession = { page: Page; close(): Promise<void> };

export type VerifyLocalDeps = {
	open(): Promise<VerifySession>;
	env?: Record<string, string | undefined>;
};

export async function openLocalSession(): Promise<VerifySession> {
	const { chromium } = await loadCompanion("pw");
	const pick = pickLaunch();
	const block = phiBlock(readPhiSites());
	const browser = await chromium.launch({
		headless: true,
		...("channel" in pick
			? { channel: pick.channel }
			: { executablePath: pick.executablePath }),
		args: [...wslChromiumArgs(), ...block.args],
		env: block.env,
	});
	try {
		const context = await browser.newContext({ viewport: VIEWPORT });
		await proveBlock(context, block.sites);
		return {
			page: await context.newPage(),
			close: () => browser.close().catch(() => undefined),
		};
	} catch (error) {
		await browser.close().catch(() => undefined);
		throw error;
	}
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const harnessError = (message: string): VerifyResult => ({
	ok: false,
	findings: [
		{
			step: 0,
			kind: "harness-error",
			message,
		},
	],
});

const flattenSetup = (script: TourScript): TourScript => {
	const { setup } = script;
	if (!setup || setup.includeInTour) return script;
	const [first, ...rest] = script.steps;
	const steps =
		first && !first.navigate && setup.steps.length > 0
			? [{ ...first, navigate: script.startUrl }, ...rest]
			: script.steps;
	return { ...script, steps, setup: { ...setup, includeInTour: true } };
};

function findingFor(error: unknown, script: TourScript, shown: (text: string) => string): VerifyResult {
	const steps = playbackSteps(script);
	if (error instanceof SelectorError)
		return {
			ok: false,
			findings: [
				{
					step: error.index + 1,
					kind: "selector-unresolved",
					selector: steps[error.index]?.step.selector ?? "",
				},
			],
		};
	if (error instanceof StepError)
		return {
			ok: false,
			findings: [{ step: error.index + 1, kind: "harness-error", message: shown(error.message) }],
		};
	if (error instanceof MissingEnvError) {
		const at = steps.findIndex(
			({ step }) =>
				step.action?.do === "fill" && envReference(step.action.value) === error.variable,
		);
		return {
			ok: false,
			findings: [{ step: at + 1, kind: "env-unset", variable: error.variable }],
		};
	}
	return harnessError(shown(messageOf(error)));
}

export async function verifyLocal(
	given: TourScript,
	deps: VerifyLocalDeps = { open: openLocalSession },
): Promise<VerifyResult> {
	const script = flattenSetup(given);
	let session: VerifySession;
	let sites: readonly string[];
	try {
		sites = readPhiSites();
		const refused = phiPlanRefusal(script, sites);
		if (refused) throw new Error(refused);
		session = await deps.open();
	} catch (error) {
		return harnessError(messageOf(error));
	}
	try {
		await recordTour(session.page, script, {
			env: deps.env ?? process.env,
			overlays: false,
			hold: () => 0,
		});
		return { ok: true, findings: [] };
	} catch (error) {
		const { hideListed } = await import("../pw/core/phi");
		return findingFor(error, script, (text) => hideListed(text, sites));
	} finally {
		await session.close().catch(() => undefined);
	}
}
