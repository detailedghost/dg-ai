import { readFileSync } from "node:fs";
import { createIdentityStore } from "../../src/dgdb/identity";

type Case = { name: string; mode: "env" | "state" | "keychain"; stateDir: string; path?: string; value?: string; keySource?: string };
type Outcome = { ok: true; identity: string; source: string } | { ok: false; error: string };

/** Reads each case through the TypeScript identity store; the C# parity test compares the answers with its own reader. */
export async function readCases(cases: Case[]): Promise<Record<string, Outcome>> {
	const out: Record<string, Outcome> = {};
	for (const item of cases) {
		const keychain =
			item.mode === "keychain"
				? {
						sourceLabel: "cases",
						lookup: async () => ({ status: "found" as const, keyBase64: item.value ?? "" }),
						store: async () => "stored" as const,
					}
				: null;
		const env: Record<string, string> = {
			...(item.mode === "env" && item.path !== undefined ? { DG_AGE_IDENTITY: item.path } : {}),
			...(item.keySource !== undefined ? { DG_KEY_SOURCE: item.keySource } : {}),
		};
		const store = createIdentityStore({ stateDir: item.stateDir }, { env, keychain, platform: "linux" });
		try {
			const read = await store.read();
			out[item.name] = read ? { ok: true, identity: read.identity, source: read.source } : { ok: false, error: "none" };
		} catch (error) {
			out[item.name] = { ok: false, error: (error as Error).message };
		}
	}
	return out;
}

if (import.meta.main) {
	const file = process.argv[2];
	if (!file) {
		console.error("usage: bun credentials-identity-cases.ts <cases.json>");
		process.exit(2);
	}
	const cases = JSON.parse(readFileSync(file, "utf8")) as Case[];
	console.log(JSON.stringify(await readCases(cases)));
}
