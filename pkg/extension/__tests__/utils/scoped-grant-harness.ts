import type { PwExtRequest } from "@dg/common";
import type { ApprovalChoice, ApprovalRequest } from "@/lib/background/approval";
import { createSharedGrants, type GrantStore } from "@/lib/background/grant-store";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSessionControl } from "@/lib/background/session-control";
import { createSiteAllow, type SiteAllowAnswer, type SiteAllowRequest } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./fake-browser";

export const SESSION = "session-1";
export const SITE = "https://example.test";
export const OTHER = "https://other.test";
export const PAGE = "https://app.example.test/home";
const WINDOW = 3;
const GROUP = 10;
export const TAB = 7;
export const NOW = Date.UTC(2026, 10, 9, 15, 0);

export type Grant = "none" | "read" | "full";

type Options = {
	answers?: SiteAllowAnswer[];
	tabUrl?: string;
	real?: boolean;
	valuesAnswer?: ApprovalChoice;
	duringValues?: () => Promise<unknown>;
};

export function scopedHarness({ answers = [], tabUrl = PAGE, real = false, valuesAnswer, duringValues }: Options = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: tabUrl, active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	fake.state.script = () => ({ tree: "t", text: "x" });
	const lock = createLock();
	const asked: SiteAllowRequest[] = [];
	const valuesAsked: ApprovalRequest[] = [];
	const shared = createSharedGrants({ storage: fake.api.storage });
	const remembered = {
		find: async () => undefined,
		add: async () => undefined,
		list: async () => [],
		read: async () => ({ find: () => undefined, mayBePhi: () => false, phiSites: [] }),
	} as unknown as GrantStore;
	const build = () => {
		const control = createSessionControl({ storage: fake.api.storage });
		const prompted = createSiteAllow({
			control,
			storage: fake.api.storage,
			windows: { open: async () => 700, close: async () => undefined, onRemoved: () => undefined },
			pageUrl: (path) => `chrome-extension://dg${path}`,
			grants: { shared, remembered, groupKeyOf: async (sessionId: string) => control.groupKey(sessionId) },
			newId: () => `id${++prompted.opened}`,
		}) as ReturnType<typeof createSiteAllow> & { opened: number };
		prompted.opened = 0;
		const handler = createPwExtHandler({
			browserApi: fake.api,
			agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
			isChromium: () => true,
			now: () => NOW,
			runningThirdParty: async () => [],
			lock,
			control,
			approvals: {
				ask: async (request) => {
					valuesAsked.push(request);
					await duringValues?.();
					return valuesAnswer ?? { answer: "deny", remember: false, scope: "session" };
				},
			},
			siteAllow: real
				? prompted
				: {
						requestSiteAllow: async (request) => {
							asked.push(request);
							return answers.shift() ?? { answer: "deny" };
						},
						assertCaptureAllowed: async () => undefined,
						siteMarked: async () => false,
					},
		});
		return { control, prompted, handler };
	};
	let current = build();
	const run = (request: Record<string, unknown>, phi = false) =>
		current.handler({
			request: phi ? { ...request, phiSites: [SITE] } : request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	const grantRead = (site = SITE, extra: { expiresAt?: number } = {}) =>
		current.control.grantScoped(SESSION, { site, access: "read", source: "prompt", ...extra });
	return {
		fake,
		run,
		asked,
		valuesAsked,
		shared,
		grantRead,
		restart: () => void (current = build()),
		get control() {
			return current.control;
		},
		get handler() {
			return current.handler;
		},
		get prompted() {
			return current.prompted;
		},
		storedKeys: () => [...fake.session.keys()],
	};
}

export type Run = Awaited<ReturnType<ReturnType<typeof scopedHarness>["run"]>>;
export const errorOf = (result: Run) => (result.ok ? "" : result.error);

export type Gate = "prompt" | "refused" | "through";

const REFUSED = /may not use|not on this session's allowed sites|phi_sites|flagged as PHI|protected/;

export const gateOf = (asked: number, result: Run): Gate =>
	asked > 0 ? "prompt" : !result.ok && REFUSED.test(result.error) ? "refused" : "through";
