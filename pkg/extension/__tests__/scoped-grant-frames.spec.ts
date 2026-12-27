import { describe, expect, it } from "bun:test";
import { errorOf, OTHER, SESSION, scopedHarness, SITE } from "./utils/scoped-grant-harness";

const TOP = 0;
const PANEL = 5;
const NESTED = 9;
const TREES: Record<number, string> = {
	[TOP]: '- button "Top" [ref=e1]\n- iframe "Panel" [frame=0]',
	[PANEL]: '- textbox "Name" [ref=f1e1]\n- iframe [frame=0]',
	[NESTED]: '- button "Save" [ref=f2e1]',
};

function framed(panelUrl: string, nestedUrl = "https://nested.other.test/") {
	const h = scopedHarness({ tabUrl: "https://vault.example.test/vault" });
	h.fake.state.frames = [
		{ frameId: NESTED, parentFrameId: PANEL, url: nestedUrl },
		{ frameId: PANEL, parentFrameId: TOP, url: panelUrl },
		{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
	];
	const calls: { frameId: number | undefined; kind: string }[] = [];
	h.fake.state.script = (details) => {
		const raw = details as { target: { frameIds?: number[] }; args: [{ kind: string }]; func: { name: string } };
		const frameId = raw.target.frameIds?.[0];
		if (raw.func.name === "pwExtFrameProbe") return undefined;
		if (raw.func.name === "pwExtPointerAction" || raw.func.name === "pwExtInputAction") {
			calls.push({ frameId, kind: raw.func.name });
			return { detail: "done" };
		}
		if (raw.func.name !== "pwExtPageAction") return undefined;
		const [action] = raw.args;
		calls.push({ frameId, kind: action.kind });
		if (action.kind === "snapshot") return { tree: TREES[frameId ?? TOP], text: `text of ${frameId ?? TOP}` };
		return { detail: `${action.kind} done` };
	};
	return { ...h, calls };
}

const textOf = (result: Awaited<ReturnType<ReturnType<typeof framed>["run"]>>) => {
	if (!result.ok) throw new Error(result.error);
	return result.data.text as string;
};

describe("frames under a read grant", () => {
	it("reads a frame of the granted site and blocks a frame of a different site", async () => {
		const h = framed("https://panel.example.test/");
		await h.grantRead();

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain('textbox "Name"');
		expect(text).not.toContain('"Save"');
		expect(h.calls.map(({ frameId }) => frameId)).not.toContain(NESTED);
		expect(text).toContain("site not allowed for this session");
	});

	it("blocks a frame of another site when only the top site has a read grant", async () => {
		const h = framed("https://panel.other.test/");
		await h.grantRead();

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).not.toContain('textbox "Name"');
		expect(h.calls.map(({ frameId }) => frameId)).not.toContain(PANEL);
	});

	it("reads a frame that holds only a read grant of its own site", async () => {
		const h = framed("https://panel.other.test/");
		await h.control.allow(SESSION, SITE);
		await h.grantRead(OTHER);

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain('textbox "Name"');
	});

	it.each([
		["click", { verb: "click", target: "f1e1" }],
		["fill", { verb: "fill", target: "f1e1", value: "x" }],
		["hover", { verb: "hover", target: "f1e1" }],
		["check", { verb: "check", target: "f1e1" }],
		["count", { verb: "count", target: "f1e1" }],
	] as const)("blocks %s in a frame that holds only a read grant", async (_name, request) => {
		const h = framed("https://panel.other.test/");
		await h.control.allow(SESSION, SITE);
		await h.grantRead(OTHER);
		textOf(await h.run({ verb: "snapshot" }));
		const before = h.calls.length;

		const result = await h.run({ ...request });

		expect(errorOf(result)).toContain("site not allowed for this session");
		expect(h.calls.length).toBe(before);
	});

	it("runs a click in a frame of a site that has a full grant", async () => {
		const h = framed("https://panel.other.test/");
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, OTHER);
		textOf(await h.run({ verb: "snapshot" }));

		const result = await h.run({ verb: "click", target: "f1e1" });

		expect(result.ok).toBe(true);
	});
});
