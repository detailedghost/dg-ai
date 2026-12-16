import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { getConfiguredAssetDirectory } from "../../src/assets/config";
import { registerAsset } from "../../src/assets/register";
import { ChatStore } from "../../src/store";

export const SEED = {
	sessionId: "5d1a7c0e-2b3f-4a6d-8e9c-1f0a2b3c4d5e",
	token: "interop-session-token-0123456789-abcdefghij",
	assetId: "c3b2a190-8d7e-4f6a-9b5c-4d3e2f1a0b9c",
	filename: "interop picture.png",
	contentType: "image/png",
	bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xc0, 0xaf, 1, 2, 3]),
};

async function openStore(home: string) {
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(paths.keyPath), { recursive: true });
	return { paths, store: await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file" } }) };
}

export async function writeHome(home: string): Promise<void> {
	const { paths, store } = await openStore(home);
	try {
		store.saveSession({
			sessionId: SEED.sessionId,
			token: SEED.token,
			cwd: "/tmp",
			agentIdentity: "claude",
			role: "agent",
			state: "active",
			cliAttached: false,
			createdAt: Date.now(),
			lastActivityAt: Date.now(),
		});
		await registerAsset({ paths, store }, { sessionId: SEED.sessionId, id: SEED.assetId, filename: SEED.filename, contentType: SEED.contentType, bytes: SEED.bytes });
	} finally {
		store.close();
	}
}

export async function readHome(home: string, sessionId: string, assetId: string): Promise<unknown> {
	const { paths, store } = await openStore(home);
	try {
		const row = store.getAsset(sessionId, assetId);
		if (!row) return { row: null };
		const raw = readFileSync(join(getConfiguredAssetDirectory(paths), sessionId, assetId));
		const bytes = store.decryptAssetBytes(sessionId, assetId, { iv: raw.subarray(0, 12), tag: raw.subarray(12, 28), ciphertext: raw.subarray(28) });
		return { row: { filename: row.filename, contentType: row.contentType, state: row.state, byteLength: row.byteLength }, bytes: bytes.toString("base64") };
	} finally {
		store.close();
	}
}

if (import.meta.main) {
	const [command, home, sessionId, assetId] = process.argv.slice(2) as [string, string, string?, string?];
	if (command === "write") {
		await writeHome(home);
		console.log(JSON.stringify({ ...SEED, bytes: SEED.bytes.toString("base64") }));
	} else if (command === "read") console.log(JSON.stringify(await readHome(home, sessionId as string, assetId as string)));
	else throw new Error(`unknown command ${command}`);
}
