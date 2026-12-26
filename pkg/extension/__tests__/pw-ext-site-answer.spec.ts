import { describe, expect, it } from "bun:test";
import type { PwExtRequest } from "@dg/common";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import type { SiteAllowAnswer } from "@/lib/background/site-allow-prompt";
import { createSessionControl } from "@/lib/background/session-control";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;

function harness(answers: SiteAllowAnswer[]) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: "https://app.example.test/home", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	fake.state.script = () => ({ tree: "t", text: "x" });
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	let asked = 0;
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control,
		siteAllow: {
			requestSiteAllow: async () => {
				asked++;
				return answers.shift() ?? { answer: "deny" };
			},
			siteMarked: async () => false,
			assertCaptureAllowed: async () => undefined,
		},
	});
	let verbs = 0;
	const run = (request: PwExtRequest) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { run, asked: () => asked, verbs: () => verbs++ };
}

const errorOf = (answer: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => (answer.ok ? "" : answer.error);

describe("pw --ext reports why the site question failed", () => {
	it.each([
		["deny", "The user clicked Deny in the browser"],
		["closed", "The approval window was closed without an answer"],
		["timeout", "No answer in the browser within 60 seconds"],
		["unopened", "The approval window could not open"],
	] as const)("says the real reason for %s", async (reason, text) => {
		const h = harness([{ answer: reason }]);

		const answer = await h.run({ verb: "snapshot" });

		expect(errorOf(answer)).toContain(text);
		expect(errorOf(answer)).toContain("Nothing ran.");
	});
});

describe("pw --ext adds the person's reason to a site refusal", () => {
	it("ends the refusal with the quoted reason", async () => {
		const h = harness([{ answer: "deny", reason: "use the staging site" }]);

		const answer = await h.run({ verb: "snapshot" });

		expect(errorOf(answer)).toEndWith('Nothing ran. Reason from the user: "use the staging site"');
	});

	it("keeps the exact refusal text when there is no reason", async () => {
		const h = harness([{ answer: "deny" }]);

		const answer = await h.run({ verb: "snapshot" });

		expect(errorOf(answer)).toBe("The user clicked Deny in the browser; the agent may not use example.test and its subdomains. Nothing ran.");
	});

	it("clips a long reason at 300 characters and escapes control characters", async () => {
		const h = harness([{ answer: "deny", reason: `a\u202e${"b".repeat(400)}` }]);

		const text = errorOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain("a\\u202e");
		expect(text.split('Reason from the user: "')[1]?.slice(0, -1)).toBe(`a\\u202e${"b".repeat(298)}`);
	});

	it("repeats the reason on the next verb of the same denied wave", async () => {
		const h = harness([{ answer: "deny", reason: "no" }]);

		const first = await h.run({ verb: "snapshot" });
		const second = await h.run({ verb: "snapshot" });

		expect(errorOf(first)).toEndWith('Reason from the user: "no"');
		expect(errorOf(second)).toContain("Nothing ran.");
	});

	it("adds no reason to a timeout", async () => {
		const h = harness([{ answer: "timeout" }]);

		expect(errorOf(await h.run({ verb: "snapshot" }))).not.toContain("Reason from the user");
	});
});
