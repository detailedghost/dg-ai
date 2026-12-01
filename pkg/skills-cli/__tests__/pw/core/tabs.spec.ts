import { describe, expect, spyOn, test } from "bun:test";
import type { Page } from "playwright-core";
import { keepOneTab, startupPage } from "../../../src/pw/core/tabs";

type FakeTab = {
	page: Page;
	closed: () => boolean;
	fronted: () => boolean;
};

function tab(url: string, options: { closeFails?: boolean } = {}): FakeTab {
	let closed = false;
	let fronted = false;
	const page = {
		url: () => url,
		close: async () => {
			if (options.closeFails) throw new Error("Target closed");
			closed = true;
		},
		bringToFront: async () => {
			fronted = true;
		},
	} as unknown as Page;
	return { page, closed: () => closed, fronted: () => fronted };
}

const contextOf = (tabs: FakeTab[]) => ({ pages: () => tabs.map((t) => t.page) });

describe("pw keepOneTab", () => {
	test("keeps the startup tab, closes the restored ones and brings it to the front", async () => {
		const restored = [
			tab("https://mail.proton.me/u/0/inbox"),
			tab("about:blank"),
			tab("https://account.proton.me/login"),
		];
		const startup = tab("about:blank");
		const kept = await keepOneTab(contextOf([...restored, startup]));
		expect(kept).toBe(startup.page);
		expect(restored.map((t) => t.closed())).toEqual([true, true, true]);
		expect(startup.closed()).toBe(false);
		expect(startup.fronted()).toBe(true);
	});

	test("keeps the first tab when no tab is blank", async () => {
		const tabs = [tab("https://example.com/"), tab("https://example.org/")];
		const kept = await keepOneTab(contextOf(tabs));
		expect(kept).toBe(tabs[0]!.page);
		expect(tabs.map((t) => t.closed())).toEqual([false, true]);
		expect(tabs[0]!.fronted()).toBe(true);
	});

	test("a single tab stays open and comes to the front", async () => {
		const only = tab("about:blank");
		expect(await keepOneTab(contextOf([only]))).toBe(only.page);
		expect(only.closed()).toBe(false);
		expect(only.fronted()).toBe(true);
	});

	test("no tabs gives undefined", async () => {
		expect(await keepOneTab(contextOf([]))).toBeUndefined();
	});

	test("a tab that fails to close does not stop the others and is logged without its URL", async () => {
		const errors = spyOn(console, "error").mockImplementation(() => {});
		try {
			const stuck = tab("https://mail.proton.me/u/7/secret-folder", {
				closeFails: true,
			});
			const other = tab("https://mail.proton.me/u/0/inbox");
			const startup = tab("about:blank");
			const kept = await keepOneTab(contextOf([stuck, other, startup]));
			expect(kept).toBe(startup.page);
			expect(other.closed()).toBe(true);
			const logged = errors.mock.calls.map((call) => String(call[0]));
			expect(logged).toEqual([
				"keepOneTab: could not close a restored tab: Target closed",
			]);
			expect(logged.join("\n")).not.toContain("secret-folder");
		} finally {
			errors.mockRestore();
		}
	});
});

describe("pw startupPage", () => {
	const profileDir = "/data/dg/inbox/proton-profile";

	test("the protected Proton session starts on one tab in front", async () => {
		const restored = tab("https://mail.proton.me/u/0/inbox");
		const startup = tab("about:blank");
		const page = await startupPage(
			{ name: "inbox-proton", profileDir },
			contextOf([restored, startup]),
		);
		expect(page).toBe(startup.page);
		expect(restored.closed()).toBe(true);
		expect(startup.fronted()).toBe(true);
	});

	test("other sessions keep every tab and start on the first", async () => {
		const tabs = [tab("https://example.com/"), tab("about:blank")];
		const page = await startupPage(
			{ name: "work", profileDir: "/tmp/work-profile" },
			contextOf(tabs),
		);
		expect(page).toBe(tabs[0]!.page);
		expect(tabs.map((t) => t.closed())).toEqual([false, false]);
		expect(tabs.map((t) => t.fronted())).toEqual([false, false]);
	});

	test("a protected session with no profile keeps every tab", async () => {
		const tabs = [tab("https://example.com/"), tab("about:blank")];
		const page = await startupPage(
			{ name: "inbox-proton", profileDir: null },
			contextOf(tabs),
		);
		expect(page).toBe(tabs[0]!.page);
		expect(tabs.map((t) => t.closed())).toEqual([false, false]);
	});
});
