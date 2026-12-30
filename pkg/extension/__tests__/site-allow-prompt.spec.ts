import { describe, expect, it } from "bun:test";
import { createGrantStore, createSharedGrants, type GrantAnswer } from "@/lib/background/grant-store";
import { createIdbGrantNonces } from "@/lib/background/webmcp-grant-nonces";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";
import { IDBFactory } from "fake-indexeddb";
import { createSessionControl } from "@/lib/background/session-control";
import { siteOf } from "@/lib/background/site-key";
import {
	createSiteAllow,
	PhiCaptureRefusedError,
	registerSiteAllow,
	SITE_ALLOW_MSG,
	type SiteAllowWindows,
} from "@/lib/background/site-allow-prompt";

function memoryStorage() {
	const data: Record<string, unknown> = {};
	return {
		data,
		session: {
			get: async (key: string | null) => (key === null ? { ...data } : { [key]: data[key] }),
			set: async (items: Record<string, unknown>) => void Object.assign(data, items),
			remove: async (key: string) => void delete data[key],
		},
	};
}

const ALLOW: GrantAnswer = { choice: "allow", scope: "session", remember: "session" };
const PHI: GrantAnswer = { ...ALLOW, choice: "phi" };
const DENY: GrantAnswer = { ...ALLOW, choice: "deny" };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup({
	timeoutMs = 60_000,
	open,
	onAllow,
}: {
	timeoutMs?: number;
	open?: () => Promise<number | undefined>;
	onAllow?: (storage: ReturnType<typeof memoryStorage>) => void;
} = {}) {
	const storage = memoryStorage();
	const sessionControl = createSessionControl({ storage });
	const control = {
		allowed: sessionControl.allowed,
		allow: async (sessionId: string, siteKey: string) => {
			onAllow?.(storage);
			return sessionControl.allow(sessionId, siteKey);
		},
		removeSite: sessionControl.removeSite,
		revokeMark: sessionControl.revokeMark,
		phiGroupKey: sessionControl.phiGroupKey,
		groupHeld: sessionControl.groupHeld,
		grantScoped: sessionControl.grantScoped,
		revokeScoped: sessionControl.revokeScoped,
	};
	const opened: string[] = [];
	const closed: number[] = [];
	const removed: ((windowId: number) => void)[] = [];
	let ids = 0;
	const windows: SiteAllowWindows = {
		open: open ?? (async (url) => (opened.push(url), 500 + opened.length)),
		close: async (windowId) => void closed.push(windowId),
		onRemoved: (listener) => void removed.push(listener),
	};
	const allow = createSiteAllow({
		control,
		storage,
		windows,
		pageUrl: (path) => `chrome-extension://dg${path}`,
		timeoutMs,
		newId: () => `id${++ids}`,
	});
	return { allow, control: sessionControl, storage, opened, closed, removed };
}

describe("requestSiteAllow", () => {
	it("opens the prompt page and resolves allow after an Allow click, storing it for the session", async () => {
		const { allow, control, opened } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		expect(opened).toEqual(["chrome-extension://dg/site-allow.html?id=id1"]);
		expect(allow.show("id1")).toMatchObject({ siteKey: "https://example.com", sessionId: "s1" });
		await tick();
		allow.answer("id1", ALLOW);
		expect(await pending).toEqual({ answer: "allow" });
		expect(await control.allowed("s1", "https://example.com")).toBe(true);
		expect(await control.allowed("s2", "https://example.com")).toBe(false);
	});

	it("resolves deny after a Deny click and stores nothing", async () => {
		const { allow, control } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		allow.answer("id1", DENY);
		expect(await pending).toEqual({ answer: "deny" });
		expect(await control.allowed("s1", "https://example.com")).toBe(false);
	});

	it("resolves timeout when nobody answers", async () => {
		const s = setup({ timeoutMs: 1 });
		expect(await s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" })).toEqual({ answer: "timeout" });
	});

	it("resolves closed when the prompt window closes", async () => {
		const s = setup();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		s.removed[0]?.(501);
		expect(await pending).toEqual({ answer: "closed" });
	});

	it("resolves unopened when the window cannot open, and when opening throws", async () => {
		const { allow } = setup({ open: async () => undefined });
		expect(await allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" })).toEqual({ answer: "unopened" });
		const thrown = setup({
			open: async () => {
				throw new Error("no window");
			},
		});
		expect(await thrown.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" })).toEqual({ answer: "unopened" });
	});

	it("does not prompt again for a site already allowed in the session", async () => {
		const { allow, opened } = setup();
		const first = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		allow.answer("id1", ALLOW);
		await first;
		expect(await allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" })).toEqual({ answer: "allow" });
		expect(opened).toHaveLength(1);
	});

	it("shares one prompt between concurrent requests for the same site", async () => {
		const { allow, opened } = setup();
		const a = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		const b = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		allow.answer("id1", ALLOW);
		expect([await a, await b]).toEqual([{ answer: "allow" }, { answer: "allow" }]);
		expect(opened).toHaveLength(1);
	});

	it("denies a stopped session even after an Allow click", async () => {
		const { allow, control } = setup();
		await control.stop("s1");
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		allow.answer("id1", ALLOW);
		expect(await pending).toEqual({ answer: "deny" });
	});

	it("answers nothing for an unknown or settled id", async () => {
		const { allow } = setup();
		expect(allow.show("nope")).toBeUndefined();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		allow.answer("id1", ALLOW);
		await pending;
		expect(allow.show("id1")).toBeUndefined();
	});
});

describe("PHI sites", () => {
	async function allowWithPhi(s: ReturnType<typeof setup>, phi: boolean) {
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		s.allow.answer("id1", phi ? PHI : ALLOW);
		await pending;
	}

	it("refuses snapshot and screenshot on a site the person flagged as PHI", async () => {
		const s = setup();
		await allowWithPhi(s, true);
		await expect(s.allow.assertCaptureAllowed("s1", "https://app.ehr.example.com/chart")).rejects.toBeInstanceOf(
			PhiCaptureRefusedError,
		);
	});

	it.each([
		["https://example.com", "https://app.example.com./chart"],
		["https://example.com", "https://example.com./"],
		["https://app.example.com.", "https://app.example.com/chart"],
	])("a flag on %s also refuses %s, because a dot at the end names the same server", async (siteKey, url) => {
		const s = setup();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey });
		await tick();
		s.allow.answer("id1", PHI);
		await pending;

		await expect(s.allow.assertCaptureAllowed("s1", url)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
		expect(await s.control.allowed("s1", siteOf(url).key)).toBe(false);
	});

	it("allows capture on an unflagged site and on other sessions", async () => {
		const s = setup();
		await allowWithPhi(s, true);
		await expect(s.allow.assertCaptureAllowed("s2", "https://ehr.example.com/")).resolves.toBeUndefined();
		await expect(s.allow.assertCaptureAllowed("s1", "https://other.example.org/")).resolves.toBeUndefined();
	});

	it("keeps the PHI flag off when the box stays unticked", async () => {
		const s = setup();
		await allowWithPhi(s, false);
		await expect(s.allow.assertCaptureAllowed("s1", "https://ehr.example.com/")).resolves.toBeUndefined();
	});

	it("drops the flag when the session is forgotten", async () => {
		const s = setup();
		await allowWithPhi(s, true);
		await s.allow.forget("s1");
		await expect(s.allow.assertCaptureAllowed("s1", "https://ehr.example.com/")).resolves.toBeUndefined();
	});

	it("forgets every flag of one session and leaves another session's flags", async () => {
		const s = setup();
		const requests = [
			{ sessionId: "s1", siteKey: "https://example.com" },
			{ sessionId: "s1", siteKey: "https://example.org" },
			{ sessionId: "s2", siteKey: "https://example.com" },
		].map((request) => s.allow.requestSiteAllow(request));
		await tick();
		for (const id of ["id1", "id2", "id3"]) s.allow.answer(id, PHI);
		await Promise.all(requests);
		await s.allow.forget("s1");
		for (const site of ["https://example.com/", "https://example.org/"])
			await expect(s.allow.assertCaptureAllowed("s1", site)).resolves.toBeUndefined();
		await expect(s.allow.assertCaptureAllowed("s2", "https://example.com/")).rejects.toBeInstanceOf(PhiCaptureRefusedError);
	});

	it("removes the session flag, keeps the capture mark and rethrows when the allow call throws", async () => {
		const s = setup({
			onAllow: () => {
				throw new Error("storage down");
			},
		});
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		s.allow.answer("id1", PHI);
		await expect(pending).rejects.toThrow("storage down");
		expect(Object.keys(s.storage.data)).toEqual(["phiCaptureMark:https://example.com"]);
	});

	it("stores the flag before the site counts as allowed", async () => {
		let flagged = false;
		const s = setup({
			onAllow: (storage) => void (flagged = Object.values(storage.data).some((value) => value === true)),
		});
		await allowWithPhi(s, true);
		expect(flagged).toBe(true);
	});

	it("keeps both flags when two sites are flagged in one session at once", async () => {
		const s = setup();
		const a = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		const b = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.org" });
		await tick();
		s.allow.answer("id1", PHI);
		s.allow.answer("id2", PHI);
		await Promise.all([a, b]);
		for (const site of ["https://a.example.com/", "https://b.example.org/"])
			await expect(s.allow.assertCaptureAllowed("s1", site)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
	});

	it("leaves no flag behind when a stopped session refuses the allow", async () => {
		const s = setup();
		await s.control.stop("s1");
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		s.allow.answer("id1", PHI);
		expect(await pending).toEqual({ answer: "deny" });
		await expect(s.allow.assertCaptureAllowed("s1", "https://example.com/")).resolves.toBeUndefined();
	});

	it("does not store the flag on a deny", async () => {
		const s = setup();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		s.allow.answer("id1", DENY);
		await pending;
		await expect(s.allow.assertCaptureAllowed("s1", "https://ehr.example.com/")).resolves.toBeUndefined();
	});
});

describe("registerSiteAllow", () => {
	function register() {
		const s = setup();
		let listener: (m: unknown, sender: unknown, send: (r: unknown) => void) => unknown = () => undefined;
		registerSiteAllow({
			siteAllow: s.allow,
			runtime: {
				id: "dg",
				getURL: (path) => `chrome-extension://dg${path}`,
				onMessage: { addListener: (l) => void (listener = l) },
			},
		});
		const send = (message: unknown, sender: unknown) => {
			const replies: unknown[] = [];
			listener(message, sender, (r) => replies.push(r));
			return replies;
		};
		return { ...s, send };
	}
	const page = { id: "dg", url: "chrome-extension://dg/site-allow.html?id=id1" };

	it("answers a request only for the extension's own prompt page", async () => {
		const s = register();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		expect(s.send({ type: SITE_ALLOW_MSG.answer, id: "id1", choice: "allow" }, { id: "dg", url: "https://evil.example/" })).toEqual([
			undefined,
		]);
		expect(s.send({ type: SITE_ALLOW_MSG.answer, id: "id1", choice: "allow" }, { id: "dg", tab: { id: 1 }, url: "https://evil.example/" })).toEqual([
			undefined,
		]);
		expect(s.allow.show("id1")).toBeDefined();
		expect(s.send({ type: SITE_ALLOW_MSG.answer, id: "id1", choice: "phi" }, page)).toEqual([true]);
		expect(await pending).toEqual({ answer: "allow" });
		await expect(s.allow.assertCaptureAllowed("s1", "https://example.com/")).rejects.toBeInstanceOf(PhiCaptureRefusedError);
	});

	it("returns the request to the prompt page", async () => {
		const s = register();
		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://example.com" });
		await tick();
		expect(s.send({ type: SITE_ALLOW_MSG.get, id: "id1" }, page)).toEqual([
			{ sessionId: "s1", siteKey: "https://example.com", groupAvailable: false },
		]);
	});
});

describe("site grants by scope and duration", () => {
	const SITE = "https://example.com";
	const settle = () => Bun.sleep(25);
	const DAY_MS = 24 * 60 * 60 * 1000;

	function grantSetup(options: Parameters<typeof setup>[0] & { onGroupKey?: (call: number) => void } = {}) {
		const down = { nonces: false, signer: false };
		const verified = { count: 0 };
		const ifUp = <A extends unknown[], T>(part: keyof typeof down, run: (...args: A) => Promise<T>) => async (...args: A): Promise<T> => {
			if (down[part]) throw new Error("the database is unavailable");
			return run(...args);
		};
		const base = setup(options);
		const local: Record<string, unknown> = {};
		const storage = {
			...base.storage,
			local: {
				get: async (key: string) => ({ [key]: structuredClone(local[key]) }),
				set: async (items: Record<string, unknown>) => void Object.assign(local, structuredClone(items)),
			},
		};
		const clock = { now: Date.UTC(2026, 11, 7) };
		const signer = createWebMcpSigner({
			loadKey: async () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
		});
		const nonces = createIdbGrantNonces(new IDBFactory());
		const remembered = createGrantStore({
			storage,
			storageKey: "siteRemembered",
			kind: "site",
			signer: {
				...signer,
				verify: ifUp("signer", (...args: Parameters<typeof signer.verify>) => {
					verified.count++;
					return signer.verify(...args);
				}),
			},
			nonces: { ...nonces, has: ifUp("nonces", nonces.has) },
			now: () => clock.now,
		});
		const shared = createSharedGrants({ storage: base.storage });
		const groups = new Map<string, string>();
		const boundTo = new Map<string, string>();
		let groupKeyCalls = 0;
		const grants = {
			shared,
			remembered,
			groupKeyOf: async (sessionId: string) => {
				options.onGroupKey?.((groupKeyCalls += 1));
				return groups.get(sessionId);
			},
		};
		let ids = 0;
		const control = {
			allowed: base.control.allowed,
			allow: async (sessionId: string, siteKey: string) => {
				options.onAllow?.(base.storage);
				return base.control.allow(sessionId, siteKey);
			},
			removeSite: base.control.removeSite,
			revokeMark: base.control.revokeMark,
			phiGroupKey: async (sessionId: string) => boundTo.get(sessionId) ?? groups.get(sessionId),
			groupHeld: base.control.groupHeld,
			grantScoped: base.control.grantScoped,
			revokeScoped: base.control.revokeScoped,
		};
		const allow = createSiteAllow({
			control,
			storage: base.storage,
			windows: { open: async () => 700, close: async () => undefined, onRemoved: () => undefined },
			pageUrl: (path) => `chrome-extension://dg${path}`,
			grants,
			newId: () => `g${++ids}`,
		});
		const ask = async (sessionId: string, answer: GrantAnswer) => {
			const pending = allow.requestSiteAllow({ sessionId, siteKey: SITE });
			await settle();
			const id = `g${ids}`;
			allow.answer(id, answer);
			return pending;
		};
		const opened = () => ids;
		return { ...base, allow, groups, boundTo, clock, remembered, shared, ask, opened, down, verified };
	}

	const answerOf = (scope: GrantAnswer["scope"], remember: GrantAnswer["remember"], choice: GrantAnswer["choice"] = "allow"): GrantAnswer => ({
		choice,
		scope,
		remember,
	});

	it("this session until it ends: a second session is asked again", async () => {
		const s = grantSetup();
		expect(await s.ask("s1", answerOf("session", "session"))).toEqual({ answer: "allow" });
		expect(await s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE })).toEqual({ answer: "allow" });
		expect(s.opened()).toBe(1);
		void s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
	});

	it("verifies the remembered grants once in one pass and sees a new PHI grant in the next", async () => {
		const s = grantSetup();
		let reads = 0;
		const read = s.remembered.read;
		s.remembered.read = (match) => {
			reads++;
			return read(match);
		};
		const pass = {};

		await s.allow.assertCaptureAllowed("s1", `${SITE}/a`, pass);
		await s.allow.assertCaptureAllowed("s1", "https://other.test/", pass);
		expect(reads).toBe(1);

		await s.remembered.add({ scope: "all", site: SITE, phi: true });
		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/a`, {})).rejects.toBeInstanceOf(PhiCaptureRefusedError);
		expect(reads).toBe(2);
	});

	it("verifies only the PHI grants when it checks a page read", async () => {
		const s = grantSetup();
		for (const site of [SITE, "https://a.test", "https://b.test"]) await s.remembered.add({ scope: "all", site });
		await s.remembered.add({ scope: "all", site: "https://phi.test", phi: true });
		s.verified.count = 0;

		await s.allow.assertCaptureAllowed("s1", `${SITE}/a`);
		await expect(s.allow.assertCaptureAllowed("s1", "https://phi.test/")).rejects.toBeInstanceOf(PhiCaptureRefusedError);

		expect(s.verified.count).toBe(2);
	});

	it("keeps a remembered PHI grant of the group after a reload cleared the live binding, and gives no site back", async () => {
		const s = grantSetup();
		await s.remembered.add({ scope: "group", groupKey: "folder-claude", site: SITE, phi: true });
		s.boundTo.set("s1", "folder-claude");

		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/a`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);

		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(1);
	});

	it.each(["nonces", "signer"] as const)("refuses page data on a site with a PHI grant that cannot be verified (%s)", async (part) => {
		const s = grantSetup();
		await s.remembered.add({ scope: "all", site: SITE, phi: true });
		await s.remembered.add({ scope: "all", site: "https://other.test" });
		s.down[part] = true;

		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/a`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
		await s.allow.assertCaptureAllowed("s1", "https://other.test/a");

		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(1);
	});

	it("does not admit a site from an old grant when the person revokes it before the admission", async () => {
		const s = grantSetup();
		await s.remembered.add({ scope: "all", site: SITE });
		const read = s.remembered.find;
		s.remembered.find = async (query) => {
			const found = await read(query);
			await s.control.dropSite(SITE);
			return found;
		};

		expect(await s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE })).toEqual({ answer: "closed" });
		expect(await s.control.allowed("s1", SITE)).toBe(false);
	});

	it.each([["this session", answerOf("session", "session")], ["all sessions for 30 days", answerOf("all", "30d")]])("admits nothing for %s from a question that was open when the person revoked the site", async (_name, answer) => {
		const s = grantSetup();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		await s.control.dropSite(SITE);
		s.allow.answer("g1", answer);

		expect(await pending).toEqual({ answer: "closed" });
		expect(await s.control.allowed("s1", SITE)).toBe(false);
		expect(await s.remembered.find({ site: SITE })).toBeUndefined();
	});

	it("asks again for a request made after the revoke while the earlier question is open", async () => {
		const s = grantSetup();
		const first = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		await s.control.dropSite(SITE);
		const second = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		s.allow.answer("g1", answerOf("session", "session"));
		expect(await first).toEqual({ answer: "closed" });
		const third = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
		s.allow.answer("g2", answerOf("session", "session"));

		expect(await Promise.all([second, third])).toEqual([{ answer: "allow" }, { answer: "allow" }]);
		expect(await s.control.allowed("s1", SITE)).toBe(true);
	});

	it("keeps no 30-day grant when the person revokes the site during the admission", async () => {
		const s: ReturnType<typeof grantSetup> = grantSetup({ onAllow: () => void s.control.dropSite(SITE) });

		expect((await s.ask("s1", answerOf("all", "30d"))).answer).not.toBe("allow");
		expect(await s.control.allowed("s1", SITE)).toBe(false);
		expect(await s.remembered.find({ site: SITE })).toBeUndefined();
	});

	it("keeps a PHI grant that could not be verified when another grant is written", async () => {
		const s = grantSetup();
		await s.remembered.add({ scope: "all", site: SITE, phi: true });
		s.down.nonces = true;
		await s.remembered.add({ scope: "all", site: "https://other.test" });
		s.down.nonces = false;

		expect((await s.remembered.find({ site: SITE }))?.phi).toBe(true);
	});

	it("reports one failure and leaves none unhandled when both grant lookups fail", async () => {
		const s = grantSetup();
		const loose: unknown[] = [];
		const listen = (reason: unknown) => void loose.push(reason);
		process.on("unhandledRejection", listen);
		s.remembered.read = async () => {
			throw new Error("local storage is unavailable");
		};
		s.shared.read = async () => {
			await settle();
			throw new Error("session storage is unavailable");
		};

		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/a`)).rejects.toThrow("storage is unavailable");
		await settle();
		process.off("unhandledRejection", listen);

		expect(loose).toEqual([]);
	});

	it("this session for 30 days: sessions with the same group key skip the prompt, others do not", async () => {
		const s = grantSetup();
		s.groups.set("s1", "folder-claude");
		s.groups.set("s2", "folder-claude");
		s.groups.set("s3", "other-folder");
		await s.ask("s1", answerOf("session", "30d"));
		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE })).toEqual({ answer: "allow" });
		expect(s.opened()).toBe(1);
		void s.allow.requestSiteAllow({ sessionId: "s3", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
	});

	it("this session for 30 days ends after 30 days", async () => {
		const s = grantSetup();
		s.groups.set("s1", "g");
		s.groups.set("s2", "g");
		await s.ask("s1", answerOf("session", "30d"));
		s.clock.now += 30 * DAY_MS;
		void s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
	});

	it("all sessions until this one ends: every session skips the prompt until the granting session forgets", async () => {
		const s = grantSetup();
		await s.ask("s1", answerOf("all", "session"));
		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE })).toEqual({ answer: "allow" });
		expect(s.opened()).toBe(1);
		await s.shared.forget("s1");
		void s.allow.requestSiteAllow({ sessionId: "s3", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
	});

	it("all sessions for 30 days: any session skips the prompt even with no group key", async () => {
		const s = grantSetup();
		await s.ask("s1", answerOf("all", "30d"));
		await s.shared.forget("s1");
		expect(await s.allow.requestSiteAllow({ sessionId: "s9", siteKey: SITE })).toEqual({ answer: "allow" });
		expect(s.opened()).toBe(1);
	});

	it("keeps a 30-day all-sessions Allow with PHI: a new session opens no prompt and page data stays refused", async () => {
		const s = grantSetup();
		await s.ask("s1", answerOf("all", "30d", "phi"));
		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE })).toEqual({ answer: "allow" });
		expect(s.opened()).toBe(1);
		await expect(s.allow.assertCaptureAllowed("s2", `${SITE}/chart`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
	});

	it("a revoked remembered grant prompts again on the next request, for the group and for all sessions", async () => {
		const s = grantSetup();
		s.groups.set("s1", "g");
		s.groups.set("s2", "g");
		s.groups.set("s4", "g");
		await s.ask("s1", answerOf("session", "30d"));
		await s.ask("s3", answerOf("all", "30d", "phi"));
		expect(s.opened()).toBe(2);
		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE })).toEqual({ answer: "allow" });
		expect(s.opened()).toBe(2);
		await s.remembered.revoke({ scope: "all", site: SITE });
		await s.remembered.revoke({ scope: "group", groupKey: "g", site: SITE });
		void s.allow.requestSiteAllow({ sessionId: "s4", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(3);
		expect(await s.remembered.list()).toEqual([]);
	});

	it("carries PHI through a shared grant and a group grant", async () => {
		const s = grantSetup();
		s.groups.set("s1", "g");
		s.groups.set("s2", "g");
		await s.ask("s1", answerOf("all", "session", "phi"));
		await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await expect(s.allow.assertCaptureAllowed("s2", `${SITE}/x`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
		const t = grantSetup();
		t.groups.set("s1", "g");
		t.groups.set("s2", "g");
		await t.ask("s1", answerOf("session", "30d", "phi"));
		await t.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await expect(t.allow.assertCaptureAllowed("s2", `${SITE}/x`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
	});

	it("does not flag PHI for a grant made without it", async () => {
		const s = grantSetup();
		await s.ask("s1", answerOf("all", "30d"));
		await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await expect(s.allow.assertCaptureAllowed("s2", `${SITE}/x`)).resolves.toBeUndefined();
	});

	it("refuses page data on a site a session allowed without PHI once an all-sessions PHI grant exists", async () => {
		const s = grantSetup();
		await s.ask("s1", answerOf("session", "session"));
		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/x`)).resolves.toBeUndefined();
		await s.ask("s2", answerOf("all", "30d", "phi"));
		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/x`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
		await expect(s.allow.assertCaptureAllowed("s1", "https://other.test/x")).resolves.toBeUndefined();
	});

	it("refuses page data for a shared PHI grant and for a group PHI grant of the session's group only", async () => {
		const s = grantSetup();
		s.groups.set("s1", "g");
		s.groups.set("s3", "other");
		await s.ask("s1", answerOf("session", "30d", "phi"));
		await expect(s.allow.assertCaptureAllowed("s1", `${SITE}/x`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
		await expect(s.allow.assertCaptureAllowed("s3", `${SITE}/x`)).resolves.toBeUndefined();
	});

	it("keeps PHI when a group grant without it and an all-sessions grant with it both exist", async () => {
		const s = grantSetup();
		s.groups.set("s1", "G");
		s.groups.set("s2", "G");
		await s.ask("s1", answerOf("session", "30d"));
		await s.ask("s3", answerOf("all", "30d", "phi"));
		await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await expect(s.allow.assertCaptureAllowed("s2", `${SITE}/x`)).rejects.toBeInstanceOf(PhiCaptureRefusedError);
	});

	it("closes an open prompt when its session ends and leaves no grant when the Allow arrives late", async () => {
		const s = grantSetup();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		await s.allow.forget("s1");
		s.allow.answer("g1", answerOf("all", "session"));
		expect(await pending).toEqual({ answer: "closed" });
		expect(await s.shared.list()).toEqual([]);
		expect(await s.control.allowed("s1", SITE)).toBe(false);
	});

	it("keeps no grant when the session ends while an Allow is being applied", async () => {
		let ending: Promise<void> | undefined;
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onAllow: () => void (ending = holder.allow?.forget("s1")) });
		holder.allow = s.allow;
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		s.allow.answer("g1", answerOf("all", "session"));
		await pending;
		await ending;
		expect(await s.shared.list()).toEqual([]);
	});

	it("opens no prompt and keeps no grant when the session ends before the question starts", async () => {
		const s = grantSetup();
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		const ending = s.allow.forget("s1");
		await settle();
		s.allow.answer("g1", answerOf("all", "session"));
		expect(await pending).toEqual({ answer: "closed" });
		await ending;
		expect(s.opened()).toBe(0);
		expect(await s.shared.list()).toEqual([]);
		expect(await s.control.allowed("s1", SITE)).toBe(false);
	});

	it("opens no prompt when the session ends while the group key is being read", async () => {
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onGroupKey: (call) => void (call === 1 && holder.allow?.forget("s1")) });
		holder.allow = s.allow;
		expect(await s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE })).toEqual({ answer: "closed" });
		expect(s.opened()).toBe(0);
	});

	it("leaves no allowlist entry or PHI flag when the session ends while a PHI Allow is being applied", async () => {
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onAllow: () => void holder.allow?.forget("s1") });
		holder.allow = s.allow;
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		s.allow.answer("g1", answerOf("session", "session", "phi"));
		expect(await pending).toEqual({ answer: "closed" });
		expect(await s.control.allowed("s1", SITE)).toBe(false);
		expect(await s.allow.phiSites("s1")).toEqual([]);
	});

	it("admits nothing from a remembered grant when the session ends while it is being read", async () => {
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onGroupKey: (call) => void (call === 2 && holder.allow?.forget("s2")) });
		holder.allow = s.allow;
		await s.ask("s1", answerOf("all", "30d", "phi"));
		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE })).toEqual({ answer: "closed" });
		expect(await s.control.allowed("s2", SITE)).toBe(false);
		expect(await s.allow.phiSites("s2")).toEqual([]);
	});

	it("keeps no grant, allowlist entry or flag when Revoke all lands while an Allow is being applied", async () => {
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onAllow: () => void holder.allow?.revokeAll() });
		holder.allow = s.allow;
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		s.allow.answer("g1", answerOf("all", "30d", "phi"));
		expect(await pending).toEqual({ answer: "closed" });
		expect(await s.shared.list()).toEqual([]);
		expect(await s.remembered.list()).toEqual([]);
		expect(await s.control.allowed("s1", SITE)).toBe(false);
		expect(await s.allow.phiSites("s1")).toEqual([]);
	});

	it("admits nothing from a grant read before Revoke all", async () => {
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onGroupKey: (call) => void (call === 2 && holder.allow?.revokeAll()) });
		holder.allow = s.allow;
		await s.ask("s1", answerOf("all", "30d"));
		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE })).toEqual({ answer: "closed" });
		expect(await s.control.allowed("s2", SITE)).toBe(false);
	});

	it("opens a fresh prompt for a request made after Revoke all and leaves the earlier window open", async () => {
		const s = grantSetup();
		const first = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		s.allow.revokeAll();
		const second = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		expect(s.allow.show("g1")).toBeDefined();
		expect(s.allow.show("g2")).toMatchObject({ sessionId: "s1", siteKey: SITE });
		s.allow.answer("g2", answerOf("session", "session"));
		expect(await second).toEqual({ answer: "allow" });
		s.allow.answer("g1", answerOf("session", "session"));
		expect(await first).toEqual({ answer: "closed" });
	});

	it("keeps a PHI flag that existed before an Allow that is then closed", async () => {
		const holder: { allow?: ReturnType<typeof grantSetup>["allow"] } = {};
		const s = grantSetup({ onAllow: () => void holder.allow?.revokeAll() });
		holder.allow = s.allow;
		await s.storage.session.set({ [`agentWindowPhi:s1:${SITE}`]: true });
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		s.allow.answer("g1", answerOf("session", "session", "phi"));
		expect(await pending).toEqual({ answer: "closed" });
		expect(await s.allow.phiSites("s1")).toEqual([SITE]);
	});

	it("tells the page that this session for 30 days is unavailable without a group key", async () => {
		const s = grantSetup();
		s.groups.set("s2", "g");
		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		expect(s.allow.show("g1")).toMatchObject({ groupAvailable: false });
		void s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await settle();
		expect(s.allow.show("g2")).toMatchObject({ groupAvailable: true });
	});

	it("tells the page when the site already carries a PHI mark, and not when it does not", async () => {
		const s = grantSetup();
		await s.storage.session.set({ [`phiCaptureMark:${SITE}`]: true });
		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: "https://elsewhere.test" });
		await settle();

		expect(s.allow.show("g1")).toMatchObject({ marked: true });
		expect(s.allow.show("g2")).not.toHaveProperty("marked", true);
	});

	it("gives the page the name the agent's refusal uses for the site", async () => {
		const s = grantSetup();
		void s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE, named: "example.com and its subdomains" });
		await settle();
		expect(s.allow.show("g1")).toMatchObject({ named: "example.com and its subdomains" });
	});

	it("allows for this session only and keeps nothing when this session for 30 days has no group key", async () => {
		const s = grantSetup();
		expect(await s.ask("s1", answerOf("session", "30d"))).toEqual({ answer: "allow" });
		expect(await s.remembered.list()).toEqual([]);
		void s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
	});

	it("keeps no grant on deny and returns the reason", async () => {
		const s = grantSetup();
		const denied = await s.ask("s1", { choice: "deny", scope: "all", remember: "30d", reason: "wrong patient" });
		expect(denied).toEqual({ answer: "deny", reason: "wrong patient" });
		expect(await s.remembered.list()).toEqual([]);
		expect(await s.shared.find({ kind: "site", site: SITE })).toBeUndefined();
	});

	it("does not return a reason on an Allow", async () => {
		const s = grantSetup();
		expect(await s.ask("s1", { ...answerOf("session", "session"), reason: "ignored" })).toEqual({ answer: "allow" });
	});

	it("reads the answer message from the page and keeps the combo", async () => {
		const s = grantSetup();
		let listener: (m: unknown, sender: unknown, send: (r: unknown) => void) => unknown = () => undefined;
		registerSiteAllow({
			siteAllow: s.allow,
			runtime: {
				id: "dg",
				getURL: (path) => `chrome-extension://dg${path}`,
				onMessage: { addListener: (l) => void (listener = l) },
			},
		});
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await settle();
		listener(
			{ type: SITE_ALLOW_MSG.answer, id: "g1", choice: "phi", scope: "all", remember: "30d" },
			{ id: "dg", url: "chrome-extension://dg/site-allow.html?id=g1" },
			() => undefined,
		);
		expect(await pending).toEqual({ answer: "allow" });
		expect(await s.remembered.find({ site: SITE })).toMatchObject({ scope: "all", phi: true });
	});

	it("keeps no shared grant and no remembered grant after a read answer, whatever scope and duration the answer holds", async () => {
		const s = grantSetup();
		s.groups.set("s1", "folder-claude");
		const raw = { choice: "read", scope: "all", remember: "30d" } as unknown as GrantAnswer;

		expect(await s.ask("s1", raw)).toEqual({ answer: "allow", access: "read" });

		expect(await s.shared.list()).toEqual([]);
		expect(await s.remembered.list()).toEqual([]);
		expect(await s.control.allowed("s1", SITE)).toBe(false);
		expect(await s.control.readAllowed("s1", SITE, 0)).toBe(true);
		void s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE });
		await settle();
		expect(s.opened()).toBe(2);
	});

	it("clears the read entry when a remembered grant gives the full Allow", async () => {
		const s = grantSetup();
		await s.control.grantScoped("s1", { site: SITE, access: "read", source: "prompt" });
		await s.remembered.add({ scope: "all", site: SITE });

		expect(await s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE, need: "full" })).toEqual({ answer: "allow" });

		expect(await s.control.allowed("s1", SITE)).toBe(true);
		expect(await s.control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await s.control.listScoped()).toEqual([]);
		expect(s.opened()).toBe(0);
	});

	it("clears the read entry when a shared grant gives the full Allow", async () => {
		const s = grantSetup();
		await s.control.grantScoped("s2", { site: SITE, access: "read", source: "prompt" });
		await s.shared.add("s1", { kind: "site", site: SITE });

		expect(await s.allow.requestSiteAllow({ sessionId: "s2", siteKey: SITE, need: "full" })).toEqual({ answer: "allow" });

		expect(await s.control.readAllowed("s2", SITE, 0)).toBe(false);
		expect(await s.control.listScoped()).toEqual([]);
		expect(s.opened()).toBe(0);
	});
});
