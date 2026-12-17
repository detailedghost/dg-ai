import { resolveDgPaths } from "@dg/common/node";
import { migrateCredentials, type MigrateCheckpoint } from "../../src/dgdb/migrate/cred";
import { ChatStore } from "../../src/store";

const [dgHome, killAt] = process.argv.slice(2);
if (dgHome === undefined) throw new Error("usage: migrate-child.ts <dgHome> [checkpoint to die at]");
const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
const env = { DG_KEY_SOURCE: "file", DG_AGE_IDENTITY: process.env.DG_AGE_IDENTITY };
const chat = await ChatStore.open(paths, { env });
const { keyId, keySource } = chat.cryptoMeta();
chat.close();

const outcome = await migrateCredentials(paths, {
	kek: { keyId, keySource },
	store: { env },
	checkpoint: (point: MigrateCheckpoint) => {
		if (point === killAt) process.kill(process.pid, "SIGKILL");
	},
});
process.stdout.write(`${outcome}\n`);
