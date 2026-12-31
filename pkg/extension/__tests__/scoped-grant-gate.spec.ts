import { describe, expect, it } from "bun:test";
import { PW_EXT_READ_ONLY_LEAD, PW_EXT_READ_ONLY_TAIL } from "@dg/common";
import { ENDED_MESSAGE } from "@/lib/background/session-control";
import { REVOKED_DURING } from "@/lib/background/phi-hidden";
import { REQUESTS } from "./utils/scoped-grant-requests";
import { errorOf, NOW, OTHER, SESSION, SITE, scopedHarness } from "./utils/scoped-grant-harness";

const NAMED = "example.test and its subdomains";
const SNIPE = /\bthe agent may not use .* Nothing ran\./s;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const READ = { choice: "read", scope: "session", remember: "session" } as const;
const ALLOW = { choice: "allow", scope: "session", remember: "session" } as const;

describe("a read grant lets read verbs run and nothing else", () => {
	it("runs a snapshot with no second prompt", async () => {
		const h = scopedHarness();
		await h.grantRead();

		const result = await h.run(REQUESTS.snapshot);

		expect(result.ok).toBe(true);
		expect(h.asked).toEqual([]);
	});

	it.each(["click", "fill", "press", "hover", "type", "reload", "go-back", "go-forward", "mousewheel", "upload", "fetch", "trusted"] as const)(
		"opens the site prompt for %s without the read-only card and runs nothing before the answer",
		async (verb) => {
			const h = scopedHarness({ answers: [{ answer: "timeout" }] });
			await h.grantRead();
			const scripts = h.fake.raw.scripting.executeScript.mock.calls.length;

			const result = await h.run(REQUESTS[verb]);

			expect(h.asked).toHaveLength(1);
			expect(h.asked[0]).toMatchObject({ siteKey: SITE, need: "full" });
			expect(errorOf(result)).toBe(`No answer in the browser within 60 seconds; the agent may not use ${NAMED}. Nothing ran.`);
			expect(h.fake.raw.scripting.executeScript.mock.calls.length).toBe(scripts);
			expect(h.fake.state.debuggerLog).toEqual([]);
		},
	);

	it.each(["eval", "localstorage-set", "sessionstorage-clear", "localstorage-delete"] as const)(
		"refuses %s with no prompt and runs no script",
		async (verb) => {
			const h = scopedHarness();
			await h.grantRead();
			const scripts = h.fake.raw.scripting.executeScript.mock.calls.length;

			const result = await h.run(REQUESTS[verb]);

			expect(errorOf(result)).toContain("not on this session's allowed sites");
			expect(h.fake.raw.scripting.executeScript.mock.calls.length).toBe(scripts);
		},
	);

	it("lets the full Allow after a read grant run the click, and clears the read entry", async () => {
		const h = scopedHarness({ answers: [{ answer: "allow" }] });
		await h.grantRead();

		const result = await h.run(REQUESTS.click);

		expect(result.ok).toBe(true);
		expect(await h.control.allowed(SESSION, SITE)).toBe(true);
	});

	it("ignores a stored entry that claims full access", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		h.fake.session.set(`pwExtScoped:${SESSION}`, [{ site: SITE, access: "full", source: "prompt" }]);

		const result = await h.run(REQUESTS.snapshot);

		expect(h.asked).toHaveLength(1);
		expect(result.ok).toBe(false);
	});

	it("asks again after the grant has expired, and keeps no stale entry", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.grantRead(SITE, { expiresAt: NOW });

		await h.run(REQUESTS.snapshot);

		expect(h.asked).toHaveLength(1);
		expect(h.fake.session.get(`pwExtScoped:${SESSION}`)).toBeUndefined();
	});

	it("keeps a grant that has not expired and does not move its end", async () => {
		const h = scopedHarness();
		await h.grantRead(SITE, { expiresAt: NOW + 1000 });

		await h.run(REQUESTS.snapshot);

		expect(h.asked).toEqual([]);
		expect(h.fake.session.get(`pwExtScoped:${SESSION}`)).toEqual([{ site: SITE, access: "read", source: "prompt", expiresAt: NOW + 1000 }]);
	});

	it("asks for another site when the page of the agent tab sits there, as after a redirect", async () => {
		const h = scopedHarness({ tabUrl: `${OTHER}/landing`, answers: [{ answer: "timeout" }] });
		await h.grantRead();

		const result = await h.run(REQUESTS.snapshot);

		expect(h.asked).toHaveLength(1);
		expect(h.asked[0]?.siteKey).toBe(OTHER);
		expect(result.ok).toBe(false);
	});

	it("asks for another site when the agent opens an address there", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.grantRead();

		await h.run({ verb: "open", url: `${OTHER}/x` });

		expect(h.asked.map(({ siteKey }) => siteKey)).toEqual([OTHER]);
	});

	it("ends at Stop: every later verb fails with the Stop error and the grant is gone", async () => {
		const h = scopedHarness();
		await h.grantRead();

		await h.handler.stop(SESSION);

		const result = await h.run(REQUESTS.snapshot);
		expect(errorOf(result)).toBe(ENDED_MESSAGE.stop);
		expect(h.fake.session.get(`pwExtScoped:${SESSION}`)).toBeUndefined();
		expect(await h.control.readAllowed(SESSION, SITE, NOW)).toBe(false);
	});

	it("ends when the last tab closes", async () => {
		const h = scopedHarness();
		await h.grantRead();

		await h.handler.stop(SESSION, "last-tab");

		expect(errorOf(await h.run(REQUESTS.snapshot))).toBe(ENDED_MESSAGE["last-tab"]);
		expect(h.fake.session.get(`pwExtScoped:${SESSION}`)).toBeUndefined();
	});

	it("refuses a read grant written after Stop", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.handler.stop(SESSION);

		expect(await h.grantRead()).toBe(false);
		expect(h.fake.session.get(`pwExtScoped:${SESSION}`)).toBeUndefined();
	});

	it("stays refused for page data under the PHI flag, and lets open and current through", async () => {
		const h = scopedHarness();
		await h.grantRead();

		for (const verb of ["snapshot", "screenshot", "selection", "console", "network", "storage"] as const) {
			const result = await h.run(REQUESTS[verb], true);
			expect(errorOf(result)).toContain("phi_sites");
		}
		expect((await h.run(REQUESTS.current, true)).ok).toBe(true);
		expect((await h.run(REQUESTS.open, true)).ok).toBe(true);
		expect(await h.control.allowed(SESSION, SITE)).toBe(false);
	});

	it("never sets or clears the PHI flag", async () => {
		const h = scopedHarness();
		await h.grantRead();

		await h.run(REQUESTS.snapshot);
		await h.run(REQUESTS.snapshot, true);

		expect(h.storedKeys().filter((key) => key.startsWith("agentWindowPhi:"))).toEqual([]);
	});
});

describe("a read grant with a real PHI flag and after a worker restart", () => {
	const FLAG = `agentWindowPhi:${SESSION}:${SITE}`;

	it("refuses page reads on a site the person flagged, lets open and current through, and keeps the flag", async () => {
		const h = scopedHarness({ real: true });
		h.fake.session.set(FLAG, true);
		await h.grantRead();

		for (const verb of ["snapshot", "screenshot", "selection", "console"] as const)
			expect(errorOf(await h.run(REQUESTS[verb]))).toContain("flagged as PHI");
		expect((await h.run(REQUESTS.current)).ok).toBe(true);
		expect((await h.run(REQUESTS.open)).ok).toBe(true);

		expect(h.fake.session.get(FLAG)).toBe(true);
		expect(await h.control.readAllowed(SESSION, SITE, NOW)).toBe(true);
	});

	it("sets no flag when the read-only card is chosen", async () => {
		const h = scopedHarness({ real: true });
		const pending = h.run(REQUESTS.snapshot);
		await tick();
		await tick();
		h.prompted.answer("id1", READ);
		await pending;

		expect(h.fake.session.get(FLAG)).toBeUndefined();
	});

	it("tells the agent about the Stop, not a Deny, when Stop lands while a read prompt is open", async () => {
		const h = scopedHarness({ real: true });
		const pending = h.run(REQUESTS.snapshot);
		await tick();
		await tick();
		await h.handler.stop(SESSION);
		h.prompted.answer("id1", READ);

		expect(errorOf(await pending)).toBe(ENDED_MESSAGE.stop);
		expect(await h.control.readAllowed(SESSION, SITE, NOW)).toBe(false);
	});

	it("keeps the grant for a new control and handler on the same browser session storage", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.grantRead();

		h.restart();
		const result = await h.run(REQUESTS.snapshot);

		expect(result.ok).toBe(true);
		expect(h.asked).toEqual([]);
	});

	it("still refuses a click after the restart", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.grantRead();

		h.restart();
		await h.run(REQUESTS.click);

		expect(h.asked).toHaveLength(1);
	});
});

describe("network and storage with values under a read grant", () => {
	it.each(["network", "storage"] as const)("%s --values opens the values popup only, and its Allow adds no site grant", async (verb) => {
		const h = scopedHarness({ valuesAnswer: { answer: "allow", remember: false, scope: "session" } });
		await h.grantRead();

		await h.run({ ...REQUESTS[verb], values: true });

		expect(h.asked).toEqual([]);
		expect(h.valuesAsked).toHaveLength(1);
		expect(await h.control.allowed(SESSION, SITE)).toBe(false);
		expect(await h.control.readAllowed(SESSION, SITE, NOW)).toBe(true);
	});

	const valuesHarness = (during: (h: ReturnType<typeof scopedHarness>) => Promise<unknown>, real = false) => {
		const h: ReturnType<typeof scopedHarness> = scopedHarness({
			real,
			valuesAnswer: { answer: "allow", remember: false, scope: "session" },
			duringValues: () => during(h),
		});
		const kinds: unknown[] = [];
		h.fake.state.script = (details) => {
			const kind = (details as { args?: { kind?: unknown }[] }).args?.[0]?.kind;
			if (kind !== undefined) kinds.push(kind);
			return undefined;
		};
		return { h, kinds };
	};

	it.each(["network", "storage"] as const)("%s --values reads nothing when the read grant is revoked while the values popup is open", async (verb) => {
		const { h, kinds } = valuesHarness((held) => held.control.revokeScoped(SESSION, SITE));
		await h.grantRead();

		const result = await h.run({ ...REQUESTS[verb], values: true });

		expect(h.valuesAsked).toHaveLength(1);
		expect(errorOf(result)).toBe(REVOKED_DURING);
		expect(kinds).toEqual([]);
	});

	it.each([
		["network", { ...REQUESTS.network, values: true }],
		["storage", { ...REQUESTS.storage, values: true }],
		["fetch", { ...REQUESTS.fetch, values: true }],
		["credential", REQUESTS.credential],
	] as const)("%s reads nothing when the full Allow is revoked while the values popup is open", async (_verb, request) => {
		const { h, kinds } = valuesHarness((held) => held.control.removeSite(SESSION, SITE));
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ ...request });

		expect(h.valuesAsked).toHaveLength(1);
		expect(errorOf(result)).toContain("no longer allowed");
		expect(kinds).toEqual([]);
	});

	it.each([
		["fetch", { ...REQUESTS.fetch, values: true }],
		["credential", REQUESTS.credential],
	] as const)("%s reads nothing when only a read grant is left after the values popup", async (_verb, request) => {
		const { h, kinds } = valuesHarness(async (held) => {
			await held.control.removeSite(SESSION, SITE);
			await held.grantRead();
		});
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ ...request });

		expect(errorOf(result)).toContain("no longer allowed");
		expect(kinds).toEqual([]);
	});

	it.each(["network", "storage"] as const)("%s --values reads nothing when a PHI grant arrives while the values popup is open", async (verb) => {
		const { h, kinds } = valuesHarness((held) => held.shared.add("session-2", { kind: "site", site: SITE, phi: true }), true);
		await h.grantRead();

		const result = await h.run({ ...REQUESTS[verb], values: true });

		expect(h.valuesAsked).toHaveLength(1);
		expect(errorOf(result)).toContain("PHI");
		expect(kinds).toEqual([]);
	});

	it("network --values still reads when a full Allow replaces the read grant while the values popup is open", async () => {
		const { h, kinds } = valuesHarness((held) => held.control.allow(SESSION, SITE));
		await h.grantRead();

		await h.run({ ...REQUESTS.network, values: true });

		expect(kinds).toContain("read");
	});

	it("asks the values popup of nobody when the values verb has no grant at all", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });

		await h.run({ ...REQUESTS.network, values: true });

		expect(h.asked).toHaveLength(1);
		expect(h.valuesAsked).toEqual([]);
	});
});

describe("one prompt for two verbs of a new site", () => {
	it("runs the snapshot and refuses the click after Allow read-only, and nothing is clicked", async () => {
		const h = scopedHarness({ real: true });
		const kinds: unknown[] = [];
		h.fake.state.script = (details) => {
			kinds.push((details as { args?: { kind?: unknown }[] }).args?.[0]?.kind);
			return { tree: "t", text: "x" };
		};
		const click = h.run(REQUESTS.click);
		const snapshot = h.run(REQUESTS.snapshot);
		await tick();
		await tick();
		expect(h.prompted.show("id1")).toMatchObject({ siteKey: SITE });
		expect(h.prompted.show("id2")).toBeUndefined();

		h.prompted.answer("id1", READ);
		const [clicked, snapped] = await Promise.all([click, snapshot]);

		expect(snapped.ok).toBe(true);
		expect(errorOf(clicked)).toBe(`${PW_EXT_READ_ONLY_LEAD} the agent may not use ${NAMED}. Nothing ran.${PW_EXT_READ_ONLY_TAIL}`);
		expect(errorOf(clicked)).toMatch(SNIPE);
		expect(errorOf(clicked).endsWith("Retry.")).toBe(false);
		expect(h.fake.state.debuggerLog).toEqual([]);
		expect(kinds).toContain("snapshot");
		expect(kinds).not.toContain("click");
		expect(await h.control.allowed(SESSION, SITE)).toBe(false);
	});

	it("runs both verbs after a full Allow", async () => {
		const h = scopedHarness({ real: true });
		const click = h.run(REQUESTS.click);
		const snapshot = h.run(REQUESTS.snapshot);
		await tick();
		await tick();

		h.prompted.answer("id1", ALLOW);
		const [clicked, snapped] = await Promise.all([click, snapshot]);

		expect(clicked.ok).toBe(true);
		expect(snapped.ok).toBe(true);
	});

	it("shares one prompt between two read verbs and runs both after Allow read-only", async () => {
		const h = scopedHarness({ real: true });
		const first = h.run(REQUESTS.snapshot);
		const second = h.run(REQUESTS.screenshot);
		await tick();
		await tick();
		expect(h.prompted.opened).toBe(1);

		h.prompted.answer("id1", READ);

		expect((await first).ok).toBe(true);
		expect((await second).ok).toBe(true);
	});

	it("runs a read verb with no new prompt after the read-only card, then opens a prompt without that card for a click", async () => {
		const h = scopedHarness({ real: true });
		const first = h.run(REQUESTS.snapshot);
		await tick();
		await tick();
		h.prompted.answer("id1", READ);
		await first;

		const click = h.run(REQUESTS.click);
		await tick();
		await tick();

		expect(h.prompted.show("id2")).toMatchObject({ need: "full" });
		h.prompted.answer("id2", { choice: "deny", scope: "session", remember: "session" });
		expect(errorOf(await click)).toContain("The user clicked Deny in the browser");
	});

	it("keeps the sentence the snipe driver reads in the deny, closed, timeout and unopened refusals", async () => {
		for (const answer of ["deny", "closed", "timeout", "unopened"] as const) {
			const h = scopedHarness({ answers: [{ answer }] });
			await h.grantRead();

			expect(errorOf(await h.run(REQUESTS.click))).toMatch(SNIPE);
		}
	});
});

describe("revoking a site grant that shares the site with a read grant", () => {
	it("keeps page reads refused under a shared PHI grant and asks again once that grant is revoked", async () => {
		const h = scopedHarness({ real: true });
		await h.grantRead();
		await h.shared.add("session-b", { kind: "site", site: SITE, phi: true });

		expect(errorOf(await h.run(REQUESTS.snapshot))).toContain("flagged as PHI");

		await h.shared.remove({ kind: "site", site: SITE });
		await h.control.dropSite(SITE);
		const pending = h.run(REQUESTS.snapshot);
		await tick();
		await tick();

		expect(h.prompted.show("id1")).toMatchObject({ siteKey: SITE });
		h.prompted.answer("id1", { choice: "deny", scope: "session", remember: "session" });
		expect((await pending).ok).toBe(false);
	});
});

describe("revoke and Revoke all", () => {
	it.each([
		["the read grant of this session", SESSION, true],
		["the read grant of another session", "session-b", false],
	])("ends a snapshot that runs only when the person revokes %s", async (_name, sessionId, ends) => {
		const h = scopedHarness();
		await h.grantRead();
		let revoked = false;
		h.fake.state.script = async () => {
			if (!revoked) {
				revoked = true;
				await h.control.revokeScoped(sessionId, SITE);
			}
			return { tree: "t", text: "x" };
		};

		const result = await h.run(REQUESTS.snapshot);

		expect(errorOf(result)).toBe(ends ? REVOKED_DURING : "");
	});

	it("starts a new capture epoch and drops the values approval of that session and site only", async () => {
		const h = scopedHarness();
		await h.grantRead();
		for (const [id, site] of [[SESSION, SITE], [SESSION, OTHER], ["session-b", SITE]] as const) await h.control.allowValues(id, site);
		const epochs = () => Promise.all([[SESSION, SITE], [SESSION, OTHER], ["session-b", SITE]].map(([id, site]) => h.control.captureEpoch(id as string, site as string)));
		const before = await epochs();

		await h.control.revokeScoped(SESSION, SITE);

		const after = await epochs();
		expect(after.map((epoch, index) => epoch !== before[index])).toEqual([true, false, false]);
		expect(await Promise.all([h.control.valuesAllowed(SESSION, SITE), h.control.valuesAllowed(SESSION, OTHER), h.control.valuesAllowed("session-b", SITE)])).toEqual([false, true, true]);
	});

	it("makes the next snapshot ask again after the person revokes the grant", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.grantRead();
		await h.control.revokeScoped(SESSION, SITE);

		await h.run(REQUESTS.snapshot);

		expect(h.asked).toHaveLength(1);
	});

	it("asks again after dropAllSites", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.grantRead();
		await h.control.dropAllSites();

		await h.run(REQUESTS.snapshot);

		expect(h.asked).toHaveLength(1);
	});

	it("keeps a read grant out of a new session of the same agent group", async () => {
		const h = scopedHarness({ answers: [{ answer: "timeout" }] });
		await h.control.adoptSites(SESSION, "key-1");
		await h.grantRead();
		await h.control.parkSites(SESSION, "key-1");
		await h.control.forget(SESSION);
		await h.control.adoptSites(SESSION, "key-1");

		await h.run(REQUESTS.snapshot);

		expect(h.asked).toHaveLength(1);
	});
});
