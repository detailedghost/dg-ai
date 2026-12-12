import { closeSync, fstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, type DgPaths } from "@dg/common/node";
import { dpapiBackend, guardedBackend, keychainAccountFor, macKeychainBackend, secretToolBackend } from "../crypto/keychain-backends";
import type { KeychainBackend } from "../crypto/key-resolution";
import { isPqIdentity } from "./age";

export const IDENTITY_ENV = "DG_AGE_IDENTITY";
export const IDENTITY_FILE = "identity.agekey";
export const IDENTITY_DPAPI = "identity.dpapi";
export type IdentitySource = "env" | "keychain" | "file";

export type IdentitySeams = {
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	/** Tests inject a fake; the default is the OS keychain (service dg-server) on Linux, macOS and Windows. */
	keychain?: KeychainBackend | null;
};

export class IdentityError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "IdentityError";
	}
}

/** Reads an identity file only when it is mode 0600 (POSIX) and holds a post-quantum or plugin identity line. */
export function readIdentityFile(path: string, platform: NodeJS.Platform = process.platform): string {
	const fd = openSync(path, "r");
	try {
		const mode = fstatSync(fd).mode & 0o777;
		if (platform !== "win32" && mode !== 0o600) {
			throw new IdentityError("age identity " + path + " has mode " + mode.toString(8) + ", expected 600; refusing to read it");
		}
		const line = readFileSync(fd, "utf8")
			.split("\n")
			.map((text) => text.trim())
			.find((text) => text.startsWith("AGE-SECRET-KEY-") || text.startsWith("AGE-PLUGIN-"));
		if (!line || (line.startsWith("AGE-SECRET-KEY-") && !isPqIdentity(line))) {
			throw new IdentityError("age identity " + path + " is not a post-quantum identity");
		}
		return line;
	} finally {
		closeSync(fd);
	}
}

function defaultKeychain(paths: Pick<DgPaths, "stateDir">, platform: NodeJS.Platform): KeychainBackend | undefined {
	if (platform === "win32") return dpapiBackend(join(paths.stateDir, IDENTITY_DPAPI));
	const account = keychainAccountFor(paths.stateDir) + ":age-identity";
	if (platform === "linux") return guardedBackend(secretToolBackend(account));
	if (platform === "darwin") return guardedBackend(macKeychainBackend(account));
	return undefined;
}

export type IdentityStore = {
	read(): Promise<{ identity: string; source: IdentitySource } | undefined>;
	/** Keychain first; the 0600 file in a 0700 folder when there is no keychain. Returns where it went. */
	write(identity: string): Promise<IdentitySource>;
};

export function createIdentityStore(paths: Pick<DgPaths, "stateDir">, seams: IdentitySeams = {}): IdentityStore {
	const env = seams.env ?? process.env;
	const platform = seams.platform ?? process.platform;
	const file = join(paths.stateDir, IDENTITY_FILE);
	const keychain = seams.keychain === undefined ? defaultKeychain(paths, platform) : (seams.keychain ?? undefined);
	return {
		async read() {
			const custom = env[IDENTITY_ENV];
			if (custom) return { identity: readIdentityFile(custom, platform), source: "env" };
			const found = await keychain?.lookup();
			if (found?.status === "found") return { identity: Buffer.from(found.keyBase64, "base64").toString("utf8"), source: "keychain" };
			try {
				return { identity: readIdentityFile(file, platform), source: "file" };
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
				throw error;
			}
		},
		async write(identity) {
			if (!isPqIdentity(identity)) throw new IdentityError("refusing to store a key that is not a post-quantum age identity");
			if (keychain && (await keychain.store(Buffer.from(identity, "utf8").toString("base64"))) === "stored") return "keychain";
			ensurePrivateDir(paths.stateDir);
			const fd = openSync(file, "wx", 0o600);
			try {
				writeSync(fd, identity + "\n");
			} finally {
				closeSync(fd);
			}
			return "file";
		},
	};
}
