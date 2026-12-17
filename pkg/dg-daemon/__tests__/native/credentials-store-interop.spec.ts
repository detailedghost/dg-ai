import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { CredentialStore } from "../../src/store/credentials-store";
import { ChatStore } from "../../src/store";
import { GRANT_PREFIX, identityFileOf, keychainFile, type Mode, openStores, seamsFor, SEED } from "./credentials-interop-home";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const TEST_PROJECT = join(ROOT, "native", "tests", "Dg.Daemon.Tests");
const INTEROP_VARIABLE = "DG_DAEMON_INTEROP_DIR";
const MODES: Mode[] = ["file", "keychain"];
const REQUIRE_AGE = process.env.DG_REQUIRE_AGE === "1";

const preset = process.env[INTEROP_VARIABLE];
const presetUsable = Boolean(preset && existsSync(preset));
const dotnetPath = Bun.which("dotnet");
const interopAvailable = presetUsable || dotnetPath !== null;
const SKIP_REASON = `skipped: set ${INTEROP_VARIABLE} to a prepared interop directory or put dotnet on PATH`;

let interopRoot = "";
let ownsInterop = false;
const homes: string[] = [];

beforeAll(async () => {
	if (presetUsable) {
		interopRoot = preset as string;
		return;
	}
	if (!dotnetPath) return;
	interopRoot = mkdtempSync(join(tmpdir(), "dg-cred-interop-"));
	ownsInterop = true;
	const child = Bun.spawn(
		[dotnetPath, "run", "-c", "Release", "--", "-class", "Dg.Daemon.Tests.Credentials.CredentialsInteropWriterTests"],
		{ cwd: TEST_PROJECT, env: { ...process.env, [INTEROP_VARIABLE]: interopRoot }, stdout: "pipe", stderr: "pipe" },
	);
	const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	if (code !== 0) throw new Error(`the C# credentials interop writer failed with ${code}\n${out}\n${err}`);
}, 600_000);

afterAll(() => {
	for (const home of homes) rmSync(home, { recursive: true, force: true });
	if (ownsInterop) rmSync(interopRoot, { recursive: true, force: true });
});

function csharpHome(mode: Mode): string {
	const dgHome = mkdtempSync(join(tmpdir(), `dg-csharp-cred-${mode}-`));
	homes.push(dgHome);
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(paths.keyPath), { recursive: true });
	const source = join(interopRoot, `credentials-${mode}`);
	copyFileSync(join(source, "daemon.db"), paths.dbPath);
	copyFileSync(join(source, "credentials.db"), paths.credentialsDbPath);
	chmodSync(paths.credentialsDbPath, 0o600);
	if (existsSync(join(source, "key"))) {
		copyFileSync(join(source, "key"), paths.keyPath);
		chmodSync(paths.keyPath, 0o600);
	}
	if (existsSync(join(source, "keychain-kek"))) copyFileSync(join(source, "keychain-kek"), keychainFile(dgHome));
	return dgHome;
}

/** The live dg.db home that the C# writer made, or null when that row was skipped for want of age. */
function csharpDgDbHome(): string | null {
	const source = join(interopRoot, "credentials-dgdb");
	if (!existsSync(source)) {
		if (REQUIRE_AGE) throw new Error("DG_REQUIRE_AGE=1 but the C# credentials interop writer made no dgdb home");
		return null;
	}
	const dgHome = mkdtempSync(join(tmpdir(), "dg-csharp-cred-dgdb-"));
	homes.push(dgHome);
	cpSync(source, dgHome, { recursive: true });
	return dgHome;
}

describe("the credentials seed fixture", () => {
	it("holds at least two credentials and a grant prefix", () => {
		expect(SEED.length).toBeGreaterThanOrEqual(2);
	});
});

describe.skipIf(!interopAvailable)(`a credentials.db that the C# store created and wrote${interopAvailable ? "" : ` (${SKIP_REASON})`}`, () => {
	for (const mode of MODES) {
		it(`is read by the Bun CredentialStore in ${mode} mode with every value, meta and the grant`, async () => {
			const home = csharpHome(mode);
			const { paths, chat, credentials } = await openStores(home, mode);
			try {
				for (const row of SEED) expect(credentials.getCredential(row.name)).toMatchObject({ value: row.value, meta: row.meta });
				expect(credentials.listCredentials().map((entry) => entry.name)).toEqual(SEED.map((row) => row.name).sort());
				const token = readFileSync(join(interopRoot, `credentials-${mode}`, "grant-token"), "utf8");
				expect(credentials.verifyCredentialGrant("interop", token)).toBe(true);
				expect(credentials.verifyCredentialGrant("interop", `${token}x`)).toBe(false);
				if (process.platform !== "win32") expect(statSync(paths.credentialsDbPath).mode & 0o777).toBe(0o600);
			} finally {
				credentials.close();
				chat.close();
			}
		});
	}

	it("is read by the Bun CredentialStore on a live dg.db home with every value, meta and the grant", async () => {
		const home = csharpDgDbHome();
		if (home === null) return;
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		const store = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seamsFor(home, "dgdb"));
		try {
			for (const row of SEED) expect(store.getCredential(row.name)).toMatchObject({ value: row.value, meta: row.meta });
			expect(store.listCredentials().map((entry) => entry.name)).toEqual(SEED.map((row) => row.name).sort());
			const token = readFileSync(join(home, "grant-token"), "utf8");
			expect(store.verifyCredentialGrant(GRANT_PREFIX, token)).toBe(true);
			expect(store.verifyCredentialGrant(GRANT_PREFIX, `${token}x`)).toBe(false);
			expect(existsSync(paths.credentialsDbPath)).toBe(false);
			expect(existsSync(identityFileOf(home))).toBe(true);
		} finally {
			store.close();
		}
	});

	it("refuses the C# credentials.db with a KEK that differs from the one the daemon recorded", async () => {
		const home = csharpHome("file");
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		const chat = await ChatStore.open(paths, seamsFor(home, "file"));
		const meta = chat.cryptoMeta();
		chat.close();
		rmSync(paths.keyPath);
		const otherHome = mkdtempSync(join(tmpdir(), "dg-other-kek-"));
		homes.push(otherHome);
		const other = await openStores(otherHome, "file");
		copyFileSync(other.paths.keyPath, paths.keyPath);
		other.credentials.close();
		other.chat.close();

		await expect(CredentialStore.open(paths, meta, seamsFor(home, "file"))).rejects.toThrow(/key resolution refused/);
	});
});
