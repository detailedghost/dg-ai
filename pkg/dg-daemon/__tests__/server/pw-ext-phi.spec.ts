import { afterEach, describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { pwExtRelayHooks } from "../../src/server/pw-ext";
import type { FrameHandlerDeps } from "../../src/server/frame-handlers";

const PHI = "https://chart.phi.test";
const OTHER = "https://records.phi.test";
const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function rig(config?: string) {
	const root = mkdtempSync(join(tmpdir(), "dg-phi-"));
	roots.push(root);
	const paths = resolveDgPaths({ env: { HOME: root, DG_HOME: join(root, "dg") } });
	if (config !== undefined) {
		mkdirSync(dirname(paths.configTomlPath), { recursive: true });
		writeFileSync(paths.configTomlPath, config);
	}
	const registry = Object.assign(new EventEmitter(), { get: () => ({ state: "active" }) });
	const deps = { connections: {}, registry, paths } as unknown as FrameHandlerDeps;
	const prepare = (request: Record<string, unknown>) =>
		(pwExtRelayHooks(deps).prepare as (ctx: unknown) => { request?: Record<string, unknown>; error?: string })({
			sessionId: "s1",
			cli: { type: "cli-pw-ext-request", requestId: "r1", request },
		});
	return { prepare, paths };
}

const listed = `[pw]\nphi_sites = ["${PHI}"]\n`;

describe("pw --ext request and the configured PHI list", () => {
	it("adds the configured list to a request that sent none", () => {
		expect(rig(listed).prepare({ verb: "tabs" }).request?.phiSites).toEqual([PHI]);
	});

	it("keeps the configured sites when the caller sends an empty list", () => {
		expect(rig(listed).prepare({ verb: "tabs", phiSites: [] }).request?.phiSites).toEqual([PHI]);
	});

	it("lets the caller add a site and never remove one", () => {
		expect(rig(listed).prepare({ verb: "tabs", phiSites: [OTHER] }).request?.phiSites).toEqual([PHI, OTHER]);
		expect(rig(listed).prepare({ verb: "tabs", phiSites: [PHI, OTHER] }).request?.phiSites).toEqual([PHI, OTHER]);
	});

	it("leaves a request alone when no site is listed anywhere", () => {
		expect(rig("[pw]\n").prepare({ verb: "tabs" }).request).not.toHaveProperty("phiSites");
		expect(rig().prepare({ verb: "tabs" }).request).not.toHaveProperty("phiSites");
	});

	it("keeps the caller's list when the config lists none", () => {
		expect(rig("[pw]\n").prepare({ verb: "tabs", phiSites: [OTHER] }).request?.phiSites).toEqual([OTHER]);
	});

	it("refuses the request when the config cannot be read", () => {
		const result = rig("[pw\nphi_sites = ").prepare({ verb: "tabs" });

		expect(result.request).toBeUndefined();
		expect(result.error).toBe("The dg daemon could not read config.toml, so it cannot tell which sites are PHI. Fix config.toml, then run the command again.");
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses the request when the folder of the config cannot be opened", () => {
		const { prepare, paths } = rig(listed);
		chmodSync(dirname(paths.configTomlPath), 0o000);
		try {
			expect(prepare({ verb: "tabs" }).error).toContain("could not read config.toml");
		} finally {
			chmodSync(dirname(paths.configTomlPath), 0o700);
		}
	});

	it.skipIf(process.platform === "win32")("refuses the request when the config is a link to a file that is gone", () => {
		const { prepare, paths } = rig(listed);
		rmSync(paths.configTomlPath);
		symlinkSync(join(dirname(paths.configTomlPath), "gone.toml"), paths.configTomlPath);

		expect(prepare({ verb: "tabs" }).error).toContain("could not read config.toml");
	});

	it("refuses the request when the merged list is too long", () => {
		const many = Array.from({ length: 256 }, (_, n) => `https://s${n}.phi.test`);

		expect(rig(listed).prepare({ verb: "tabs", phiSites: many }).error).toContain("at most 256");
	});

	it("keeps the step and the other members", () => {
		expect(rig(listed).prepare({ verb: "click", target: "#go" }).request).toEqual({
			verb: "click",
			target: "#go",
			step: expect.any(String),
			phiSites: [PHI],
		});
	});
});
