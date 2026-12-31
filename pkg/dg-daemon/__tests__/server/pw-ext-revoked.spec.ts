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
