import { describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { PW_EXT_STOPPED, pwExtRelayHooks, revokePwExt } from "../../src/server/pw-ext";
import type { FrameHandlerDeps } from "../../src/server/frame-handlers";

function rig(active: string[]) {
	const registry = Object.assign(new EventEmitter(), {
		get: (sessionId: string) => (active.includes(sessionId) ? { state: "active" } : undefined),
	});
	const paths = resolveDgPaths({ env: { HOME: join(tmpdir(), "dg-no-home"), DG_HOME: join(tmpdir(), "dg-no-home", "dg") } });
	const deps = { connections: {}, registry, paths } as unknown as FrameHandlerDeps;
	const prepare = (sessionId: string, request: Record<string, unknown> = { verb: "tabs" }) =>
		(pwExtRelayHooks(deps).prepare as (ctx: unknown) => unknown)({
			sessionId,
			cli: { type: "cli-pw-ext-request", requestId: "r1", request },
		});
	return { registry, deps, prepare };
}

const prepared = (request: Record<string, unknown>) => ({ type: "cli-pw-ext-request", requestId: "r1", request });

describe("pw --ext revoked sessions", () => {
	it("refuses a revoked session and forgets it when the session closes", () => {
		const { registry, deps, prepare } = rig(["s1"]);
		revokePwExt(deps, "s1");
		expect(prepare("s1")).toEqual({ error: PW_EXT_STOPPED });
		registry.emit("closed", { sessionId: "s1" });
		expect(prepare("s1")).toEqual(prepared({ verb: "tabs", step: "Listing tabs" }));
	});

	it("holds no revocation for a session that is not active", () => {
		const { deps, prepare } = rig([]);
		revokePwExt(deps, "ghost");
		expect(prepare("ghost")).toEqual(prepared({ verb: "tabs", step: "Listing tabs" }));
	});
});

describe("pw --ext dg-site", () => {
	const alive = { verb: "dg-site", mode: "alive", session: "default" };
	const ask = { verb: "dg-site", mode: "ask", session: "default", url: "https://ehr.example.org", id: "0123456789abcdef", instance: 1 };

	it("answers a revoked session in alive with the Stop text and relays nothing", () => {
		const { deps, prepare } = rig(["s1"]);
		revokePwExt(deps, "s1");
		expect(prepare("s1", alive)).toEqual({ error: PW_EXT_STOPPED });
	});

	it("answers a revoked session in ask with the Stop text and relays nothing", () => {
		const { deps, prepare } = rig(["s1"]);
		revokePwExt(deps, "s1");
		expect(prepare("s1", ask)).toEqual({ error: PW_EXT_STOPPED });
	});

	it("relays alive for a live session and does not touch the revoke list", () => {
		const { prepare } = rig(["s1", "s2"]);
		expect(prepare("s1", alive)).toMatchObject({ request: { verb: "dg-site", mode: "alive", session: "default" } });
	});

	it("keeps a second session live when the first is revoked", () => {
		const { deps, prepare } = rig(["s1", "s2"]);
		revokePwExt(deps, "s1");
		expect(prepare("s2", alive)).toMatchObject({ request: { verb: "dg-site", mode: "alive" } });
		expect(prepare("s1", alive)).toEqual({ error: PW_EXT_STOPPED });
	});

	it("lets the question carry no answer: the relayed request has only the members of the verb and the list", () => {
		const { prepare } = rig(["s1"]);
		const prepared = prepare("s1", ask) as { request: Record<string, unknown> };
		expect(Object.keys(prepared.request).sort()).toEqual(["id", "instance", "mode", "session", "step", "url", "verb"]);
	});
});

describe("pw --ext step", () => {
	it("adds a plain-English step to a request that has none", () => {
		const { prepare } = rig(["s1"]);

		expect(prepare("s1", { verb: "click", target: 'getByText("Sign in")' })).toEqual(
			prepared({ verb: "click", target: 'getByText("Sign in")', step: "Clicking Sign in" }),
		);
	});

	it("keeps the step a newer CLI already set", () => {
		const { prepare } = rig(["s1"]);

		expect(prepare("s1", { verb: "snapshot", step: "Checking the cart" })).toEqual(
			prepared({ verb: "snapshot", step: "Checking the cart" }),
		);
	});
});
