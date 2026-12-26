import { afterEach, describe, expect, test } from "bun:test";
import { headlessShell, SECRET, startRig } from "./phi-allow-rig";

const executablePath = headlessShell();
type Rig = Awaited<ReturnType<typeof startRig>>;

describe.skipIf(executablePath === undefined)("where dg's own browser never asks the person (real Chromium, fake extension answer)", () => {
	let rig: Rig | undefined;
	afterEach(async () => {
		await rig?.stop();
		rig = undefined;
	});

	test("a browser that dg did not start never asks and is never opened again", async () => {
		rig = await startRig({ cdp: true, sites: "none" }, executablePath as string);
		rig.answer({ ask: "yes", alive: "yes" });
		rig.configSites([rig.listed]);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		const text = await rig.pw("goto", `${rig.listed}/`);
		expect(text).not.toContain(SECRET);
		expect(rig.calls()).toEqual([]);
		expect(rig.hits).not.toContain("ehr.clinic.localhost");
	}, 90_000);

	test("an unreadable list never asks", async () => {
		rig = await startRig({ sites: "listed" }, executablePath as string);
		rig.answer({ ask: "yes", alive: "yes" });
		rig.setConfig("[pw\nphi_sites = ");
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		const text = await rig.pw("goto", `${rig.listed}/`);
		expect(text).not.toContain(SECRET);
		expect(rig.calls()).toEqual([]);
	}, 90_000);

	test("an entry that leaves the list while the question is open is not allowed and the browser is not opened again", async () => {
		rig = await startRig({ sites: "listed" }, executablePath as string);
		rig.answer({ ask: "yes", alive: "yes", delayMs: "2500" });
		const pending = rig.pw("goto", `${rig.listed}/`);
		await new Promise((resolve) => setTimeout(resolve, 800));
		rig.configSites([]);
		const text = await pending;
		expect(text).toContain("The site list changed while the question was open");
		expect(text).not.toContain(SECRET);
	}, 90_000);

	test("an allowance ends when no verb runs: the timer asks the dg daemon again", async () => {
		rig = await startRig({ sites: "listed" }, executablePath as string);
		rig.answer({ ask: "yes", alive: "yes" });
		expect(await rig.pw("goto", `${rig.listed}/`)).toContain(SECRET);
		const before = rig.calls().filter((c) => c.mode === "alive").length;
		await new Promise((resolve) => setTimeout(resolve, 6_800));
		expect(rig.calls().filter((c) => c.mode === "alive").length).toBeGreaterThan(before);
	}, 90_000);

	test("an entry that leaves the list and comes back is asked about again", async () => {
		rig = await startRig({ sites: "listed" }, executablePath as string);
		rig.answer({ ask: "yes", alive: "yes" });
		expect(await rig.pw("goto", `${rig.listed}/`)).toContain(SECRET);
		rig.configSites([]);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		rig.configSites([rig.listed]);
		await new Promise((resolve) => setTimeout(resolve, 1_500));
		rig.answer({});
		const again = await rig.pw("goto", `${rig.listed}/`);
		expect(again).not.toContain(SECRET);
		expect(rig.calls().filter((c) => c.mode === "ask")).toHaveLength(2);
		expect(await rig.pw("snapshot")).not.toContain(SECRET);
		expect(await rig.pw("tab-list")).not.toContain(SECRET);
	}, 90_000);

	test("an answer that arrives after the browser was opened again for another entry is dropped", async () => {
		rig = await startRig({ sites: "two" }, executablePath as string);
		rig.answer({ ask: "yes", alive: "yes", [`delay:${rig.listed}`]: "3000" });
		const slow = rig.pw("goto", `${rig.listed}/`);
		await new Promise((resolve) => setTimeout(resolve, 600));
		expect(await rig.pw("goto", `${rig.second}/`)).toContain(SECRET);
		const text = await slow;
		expect(text).toContain("The browser changed while the question was open");
		expect(text).not.toContain(SECRET);
	}, 90_000);
});
