import { randomUUID } from "node:crypto";
import { type Driver, type DriverReply, type DriverVerb, type ReplyClass, parseCount, parseCurrent } from "./driver";
import type { Recipe, Step } from "./recipe";

export const LEAD_SECONDS = 120;

const CHALLENGE_TITLE = /captcha|are you human|verify you are human|just a moment|attention required|access denied|too many requests|\b429\b|waiting room|queue/i;
const CHALLENGE_SELECTORS =
	'iframe[src*="recaptcha"], iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], iframe[src*="arkoselabs.com"], #challenge-form, [id^="px-captcha"]';

export type RunOptions = { item: string; shown: string; mode: "dry-run"; at?: Date; maxTotal?: string };
export type RunDeps = { driver: Driver; now: () => Date; log: (line: string) => void };
export type StepResult = { page: string; name: string; verb: Step["verb"]; result: "found" | "missing" | "ambiguous" | "not-reached" };
export type RunResult = {
	run: string;
	shop: string;
	item: string;
	mode: RunOptions["mode"];
	status: "dry-run-passed" | "dry-run-failed";
	reason: string | null;
	page: string | null;
	step: string | null;
	steps: StepResult[];
	total: string | null;
	maxTotal: string | null;
	at: string | null;
	startsIn: number | null;
	leadOk: boolean | null;
	startedAt: string;
	firedAt: string | null;
	endedAt: string;
	alert: null;
	notice: null;
};

class Stop extends Error {
	constructor(readonly reason: string) {
		super(reason);
	}
}

const STOP_REASON: Record<Exclude<ReplyClass, "ok">, string> = {
	"stopped-by-human": "stopped-by-human",
	"phi-site": "phi-site",
	"site-not-allowed": "site-not-allowed",
	"no-session": "no-session",
	timeout: "browser-timeout",
	"browser-error": "browser-error",
	"not-found": "browser-error",
	ambiguous: "browser-error",
	disabled: "browser-error",
};

/** A dry run: open the item, check the page, then count the sign-in marker and each step target of the first page. It changes nothing. */
export async function runRecipe(recipe: Recipe, options: RunOptions, deps: RunDeps): Promise<RunResult> {
	const startedAt = deps.now();
	const startsIn = options.at ? Math.floor((options.at.getTime() - startedAt.getTime()) / 1000) : null;
	const steps: StepResult[] = recipe.pages.flatMap((page) =>
		page.steps.map((step) => ({ page: page.name, name: step.name, verb: step.verb, result: "not-reached" as const })),
	);
	const first = recipe.pages[0] as Recipe["pages"][number];
	let where: { page: string | null; step: string | null } = { page: null, step: null };

	const send = async (verb: DriverVerb, args: string[]): Promise<DriverReply> => {
		const reply = await deps.driver.send(verb, args);
		if (reply.class !== "ok") throw new Stop(STOP_REASON[reply.class]);
		return reply;
	};
	const read = <T>(parse: (text: string) => T, reply: DriverReply): T => {
		try {
			return parse(reply.text);
		} catch {
			throw new Stop("browser-error");
		}
	};
	const probe = async (target: string): Promise<"found" | "missing" | "ambiguous"> => {
		const { matches } = read(parseCount, await send("count", [target]));
		return matches === 1 ? "found" : matches === 0 ? "missing" : "ambiguous";
	};

	const check = async (): Promise<string | null> => {
		deps.log("snipe: opening the item page");
		await send("open", [options.item]);
		const here = read(parseCurrent, await send("current", []));
		if (!recipe.origins.includes(originOf(here.url))) throw new Stop("off-site");
		await send("selection", []);
		deps.log("snipe: checking the page for a bot check");
		const title = read(parseCurrent, await send("current", [])).title;
		if (CHALLENGE_TITLE.test(title) || read(parseCount, await send("count", [CHALLENGE_SELECTORS])).matches > 0) throw new Stop("challenge");

		deps.log("snipe: checking the sign-in and the steps of the first page");
		where = { page: first.name, step: "signedIn" };
		const signedIn = await probe(recipe.signedIn);
		for (const [index, step] of first.steps.entries()) {
			if (step.verb === "open") continue;
			where = { page: first.name, step: step.name };
			(steps[index] as StepResult).result = await probe(step.target);
		}
		const missing = first.steps.findIndex((step, index) => step.verb !== "open" && steps[index]?.result !== "found");
		if (missing >= 0) {
			where = { page: first.name, step: (first.steps[missing] as Step).name };
			return "missing-target";
		}
		where = { page: first.name, step: "signedIn" };
		return signedIn === "found" ? null : "sign-in-needed";
	};

	let reason: string | null;
	try {
		reason = await check();
	} catch (error) {
		if (!(error instanceof Stop)) throw error;
		reason = error.reason;
	}
	if (reason === null) where = { page: null, step: null };
	deps.log(`snipe: dry run ${reason === null ? "passed" : `failed (${reason})`}`);

	return {
		run: randomUUID(),
		shop: recipe.shop,
		item: options.shown,
		mode: options.mode,
		status: reason === null ? "dry-run-passed" : "dry-run-failed",
		reason,
		page: where.page,
		step: where.step,
		steps,
		total: null,
		maxTotal: options.maxTotal ?? null,
		at: options.at?.toISOString() ?? null,
		startsIn,
		leadOk: startsIn === null ? null : startsIn >= LEAD_SECONDS,
		startedAt: startedAt.toISOString(),
		firedAt: null,
		endedAt: deps.now().toISOString(),
		alert: null,
		notice: null,
	};
}

function originOf(url: string): string {
	try {
		return new URL(url).origin;
	} catch {
		return "";
	}
}
