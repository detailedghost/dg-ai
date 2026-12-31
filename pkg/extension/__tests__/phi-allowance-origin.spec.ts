import { describe, expect, it } from "bun:test";
import { CONFIG_READABLE_KEY, CONFIG_SITES_PREFIX, createPhiAllowances, createPhiGate, PHI_ALLOWANCE_MSG, registerPhiAllowance } from "@/lib/background/phi-allowance";

const ID = "ext-id";
const POPUP = { id: ID, url: `chrome-extension://${ID}/popup.html` };
const SHOWN = "https://chart.phi.test";
const OTHER = "https://ehr.phi.test";
const LOW = "https://low.test";
const TAB = 4;

function area() {
	const held = new Map<string, unknown>();
	return {
		held,
		get: async (keys: string | string[] | null) =>
			keys === null ? Object.fromEntries(held) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)])),
		set: async (items: Record<string, unknown>) => {
			for (const [key, value] of Object.entries(items)) held.set(key, value);
		},
		remove: async (keys: string | string[]) => {
			for (const key of Array.isArray(keys) ? keys : [keys]) held.delete(key);
		},
	};
}

type Reply = { ok: boolean; reason?: string; view?: { origin?: string; phi: boolean; level?: string; unknown?: boolean | string } } | undefined;

function popup(shownUrl = `${SHOWN}/chart/1`, { listed = true }: { listed?: boolean } = {}) {
	const session = area();
	if (listed) void session.set({ [CONFIG_READABLE_KEY]: true, [`${CONFIG_SITES_PREFIX}earlier`]: [] });
	const marks = { read: async (): Promise<boolean> => true };
	let url: string | undefined = shownUrl;
	let held: Promise<void> = Promise.resolve();
	const allowances = createPhiAllowances({ storage: { session } });
	const gate = createPhiGate({ siteAllow: { siteMarked: () => marks.read() }, allowances, storage: { session } });
	const listeners: ((message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown)[] = [];
	registerPhiAllowance({
		runtime: { id: ID, getURL: (path) => `chrome-extension://${ID}/${path}`, onMessage: { addListener: (listener) => listeners.push(listener) } },
		allowances,
		gate,
		tabUrl: async () => (await held, url),
	});
	const send = (message: unknown) =>
		new Promise<Reply>((resolve) => {
			listeners[0]?.(message, POPUP, resolve as (value: unknown) => void);
		});
	const hold = () => {
		let release: () => void = () => undefined;
		held = new Promise((resolve) => (release = resolve));
		return () => release();
	};
	const free = () => void (held = Promise.resolve());
	const breakTab = () => void (held = Promise.reject(new Error("No tab with this id")));
	return { session, marks, allowances, send, hold, free, breakTab, moveTo: (next: string | undefined) => void (url = next) };
}

const give = (choice: string, origin?: string) => ({ type: PHI_ALLOWANCE_MSG.set, tabId: TAB, choice, ...(origin === undefined ? {} : { origin }) });

describe("a PHI allowance goes to the site that the person saw", () => {
	it("is given when the tab still shows the site of the choice", async () => {
		const h = popup();

		const reply = await h.send(give("all", SHOWN));

		expect(reply?.ok).toBe(true);
		expect(await h.allowances.all()).toEqual({ [SHOWN]: "all" });
	});

	it.each(["the end of a session", "a later Off"])("is not given when %s comes while the choice still runs", async (end) => {
		const h = popup();
		const release = h.hold();
		const choice = h.send(give("all", SHOWN));
		const off = end === "a later Off" ? h.send(give("off", SHOWN)) : h.allowances.clearAll();
		release();

		expect((await choice)?.ok).toBe(false);
		await off;
		expect(await h.allowances.all()).toEqual({});
	});

	it.each([["still shows the site", `${SHOWN}/chart/1`], ["moved to another site", `${OTHER}/chart/42`]])("keeps a newer choice when an older Off is slow and the tab %s", async (_, address) => {
		const h = popup();
		await h.allowances.set(SHOWN, "capture");
		const release = h.hold();
		const off = h.send(give("off", SHOWN));
		h.free();
		const choice = h.send(give("all", SHOWN));
		expect((await choice)?.ok).toBe(true);
		h.moveTo(address);
		release();

		expect((await off)?.ok).toBe(true);
		expect(await h.allowances.all()).toEqual({ [SHOWN]: "all" });
	});

	it("keeps a newer Everything when an older choice for recording is slow", async () => {
		const h = popup();
		const release = h.hold();
		const older = h.send(give("capture", SHOWN));
		h.free();
		expect((await h.send(give("all", SHOWN)))?.ok).toBe(true);
		release();

		expect((await older)?.ok).toBe(false);
		expect(await h.allowances.all()).toEqual({ [SHOWN]: "all" });
	});

	it("ends Everything when the choice for recording became stale by a choice for another site", async () => {
		const h = popup();
		await h.allowances.set(SHOWN, "all");
		const release = h.hold();
		const older = h.send(give("capture", SHOWN));
		await h.allowances.set(OTHER, "capture");
		release();

		expect((await older)?.ok).toBe(false);
		expect(await h.allowances.all()).toEqual({ [OTHER]: "capture" });
	});

	it.each([["for another site", give("capture", OTHER)], ["that is refused", give("all")]])("does not stay when a choice %s comes while it is written", async (_, next) => {
		const h = popup();
		let write: () => void = () => undefined;
		const set = h.session.set;
		h.session.set = async (items) => {
			await new Promise<void>((resolve) => (write = resolve));
			h.session.set = set;
			await set(items);
		};
		const first = h.send(give("all", SHOWN));
		await new Promise((resolve) => setTimeout(resolve, 1));
		const second = h.send(next);
		write();

		expect((await first)?.ok).toBe(false);
		await second;
		expect(await h.allowances.all()).toEqual({});
	});

	it("says that the choice is not known while the storage cannot be read, and Off still clears it", async () => {
		const h = popup();
		await h.allowances.set(SHOWN, "all");
		const get = h.session.get;
		h.session.get = async () => Promise.reject(new Error("the storage is busy"));

		expect((await h.send({ type: PHI_ALLOWANCE_MSG.get, tabId: TAB }))?.view).toEqual({ origin: SHOWN, phi: true, level: undefined, unknown: true });

		await h.send(give("off", SHOWN));
		h.session.get = get;
		expect(await h.allowances.all()).toEqual({});
	});

	it.each(["capture", "all"])("does not give %s while the marks cannot be read, or on a site that is not PHI", async (choice) => {
		const h = popup();
		h.marks.read = async () => Promise.reject(new Error("the storage is busy"));

		const unknown = await h.send(give(choice, SHOWN));
		h.marks.read = async () => false;
		const plain = await h.send(give(choice, SHOWN));

		expect(unknown).toMatchObject({ ok: false, reason: expect.stringContaining("could not be read"), view: { unknown: true } });
		expect(plain).toMatchObject({ ok: false, reason: expect.stringContaining("not a PHI site"), view: { phi: false } });
		expect(await h.allowances.all()).toEqual({});
	});

	it.each(["the marks cannot be read", "the tab moved to another site", "the tab is gone", "the browser cannot say what the tab shows", "the allowances cannot be read"])("ends Everything for good when the change to recording only fails because %s", async (why) => {
		const h = popup();
		await h.allowances.set(SHOWN, "all");
		const { get } = h.session;
		if (why === "the marks cannot be read") h.marks.read = async () => Promise.reject(new Error("the storage is busy"));
		else if (why === "the tab moved to another site") h.moveTo(OTHER);
		else if (why === "the tab is gone") h.moveTo(undefined);
		else if (why === "the browser cannot say what the tab shows") h.breakTab();
		else h.session.get = async () => Promise.reject(new Error("the storage is busy"));

		const reply = await h.send(give("capture", SHOWN));
		h.session.get = get;

		expect(reply?.ok).toBe(false);
		expect(await h.allowances.levelOf(SHOWN)).toBeUndefined();
		expect(await createPhiAllowances({ storage: { session: h.session } }).levelOf(SHOWN)).toBeUndefined();
	});

	it("keeps a newer Everything when an older, slow change to recording only fails", async () => {
		const h = popup();
		const release = h.hold();
		const slow = h.send(give("capture", SHOWN));
		h.free();
		await h.send(give("all", SHOWN));
		h.moveTo(OTHER);
		release();

		expect((await slow)?.ok).toBe(false);
		expect(await h.allowances.levelOf(SHOWN)).toBe("all");
	});

	it.each(["capture", "all"])("does not give %s while the dg daemon could not read the PHI site list", async (choice) => {
		const h = popup();
		await h.allowances.set(SHOWN, "capture");
		await h.session.set({ [CONFIG_READABLE_KEY]: false, [`${CONFIG_SITES_PREFIX}earlier`]: [SHOWN] });

		const reply = await h.send(give(choice, SHOWN));

		expect(reply).toMatchObject({ ok: false, reason: expect.stringContaining("could not be read"), view: { phi: true, unknown: true } });
		expect(await h.allowances.levelOf(SHOWN)).toBe("capture");
		expect((await h.send(give("off", SHOWN)))?.ok).toBe(true);
		expect(await h.allowances.all()).toEqual({});
	});

	it.each(["capture", "all"])("does not give %s until the daemon has sent the PHI site list, and takes Off", async (choice) => {
		const h = popup(undefined, { listed: false });

		const shown = await h.send({ type: PHI_ALLOWANCE_MSG.get, tabId: TAB });
		const reply = await h.send(give(choice, SHOWN));

		expect(shown?.view).toEqual({ origin: SHOWN, phi: true, level: undefined, unknown: "no-list" });
		expect(reply).toMatchObject({ ok: false, reason: expect.stringContaining("has not sent its PHI site list"), view: { phi: true, unknown: "no-list" } });
		expect(await h.allowances.all()).toEqual({});
		await h.allowances.set(SHOWN, "all");
		expect((await h.send(give("off", SHOWN)))?.ok).toBe(true);
		expect(await h.allowances.all()).toEqual({});
	});

	it("shows nothing about a site that nobody marked while there is no list", async () => {
		const h = popup(undefined, { listed: false });
		h.marks.read = async () => false;

		expect((await h.send({ type: PHI_ALLOWANCE_MSG.get, tabId: TAB }))?.view).toEqual({ origin: SHOWN, phi: false, level: undefined });
	});

	it("ends Everything with Off when the tab is gone", async () => {
		const h = popup();
		await h.allowances.set(SHOWN, "all");
		h.moveTo(undefined);

		expect((await h.send(give("off", SHOWN)))?.ok).toBe(true);
		expect(await h.allowances.all()).toEqual({});
	});

	it.each(["capture", "all"])("refuses %s when the tab moved to another PHI site after the popup drew", async (choice) => {
		const h = popup();
		await h.send({ type: PHI_ALLOWANCE_MSG.get, tabId: TAB });
		h.moveTo(`${OTHER}/chart/42`);

		const reply = await h.send(give(choice, SHOWN));

		expect(reply?.ok).toBe(false);
		expect(await h.allowances.all()).toEqual({});
	});

	it.each(["capture", "all"])("refuses %s when the tab moved to another site while the PHI state was read", async (choice) => {
		const h = popup();
		h.marks.read = async () => {
			h.moveTo(`${OTHER}/chart/42`);
			return true;
		};

		const reply = await h.send(give(choice, SHOWN));

		expect(reply?.ok).toBe(false);
		expect(reply?.reason).toContain(OTHER);
		expect(await h.allowances.all()).toEqual({});
	});

	it("answers a refused choice with the site that the tab shows now and says why", async () => {
		const h = popup();
		h.moveTo(`${OTHER}/chart/42`);

		const reply = await h.send(give("all", SHOWN));

		expect(reply?.view?.origin).toBe(OTHER);
		expect(reply?.reason).toContain(OTHER);
		expect(reply?.reason).toContain(SHOWN);
		expect(reply?.reason).toMatch(/nothing was allowed/i);
	});

	it("refuses a choice when the tab moved to a site that is not PHI", async () => {
		const h = popup();
		h.moveTo(`${LOW}/a`);

		await h.send(give("all", SHOWN));

		expect(await h.allowances.all()).toEqual({});
	});

	it("refuses a choice when only the scheme or the port differs", async () => {
		const h = popup();
		h.moveTo("http://chart.phi.test/chart/1");
		await h.send(give("all", SHOWN));
		h.moveTo("https://chart.phi.test:8443/chart/1");
		await h.send(give("all", SHOWN));

		expect(await h.allowances.all()).toEqual({});
	});

	it("refuses a choice that names no site, a site that is not a web origin, or a site that is not a string", async () => {
		const h = popup();

		for (const origin of [undefined, "", "about:blank", "javascript:1", "not a url"]) await h.send(give("all", origin));
		await h.send({ ...give("all"), origin: 42 });
		await h.send({ ...give("all"), origin: { href: SHOWN } });

		expect(await h.allowances.all()).toEqual({});
	});

	it("takes the shown site with a path, and treats a final dot as the same site", async () => {
		const h = popup(`${SHOWN}./chart/1`);

		expect((await h.send(give("all", `${SHOWN}/other/path`)))?.ok).toBe(true);
		expect(await h.allowances.all()).toEqual({ [SHOWN]: "all" });
	});

	it("turns the allowance off for the site that was shown even when the tab moved, and leaves the new site alone", async () => {
		const h = popup();
		await h.allowances.set(SHOWN, "all");
		await h.allowances.set(OTHER, "capture");
		h.moveTo(`${OTHER}/chart/42`);

		const reply = await h.send(give("off", SHOWN));

		expect(await h.allowances.all()).toEqual({ [OTHER]: "capture" });
		expect(reply?.view?.origin).toBe(OTHER);
		expect(reply?.view?.level).toBe("capture");
		expect(reply?.reason).toContain(SHOWN);
	});

	it("does not turn the allowance off for a site that the tab shows when the choice names none", async () => {
		const h = popup();
		await h.allowances.set(SHOWN, "all");

		await h.send(give("off"));

		expect(await h.allowances.all()).toEqual({ [SHOWN]: "all" });
	});

	it("gives no reason when nothing moved", async () => {
		const h = popup();

		expect((await h.send(give("capture", SHOWN)))?.reason).toBeUndefined();
	});
});
