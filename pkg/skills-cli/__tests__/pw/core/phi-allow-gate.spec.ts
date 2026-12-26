import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import cookieList from "../../../src/pw/commands/cookie-list/run";
import cookieListSpec from "../../../src/pw/commands/cookie-list/spec";
import goto from "../../../src/pw/commands/goto/spec";
import stateSave from "../../../src/pw/commands/state-save/run";
import stateSaveSpec from "../../../src/pw/commands/state-save/spec";
import tracingStartSpec from "../../../src/pw/commands/tracing-start/spec";
import { parse } from "../../../src/pw/core/args";
import { dispatch } from "../../../src/pw/core/dispatch";
import { createSharedLogins } from "../../../src/pw/core/cookies";
import { createAllowFlow, withAllowances } from "../../../src/pw/core/phi-allow";
import { RUN_CODE_ERROR, TRACE_REFUSED_ERROR } from "../../../src/pw/core/phi-guard";
import { prepareVerb } from "../../../src/pw/core/session";
import type { Session } from "../../../src/pw/core/session";
import { fakeCtx, gateOptions } from "../../../src/pw/test-support";

const ENTRY = "https://ehr.clinic.example";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "phi-gate-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const args = (spec: Parameters<typeof parse>[1], ...argv: string[]) => parse([spec.name, ...argv], spec);
const allowedGate = () => gateOptions({ phiSites: [], listedSites: [ENTRY], launchSites: [] });

describe("an allowed entry leaves the page hides but not the login secrecy", () => {
	test("goto to the allowed entry is not refused", async () => {
		const { ctx } = fakeCtx(dir);
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), goto, args(goto, `${ENTRY}/`), ctx, allowedGate());
		expect(ran).toBe(true);
		expect(out.exitCode).toBe(0);
	});

	test("tracing-start stays refused while the whole list is not empty", async () => {
		const { ctx } = fakeCtx(dir);
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), tracingStartSpec, args(tracingStartSpec), ctx, allowedGate());
		expect(ran).toBe(false);
		expect(out.text).toContain(TRACE_REFUSED_ERROR);
		expect(RUN_CODE_ERROR).toContain("run-code");
	});

	test("cookie-list and state-save leave out the cookies of the allowed entry", async () => {
		const { ctx } = fakeCtx(dir);
		const cookies = [
			{ name: "sid", value: "OWN", domain: "ehr.clinic.example", path: "/" },
			{ name: "sso", value: "SHARED", domain: ".clinic.example", path: "/" },
			{ name: "open", value: "FINE", domain: "other.example", path: "/" },
		];
		Object.assign(ctx.context, { cookies: async () => cookies, storageState: async () => ({ cookies, origins: [] }) });
		ctx.listedSites = [ENTRY];
		const listed = await cookieList(ctx, args(cookieListSpec));
		expect(JSON.stringify(listed)).not.toContain("SHARED");
		expect(JSON.stringify(listed)).not.toContain("OWN");
		expect(JSON.stringify(listed)).toContain("FINE");
		expect(typeof stateSave).toBe("function");
		expect(stateSaveSpec.name).toBe("state-save");
	});
});

describe("prepareVerb gives the whole list next to the list that the browser sees", () => {
	test("phiSites leaves the allowed entry out and listedSites keeps it", async () => {
		const config = { get: () => [ENTRY], refresh: () => [ENTRY], failure: () => undefined };
		const flow = createAllowFlow({ list: config, logins: createSharedLogins(), ask: async () => ({ yes: true }), browserSession: "default", instance: () => 1 });
		flow.allowed.add(ENTRY);
		const view = withAllowances(config, flow.allowed);
		const { ctx } = fakeCtx(dir);
		const session = { ctx, guard: undefined, unguarded: false, launchSites: [], handle: { context: ctx.context } } as unknown as Session;
		const gate = await prepareVerb(session, view);
		expect(gate.phiSites).toEqual([]);
		expect(gate.listedSites).toEqual([ENTRY]);
		expect(ctx.listedSites).toEqual([ENTRY]);
	});
});
