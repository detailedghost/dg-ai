import { afterEach, describe, expect, it, jest } from "bun:test";
import { readFileSync } from "node:fs";
import { MSG } from "@dg/pages/chat-messages";
import { Window } from "happy-dom";
import { mountAgentsPanel } from "../entrypoints/options/agents-panel";

const ALPHA_ID = "aaaaaaaa-1111-2222-3333-444444444444";
const BETA_ID = "bbbbbbbb-1111-2222-3333-444444444444";

const windows = new Set<Window>();

afterEach(async () => {
	jest.useRealTimers();
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

type Tab = { tabId: number; title: string; url: string; selected: boolean; active: boolean };

const tab = (tabId: number, fields: Partial<Tab> = {}): Tab => ({
	tabId,
	title: `Tab ${tabId}`,
	url: `https://site${tabId}.example.test/`,
	selected: false,
	active: false,
	...fields,
});

const group = (sessionId: string, color: string, tabs: Tab[]) => ({ sessionId, color, tabs });

const sessionOf = (sessionId: string, agentIdentity: string) => ({
	sessionId,
	agentIdentity,
	connected: true,
	presence: "cli",
	runs: [],
});

type World = { groups: unknown[]; sessions: unknown[]; agentTabsReply?: unknown };

function mounted(world: World) {
	const window = new Window();
	windows.add(window);
	const container = window.document.createElement("div") as unknown as HTMLElement;
	window.document.body.append(container as never);
	const sent: string[] = [];
	const messages: Array<Record<string, unknown>> = [];
	const handle = mountAgentsPanel(container, {
		request: async (message) => {
			sent.push(message.type);
			messages.push(message as Record<string, unknown>);
			if (message.type === MSG.agentTabsRequest) return world.agentTabsReply ?? { groups: world.groups };
			if (message.type === MSG.connectionRequest) return { sessions: world.sessions };
			return undefined;
		},
	});
	return { container, handle, sent, messages };
}

const groupsOf = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".at-group")];

describe("settings Agents tab", () => {
	it("lists each tab of an agent group with title and host, the selected one marked", async () => {
		const world = {
			sessions: [sessionOf(ALPHA_ID, "alpha")],
			groups: [group(ALPHA_ID, "blue", [tab(11, { title: "First page" }), tab(12, { selected: true, title: "Second page" })])],
		};
		const { container, handle } = mounted(world);
		await handle.ready;

		const rows = [...container.querySelectorAll<HTMLElement>("ul.at-tabs li.it")];

		expect(rows.map((row) => row.querySelector(".t")?.textContent)).toEqual(["First page", "Second page"]);
		expect(rows.map((row) => row.querySelector(".mono")?.textContent)).toEqual(["site11.example.test", "site12.example.test"]);
		expect(rows.map((row) => row.querySelector(".t")?.getAttribute("title"))).toEqual(["First page", "Second page"]);
		expect(rows.map((row) => row.classList.contains("act"))).toEqual([false, true]);
		expect(rows[1]?.getAttribute("aria-current")).toBe("true");
		handle.destroy();
	});

	it("asks the background for the groups only", async () => {
		const { handle, messages } = mounted({ sessions: [], groups: [] });
		await handle.ready;

		expect(messages.find((message) => message.type === MSG.agentTabsRequest)).toEqual({ type: MSG.agentTabsRequest, groupsOnly: true });
		handle.destroy();
	});

	it.each([
		["a file tab", "file:///tmp/notes.txt", ""],
		["a chrome page", "chrome://settings/", ""],
		["a blank page", "about:blank", ""],
		["an ftp tab", "ftp://files.example.test/a", "files.example.test"],
		["an unparsable url", "not a url", ""],
	])("renders the host of %s", async (_name, url, host) => {
		const { container, handle } = mounted({ sessions: [], groups: [group(ALPHA_ID, "blue", [tab(11, { url })])] });
		await handle.ready;

		expect(container.querySelector(".at-tabs .mono")?.textContent).toBe(host);
		handle.destroy();
	});

	it("renders a hostile title as text and creates no element from it, keeping long titles whole in the title attribute", async () => {
		const hostile = "<img src=x onerror=alert(1)>";
		const long = "w".repeat(120);
		const { container, handle } = mounted({
			sessions: [],
			groups: [group(ALPHA_ID, "blue", [tab(11, { title: hostile }), tab(12, { title: long })])],
		});
		await handle.ready;

		const cells = [...container.querySelectorAll(".at-tabs .t")];

		expect(cells[0]?.textContent).toBe(hostile);
		expect(container.querySelector(".at-tabs img")).toBeNull();
		expect(cells[1]?.getAttribute("title")).toBe(long);
		handle.destroy();
	});

	it("renders every tab of a long group and marks only the selected one", async () => {
		const tabs = Array.from({ length: 7 }, (_, i) => tab(20 + i, { selected: i === 6 }));
		const { container, handle } = mounted({ sessions: [], groups: [group(ALPHA_ID, "blue", tabs)] });
		await handle.ready;

		const rows = [...container.querySelectorAll<HTMLElement>(".at-tabs li.it")];

		expect(rows).toHaveLength(7);
		expect(rows.filter((row) => row.classList.contains("act"))).toHaveLength(1);
		expect(rows[6]?.getAttribute("aria-current")).toBe("true");
		handle.destroy();
	});

	it("names each group by its agent, shows its color and counts its tabs", async () => {
		const world = {
			sessions: [sessionOf(ALPHA_ID, "alpha"), sessionOf(BETA_ID, "beta")],
			groups: [group(ALPHA_ID, "blue", [tab(11)]), group(BETA_ID, "orange", [tab(21), tab(22)])],
		};
		const { container, handle } = mounted(world);
		await handle.ready;

		const [first, second] = groupsOf(container);

		expect(first?.querySelector("b")?.textContent).toBe("alpha (aaaaaaaa)");
		expect(first?.querySelector(".swatch")?.classList.contains("gc-blue")).toBe(true);
		expect(first?.querySelector(".at-count")?.textContent).toBe("1 tab");
		expect(second?.querySelector("b")?.textContent).toBe("beta (bbbbbbbb)");
		expect(second?.querySelector(".swatch")?.classList.contains("gc-orange")).toBe(true);
		expect(second?.querySelector(".at-count")?.textContent).toBe("2 tabs");
		expect(first?.textContent).not.toContain("Tab 21");
		handle.destroy();
	});

	it("falls back to the short session id for an agent that is not listed", async () => {
		const { container, handle } = mounted({ sessions: [], groups: [group(ALPHA_ID, "blue", [tab(11)])] });
		await handle.ready;

		expect(groupsOf(container)[0]?.querySelector("b")?.textContent).toBe("aaaaaaaa");
		handle.destroy();
	});

	it("skips a group with no tabs", async () => {
		const { container, handle } = mounted({ sessions: [], groups: [group(ALPHA_ID, "blue", [])] });
		await handle.ready;

		expect(groupsOf(container)).toHaveLength(0);
		handle.destroy();
	});

	it("says no agent drives a tab when there is no group", async () => {
		const { container, handle } = mounted({ sessions: [], groups: [] });
		await handle.ready;

		expect(container.textContent).toContain("No agent is driving a tab.");
		handle.destroy();
	});

	it("reports when the background does not answer and keeps the last list", async () => {
		const world: World = { sessions: [], groups: [group(ALPHA_ID, "blue", [tab(11)])] };
		jest.useFakeTimers();
		const { container, handle } = mounted(world);
		await handle.ready;

		world.agentTabsReply = { ok: false, error: "not allowed" };
		jest.advanceTimersByTime(2000);
		for (let i = 0; i < 20; i += 1) await Promise.resolve();

		expect(container.querySelector("[role=status]")?.textContent).toContain("not responding");
		expect(groupsOf(container)).toHaveLength(1);
		handle.destroy();
	});

	it("refreshes on a timer until destroyed", async () => {
		jest.useFakeTimers();
		const world: World = { sessions: [], groups: [group(ALPHA_ID, "blue", [tab(11, { title: "old" })])] };
		const { container, handle, sent } = mounted(world);
		await handle.ready;
		world.groups = [group(ALPHA_ID, "blue", [tab(11, { title: "new" })])];

		jest.advanceTimersByTime(2000);
		for (let i = 0; i < 20; i += 1) await Promise.resolve();

		expect(container.textContent).toContain("new");
		expect(container.textContent).not.toContain("old");
		handle.destroy();
		const asked = sent.length;
		jest.advanceTimersByTime(10_000);
		expect(sent).toHaveLength(asked);
	});

	it("truncates a long title with an ellipsis in the stylesheet", () => {
		const css = readFileSync(new URL("../entrypoints/options/style.css", import.meta.url), "utf8");
		const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
			.filter(([, selector]) => /\.at-tabs[^,]*\.t\b/.test(selector as string))
			.map(([, , body]) => body)
			.join(";");

		expect(rules).toMatch(/min-width:\s*0/);
		expect(rules).toMatch(/text-overflow:\s*ellipsis/);
	});
});
