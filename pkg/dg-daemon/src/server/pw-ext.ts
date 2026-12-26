import { PHI_SITES_MAX, type PW_EXT_RELAY, pwExtStep } from "@dg/common";
import { readDgTomlFor } from "@dg/common/node";
import { deleteStagedAsset } from "../assets/delete";
import type { RelayHooks } from "./browser-relay";
import type { FrameHandlerDeps } from "./frame-handlers";

export const PW_EXT_PHI_CONFIG_UNREADABLE =
	"The dg daemon could not read config.toml, so it cannot tell which sites are PHI. Fix config.toml, then run the command again.";

export const PW_EXT_STOPPED = "The person clicked Stop in the browser; pw --ext is off for this dg session. Nothing ran. Next: start a new dg session.";

/** The PHI list as the extension gets it: the sites, or an unreadable flag with none. */
export function readPhiSitesFrame(deps: Pick<FrameHandlerDeps, "paths">): { sites: string[]; readable: boolean } {
	try {
		return { sites: [...readDgTomlFor(deps.paths).pw.phi_sites], readable: true };
	} catch {
		return { sites: [], readable: false };
	}
}

const revokedByRegistry = new WeakMap<object, Set<string>>();

/** Session ids whose Stop the extension reported. */
function revokedSessions(deps: FrameHandlerDeps): Set<string> {
	let revoked = revokedByRegistry.get(deps.registry);
	if (!revoked) {
		const created = new Set<string>();
		revoked = created;
		revokedByRegistry.set(deps.registry, created);
		deps.registry.on("closed", ({ sessionId }: { sessionId: string }) => created.delete(sessionId));
	}
	return revoked;
}

export function revokePwExt(deps: FrameHandlerDeps, sessionId: string): void {
	if (deps.registry.get(sessionId)?.state === "active") revokedSessions(deps).add(sessionId);
}

/** Refuses a stopped session's requests, fills in a missing step, and deletes staged upload assets. */
export function pwExtRelayHooks(
	deps: FrameHandlerDeps,
): RelayHooks<typeof PW_EXT_RELAY> {
	return {
		prepare({ sessionId, cli }) {
			if (revokedSessions(deps).has(sessionId)) return { error: PW_EXT_STOPPED };
			let configured: readonly string[];
			try {
				configured = readDgTomlFor(deps.paths).pw.phi_sites;
			} catch {
				return { error: PW_EXT_PHI_CONFIG_UNREADABLE };
			}
			const merged = [...new Set([...configured, ...(cli.request.phiSites ?? [])])];
			if (merged.length > PHI_SITES_MAX) return { error: `pw --ext takes at most ${PHI_SITES_MAX} PHI sites; the configured and requested lists together are longer.` };
			const phiSites = merged.length > 0 || cli.request.phiSites !== undefined ? { phiSites: merged } : {};
			return { ...cli, request: { ...cli.request, ...phiSites, step: cli.request.step ?? pwExtStep(cli.request) } };
		},
		settled({ cli, sessionId }) {
			if (cli.request.verb !== "upload" || !cli.request.assetId) return;
			try {
				deleteStagedAsset(
					{ paths: deps.paths, store: deps.store },
					sessionId,
					cli.request.assetId,
				);
			} catch {}
		},
	};
}
