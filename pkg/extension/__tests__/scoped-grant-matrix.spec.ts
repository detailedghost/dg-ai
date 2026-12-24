import { describe, expect, it } from "bun:test";
import { PW_EXT_READ_GRANT_VERBS, PW_EXT_READ_ONLY_LEAD, PW_EXT_READ_ONLY_TAIL, type PwExtVerb } from "@dg/common";
import { ENDED_MESSAGE } from "@/lib/background/session-control";
import { ALL_VERBS, REQUESTS } from "./utils/scoped-grant-requests";
import { errorOf, type Gate, gateOf, NOW, OTHER, SESSION, scopedHarness, SITE } from "./utils/scoped-grant-harness";

const COVERED: readonly string[] = ["open", "new", "current", "snapshot", "screenshot", "selection", "console", "count", "network", "storage"];

/** [no grant, PHI off], [no grant, PHI on], [full grant, PHI off], [full grant, PHI on]; recorded from the code before this slice changed it. */
const BASELINE: Record<PwExtVerb, readonly [Gate, Gate, Gate, Gate]> = {
	"current": ["prompt","prompt","through","through"],
	"snapshot": ["prompt","prompt","through","refused"],
	"screenshot": ["prompt","prompt","through","refused"],
	"selection": ["prompt","prompt","through","refused"],
	"console": ["prompt","prompt","through","refused"],
	"tools": ["through","refused","through","refused"],
	"tabs": ["through","through","through","through"],
	"count": ["prompt","prompt","through","through"],
	"network": ["prompt","prompt","through","refused"],
	"storage": ["prompt","prompt","through","refused"],
	"open": ["prompt","prompt","through","through"],
	"click": ["prompt","prompt","through","through"],
	"fill": ["prompt","prompt","through","through"],
	"press": ["prompt","prompt","through","through"],
	"upload": ["prompt","prompt","through","through"],
	"call": ["through","refused","through","refused"],
	"new": ["prompt","prompt","through","through"],
	"select": ["through","through","through","through"],
	"close": ["through","through","through","through"],
	"unmask": ["prompt","prompt","through","through"],
	"dialog": ["prompt","prompt","through","through"],
	"fetch": ["prompt","prompt","through","refused"],
	"credential": ["prompt","prompt","through","through"],
	"groups": ["through","through","through","through"],
	"go-back": ["prompt","prompt","through","through"],
	"go-forward": ["prompt","prompt","through","through"],
	"reload": ["prompt","prompt","through","through"],
	"hover": ["prompt","prompt","through","through"],
	"dblclick": ["prompt","prompt","through","through"],
	"drag": ["prompt","prompt","through","through"],
	"mousedown": ["prompt","prompt","through","through"],
	"mouseup": ["prompt","prompt","through","through"],
	"mousemove": ["prompt","prompt","through","through"],
	"mousewheel": ["prompt","prompt","through","through"],
	"check": ["prompt","prompt","through","through"],
	"uncheck": ["prompt","prompt","through","through"],
	"type": ["prompt","prompt","through","through"],
	"keydown": ["prompt","prompt","through","through"],
	"keyup": ["prompt","prompt","through","through"],
	"eval": ["refused","refused","through","refused"],
	"tab-select": ["through","through","through","through"],
	"resize": ["through","through","through","through"],
	"localstorage-set": ["refused","refused","through","through"],
	"localstorage-delete": ["refused","refused","through","through"],
	"localstorage-clear": ["refused","refused","through","through"],
	"sessionstorage-set": ["refused","refused","through","through"],
	"sessionstorage-delete": ["refused","refused","through","through"],
	"sessionstorage-clear": ["refused","refused","through","through"],
	"trusted": ["prompt","prompt","through","through"],
	"pick": ["prompt","prompt","through","through"],
	"webmcp-tools": ["through","through","through","through"],
	"webmcp-call": ["through","through","through","through"],
};

const cell = async (verb: PwExtVerb, grant: "none" | "read" | "full", phi: boolean): Promise<Gate> => {
	const h = scopedHarness();
	if (grant === "full") await h.control.allow(SESSION, SITE);
	if (grant === "read") await h.grantRead();
	const result = await h.run(REQUESTS[verb], phi);
	return gateOf(h.asked.length, result);
};

describe("grant matrix", () => {
	it("holds a row for each verb the wire knows, and no other", () => {
		expect(Object.keys(BASELINE).sort()).toEqual([...ALL_VERBS].sort());
		expect(Object.keys(REQUESTS).sort()).toEqual([...ALL_VERBS].sort());
	});

	it("keeps the ten covered names equal to the read grant list", () => {
		expect([...PW_EXT_READ_GRANT_VERBS].map(String)).toEqual([...COVERED]);
	});

	it.each(ALL_VERBS.map((verb) => [verb]))("%s keeps its result with no grant and with a full grant", async (verb) => {
		const [noneOff, noneOn, fullOff, fullOn] = BASELINE[verb as PwExtVerb];

		expect(await cell(verb as PwExtVerb, "none", false)).toBe(noneOff);
		expect(await cell(verb as PwExtVerb, "none", true)).toBe(noneOn);
		expect(await cell(verb as PwExtVerb, "full", false)).toBe(fullOff);
		expect(await cell(verb as PwExtVerb, "full", true)).toBe(fullOn);
	});

	it.each(ALL_VERBS.map((verb) => [verb]))("%s under a read grant has the full result when covered and the no-grant result when not", async (verb) => {
		const [noneOff, noneOn, fullOff, fullOn] = BASELINE[verb as PwExtVerb];
		const covered = COVERED.includes(verb as string);

		expect(await cell(verb as PwExtVerb, "read", false)).toBe(covered ? fullOff : noneOff);
		expect(await cell(verb as PwExtVerb, "read", true)).toBe(covered ? fullOn : noneOn);
	});

	it("gives each verb outside the ten names the no-grant result under a read grant", async () => {
		for (const verb of ALL_VERBS.filter((name) => !COVERED.includes(name))) {
			const [noneOff] = BASELINE[verb];
			expect(await cell(verb, "read", false)).toBe(noneOff);
		}
	});
});
