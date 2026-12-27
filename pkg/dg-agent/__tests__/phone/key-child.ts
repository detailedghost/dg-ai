import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolveDgPaths } from "@dg/common/node";
import { PhoneDb } from "../../src/phone/db";
import { ensureKey, type KeyClient } from "../../src/phone/keys";

const [home, storeFile] = process.argv.slice(2) as [string, string];
const paths = resolveDgPaths({ env: { DG_HOME: home } });

const client: KeyClient = {
	get: async () => (existsSync(storeFile) ? { value: readFileSync(storeFile, "utf8"), meta: {}, updatedAt: "" } : undefined),
	set: async (_name, value) => writeFileSync(storeFile, value),
	delete: async () => false,
	grant: async () => {
		process.kill(process.pid, "SIGKILL");
		return new Promise(() => {});
	},
	close() {},
};

await ensureKey({ paths, db: PhoneDb.open(paths), sessionClient: async () => client, grantClient: () => client }, "default");
