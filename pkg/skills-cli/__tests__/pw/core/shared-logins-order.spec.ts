import { describe, expect, test } from "bun:test";
import type { BrowserContext, Cookie } from "playwright-core";
import { clearSharedLogins, createSharedLogins, type Limited } from "../../../src/pw/core/cookies";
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

/** A time limit that ends when the test says so. */
function limit() {
	const waiting = new Set<() => void>();
	const limited: Limited = (work, onTimeout) =>
		new Promise((resolve, reject) => {
			const expire = (): void => {
				waiting.delete(expire);
				try {
					onTimeout();
				} catch (error) {
					reject(error);
				}
			};
			waiting.add(expire);
			work.finally(() => waiting.delete(expire)).then(resolve, reject);
		});
	return { limited, expire: (): void => [...waiting].forEach((end) => end()), active: (): boolean => waiting.size > 0 };
}

const ending = (logins: ReturnType<typeof createSharedLogins>, hosts: string[]) => hosts.some((domain) => logins.isRestored(cookie(domain, "")) && !logins.approved(EHR, domain));

describe("the order of login changes in one browser", () => {
	const setup = async () => {
		const at = steps();
		const b = browser(at.pause);
		const { limited, expire } = limit();
		const logins = createSharedLogins(limited);
		logins.hold([cookie(SHARED, "HELD")]);
		const approve = (host: string) => logins.approve(b.context, EHR, host, [EHR]);
		return { at, b, logins, approve, expire };
	};

	test("a login revoked during its own write is gone when the approval ends", async () => {
		const { at, b, logins, approve } = await setup();
		const work = approve(PORTAL);
		await at.until("write");
		logins.revokePair(EHR, PORTAL);
		await at.all(work);
		expect([b.value(PORTAL), logins.ending()]).toEqual([undefined, false]);
	});

	test.each([`delete ${PORTAL}`, `delete ${PORTAL} reply`])("a cookie call that never ends at '%s' fails each flush, and the next browser flushes", async (stuck) => {
		const { at, b, logins, approve, expire } = await setup();
		await at.all(approve(PORTAL));
		logins.revokePair(EHR, PORTAL);
		const flushes = Promise.allSettled([logins.flush(b.context), logins.flush(b.context)]);
		await at.until(stuck);
		at.take(stuck);
		expire();
		expect((await flushes).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
		await expect(logins.flush(b.context)).rejects.toThrow("in time");
		expect(logins.ending()).toBe(true);
		logins.retire();
		logins.closed();
		const next = browser(at.pause);
		await at.all(logins.flush(next.context));
		expect(logins.ending()).toBe(false);
		await at.all(logins.approve(next.context, EHR, PORTAL, [EHR]));
		expect(next.value(PORTAL)).toBe("HELD");
	});

	test("a look at the cookies that ends late writes nothing, in the old browser and in the new one", async () => {
		const { at, b, logins, approve, expire } = await setup();
		const work = approve(PORTAL);
		await at.until("read reply");
		const late = at.take("read reply");
		expire();
		await expect(work).rejects.toThrow("in time");
		const next = browser(at.pause);
		await at.all(logins.flush(next.context).catch(() => undefined));
		late();
		await at.drain();
		expect([b.value(PORTAL), next.value(PORTAL), logins.isRestored(cookie(PORTAL, ""))]).toEqual([undefined, undefined, false]);
	});

	test("a delete that ends late after retire keeps the copy hidden from the state that the next browser gets", async () => {
		const { at, b, logins, approve } = await setup();
		await at.all(approve(PORTAL));
		logins.revokePair(EHR, PORTAL);
		const old = logins.flush(b.context).catch(() => undefined);
		await at.until(`delete ${PORTAL} reply`);
		const late = at.take(`delete ${PORTAL} reply`);
		logins.retire();
		late();
		await old;
		expect(logins.isRestored(cookie(PORTAL, ""))).toBe(true);
	});

	test("after a delete that did not end, the next browser keeps the cookie that the host set there", async () => {
		const { at, b, logins, approve, expire } = await setup();
		await at.all(approve(PORTAL));
		logins.revokePair(EHR, PORTAL);
		const old = logins.flush(b.context).catch(() => undefined);
		await at.until(`delete ${PORTAL}`);
		at.take(`delete ${PORTAL}`);
		expire();
		await old;
		logins.retire();
		logins.closed();
		const next = browser(at.pause);
		next.put([cookie(PORTAL, "OWN")]);
		await at.all(logins.flush(next.context));
		expect([next.value(PORTAL), logins.isRestored(cookie(PORTAL, ""))]).toEqual(["OWN", false]);
	});

	test("a clear without an approval that does not end fails the browser", async () => {
		const { at, b, logins, expire } = await setup();
		const clear = clearSharedLogins(b.context, [EHR], logins);
		clear.catch(() => undefined);
		await at.until("read");
		at.take("read");
		expire();
		await expect(clear).rejects.toThrow("in time");
		await expect(logins.flush(b.context)).rejects.toThrow("in time");
	});

	test("a late read without an approval does not replace a newer held login", async () => {
		const { at, b, logins, approve } = await setup();
		b.put([cookie(SHARED, "OLD")]);
		const first = clearSharedLogins(b.context, [EHR], logins).catch(() => undefined);
		await at.until("read reply");
		const late = at.take("read reply");
		b.put([cookie(SHARED, "NEWER")]);
		await at.all(clearSharedLogins(b.context, [EHR], logins));
		late();
		await at.all(first);
		await at.all(approve(PORTAL));
		expect(b.value(PORTAL)).toBe("NEWER");
	});

	test("a browser with no approval and no copy does not wait behind a stuck call", async () => {
		const { at, b, logins, approve } = await setup();
		const work = approve(PORTAL).catch(() => undefined);
		await at.until("read");
		at.take("read");
		logins.revokePair(EHR, PORTAL);
		b.put([cookie(SHARED, "NEW")]);
		await at.all(logins.flush(b.context), clearSharedLogins(b.context, [EHR], logins));
		expect(b.value(SHARED)).toBeUndefined();
		void work;
	});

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

	test("400 orders of approve, revoke, list change, relaunch, new cookies, stuck and late calls, and commands keep each rule", async () => {
		for (let seed = 1; seed <= 400; seed += 1) {
			const at = steps(seed);
			const { limited, expire, active } = limit();
			const logins = createSharedLogins(limited);
			const stuck: (() => void)[] = [];
			const timed = <T>(work: Promise<T>): Promise<T> =>
				limited(work, () => {
					throw new Error("in time");
				});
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
				logins.retire();
				const jar = await timed(old.context.cookies()).catch(() => []);
				if (b !== old) return;
				const carried = jar.filter((one) => one.domain !== SHARED && !logins.isRestored(one));
				old.close();
				logins.closed();
				b = browser(at.pause);
				b.put(carried);
				for (const [host, value] of own) b.put([cookie(host, value)]);
			};
			const command = async (): Promise<void> => {
				const target = b;
				do await logins.flush(target.context).catch(relaunch);
				while (target === b && ending(logins, hosts));
				if (target !== b) return;
				for (const host of hosts) {
					const value = b.value(host);
					if (value?.startsWith("HELD") && !logins.approved(EHR, host)) fail(`a command runs with the ended login of ${host}`);
					if (value?.startsWith("HELD") && sites.includes(PARENT)) fail(`a covered login is at ${host}`);
				}
			};
			const finished = async (work: Promise<unknown>): Promise<void> => {
				const target = b;
				await work;
				if (target !== b) return;
				if (logins.ending()) fail("a doomed copy is left after the work");
				for (const host of hosts) if (b.value(host)?.startsWith("HELD") && !logins.approved(EHR, host)) fail(`the ended login of ${host} stays between commands`);
			};
			const operations: (() => void)[] = [
				...hosts.flatMap((host) => [
					() => run(finished(logins.approve(b.context, EHR, host, sites)).catch(() => logins.revokePair(EHR, host))),
					() => logins.revokePair(EHR, host),
				]),
				() => run(command()),
				() => run(command()),
				() => run(finished(logins.flush(b.context))),
				() => {
					if (at.waiting() > 0 && at.pick([true, false])) stuck.push(at.takeAny());
				},
				() => expire(),
				() => stuck.shift()?.(),
				() => {
					const inTurn = hosts.some((host) => logins.approved(EHR, host) || logins.isRestored(cookie(host, "")));
					const clear = timed(clearSharedLogins(b.context, sites, logins));
					run(inTurn ? finished(clear) : clear);
				},
				() => run(relaunch()),
				() => {
					sites = sites.length === 1 ? [EHR, PARENT] : [EHR];
					logins.endAll();
				},
				() => {
					if (at.waiting() + stuck.length > 0) return;
					b.put([cookie(SHARED, `HELD-${(values += 1)}`)]);
				},
				() => {
					if (at.waiting() + stuck.length > 0) return;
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
			for (let quiet = false; !quiet; ) {
				await at.drain();
				quiet = !active();
				expire();
				await at.settle();
			}
			await at.all(...work);
			await at.all(command());
			while (stuck.length > 0) {
				stuck.shift()?.();
				await at.drain();
			}
			for (const [host, value] of own) if (b.value(host) !== value) fail(`a late call changed the cookie of ${host}`);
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
