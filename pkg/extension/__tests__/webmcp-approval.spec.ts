import { describe, expect, it } from "bun:test";
import type { ApprovalAnswer, ApprovalRequest } from "@/lib/background/approval";
import { createSharedGrants } from "@/lib/background/grant-store";
import {
	createRememberedWebMcpGrants,
	createWebMcpGrants,
	REMEMBER_DAYS,
	requestWebMcpApproval,
} from "@/lib/background/webmcp-approval";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";
import { createIdbGrantNonces, type GrantNonces } from "@/lib/background/webmcp-grant-nonces";
import { IDBFactory } from "fake-indexeddb";

function memoryStorage() {
	const data: Record<string, unknown> = {};
	const local: Record<string, unknown> = {};
	return {
		data,
		localData: local,
		session: {
			get: async (key: string | null) => (key === null ? { ...data } : { [key]: data[key] }),
			set: async (items: Record<string, unknown>) => void Object.assign(data, items),
			remove: async (key: string) => void delete data[key],
		},
		local: {
			get: async (key: string | null) => (key === null ? structuredClone(local) : { [key]: structuredClone(local[key]) }),
			set: async (items: Record<string, unknown>) => void Object.assign(local, structuredClone(items)),
			remove: async (key: string) => void delete local[key],
		},
	};
}

const ORIGIN = "https://outlook.live.com";
const SITE = "https://live.com";
const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 10, 13, 12, 0);

const keyLoader = () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

function setup(
	answer: ApprovalAnswer = "allow",
	options: {
		remember?: boolean;
		scope?: "session" | "all";
		reason?: string;
		groupKey?: string;
		key?: Promise<CryptoKey>;
		nonces?: GrantNonces;
	} = {},
) {
	const requests: ApprovalRequest[] = [];
	const storage = memoryStorage();
	const clock = { now: START };
	const key = options.key ?? keyLoader();
	const nonces = options.nonces ?? createIdbGrantNonces(new IDBFactory());
	const grants = createWebMcpGrants({ storage });
	const shared = createSharedGrants({ storage });
	const remembered = createRememberedWebMcpGrants({
		storage,
		signer: createWebMcpSigner({ loadKey: () => key }),
		nonces,
		now: () => clock.now,
	});
	const approvals = {
		ask: async (request: ApprovalRequest) => {
			requests.push(request);
			return {
				answer,
				remember: options.remember ?? false,
				scope: options.scope ?? (options.remember ? "all" : "session"),
				...(options.reason === undefined ? {} : { reason: options.reason }),
			};
		},
	};
	const decide = (overrides: Partial<Parameters<typeof requestWebMcpApproval>[0]> = {}) =>
		requestWebMcpApproval({
			approvals,
			grants,
			shared,
			remembered,
			...(options.groupKey === undefined ? {} : { groupKey: options.groupKey }),
			sessionId: "s1",
			agentIdentity: "claude-orchestrator",
			tool: "dg_outlook_delete",
			args: { ids: ["AAMkADQ1=", "AAMkADQ2="] },
			origin: ORIGIN,
			class: "each",
			...overrides,
		});
	const ask = async (overrides: Partial<Parameters<typeof requestWebMcpApproval>[0]> = {}) => (await decide(overrides)).answer;
	return { requests, approvals, storage, grants, shared, remembered, ask, decide, clock, key, nonces };
}

describe("requestWebMcpApproval", () => {
	it("shows the tool, the origin, the agent and the ids in the prompt", async () => {
		const { requests, ask } = setup();
		expect(await ask()).toBe("allow");
		expect(requests).toEqual([
			{
				title: "Allow dg_outlook_delete on live.com?",
				origin: ORIGIN,
				sessionId: "s1",
				denyText: "The user denied dg_outlook_delete in the browser.",
				lines: [
					"Agent: claude-orchestrator",
					"Tool: dg_outlook_delete",
					'Args: {"ids":["AAMkADQ1=","AAMkADQ2="]}',
					expect.stringContaining("every time"),
				],
			},
		]);
	});

	it("clips the args JSON to 600 characters and says how many were cut", async () => {
		const { requests, ask } = setup();
		const note = "n".repeat(5_000);
		await ask({ args: { note } });
		const line = requests[0]?.lines.find((entry) => entry.startsWith("Args: ")) ?? "";
		const total = JSON.stringify({ note }).length;
		expect(line).toBe(`Args: ${JSON.stringify({ note }).slice(0, 600)} (${total - 600} more characters not shown)`);
	});

	it("shows control and bidi characters as escapes", async () => {
		const { requests, ask } = setup();
		await ask({ args: { name: "a\u202Eb\u0007c\u200Bd" } });
		const line = requests[0]?.lines.find((entry) => entry.startsWith("Args: ")) ?? "";
		expect(line).toContain("\\u202e");
		expect(line).toContain("\\u0007");
		expect(line).toContain("\\u200b");
		expect(line).not.toMatch(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e]/);
	});

	it("passes the deny and timeout answers through", async () => {
		expect(await setup("deny").ask()).toBe("deny");
		expect(await setup("timeout").ask()).toBe("timeout");
	});

	it("asks every time for the each class and stores nothing", async () => {
		const { requests, storage, ask } = setup();
		await ask();
		await ask();
		expect(requests).toHaveLength(2);
		expect(storage.data).toEqual({});
	});

	it("stores a session grant on allow in storage.session under the session key", async () => {
		const { storage, ask } = setup();
		await ask({ tool: "dg_outlook_move", class: "session" });
		expect(storage.data).toEqual({
			"webmcpGrants:s1": [{ site: SITE, tool: "dg_outlook_move" }],
		});
	});

	it("does not ask again for the same session, site and tool", async () => {
		const { requests, ask } = setup();
		await ask({ tool: "dg_outlook_move", class: "session" });
		expect(await ask({ tool: "dg_outlook_move", class: "session" })).toBe("allow");
		expect(requests).toHaveLength(1);
	});

	it.each(["allow", "deny"] as const)("shows one popup when two calls of a session tool ask at the same time (%s)", async (answer) => {
		const { requests, ask } = setup(answer);
		const move = { tool: "dg_outlook_move", class: "session" } as const;
		expect(await Promise.all([ask(move), ask(move)])).toEqual([answer, answer]);
		expect(requests).toHaveLength(1);
	});

	it("asks again after a denied concurrent ask settles", async () => {
		const { requests, ask } = setup("deny");
		const move = { tool: "dg_outlook_move", class: "session" } as const;
		await Promise.all([ask(move), ask(move)]);
		expect(await ask(move)).toBe("deny");
		expect(requests).toHaveLength(2);
	});

	it.each([
		["another session", { sessionId: "s2" }],
		["another tool", { tool: "dg_outlook_flag" }],
		["another site", { origin: "https://outlook.office.com" }],
	])("asks again for %s", async (_label, change) => {
		const { requests, ask } = setup();
		await ask({ tool: "dg_outlook_move", class: "session" });
		await ask({ tool: "dg_outlook_move", class: "session", ...change });
		expect(requests).toHaveLength(2);
	});

	it("stores no grant on deny or timeout", async () => {
		for (const answer of ["deny", "timeout", "closed", "unopened"] as const) {
			const { storage, ask } = setup(answer);
			await ask({ tool: "dg_outlook_move", class: "session" });
			expect(storage.data).toEqual({});
		}
	});

	it("never grants a tool of the each class even when a stored grant names it", async () => {
		const { requests, storage, ask } = setup();
		storage.data["webmcpGrants:s1"] = [{ site: SITE, tool: "dg_outlook_delete" }];
		await ask();
		expect(requests).toHaveLength(1);
	});

	it("runs a read tool without asking", async () => {
		const { requests, ask } = setup();
		expect(await ask({ tool: "dg_outlook_list", class: "read" })).toBe("allow");
		expect(requests).toEqual([]);
	});
});

describe("the area class", () => {
	const list = { tool: "dg_outlook_list", class: "area", args: {} } as const;
	const search = { tool: "dg_outlook_search", class: "area", args: { query: "Fixture subject" } } as const;
	const read = { tool: "dg_outlook_read", class: "area", args: { id: "fixture-item-1" } } as const;

	it("asks once and lets one mail grant cover list and search in the session and site", async () => {
		const { requests, storage, ask } = setup();
		expect(await ask(list)).toBe("allow");
		expect(await ask(search)).toBe("allow");
		expect(await ask(list)).toBe("allow");
		expect(requests).toHaveLength(1);
		expect(storage.data).toEqual({ "webmcpGrants:s1": [{ site: SITE, tool: "area:mail" }] });
	});

	it("asks for message bodies apart from list and search", async () => {
		const { requests, storage, ask } = setup();
		await ask(list);
		expect(await ask(read)).toBe("allow");
		expect(await ask(read)).toBe("allow");
		expect(requests.map((request) => request.title)).toEqual([
			"Allow dg_outlook_list on live.com?",
			"Allow dg_outlook_read on live.com?",
		]);
		expect(storage.data).toEqual({
			"webmcpGrants:s1": [
				{ site: SITE, tool: "area:mail" },
				{ site: SITE, tool: "area:mail-body" },
			],
		});
	});

	it("does not let a mail-body grant cover list or search", async () => {
		const { requests, ask } = setup();
		await ask(read);
		await ask(search);
		expect(requests).toHaveLength(2);
	});

	it("keys a grant behind the mcas.ms proxy by the full host and names that host in the prompt", async () => {
		const { requests, storage, ask } = setup();
		const proxy = "https://outlook.cloud.microsoft.mcas.ms";
		await ask({ ...list, origin: proxy });
		await ask({ ...list, origin: "https://outlook.office.com.mcas.ms" });
		await ask({ ...list, origin: proxy });
		expect(requests.map((request) => request.title)).toEqual([
			"Allow dg_outlook_list on outlook.cloud.microsoft.mcas.ms?",
			"Allow dg_outlook_list on outlook.office.com.mcas.ms?",
		]);
		expect(storage.data).toEqual({
			"webmcpGrants:s1": [
				{ site: proxy, tool: "area:mail" },
				{ site: "https://outlook.office.com.mcas.ms", tool: "area:mail" },
			],
		});
	});

	it("grants calendar list, search and read as their own areas, apart from mail", async () => {
		const { requests, storage, ask } = setup();
		const calendarList = { tool: "dg_outlook_calendar_list", class: "area", args: {} } as const;
		const calendarSearch = { tool: "dg_outlook_calendar_search", class: "area", args: { query: "x" } } as const;
		const calendarRead = { tool: "dg_outlook_calendar_read", class: "area", args: { id: "e1" } } as const;
		await ask(list);
		await ask(calendarList);
		await ask(calendarSearch);
		await ask(calendarRead);
		expect(requests).toHaveLength(3);
		expect(storage.data).toEqual({
			"webmcpGrants:s1": [
				{ site: SITE, tool: "area:mail" },
				{ site: SITE, tool: "area:calendar" },
				{ site: SITE, tool: "area:calendar-body" },
			],
		});
		expect(requests[1]?.lines).toContain(
			"Allow lets this agent list and search calendar events on this site until its MCP session ends. Reading an event body asks separately.",
		);
		expect(requests[2]?.lines).toContain(
			"Allow lets this agent read event details and bodies on this site until its MCP session ends.",
		);
	});

	it("says in the prompt what each area grant covers", async () => {
		const { requests, ask } = setup();
		await ask(list);
		await ask(read);
		expect(requests[0]?.lines).toContain(
			"Allow lets this agent list and search mail on this site until its MCP session ends. Reading a message body asks separately.",
		);
		expect(requests[1]?.lines).toContain(
			"Allow lets this agent read message bodies on this site until its MCP session ends.",
		);
	});

	it("asks again in another session and on another site", async () => {
		const { requests, ask } = setup();
		await ask(list);
		await ask({ ...read, sessionId: "s2" });
		await ask({ ...search, origin: "https://outlook.office.com" });
		expect(requests).toHaveLength(3);
	});

	it("does not let an area grant cover a session tool of the same site", async () => {
		const { requests, ask } = setup();
		await ask(list);
		await ask({ tool: "dg_outlook_move", class: "session" });
		expect(requests).toHaveLength(2);
	});

	it("shows one prompt per area for concurrent area calls", async () => {
		const { requests, ask } = setup();
		await Promise.all([ask(list), ask(search), ask(read), ask(read)]);
		expect(requests).toHaveLength(2);
	});

	it("offers remember and keeps the area grant for 30 days across sessions", async () => {
		const { requests, storage, ask } = setup("allow", { remember: true, scope: "all" });
		await ask(list);
		await ask(read);
		expect(requests[0]?.durations).toBe(true);
		expect(requests[1]?.durations).toBe(true);
		expect(await ask({ ...search, sessionId: "s9" })).toBe("allow");
		expect(await ask({ ...read, sessionId: "s9" })).toBe("allow");
		expect(requests).toHaveLength(2);
		expect(storage.localData.webmcpRemembered).toEqual([
			expect.objectContaining({ site: SITE, tool: "area:mail" }),
			expect.objectContaining({ site: SITE, tool: "area:mail-body" }),
		]);
	});

	it("stores nothing on deny", async () => {
		const { storage, ask } = setup("deny");
		expect(await ask(list)).toBe("deny");
		expect(storage.data).toEqual({});
	});

	it("asks every time and stores nothing for an area-class tool with no known area", async () => {
		const { requests, storage, ask } = setup("allow", { remember: true });
		await ask({ tool: "dg_outlook_unknown", class: "area" });
		await ask({ tool: "dg_outlook_unknown", class: "area" });
		expect(requests).toHaveLength(2);
		expect(requests[0]?.durations).toBeUndefined();
		expect(storage.data).toEqual({});
	});
});

describe("createWebMcpGrants", () => {
	it("keeps both grants when two are added at the same time", async () => {
		const { grants } = setup();
		await Promise.all([
			grants.add("s1", { site: SITE, tool: "dg_outlook_move" }),
			grants.add("s1", { site: SITE, tool: "dg_outlook_flag" }),
		]);
		expect(await grants.has("s1", { site: SITE, tool: "dg_outlook_move" })).toBe(true);
		expect(await grants.has("s1", { site: SITE, tool: "dg_outlook_flag" })).toBe(true);
	});

	it("ignores a malformed stored value", async () => {
		const { grants, storage } = setup();
		storage.data["webmcpGrants:s1"] = "bad";
		expect(await grants.has("s1", { site: SITE, tool: "dg_outlook_move" })).toBe(false);
	});

	it("forgets one session's grants after a pending add and keeps the others", async () => {
		const { grants, storage } = setup();
		storage.data["webmcpGrants:s2"] = [{ site: SITE, tool: "dg_outlook_move" }];
		const added = grants.add("s1", { site: SITE, tool: "dg_outlook_move" });
		await Promise.all([added, grants.forget("s1")]);
		expect(storage.data["webmcpGrants:s1"]).toBeUndefined();
		expect(storage.data["webmcpGrants:s2"]).toHaveLength(1);
	});
});

describe("a session that ends during the question", () => {
	it("keeps no session or shared grant when the session ends before the Allow lands", async () => {
		const { grants, shared, decide } = setup("allow", { scope: "all" });
		const approvals = {
			ask: async () => {
				await Promise.all([grants.forget("s1"), shared.forget("s1")]);
				return { answer: "allow" as const, remember: false, scope: "all" as const };
			},
		};
		const decision = await decide({ tool: "dg_outlook_move", class: "session", approvals });
		expect(decision.answer).toBe("closed");
		expect(await grants.has("s1", { site: SITE, tool: "dg_outlook_move" })).toBe(false);
		expect(await shared.list()).toEqual([]);
	});
});

describe("Web MCP grant key", () => {
	it("keys a session grant by registrable domain, so another host of the same site needs no new ask", async () => {
		const { requests, ask } = setup();
		await ask({ tool: "dg_outlook_move", class: "session", origin: "https://outlook.live.com" });
		await ask({ tool: "dg_outlook_move", class: "session", origin: "https://mail.live.com" });
		expect(requests).toHaveLength(1);
	});

	it("stores no tab group in a grant", async () => {
		const { storage, ask } = setup();
		await ask({ tool: "dg_outlook_move", class: "session" });
		expect(Object.keys((storage.data["webmcpGrants:s1"] as object[])[0] ?? {}).sort()).toEqual(["site", "tool"]);
	});
});

describe("createWebMcpGrants list and revoke", () => {
	it("lists the grants of every session", async () => {
		const { grants } = setup();
		await grants.add("s1", { site: SITE, tool: "dg_outlook_move" });
		await grants.add("s2", { site: SITE, tool: "dg_outlook_flag" });
		expect(await grants.list()).toEqual([
			{ sessionId: "s1", site: SITE, tool: "dg_outlook_move" },
			{ sessionId: "s2", site: SITE, tool: "dg_outlook_flag" },
		]);
	});

	it("revokes one grant and keeps the others", async () => {
		const { grants } = setup();
		await grants.add("s1", { site: SITE, tool: "dg_outlook_move" });
		await grants.add("s1", { site: SITE, tool: "dg_outlook_flag" });
		await grants.revoke("s1", { site: SITE, tool: "dg_outlook_move" });
		expect(await grants.list()).toEqual([{ sessionId: "s1", site: SITE, tool: "dg_outlook_flag" }]);
	});

	it("forgets every session's grants and leaves other keys", async () => {
		const { grants, storage } = setup();
		storage.data["pwExtSites:s1"] = [SITE];
		await grants.add("s1", { site: SITE, tool: "dg_outlook_move" });
		await grants.add("s2", { site: SITE, tool: "dg_outlook_move" });
		await grants.forgetAll();
		expect(storage.data).toEqual({ "pwExtSites:s1": [SITE] });
	});
});

describe("remember for 30 days", () => {
	const move = { tool: "dg_outlook_move", class: "session" } as const;

	it("offers the remember choice for a session tool", async () => {
		const { requests, ask } = setup();
		await ask(move);
		expect(requests[0]?.durations).toBe(true);
	});

	it("never offers or stores the remember choice for an each tool", async () => {
		const { requests, storage, ask } = setup("allow", { remember: true });
		await ask();
		await ask();
		expect(requests).toHaveLength(2);
		expect(requests[0]?.durations).toBeUndefined();
		expect(storage.localData).toEqual({});
	});

	it("keeps a remembered grant across sessions and a simulated restart", async () => {
		const factory = new IDBFactory();
		const first = { ...setup("allow", { remember: true, nonces: createIdbGrantNonces(factory) }), factory };
		await first.ask(move);
		const restarted = setup("deny", { key: first.key, nonces: createIdbGrantNonces(first.factory) });
		Object.assign(restarted.storage.localData, structuredClone(first.storage.localData));
		expect(await restarted.ask({ ...move, sessionId: "s9" })).toBe("allow");
		expect(restarted.requests).toEqual([]);
	});

	it("stores a session grant only, without the choice", async () => {
		const { storage, grants, ask } = setup();
		await ask(move);
		expect(storage.localData).toEqual({});
		await grants.forget("s1");
		await ask(move);
		expect(storage.data["webmcpGrants:s1"]).toHaveLength(1);
	});

	it("ends a remembered grant after 30 days and does not extend it on use", async () => {
		const { requests, ask, clock, remembered } = setup("allow", { remember: true });
		await ask(move);
		const [held] = await remembered.list();
		expect(held?.expiresAt).toBe(START + 30 * DAY);
		clock.now = START + 30 * DAY - 1;
		expect(await ask({ ...move, sessionId: "s2" })).toBe("allow");
		expect((await remembered.list())[0]?.expiresAt).toBe(START + 30 * DAY);
		clock.now = START + 30 * DAY;
		expect(await remembered.list()).toEqual([]);
		await ask({ ...move, sessionId: "s3" });
		expect(requests).toHaveLength(2);
	});

	it.each([
		["a changed expiry", (entry: Record<string, unknown>) => ({ ...entry, expiresAt: (entry.expiresAt as number) + DAY })],
		["a changed tool", (entry: Record<string, unknown>) => ({ ...entry, tool: "dg_outlook_flag" })],
		["a bad mac", (entry: Record<string, unknown>) => ({ ...entry, mac: "00".repeat(32) })],
		["no mac", ({ mac: _mac, ...entry }: Record<string, unknown>) => entry],
		["a changed nonce", (entry: Record<string, unknown>) => ({ ...entry, nonce: "00".repeat(16) })],
	])("refuses a record with %s", async (_label, tamper) => {
		const { storage, remembered, ask, requests } = setup("allow", { remember: true });
		await ask(move);
		const [entry] = storage.localData.webmcpRemembered as Record<string, unknown>[];
		storage.localData.webmcpRemembered = [tamper(entry as Record<string, unknown>)];
		expect(await remembered.list()).toEqual([]);
		await ask({ ...move, tool: "dg_outlook_flag", sessionId: "s2" });
		await ask({ ...move, sessionId: "s2" });
		expect(requests).toHaveLength(3);
	});

	it("refuses a revoked record that is written back", async () => {
		const { storage, remembered, ask, requests } = setup("allow", { remember: true });
		await ask(move);
		const saved = structuredClone(storage.localData.webmcpRemembered);
		await remembered.revoke({ site: SITE, tool: "dg_outlook_move" });
		storage.localData.webmcpRemembered = saved;
		expect(await remembered.has({ site: SITE, tool: "dg_outlook_move" })).toBe(false);
		await ask({ ...move, sessionId: "s2" });
		expect(requests).toHaveLength(2);
	});

	it("refuses a record hidden during Revoke and written back after", async () => {
		const { storage, remembered } = setup();
		await remembered.add({ site: SITE, tool: "dg_outlook_move" });
		const saved = structuredClone(storage.localData.webmcpRemembered);
		storage.localData.webmcpRemembered = [];
		await remembered.revoke({ site: SITE, tool: "dg_outlook_move" });
		storage.localData.webmcpRemembered = saved;
		expect(await remembered.list()).toEqual([]);
	});

	it("removes a group grant that cannot be verified during the revoke", async () => {
		const { storage, nonces, key } = setup();
		const signer = createWebMcpSigner({ loadKey: () => key });
		let down = false;
		const remembered = createRememberedWebMcpGrants({
			storage,
			nonces,
			now: () => START,
			signer: { ...signer, verify: async (...at) => (down ? Promise.reject(new Error("no key")) : signer.verify(...at)) },
		});
		for (const tool of ["dg_outlook_move", "dg_outlook_flag"]) await remembered.add({ site: SITE, tool }, "group", "g1");

		down = true;
		await remembered.revoke({ site: SITE, tool: "dg_outlook_move" });
		down = false;

		expect((await remembered.list()).map(({ tool }) => tool)).toEqual(["dg_outlook_flag"]);
	});

	it("rejects a revoke whose nonce delete fails, and keeps working after", async () => {
		const nonces = createIdbGrantNonces(new IDBFactory());
		let broken = true;
		const flaky: GrantNonces = {
			...nonces,
			removeGrant: async (grant) => {
				if (broken) throw new Error("idb broke");
				await nonces.removeGrant(grant);
			},
			clear: async () => {
				if (broken) throw new Error("idb broke");
				await nonces.clear();
			},
		};
		const { remembered } = setup("allow", { nonces: flaky });
		await nonces.add("n1", { site: SITE, tool: "dg_outlook_flag" });
		await expect(remembered.revoke({ site: SITE, tool: "dg_outlook_move" })).rejects.toThrow("idb broke");
		await expect(remembered.forgetAll()).rejects.toThrow("idb broke");
		broken = false;
		await remembered.add({ site: SITE, tool: "dg_outlook_move" });
		await remembered.revoke({ site: SITE, tool: "dg_outlook_move" });
		expect(await remembered.list()).toEqual([]);
	});

	it("rejects a session revoke whose storage write fails", async () => {
		const { grants, storage } = setup();
		await grants.add("s1", { site: SITE, tool: "dg_outlook_move" });
		storage.session.remove = async () => {
			throw new Error("session broke");
		};
		await expect(grants.revoke("s1", { site: SITE, tool: "dg_outlook_move" })).rejects.toThrow("session broke");
		await expect(grants.forgetAll()).rejects.toThrow("session broke");
	});

	it("refuses every record written back after Revoke all", async () => {
		const { storage, remembered } = setup();
		await remembered.add({ site: SITE, tool: "dg_outlook_move" });
		const saved = structuredClone(storage.localData.webmcpRemembered);
		await remembered.forgetAll();
		storage.localData.webmcpRemembered = saved;
		expect(await remembered.list()).toEqual([]);
	});

	it.each([
		["the tool", (s: ReturnType<typeof setup>) => s.grants.revoking({ site: SITE, tool: "dg_outlook_move" }, () => s.remembered.revoke({ site: SITE, tool: "dg_outlook_move" }))],
		["every grant", (s: ReturnType<typeof setup>) => s.grants.revoking(undefined, () => s.remembered.forgetAll())],
	])("writes no 30-day grant after a revoke of %s that lands between the two writes", async (_name, revoke) => {
		const s = setup("allow", { remember: true });
		const add = s.grants.add;
		s.grants.add = async (sessionId, grant, stale) => {
			await add(sessionId, grant, stale);
			await revoke(s);
		};

		expect(await s.ask(move)).toBe("closed");
		expect(await s.remembered.list()).toEqual([]);
	});

	it("writes no session grant when the tool is revoked while the question is open", async () => {
		const s = setup("allow");
		const answer = s.approvals.ask;
		s.approvals.ask = async (request) => {
			await s.grants.revoke("s1", { site: SITE, tool: "dg_outlook_move" });
			return answer(request);
		};

		expect(await s.ask(move)).toBe("closed");
		expect(await s.grants.list()).toEqual([]);
	});

	it.each([
		["the tool", (s: ReturnType<typeof setup>) => s.grants.revoking({ site: SITE, tool: "dg_outlook_move" }, async () => undefined)],
		["the site", () => undefined],
	])("asks nothing when %s is revoked while the grants are read", async (name, revoke) => {
		const s = setup("allow");
		let revoked = false;
		const { list } = s.shared;
		s.shared.list = async () => {
			await revoke(s);
			revoked = name === "the site";
			return list();
		};

		expect(await s.ask({ ...move, revoked: () => revoked })).toBe("closed");
		expect(s.requests).toEqual([]);
	});

	it.each([
		["session", { scope: "session" }],
		["shared", { scope: "all" }],
		["30-day", { scope: "all", remember: true }],
		["30-day group", { scope: "session", remember: true, groupKey: "g1" }],
	] as const)("writes no %s grant when the site is revoked while its write waits", async (_name, options) => {
		for (const reads of [0, 1, 2, 3, 4]) {
			const s = setup("allow", options);
			let left = reads;
			let revoked = false;
			const passed: boolean[] = [];
			for (const area of [s.storage.session, s.storage.local]) {
				const { get, set } = area;
				area.get = async (...at: Parameters<typeof get>) => {
					const held = await get(...at);
					if (s.requests.length > 0 && left-- === 0) revoked = true;
					return held;
				};
				area.set = async (...at: Parameters<typeof set>) => {
					passed.push(revoked);
					return set(...at);
				};
			}

			await s.ask({ ...move, revoked: () => revoked });

			expect(passed).not.toContain(true);
		}
	});

	it("a revoke for one session leaves the open question of another session", async () => {
		const s = setup("allow");
		const answer = s.approvals.ask;
		s.approvals.ask = async (request) => {
			await s.grants.revoke("s2", { site: SITE, tool: "dg_outlook_move" });
			return answer(request);
		};

		expect(await s.ask(move)).toBe("allow");
		expect(await s.grants.list()).toHaveLength(1);
	});

	it("does not share a question that was open when the tool was revoked", async () => {
		const s = setup("allow");
		const answer = s.approvals.ask;
		const gate = Promise.withResolvers<void>();
		s.approvals.ask = async (request) => {
			const given = await answer(request);
			if (s.requests.length === 1) await gate.promise;
			return given;
		};
		const first = s.ask(move);
		while (s.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
		await s.grants.revoke("s1", { site: SITE, tool: "dg_outlook_move" });

		expect(await s.ask(move)).toBe("allow");
		gate.resolve();
		expect(await first).toBe("closed");
		expect(await s.grants.list()).toHaveLength(1);
	});

	it("revokes a group grant whose write is still open", async () => {
		const { remembered } = setup();
		const adding = remembered.add({ site: SITE, tool: "dg_outlook_move" }, "group", "g");
		await remembered.revoke({ site: SITE, tool: "dg_outlook_move" });
		await adding;
		expect(await remembered.list()).toEqual([]);
	});

	it("refuses a record signed with another key", async () => {
		const forger = setup("allow", { remember: true });
		await forger.ask(move);
		const victim = setup("allow");
		victim.storage.localData.webmcpRemembered = structuredClone(forger.storage.localData.webmcpRemembered);
		expect(await victim.remembered.list()).toEqual([]);
	});

	it("revokes one remembered grant and revokes all", async () => {
		const { remembered } = setup();
		await remembered.add({ site: SITE, tool: "dg_outlook_move" });
		await remembered.add({ site: SITE, tool: "dg_outlook_flag" });
		await remembered.revoke({ site: SITE, tool: "dg_outlook_move" });
		expect((await remembered.list()).map((grant) => grant.tool)).toEqual(["dg_outlook_flag"]);
		await remembered.forgetAll();
		expect(await remembered.list()).toEqual([]);
	});
});

describe("Web MCP grants by scope and duration", () => {
	const move = { tool: "dg_outlook_move", class: "session" } as const;

	it("this session until it ends: another session is asked again", async () => {
		const { requests, ask } = setup("allow", { scope: "session" });
		await ask(move);
		await ask(move);
		await ask({ ...move, sessionId: "s2" });
		expect(requests).toHaveLength(2);
	});

	it("this session for 30 days: only sessions with the same group key skip the prompt", async () => {
		const { requests, storage, ask, key, nonces } = setup("allow", { remember: true, scope: "session", groupKey: "g1" });
		await ask(move);
		expect(storage.localData.webmcpRemembered).toEqual([
			expect.objectContaining({ kind: "tool", scope: "group", groupKey: "g1", site: SITE, tool: "dg_outlook_move" }),
		]);
		expect(await ask({ ...move, sessionId: "s2" })).toBe("allow");
		expect(requests).toHaveLength(1);
		const other = setup("deny", { groupKey: "g2", key, nonces });
		Object.assign(other.storage.localData, structuredClone(storage.localData));
		expect(await other.ask({ ...move, sessionId: "s3" })).toBe("deny");
	});

	it("this session for 30 days with no group key keeps nothing beyond the session", async () => {
		const { requests, storage, ask } = setup("allow", { remember: true, scope: "session" });
		await ask(move);
		await ask({ ...move, sessionId: "s2" });
		expect(storage.localData.webmcpRemembered).toBeUndefined();
		expect(requests).toHaveLength(2);
	});

	it("all sessions until this one ends: other sessions skip the prompt until it forgets", async () => {
		const { requests, shared, ask } = setup("allow", { scope: "all" });
		await ask(move);
		expect(await ask({ ...move, sessionId: "s2" })).toBe("allow");
		expect(requests).toHaveLength(1);
		await shared.forget("s1");
		await ask({ ...move, sessionId: "s3" });
		expect(requests).toHaveLength(2);
	});

	it("all sessions for 30 days: every session skips the prompt and expiry ends it", async () => {
		const { requests, clock, ask } = setup("allow", { remember: true, scope: "all" });
		await ask(move);
		expect(await ask({ ...move, sessionId: "s9" })).toBe("allow");
		expect(requests).toHaveLength(1);
		clock.now += 30 * DAY;
		await ask({ ...move, sessionId: "s10" });
		expect(requests).toHaveLength(2);
	});

	it("offers durations and the group flag only for a grantable class", async () => {
		const { requests, ask } = setup("allow", { groupKey: "g1" });
		await ask(move);
		await ask({ tool: "dg_outlook_delete", class: "each" });
		expect(requests[0]).toMatchObject({ durations: true, groupAvailable: true });
		expect(requests[1]?.durations).toBeUndefined();
		expect(requests[1]?.groupAvailable).toBeUndefined();
		const bare = setup("allow");
		await bare.ask(move);
		expect(bare.requests[0]).toMatchObject({ durations: true, groupAvailable: false });
	});

	it("returns the deny reason and stores nothing", async () => {
		const { decide, storage } = setup("deny", { reason: "not now", scope: "all", remember: true });
		expect(await decide(move)).toEqual({ answer: "deny", reason: "not now" });
		expect(storage.data).toEqual({});
		expect(storage.localData).toEqual({});
	});

	it("passes the reason of a deny on a class that offers no durations", async () => {
		const { decide } = setup("deny", { reason: "no" });
		expect(await decide({ tool: "dg_outlook_delete", class: "each" })).toEqual({ answer: "deny", reason: "no" });
	});
});
