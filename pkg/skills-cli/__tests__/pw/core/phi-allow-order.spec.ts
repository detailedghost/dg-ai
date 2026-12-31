import { describe, expect, test } from "bun:test";
import type { BrowserContext } from "playwright-core";
import { createSharedLogins } from "../../../src/pw/core/cookies";
import { ALIVE_MS, createAliveChecks, createAllowFlow, GONE_ERROR } from "../../../src/pw/core/phi-allow";
import type { AskInput, Asked } from "../../../src/pw/core/phi-ask";
import { fakePhiList } from "../../../src/pw/test-support";
import { steps } from "../../../../common/__tests__/utils/interleave";

const EHR = "https://ehr.clinic.example";
const context = { cookies: async () => [], clearCookies: async () => undefined, addCookies: async () => undefined } as unknown as BrowserContext;

/** The verb queue of the pw daemon with a fake browser and a fake extension. */
function daemon(at: ReturnType<typeof steps>) {
	const failed: string[] = [];
	const stoppedAt = new Map<string, number>();
	const silent = new Set<(answer: Asked) => void>();
	const work: Promise<unknown>[] = [];
	let clock = 1_000_000;
	let instance = 1;
	let open = 0;
	let acted = 0;
	let opensSite = false;

	const answerTo = async (session: string): Promise<Asked> => {
		await at.pause("alive");
		if (at.pick([true, false, false, false])) return new Promise((resolve) => silent.add(resolve));
		const answer: Asked = stoppedAt.has(session) ? { yes: false, reason: "stopped" } : { yes: true };
		await at.pause("alive reply");
		return answer;
	};
	const ask = async ({ mode, agentSession = "" }: AskInput): Promise<Asked> => {
		if (mode !== "alive") return { yes: true };
		open += 1;
		return answerTo(agentSession).finally(() => (open -= 1));
	};
	const flow = createAllowFlow({ list: fakePhiList(() => [EHR]), logins: createSharedLogins(), ask, parentOf: async () => undefined, browserSession: "default", instance: () => instance });

	let relaunches: Promise<void> = Promise.resolve();
	const relaunch = (): Promise<void> =>
		(relaunches = relaunches.then(async () => {
			flow.relaunched();
			await at.pause("close");
			instance += 1;
			opensSite = flow.allowed.has(EHR);
			await at.pause("open");
		}));
	const ready = async (session: string): Promise<number> => {
		for (;;) {
			const running = flow.settle() ? relaunch() : relaunches;
			const seen = relaunches;
			await running;
			if (seen === relaunches && !flow.due()) return flow.ended(session);
		}
	};
	const checks = createAliveChecks(flow.active, async () => void ((await flow.sweep()) && (await relaunch())), () => clock);

	const act = (session: string): void => {
		acted += 1;
		if (!opensSite) return;
		if (open > 0) failed.push(`a command of ${session} starts while a check is open`);
		if (!flow.allowed.has(EHR)) failed.push(`a command of ${session} starts in the open browser after the access ended`);
	};
	let queue: Promise<unknown> = Promise.resolve();
	const verb = (session: string, caller: { gone: boolean }): void => {
		const run = async (): Promise<void> => {
			const plan = await flow.plan(EHR, session, true);
			if (plan.kind !== "go") return;
			const turn = queue.then(async () => {
				await checks.recent();
				await ready(session);
				const refusal = await flow.apply(plan, { relaunch, context: () => context, gone: () => caller.gone });
				if (caller.gone && refusal === undefined && plan.allow.length > 0) failed.push(`the Yes of ${session} stays with no caller`);
				if (refusal === GONE_ERROR && flow.allowed.has(EHR)) failed.push(`the site stays allowed for ${session} with no caller`);
				if (refusal !== undefined) return void (await ready(session));
				if (plan.allow.length > 0) await checks.fresh();
				const before = await ready(session);
				await at.pause("prepare");
				while (checks.settled()) await checks.settled();
				if (flow.ended(session) !== before) return;
				act(session);
				await at.pause("act");
				await checks.fresh();
			});
			queue = turn.catch(() => undefined);
			await turn;
		};
		work.push(run());
	};
	return {
		failed,
		work,
		verb,
		acted: () => acted,
		timer: () => void work.push(checks.join()),
		advance: () => void (clock += ALIVE_MS),
		stop: (session: string) => void stoppedAt.set(session, clock),
		start: (session: string) => void stoppedAt.delete(session),
		timeout: () => {
			for (const end of silent) end({ yes: false, reason: "timeout" });
			silent.clear();
		},
		silent: () => silent.size,
		allowed: () => flow.allowed.has(EHR),
	};
}

describe("the order of commands and checks of the asking session", () => {
	test("600 orders of commands, checks that end late or never, Stop and callers that leave start no command in doubt", async () => {
		let acted = 0;
		for (let seed = 1; seed <= 600; seed += 1) {
			const at = steps(seed);
			const d = daemon(at);
			const callers: { gone: boolean }[] = [];
			const operations: (() => void)[] = [
				...["a", "a", "b"].map((session) => () => {
					const caller = { gone: false };
					callers.push(caller);
					d.verb(session, caller);
				}),
				d.timer,
				d.timer,
				d.advance,
				() => d.stop("a"),
				() => d.start("a"),
				d.timeout,
				() => {
					if (callers.length > 0) at.pick(callers).gone = true;
				},
			];
			for (let step = 0; step < 30; step += 1) {
				if (at.waiting() === 0 || at.pick([true, false, false])) at.pick(operations)();
				else at.release();
				await at.settle();
			}
			for (let quiet = false; !quiet; ) {
				await at.drain();
				quiet = d.silent() === 0;
				d.timeout();
				await at.settle();
			}
			await at.all(...d.work);
			acted += d.acted();
			expect(d.failed.map((text) => `seed ${seed}: ${text}`)).toEqual([]);
		}
		expect(acted).toBeGreaterThan(600);
	});
});
