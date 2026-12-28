import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { DgCliError } from "@dg/common/errors";
import { type DgPaths, resolveDgPaths } from "@dg/common/node";
import age from "../../../common/fixtures/dgdb/age.json";
import cred from "../../../common/fixtures/dgdb/cred.json";
import { AgeError } from "../../src/dgdb/age";
import { dgDbPath, openDgDb } from "../../src/dgdb/db";
import { CredentialStore } from "../../src/store/credentials-store";
import { ChatStore } from "../../src/store";
import { liveSeams, makeLiveHome, noIdentity, unwrapOnly } from "../dgdb/cred-home";
import { cleanupDgHome, FILE_ONLY_SEAMS, freshDgHome, scanFileForBytes } from "../utils/daemon-harness";

const dek = Buffer.from(cred.testOnlyDekHex, "hex");
const homes: string[] = [];
afterEach(() => {
	for (const home of homes.splice(0)) cleanupDgHome(home);
});

type Backend = "credentials.db" | "dg.db";
type Rig = { paths: DgPaths; store: CredentialStore; file: string; credentials: string; grants: string };

async function rig(backend: Backend, run: (rig: Rig) => Promise<void> | void): Promise<void> {
	const home = freshDgHome();
	homes.push(home);
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	const chat = await ChatStore.open(paths, FILE_ONLY_SEAMS);
	const live = backend === "dg.db";
	if (live) makeLiveHome(paths);
	const store = await CredentialStore.open(paths, chat.cryptoMeta(), live ? liveSeams(dek) : FILE_ONLY_SEAMS);
	try {
		await run({
			paths,
			store,
			file: live ? dgDbPath(paths) : paths.credentialsDbPath,
			credentials: live ? "cred_credentials" : "credentials",
			grants: live ? "cred_grants" : "credential_grants",
		});
	} finally {
		store.close();
		chat.close();
	}
}

const meta = { provider: "example", site: "eu", scopes: ["read"], expiresAt: "2030-01-01T00:00:00.000Z", note: "fixture" };

describe.each<Backend>(["credentials.db", "dg.db"])("CredentialStore on %s", (backend) => {
	it("round-trips, replaces, lists and deletes without the value in the file bytes", async () => {
		await rig(backend, ({ store, file }) => {
			const value = "fixture-credential-plaintext-91c2be";
			store.setCredential("consumer/b", value, meta);
			store.setCredential("consumer/a", value);
			expect(store.getCredential("consumer/b")).toMatchObject({ value, meta });
			expect(store.getCredential("consumer/missing")).toBeUndefined();
			store.setCredential("consumer/b", `${value}-rotated`);
			expect(store.getCredential("consumer/b")?.value).toBe(`${value}-rotated`);
			const list = store.listCredentials();
			expect(list.map((entry) => entry.name)).toEqual(["consumer/a", "consumer/b"]);
			expect(JSON.stringify(list)).not.toContain(value);
			expect(store.deleteCredential("consumer/a")).toBe(true);
			expect(store.deleteCredential("consumer/a")).toBe(false);
			for (const path of [file, `${file}-wal`]) expect(scanFileForBytes(path, value)).toBe(false);
		});
	});

	it("folds every spelling of a name to one credential", async () => {
		await rig(backend, ({ store }) => {
			store.setCredential("Phone-Vault/2026-W46", "fixture-week-key");
			expect(store.listCredentials().map((entry) => entry.name)).toEqual(["phone-vault/2026-w46"]);
			expect(store.getCredential("PHONE-VAULT/2026-w46")?.value).toBe("fixture-week-key");
			expect(store.deleteCredential("Phone-Vault/2026-W46")).toBe(true);
			expect(store.listCredentials()).toEqual([]);
		});
	});

	it("fails to decrypt a ciphertext that was moved to another row", async () => {
		await rig(backend, ({ store, file, credentials }) => {
			store.setCredential("consumer/source", "fixture-moved-value");
			store.setCredential("consumer/target", "fixture-target-value");
			const raw = new Database(file);
			try {
				raw.run(
					`UPDATE ${credentials} SET (value_ciphertext, value_iv, value_tag) = (SELECT value_ciphertext, value_iv, value_tag FROM ${credentials} WHERE name = 'consumer/source') WHERE name = 'consumer/target'`,
				);
			} finally {
				raw.close();
			}
			expect(() => store.getCredential("consumer/target")).toThrow("Unsupported state or unable to authenticate data");
			expect(store.getCredential("consumer/source")?.value).toBe("fixture-moved-value");
		});
	});

	it("creates, verifies, rotates, lists and deletes grants without storing the token", async () => {
		await rig(backend, ({ store, file }) => {
			const token = store.createCredentialGrant("My-Service");
			expect(store.listCredentialGrants()).toEqual([expect.objectContaining({ prefix: "my-service", lastUsedAt: null })]);
			expect(JSON.stringify(store.listCredentialGrants())).not.toContain(token);
			expect(scanFileForBytes(file, token)).toBe(false);
			expect(store.inspectCredentialGrant("my-service", token)).toEqual({ row: true, valid: true });
			expect(store.verifyCredentialGrant("MY-SERVICE", token)).toBe(true);
			expect(store.listCredentialGrants()[0].lastUsedAt).not.toBeNull();
			expect(store.verifyCredentialGrant("other", token)).toBe(false);
			expect(store.verifyCredentialGrant("my-service", `${token}x`)).toBe(false);
			const rotated = store.createCredentialGrant("my-service");
			expect(store.verifyCredentialGrant("my-service", token)).toBe(false);
			expect(store.verifyCredentialGrant("my-service", rotated)).toBe(true);
			expect(store.deleteCredentialGrant("my-service")).toBe(true);
			expect(store.deleteCredentialGrant("my-service")).toBe(false);
			expect(store.listCredentialGrants()).toEqual([]);
		});
	});

	it("records a grant use at most once an hour", async () => {
		await rig(backend, ({ store, file, grants }) => {
			const token = store.createCredentialGrant("phone-friend");
			expect(store.verifyCredentialGrant("phone-friend", token)).toBe(true);
			const raw = new Database(file);
			try {
				const recent = new Date(Date.now() - 59 * 60 * 1000).toISOString();
				raw.run(`UPDATE ${grants} SET last_used_at = ? WHERE prefix = ?`, [recent, "phone-friend"]);
				expect(store.verifyCredentialGrant("phone-friend", token)).toBe(true);
				expect(store.listCredentialGrants()[0].lastUsedAt).toBe(recent);
				const stale = new Date(Date.now() - 61 * 60 * 1000).toISOString();
				raw.run(`UPDATE ${grants} SET last_used_at = ? WHERE prefix = ?`, [stale, "phone-friend"]);
				expect(store.verifyCredentialGrant("phone-friend", token)).toBe(true);
				expect((store.listCredentialGrants()[0].lastUsedAt ?? "") > stale).toBe(true);
			} finally {
				raw.close();
			}
		});
	});
});

describe("CredentialStore backend choice", () => {
	it("never creates dg.db from the credential path on a home with no cred_live", async () => {
		await rig("credentials.db", ({ paths }) => {
			expect(existsSync(dgDbPath(paths))).toBe(false);
			expect(existsSync(paths.credentialsDbPath)).toBe(true);
		});
	});

	it("keeps the credentials.db backend when cred_live is the text 1", async () => {
		const home = freshDgHome();
		homes.push(home);
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		const db = openDgDb(dgDbPath(paths));
		db.query("INSERT INTO core_meta (key, value) VALUES ('cred_live', '1')").run();
		db.close();
		const chat = await ChatStore.open(paths, FILE_ONLY_SEAMS);
		const store = await CredentialStore.open(paths, chat.cryptoMeta(), FILE_ONLY_SEAMS);
		store.setCredential("consumer/example", "fixture-value");
		store.close();
		chat.close();
		expect(existsSync(paths.credentialsDbPath)).toBe(true);
		const raw = new Database(dgDbPath(paths), { readonly: true });
		try {
			expect(raw.query("SELECT name FROM sqlite_master WHERE name LIKE 'cred_%'").all()).toEqual([]);
		} finally {
			raw.close();
		}
	});

	it("never opens credentials.db and never reads daemon/key on a live home", async () => {
		const home = freshDgHome();
		homes.push(home);
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		makeLiveHome(paths);
		const store = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, liveSeams(dek));
		store.setCredential("consumer/example", "fixture-value");
		store.close();
		expect(existsSync(paths.credentialsDbPath)).toBe(false);
		expect(existsSync(paths.keyPath)).toBe(false);
	});

	it("fails open on a live home with no identity, with exit code 1 and the data key text, and reads no credentials.db", async () => {
		const home = freshDgHome();
		homes.push(home);
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		makeLiveHome(paths);
		const seams = liveSeams(dek, { identity: noIdentity });
		const failure = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seams).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(DgCliError);
		expect((failure as DgCliError).exitCode).toBe(1);
		expect((failure as DgCliError).message).toBe("cannot open the dg.db data key: no age identity; run the install step first");
		expect(existsSync(paths.credentialsDbPath)).toBe(false);
	});

	it("carries the age error text when the unwrap fails", async () => {
		const home = freshDgHome();
		homes.push(home);
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		makeLiveHome(paths);
		const noMatch = async (): Promise<never> => {
			throw new AgeError(age.texts.noMatch);
		};
		const seams = liveSeams(dek, { age: unwrapOnly(noMatch) });
		await expect(CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seams)).rejects.toThrow(
			"cannot open the dg.db data key: " + age.texts.noMatch,
		);
	});

	it("throws DgDbForwardOnlyError for a cred domain newer than this build", async () => {
		const home = freshDgHome();
		homes.push(home);
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		makeLiveHome(paths);
		const db = openDgDb(dgDbPath(paths));
		db.query("INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('cred', 2, 0)").run();
		db.close();
		await expect(CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, liveSeams(dek))).rejects.toThrow('dg.db domain "cred" is at version 2');
	});
});

describe("CredentialStore golden rows (cred.json)", () => {
	it("writes the committed bytes for the fixed key, nonces and time", async () => {
		const home = freshDgHome();
		homes.push(home);
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		makeLiveHome(paths);
		let counter = 0;
		const seams = liveSeams(dek, {
			randomIv: () => Buffer.alloc(12, ++counter),
			now: () => new Date(cred.now),
			mintToken: () => cred.grant.token,
		});
		const store = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seams);
		try {
			for (const set of cred.sets) store.setCredential(set.name, set.value, set.meta);
			store.createCredentialGrant(cred.grant.prefix);
			expect(store.deleteCredential(cred.afterDelete.deleted)).toBe(true);
		} finally {
			store.close();
		}
		const raw = new Database(dgDbPath(paths), { readonly: true });
		try {
			const hex = (row: Record<string, unknown>): Record<string, unknown> =>
				Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value]));
			expect(hex(raw.query("SELECT * FROM cred_grants").get() as Record<string, unknown>)).toEqual(cred.grant.row);
			expect((raw.query("SELECT name FROM cred_credentials ORDER BY name").all() as { name: string }[]).map((row) => row.name)).toEqual(cred.afterDelete.remaining);
		} finally {
			raw.close();
		}
	});

	it("matches each committed set row byte for byte", async () => {
		for (const set of cred.sets) {
			const home = freshDgHome();
			homes.push(home);
			const paths = resolveDgPaths({ env: { DG_HOME: home } });
			makeLiveHome(paths);
			const seams = liveSeams(dek, { randomIv: () => Buffer.from(set.ivHex, "hex"), now: () => new Date(cred.now) });
			const store = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seams);
			store.setCredential(set.name, set.value, set.meta);
			store.close();
			const raw = new Database(dgDbPath(paths), { readonly: true });
			try {
				const row = raw.query("SELECT * FROM cred_credentials").get() as Record<string, unknown>;
				const hex = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value]));
				expect(hex).toEqual(set.row);
			} finally {
				raw.close();
			}
		}
	});
});
