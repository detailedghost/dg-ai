import { describe, expect, it } from "bun:test";
import { guardedInject, TAB_CHANGED } from "@/lib/background/inject-guard";

function deps(state: { groupId: number; url: string; owned: boolean }) {
	return {
		tabs: { get: async () => ({ groupId: state.groupId, url: state.url }) },
		agentTabs: { owns: async () => state.owned },
	};
}

const BASE = { tabId: 7, sessionId: "s", groupId: 10, url: "https://a.test/" };

describe("guardedInject", () => {
	it("injects once when every check holds", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let injected = 0;

		const result = await guardedInject(deps(state), { ...BASE, holds: async () => true }, async () => ++injected);

		expect(result).toEqual({ ok: true, value: 1 });
	});

	it("does not inject when the tab leaves the group while the last check awaits", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let injected = 0;

		const result = await guardedInject(
			deps(state),
			{
				...BASE,
				holds: async () => {
					await Promise.resolve();
					state.groupId = -1;
					return true;
				},
			},
			async () => ++injected,
		);

		expect(result).toEqual({ ok: false, error: TAB_CHANGED });
		expect(injected).toBe(0);
	});

	it("does not inject when the session stops owning the tab, or the page moved, during the last check", async () => {
		for (const change of [(s: { owned: boolean }) => (s.owned = false), (s: { url: string }) => (s.url = "https://b.test/")]) {
			const state = { groupId: 10, url: "https://a.test/", owned: true };
			let injected = 0;

			const result = await guardedInject(
				deps(state),
				{ ...BASE, holds: async () => (change(state as never), true) },
				async () => ++injected,
			);

			expect(result.ok).toBe(false);
			expect(injected).toBe(0);
		}
	});

	it("does not inject after a cancel that arrives during the last check", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		const controller = new AbortController();
		let injected = 0;

		const result = await guardedInject(
			deps(state),
			{ ...BASE, signal: controller.signal, holds: async () => (controller.abort(), true) },
			async () => ++injected,
		);

		expect(result.ok).toBe(false);
		expect(injected).toBe(0);
	});

	it("does not inject when the page moves while the ownership check awaits", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let injected = 0;

		const result = await guardedInject(
			{
				tabs: { get: async () => ({ groupId: state.groupId, url: state.url }) },
				agentTabs: {
					owns: async () => {
						await Promise.resolve();
						state.url = "https://b.test/";
						return true;
					},
				},
			},
			BASE,
			async () => ++injected,
		);

		expect(result).toEqual({ ok: false, error: TAB_CHANGED });
		expect(injected).toBe(0);
	});
});
