import { readPhiSites } from "@dg/common/node/dg-toml";
import { DEMO_PHI_UNREADABLE } from "./phi";

/** The listed sites of config.toml; it throws the text for the person when they cannot be told. */
export function localPhiSites(): string[] {
	try {
		return readPhiSites(process.env);
	} catch {
		throw new Error(DEMO_PHI_UNREADABLE);
	}
}
