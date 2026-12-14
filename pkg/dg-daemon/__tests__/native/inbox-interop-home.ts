import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { inboxProfile } from "../../../common/__tests__/utils/inbox-fixtures";
import { ChatStore } from "../../src/store";

export const SEED = {
	name: "personal",
	profile: inboxProfile(),
	caches: [
		{ provider: "gmail", value: "sensitive-oauth-fixture-58a4ab" },
		{ provider: "outlook", value: "other-provider-cache-77c1d0" },
	],
};

async function openStore(home: string): Promise<ChatStore> {
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(paths.keyPath), { recursive: true });
	return ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file" } });
}

export async function writeHome(home: string): Promise<void> {
	const store = await openStore(home);
	try {
		store.setInboxProfile(SEED.name, SEED.profile);
		for (const cache of SEED.caches) store.setInboxAuthCache(SEED.name, cache.provider, cache.value);
	} finally {
		store.close();
	}
}

export async function readHome(home: string): Promise<unknown> {
	const store = await openStore(home);
	try {
		return {
			profile: store.getInboxProfile(SEED.name),
			list: store.listInboxProfiles(),
			caches: SEED.caches.map((cache) => ({ provider: cache.provider, value: store.getInboxAuthCache(SEED.name, cache.provider) })),
		};
	} finally {
		store.close();
	}
}

if (import.meta.main) {
	const [command, home] = process.argv.slice(2) as [string, string];
	if (command === "write") {
		await writeHome(home);
		console.log(JSON.stringify(SEED));
	} else if (command === "seed") console.log(JSON.stringify(SEED));
	else if (command === "read") console.log(JSON.stringify(await readHome(home)));
	else throw new Error(`unknown command ${command}`);
}
