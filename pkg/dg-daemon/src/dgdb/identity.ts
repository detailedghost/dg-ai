import { chmodSync, closeSync, constants, existsSync, fstatSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, type DgPaths } from "@dg/common/node";
import { dpapiBackend, guardedBackend, keychainAccountFor, macKeychainBackend, secretToolBackend } from "../crypto/keychain-backends";
import type { KeychainBackend } from "../crypto/key-resolution";
import { isPqIdentity } from "./age";

export const IDENTITY_ENV = "DG_AGE_IDENTITY";
export const IDENTITY_FILE = "identity.agekey";
export const IDENTITY_DPAPI = "identity.dpapi";
/** Marks that the identity was stored in the OS keychain, so an unreachable keychain is never mistaken for no keychain. */
export const KEYCHAIN_MARK = "identity.in-keychain";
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

const MAX_IDENTITY_BYTES = 1 << 16;
const OPEN_WITHOUT_BLOCKING = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

const notPostQuantum = (path: string): IdentityError => new IdentityError("age identity " + path + " is not a post-quantum identity");

/** Reads an identity file only when it is a regular file of at most 64 KiB, mode 0600 (POSIX), holding a post-quantum identity line. */
export function readIdentityFile(path: string, platform: NodeJS.Platform = process.platform): string {
	let fd: number;
	try {
		fd = openSync(path, OPEN_WITHOUT_BLOCKING);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
		throw new IdentityError("age identity " + path + " cannot be read");
	}
	try {
		const info = fstatSync(fd);
		if (!info.isFile()) throw new IdentityError("age identity " + path + " is not a regular file; refusing to read it");
		if (info.size > MAX_IDENTITY_BYTES) throw notPostQuantum(path);
		const mode = info.mode & 0o777;
		if (platform !== "win32" && mode !== 0o600) {
			throw new IdentityError("age identity " + path + " has mode " + mode.toString(8) + ", expected 600; refusing to read it");
		}
		const lines = readFileSync(fd, "utf8")
			.split("\n")
			.map((text) => text.trim());
		if (lines.some((text) => text.startsWith("AGE-PLUGIN-"))) {
			throw new IdentityError("age identity " + path + " is a plugin identity; dg supports post-quantum age identities only");
		}
		const line = lines.find((text) => text.startsWith("AGE-SECRET-KEY-"));
		if (!line || !isPqIdentity(line)) throw notPostQuantum(path);
		return line;
	} catch (error) {
		if (error instanceof IdentityError) throw error;
		throw new IdentityError("age identity " + path + " cannot be read");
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

export type IdentityLocation = IdentitySource | "none";

/** Where the identity is, from the env var and the files beside it. It never reads the identity. */
export function identityLocation(paths: Pick<DgPaths, "stateDir">, env: Record<string, string | undefined> = process.env): IdentityLocation {
	if (env[IDENTITY_ENV]) return "env";
	if (existsSync(join(paths.stateDir, KEYCHAIN_MARK))) return "keychain";
	return existsSync(join(paths.stateDir, IDENTITY_FILE)) || existsSync(join(paths.stateDir, IDENTITY_DPAPI)) ? "file" : "none";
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
	const mark = join(paths.stateDir, KEYCHAIN_MARK);
	const unreachable = (): IdentityError =>
		new IdentityError("the OS keychain holds the age identity but cannot be reached now; unlock it and retry (dg will not make a new key)");
	const dpapi = join(paths.stateDir, IDENTITY_DPAPI);
	const windowsDpapiFile = (): boolean => platform === "win32" && existsSync(dpapi);
	let built: { backend: KeychainBackend | undefined } | undefined;
	const keychainBackend = (forRead: boolean): KeychainBackend | undefined => {
		if (env.DG_KEY_SOURCE === "file" && (!forRead || (!existsSync(mark) && !windowsDpapiFile()))) return undefined;
		built ??= { backend: seams.keychain === undefined ? defaultKeychain(paths, platform) : (seams.keychain ?? undefined) };
		return built.backend;
	};
	return {
		async read() {
			const custom = env[IDENTITY_ENV];
			if (custom) {
				try {
					return { identity: readIdentityFile(custom, platform), source: "env" };
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new IdentityError("age identity " + custom + " was not found");
					throw error;
				}
			}
			if (!existsSync(mark) && !windowsDpapiFile() && existsSync(file)) return { identity: readIdentityFile(file, platform), source: "file" };
			const found = await keychainBackend(true)?.lookup();
			if (found?.status === "found") {
				const identity = Buffer.from(found.keyBase64, "base64").toString("utf8").trim();
				if (!isPqIdentity(identity)) throw new IdentityError("the age identity in the OS keychain is not a post-quantum identity");
				return { identity, source: "keychain" };
			}
			if (found?.status === "unreachable" && (existsSync(mark) || windowsDpapiFile())) throw unreachable();
			try {
				return { identity: readIdentityFile(file, platform), source: "file" };
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
				throw error;
			}
		},
		async write(identity) {
			if (!isPqIdentity(identity)) throw new IdentityError("refusing to store a key that is not a post-quantum age identity");
			const keychain = keychainBackend(false);
			if (keychain) {
				const stored = await keychain.store(Buffer.from(identity, "utf8").toString("base64"));
				if (stored === "stored") {
					ensurePrivateDir(paths.stateDir);
					writeFileSync(mark, "The age identity is in the OS keychain.\n", { mode: 0o600 });
					return "keychain";
				}
				if (existsSync(mark)) throw unreachable();
			}
			ensurePrivateDir(paths.stateDir);
			const fd = openSync(file, "wx", 0o600);
			try {
				writeSync(fd, identity + "\n");
			} finally {
				closeSync(fd);
			}
			// The open mode is masked by the umask, so set 0600 explicitly.
			chmodSync(file, 0o600);
			rmSync(mark, { force: true });
			return "file";
		},
	};
}
