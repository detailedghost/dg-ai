import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { expectFallback, expectNative, expectNoSocketWhenNativeOff, packageLayout, sqliteLoadName } from "../../../scripts/native-phone-smoke";
import { makeTempDir, removeTempDirs } from "./test-support";

afterEach(removeTempDirs);

const POSIX = process.platform !== "win32";

function fakeFront(dir: string, body: string): string {
	const file = join(dir, "front");
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
	return file;
}

describe("the load name of the SQLite library per RID", () => {
	test("matches the file Microsoft.Data.Sqlite opens on each OS", () => {
		expect(sqliteLoadName("linux-x64")).toBe("libe_sqlite3.so");
		expect(sqliteLoadName("linux-arm64")).toBe("libe_sqlite3.so");
		expect(sqliteLoadName("osx-arm64")).toBe("libe_sqlite3.dylib");
		expect(sqliteLoadName("osx-x64")).toBe("libe_sqlite3.dylib");
		expect(sqliteLoadName("win-x64")).toBe("e_sqlite3.dll");
		expect(sqliteLoadName("win-arm64")).toBe("e_sqlite3.dll");
	});
});

describe.skipIf(!POSIX)("packageLayout", () => {
	test("puts the front door and the library under bin/<version>, links bin/current and a launcher, and leaves out dg-core", () => {
		const dir = makeTempDir("smoke-layout");
		const front = fakeFront(dir, "exit 0");
		const sqlite = join(dir, "lib");
		writeFileSync(sqlite, "library");
		const root = join(dir, "root");

		const layout = packageLayout({ root, rid: "linux-x64", version: "9.9.9", front, sqlite });

		expect(readdirSync(layout.versionDir).sort()).toEqual(["dg", "libe_sqlite3.so"]);
		expect(readFileSync(join(layout.versionDir, "libe_sqlite3.so"), "utf8")).toBe("library");
		expect(lstatSync(join(root, "bin", "current")).isSymbolicLink()).toBe(true);
		expect(lstatSync(layout.launcher).isSymbolicLink()).toBe(true);
		expect(existsSync(join(layout.versionDir, "dg-core"))).toBe(false);
	});

	test("leaves out the library when none is given", () => {
		const dir = makeTempDir("smoke-layout-bare");
		const front = fakeFront(dir, "exit 0");

		const layout = packageLayout({ root: join(dir, "root"), rid: "osx-arm64", version: "9.9.9", front, sqlite: undefined });

		expect(readdirSync(layout.versionDir)).toEqual(["dg"]);
	});
});

describe.skipIf(!POSIX)("the smoke verdicts", () => {
	test("a front door that falls back to dg-core fails the native check at once, with its message", async () => {
		const dir = makeTempDir("smoke-falls-back");
		const front = fakeFront(dir, 'echo "dg: dg-core not found at x; reinstall" >&2; exit 127');
		const layout = packageLayout({ root: join(dir, "root"), rid: "linux-x64", version: "9.9.9", front, sqlite: undefined });
		const started = Date.now();

		const failures = await expectNative(layout.launcher, join(dir, "root"), "9.9.9");

		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("did not run native");
		expect(failures[0]).toContain("dg-core not found");
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	test("the control passes for a front door that exits 127 with the dg-core line, and fails for one that starts", async () => {
		const dir = makeTempDir("smoke-control");
		const falls = packageLayout({
			root: join(dir, "a"),
			rid: "linux-x64",
			version: "9.9.9",
			front: fakeFront(dir, 'echo "dg: dg-core not found at x" >&2; exit 127'),
			sqlite: undefined,
		});
		const starts = packageLayout({ root: join(dir, "b"), rid: "linux-x64", version: "9.9.9", front: fakeFront(dir, "exit 0"), sqlite: undefined });

		expect(await expectFallback(falls.launcher, join(dir, "a"))).toEqual([]);
		const failures = await expectFallback(starts.launcher, join(dir, "b"));
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("must fall back to dg-core");
	});

	const nativeOff = async (name: string, body: (socket: string) => string): Promise<string[]> => {
		const dir = makeTempDir(name);
		const root = join(dir, "root");
		const home = join(root, "home");
		const socket = join(resolveDgPaths({ env: { HOME: home, DG_HOME: home } }).phoneRoot, "listener.sock");
		const layout = packageLayout({ root, rid: "linux-x64", version: "9.9.9", front: fakeFront(dir, body(socket)), sqlite: undefined });
		return expectNoSocketWhenNativeOff(layout.launcher, root);
	};

	test("the native-off check passes only for a front door that falls back and makes no socket", async () => {
		expect(await nativeOff("smoke-off-ok", () => 'echo "dg: dg-core not found at x" >&2; exit 127')).toEqual([]);
	});

	test("the native-off check fails for a front door that crashes at the start", async () => {
		const failures = await nativeOff("smoke-off-crash", () => 'echo "boom" >&2; exit 134');

		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("must fall back to dg-core");
		expect(failures[0]).toContain("exit 134");
	});

	test("the native-off check fails for a socket that is gone again before the exit", async () => {
		const failures = await nativeOff(
			"smoke-off-brief",
			(socket) => `: > "${socket}"; sleep 0.2; rm "${socket}"; echo "dg: dg-core not found at x" >&2; exit 127`,
		);

		expect(failures).toEqual(["DG_PHONE_NATIVE=0 still created listener.sock"]);
	});
});
