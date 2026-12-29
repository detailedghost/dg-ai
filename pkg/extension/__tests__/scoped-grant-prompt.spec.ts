import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { createApprovals } from "@/lib/background/approval";
import { parseGrantAnswer, type GrantAnswer } from "@/lib/background/grant-store";
import { createSessionControl, type ScopedGrant } from "@/lib/background/session-control";
import { createSiteAllow, registerSiteAllow, SITE_ALLOW_MSG, type SiteAllowRequest } from "@/lib/background/site-allow-prompt";
import { approvalView, siteAllowView } from "@/lib/features/prompt-page";
import { openPrompt, restorePromptGlobals } from "./utils/prompt-page-harness";

afterEach(restorePromptGlobals);

const SITE = "https://example.test";
const READ: GrantAnswer = { choice: "read", scope: "session", remember: "session" };
const ALLOW: GrantAnswer = { choice: "allow", scope: "session", remember: "session" };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function memoryStorage() {
	const data: Record<string, unknown> = {};
	const area = (store: Record<string, unknown>) => ({
		get: async (key: string | null) => (key === null ? { ...store } : { [key]: store[key] }),
		set: async (items: Record<string, unknown>) => void Object.assign(store, items),
		remove: async (key: string) => void delete store[key],
	});
	return { data, session: area(data), local: area({}) };
}

function setup({ onGrant }: { onGrant?: () => void } = {}) {
	const storage = memoryStorage();
	const control = createSessionControl({ storage });
	const grantScoped = async (sessionId: string, grant: ScopedGrant) => {
		onGrant?.();
		return control.grantScoped(sessionId, grant);
	};
	const allow = createSiteAllow({
		control: { ...control, allowed: control.allowed, allow: control.allow, removeSite: control.removeSite, grantScoped, revokeScoped: control.revokeScoped },
		storage,
		windows: { open: async () => 700, close: async () => undefined, onRemoved: () => undefined },
		pageUrl: (path) => `chrome-extension://dg${path}`,
		newId: () => "id1",
	});
	return { allow, control, storage };
}

const scopedKeys = (storage: { data: Record<string, unknown> }) => Object.keys(storage.data).filter((key) => key.startsWith("pwExtScoped:"));

describe("read-only answer to the site prompt", () => {
	it("writes a scoped grant with source prompt and no end, and no full grant", async () => {
		const { allow, control, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "allow", access: "read" });

		expect(storage.data["pwExtScoped:s1"]).toEqual([{ site: SITE, access: "read", source: "prompt" }]);
		expect(await control.allowed("s1", SITE)).toBe(false);
		expect(Object.keys(storage.data).filter((key) => key.startsWith("pwExtSites:") || key.startsWith("sharedGrants:"))).toEqual([]);
		expect(await allow.phiSites("s1")).toEqual([]);
	});

	it("is for this session only, whatever scope and duration the message holds", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		allow.answer("id1", parseGrantAnswer({ choice: "read", scope: "all", remember: "30d" }));

		expect(await pending).toEqual({ answer: "allow", access: "read" });
		expect(Object.keys(storage.data).filter((key) => key.startsWith("sharedGrants:"))).toEqual([]);
	});

	it("leaves one full grant when full access arrives while the prompt is open", async () => {
		const { allow, control, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		await control.allow("s1", SITE);
		allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "allow", access: "read" });
		expect(scopedKeys(storage)).toEqual([]);
		expect(await control.allowed("s1", SITE)).toBe(true);
	});

	it("never calls the full allow of the control", async () => {
		const storage = memoryStorage();
		const real = createSessionControl({ storage });
		let full = 0;
		const allow = createSiteAllow({
			control: {
				allowed: real.allowed,
				allow: async () => void full++,
				removeSite: real.removeSite,
				grantScoped: real.grantScoped,
				revokeScoped: real.revokeScoped,
				phiGroupKey: real.phiGroupKey,
				revokeMark: real.revokeMark,
				groupHeld: real.groupHeld,
			},
			storage,
			windows: { open: async () => 700, close: async () => undefined, onRemoved: () => undefined },
			pageUrl: (path) => path,
			newId: () => "id1",
		});
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		allow.answer("id1", READ);
		await pending;

		expect(full).toBe(0);
	});

	it("reads an unknown choice from the page message as deny and grants nothing", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		allow.answer("id1", parseGrantAnswer({ choice: "read-only", scope: "session", remember: "session" }));

		expect(await pending).toEqual({ answer: "deny" });
		expect(scopedKeys(storage)).toEqual([]);
	});

	it("reads a read choice sent for a request that offered no read card as deny", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE, need: "full" });
		await tick();
		allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "deny" });
		expect(scopedKeys(storage)).toEqual([]);
	});

	it("leaves no scoped entry when Revoke all lands while the prompt is open", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		allow.revokeAll();
		allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "closed" });
		expect(scopedKeys(storage)).toEqual([]);
	});

	it("leaves no scoped entry when Revoke all lands while the grant is being written", async () => {
		const holder: { allow?: ReturnType<typeof setup>["allow"] } = {};
		const s = setup({ onGrant: () => void holder.allow?.revokeAll() });
		holder.allow = s.allow;
		const pending = s.allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		s.allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "closed" });
		expect(scopedKeys(s.storage)).toEqual([]);
	});

	it("leaves no scoped entry when the session ends while the prompt is open", async () => {
		const { allow, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		await allow.forget("s1");
		allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "closed" });
		expect(scopedKeys(storage)).toEqual([]);
	});

	it("leaves no scoped entry and answers deny when Stop lands while the prompt is open", async () => {
		const { allow, control, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		await control.stop("s1");
		allow.answer("id1", READ);

		expect(await pending).toEqual({ answer: "deny" });
		expect(scopedKeys(storage)).toEqual([]);
	});

	it("leaves no scoped entry when Stop starts together with the answer", async () => {
		const { allow, control, storage } = setup();
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		allow.answer("id1", READ);
		await Promise.all([control.stop("s1"), pending]);

		expect(scopedKeys(storage)).toEqual([]);
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
	});

	it("asks again for a site that holds only a read grant when the request needs full access", async () => {
		const { allow, control } = setup();
		await control.grantScoped("s1", { site: SITE, access: "read", source: "prompt" });
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE, need: "full" });
		await tick();

		expect(allow.show("id1")).toMatchObject({ need: "full" });
		allow.answer("id1", ALLOW);
		expect(await pending).toEqual({ answer: "allow" });
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);
		expect(await control.allowed("s1", SITE)).toBe(true);
	});

	it("is the only caller of grantScoped with the source prompt", () => {
		const root = join(import.meta.dir, "../lib");
		const files = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
				entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
			);
		const hits = files(root).filter((file) => /source:\s*"prompt"\s*\}/.test(readFileSync(file, "utf8")));

		expect(hits.map((file) => file.slice(root.length + 1))).toEqual(["background/site-allow-prompt.ts"]);
	});
});

describe("read-only choice parsing", () => {
	it("returns session scope and duration for read, whatever the message holds", () => {
		expect(parseGrantAnswer({ choice: "read", scope: "all", remember: "30d" })).toEqual({ choice: "read", scope: "session", remember: "session" });
	});

	it("keeps an unknown choice as deny", () => {
		expect(parseGrantAnswer({ choice: "readonly" }).choice).toBe("deny");
		expect(parseGrantAnswer({ choice: "READ" }).choice).toBe("deny");
	});

	it("is read through registerSiteAllow from the extension page only", async () => {
		const { allow, control } = setup();
		const page = "chrome-extension://dg/site-allow.html";
		let listener: (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown = () => undefined;
		registerSiteAllow({
			siteAllow: allow,
			runtime: { id: "dg", getURL: (path) => `chrome-extension://dg${path}`, onMessage: { addListener: (fn) => void (listener = fn) } },
		});
		const pending = allow.requestSiteAllow({ sessionId: "s1", siteKey: SITE });
		await tick();
		const foreign = { id: "dg", url: "https://evil.test/site-allow.html", tab: { id: 1 } };
		listener({ type: SITE_ALLOW_MSG.answer, id: "id1", choice: "read" }, foreign, () => undefined);
		await tick();
		expect(await control.readAllowed("s1", SITE, 0)).toBe(false);

		listener({ type: SITE_ALLOW_MSG.answer, id: "id1", choice: "read", scope: "all", remember: "30d" }, { id: "dg", url: page }, () => undefined);
		expect(await pending).toEqual({ answer: "allow", access: "read" });
	});
});

describe("approval pages", () => {
	const REQUEST: SiteAllowRequest = { sessionId: "s1", siteKey: SITE, named: "example.test and its subdomains", groupAvailable: true };

	it("puts the read-only card after Allow on the site prompt", () => {
		const cards = siteAllowView(REQUEST).cards;

		expect(cards.map(({ choice }) => choice)).toEqual(["allow", "read", "phi", "deny"]);
		expect(cards[1]).toEqual({
			choice: "read",
			title: "Allow read-only",
			hint: "Open pages and read them. No clicks, typing, uploads, eval or fetch. The agent can open each address on this site with your sign-in.",
		});
	});

	it("shows no read-only card when the request needs full access", () => {
		expect(siteAllowView({ ...REQUEST, need: "full" }).cards.map(({ choice }) => choice)).toEqual(["allow", "phi", "deny"]);
	});

	it("shows no read-only card on the approve page", () => {
		const view = approvalView({ title: "t", origin: SITE, lines: [] } as never);

		expect(view.cards.map(({ choice }) => choice)).toEqual(["allow", "deny"]);
	});

	it("counts a read choice sent to the approval queue as deny", async () => {
		let next = 0;
		const approvals = createApprovals({
			windows: { open: async () => 1, close: async () => undefined, onRemoved: () => undefined },
			pageUrl: (path) => path,
			newId: () => `a${++next}`,
		});
		const asked = approvals.ask({ title: "t", origin: SITE, lines: [], durations: true });
		await tick();
		approvals.answer("a1", READ);

		expect((await asked).answer).toBe("deny");
	});
});

describe("site prompt page", () => {
	const REQUEST = { sessionId: "s1", siteKey: SITE, named: "example.test and its subdomains", groupAvailable: true };
	const answer = (id: string, fields: Record<string, unknown>) => ({ type: "dg-site-allow:answer", id, ...fields });

	it("opens with the Allow card selected and the read-only card offered", async () => {
		const page = await openPrompt("site-allow", REQUEST);

		expect(page.query<HTMLInputElement>('input[value="allow"]').checked).toBe(true);
		expect(page.query<HTMLInputElement>('input[value="read"]').checked).toBe(false);
		await page.close();
	});

	it("starts the rule text with Allowed read-only, disables scope and 30 days, and drops the PHI note", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.choose("#prompt-scope", "all");
		page.card("read");

		expect(page.query(".rule").textContent).toBe("Allowed read-only on example.test and its subdomains for this agent session until this dg session ends.");
		expect(page.query<HTMLSelectElement>("#prompt-scope").disabled).toBe(true);
		expect(page.query<HTMLSelectElement>("#prompt-remember").disabled).toBe(true);
		expect(page.query(".rule").textContent).not.toContain("The PHI choice carries over.");
		await page.close();
	});

	it("sends this session only after the person set all sessions and 30 days first", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.choose("#prompt-scope", "all");
		page.choose("#prompt-remember", "30d");
		page.card("read");
		await page.click(".act-ok");

		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "read", scope: "session", remember: "session" }));
		await page.close();
	});

	it("shows this session in both controls while read-only is selected and restores the earlier choice after", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		const shown = () => ["#prompt-scope", "#prompt-remember"].map((id) => page.query<HTMLSelectElement>(id).value);
		page.choose("#prompt-scope", "all");
		page.choose("#prompt-remember", "30d");

		page.card("read");
		expect(shown()).toEqual(["session", "session"]);

		page.card("allow");
		expect(shown()).toEqual(["all", "30d"]);
		await page.close();
	});

	it("sends a read answer even when the kept-for-group state would block a plain Allow", async () => {
		const page = await openPrompt("site-allow", { ...REQUEST, groupAvailable: false });
		page.card("read");
		await page.click(".act-ok");

		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "read", scope: "session", remember: "session" }));
		await page.close();
	});

	it("re-enables the controls when the person goes back to Allow", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.card("read");
		page.card("allow");

		expect(page.query<HTMLSelectElement>("#prompt-scope").disabled).toBe(false);
		expect(page.query<HTMLSelectElement>("#prompt-remember").disabled).toBe(false);
		await page.close();
	});
});
