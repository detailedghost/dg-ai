import { describe, expect, test } from "bun:test";
import type { BrowserContext, Cookie } from "playwright-core";
import { clearSharedLogins, createSharedLogins } from "../../../src/pw/core/cookies";
import { steps } from "../../../../common/__tests__/utils/interleave";

const EHR = "https://ehr.clinic.example";
const PARENT = "https://clinic.example";
const PORTAL = "portal.clinic.example";
const THIRD = "third.clinic.example";
const SHARED = ".clinic.example";

const cookie = (domain: string, value: string): Cookie => ({ name: "sso", value, domain, path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" });

/** A browser whose calls wait before and after their effect. */
function browser(pause: (name: string) => Promise<void>) {
	let jar: Cookie[] = [];
	let open = true;
	const call = async <T>(name: string, effect: () => T): Promise<T> => {
		await pause(name);
		if (!open) throw new Error("closed");
		const result = effect();
		await pause(`${name} reply`);
		return result;
	};
	const put = (added: Cookie[]) => (jar = [...jar.filter((c) => !added.some((a) => a.domain === c.domain)), ...added]);
	const drop = (domain: string) => (jar = jar.filter((c) => c.domain !== domain));
	const context = {
		cookies: () => call("read", () => [...jar]),
		clearCookies: ({ domain }: { domain: string }) => call(`delete ${domain}`, () => void drop(domain)),
		addCookies: (added: Cookie[]) => call("write", () => void put(added)),
	} as unknown as BrowserContext;
	return { context, put, drop, value: (domain: string) => jar.find((c) => c.domain === domain)?.value, close: () => void (open = false) };
}

const ending = (logins: ReturnType<typeof createSharedLogins>, hosts: string[]) => hosts.some((domain) => logins.isRestored(cookie(domain, "")) && !logins.approved(EHR, domain));

describe("the order of login changes in one browser", () => {
	const setup = async () => {
		const at = steps();
		const b = browser(at.pause);
		const logins = createSharedLogins();
		logins.hold([cookie(SHARED, "HELD")]);
		const approve = (host: string) => logins.approve(b.context, EHR, host, [EHR]);
		return { at, b, logins, approve };
	};

	test("a login revoked while a flush waits is gone when the flush ends", async () => {
		const { at, b, logins, approve } = await setup();
		await at.all(approve(PORTAL), approve(THIRD));
		logins.revokePair(EHR, PORTAL);
		const flushing = logins.flush(b.context);
		await at.until(`delete ${PORTAL}`);
		logins.revokePair(EHR, THIRD);
		await at.all(flushing);
		expect([b.value(PORTAL), b.value(THIRD)]).toEqual([undefined, undefined]);
	});

	test("an approval that ends during the look at the cookies leaves the cookie of the host", async () => {
		const { at, b, logins, approve } = await setup();
		b.put([cookie(PORTAL, "OWN")]);
		const work = approve(PORTAL);
		await at.until("read");
		logins.revokePair(EHR, PORTAL);
		await at.all(work, logins.flush(b.context));
		expect(b.value(PORTAL)).toBe("OWN");
	});

	test("a new Yes during a flush keeps its copy", async () => {
		const { at, b, logins, approve } = await setup();
		await at.all(approve(PORTAL));
		logins.revokePair(EHR, PORTAL);
		const flushing = logins.flush(b.context);
		await at.until("read");
		const resume = at.take("read");
		const again = approve(PORTAL);
		await at.drain();
		resume();
		await at.all(again, flushing);
		expect([logins.approved(EHR, PORTAL), b.value(PORTAL)]).toEqual([true, "HELD"]);
	});

	test("400 orders of approve, revoke, list change, relaunch, new cookies and commands keep each rule", async () => {
		for (let seed = 1; seed <= 400; seed += 1) {
			const at = steps(seed);
			const logins = createSharedLogins();
			let b = browser(at.pause);
			let sites = [EHR];
			let values = 1;
			const own = new Map<string, string>();
			const touched = new Set<string>();
			const failed: string[] = [];
			const hosts = [PORTAL, THIRD];
			logins.hold([cookie(SHARED, "HELD-1")]);
			const work: Promise<unknown>[] = [];
			const run = (task: Promise<unknown>) => void work.push(task.catch(() => undefined));
			const fail = (text: string) => void failed.push(`seed ${seed}: ${text}`);
			const relaunch = async (): Promise<void> => {
				const old = b;
				logins.endAll();
				await logins.flush(old.context).catch(() => undefined);
				if (b !== old) return;
				old.close();
				b = browser(at.pause);
				for (const [host, value] of own) b.put([cookie(host, value)]);
			};
			const command = async (): Promise<void> => {
				const target = b;
				do await logins.flush(target.context).catch(() => undefined);
				while (target === b && ending(logins, hosts));
				if (target !== b) return;
				for (const host of hosts) {
					const value = b.value(host);
					if (value?.startsWith("HELD") && !logins.approved(EHR, host)) fail(`a command runs with the ended login of ${host}`);
					if (value?.startsWith("HELD") && sites.includes(PARENT)) fail(`a covered login is at ${host}`);
				}
			};
			const operations: (() => void)[] = [
				...hosts.flatMap((host) => [
					() => run(logins.approve(b.context, EHR, host, sites).catch(() => logins.revokePair(EHR, host))),
					() => logins.revokePair(EHR, host),
				]),
				() => run(command()),
				() => run(command()),
				() => run(logins.flush(b.context)),
				() => run(clearSharedLogins(b.context, sites, logins)),
				() => run(relaunch()),
				() => {
					sites = sites.length === 1 ? [EHR, PARENT] : [EHR];
					logins.endAll();
				},
				() => {
					if (at.waiting() > 0) return;
					b.put([cookie(SHARED, `HELD-${(values += 1)}`)]);
				},
				() => {
					if (at.waiting() > 0) return;
					const host = at.pick(hosts);
					if (own.has(host)) return;
					touched.add(host);
					if (b.value(host) !== undefined || logins.isRestored(cookie(host, ""))) return void (at.pick([true, false]) ? b.drop(host) : b.put([cookie(host, `CHANGED-${(values += 1)}`)]));
					own.set(host, `OWN-${(values += 1)}`);
					b.put([cookie(host, own.get(host) as string)]);
				},
			];
			for (let step = 0; step < 24; step += 1) {
				if (at.waiting() === 0 || at.pick([true, false, false])) at.pick(operations)();
				else at.release();
				await at.settle();
				for (const [host, value] of own) if (b.value(host) !== value) fail(`the cookie of ${host} is ${b.value(host)}, not ${value}`);
			}
			await at.all(...work);
			await at.all(command());
			if (!sites.includes(PARENT)) {
				sites = [EHR];
				await at.all(clearSharedLogins(b.context, sites, logins));
				for (const host of hosts) if (logins.approved(EHR, host) && !touched.has(host) && !b.value(host)?.startsWith("HELD")) fail(`the approved copy of ${host} is lost`);
			}
			expect(failed).toEqual([]);
		}
	});
});
