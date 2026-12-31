import { describe, expect, it } from "bun:test";
import { guardedInject, TAB_CHANGED } from "@/lib/background/inject-guard";
import { createPhiGate } from "@/lib/background/phi-gate";
import { PHI_CHANGED_DURING } from "@/lib/background/phi-hidden";

function deps(state: { groupId: number; url: string; owned: boolean }) {
	return {
		tabs: { get: async () => ({ groupId: state.groupId, url: state.url }) },
		agentTabs: { owns: async () => state.owned },
	};
}

const openGate = () => createPhiGate(async () => false);
const BASE = { phi: { gate: openGate(), address: "https://a.test/" }, tabId: 7, sessionId: "s", groupId: 10, url: "https://a.test/" };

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

	it.each([
		["with no other check", {}],
		["after another check", { holds: async () => true }],
	])("does not inject into a frame on a PHI site %s", async (_name, extra) => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let injected = 0;
		const gate = createPhiGate(async (url) => url === "https://phi.test/frame");

		const result = await guardedInject(deps(state), { ...BASE, ...extra, phi: { gate, address: "https://phi.test/frame" } }, async () => ++injected);

		expect(result).toEqual({ ok: false, error: PHI_CHANGED_DURING });
		expect(injected).toBe(0);
	});

	it("does not inject when the person takes the approval back while the PHI state is read", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let allowed = true;
		let injected = 0;
		const gate = createPhiGate(async () => {
			await Promise.resolve();
			allowed = false;
			return false;
		});

		const result = await guardedInject(
			deps(state),
			{ ...BASE, phi: { gate, address: BASE.url }, holds: async () => allowed, heldError: "not allowed" },
			async () => ++injected,
		);

		expect(result).toEqual({ ok: false, error: "not allowed" });
		expect(injected).toBe(0);
	});

	it("does not inject when the site is flagged as PHI while the last check awaits", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let flagged = false;
		let moment = 0;
		let injected = 0;
		const gate = createPhiGate(async () => flagged, undefined, () => moment);

		const result = await guardedInject(
			deps(state),
			{
				...BASE,
				phi: { gate, address: BASE.url },
				holds: async () => {
					flagged = true;
					moment++;
					return true;
				},
			},
			async () => ++injected,
		);

		expect(result).toEqual({ ok: false, error: PHI_CHANGED_DURING });
		expect(injected).toBe(0);
	});

	it("injects when a PHI state of another site changed while the last check awaited", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let moment = 0;
		const gate = createPhiGate(async () => false, undefined, () => moment);

		const result = await guardedInject(deps(state), { ...BASE, phi: { gate, address: BASE.url }, holds: async () => ((moment = 1), true) }, async () => "ran");

		expect(result).toEqual({ ok: true, value: "ran" });
	});

	it("does not inject when the page moves while the PHI state is read", async () => {
		const state = { groupId: 10, url: "https://a.test/", owned: true };
		let injected = 0;
		const gate = createPhiGate(async () => {
			state.url = "https://b.test/";
			return false;
		});

		const result = await guardedInject(deps(state), { ...BASE, phi: { gate, address: BASE.url } }, async () => ++injected);

		expect(result).toEqual({ ok: false, error: TAB_CHANGED });
		expect(injected).toBe(0);
	});
});
