import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearNotedSecrets } from "@dg/common";
import { daemonIdPath, ensureDaemonId, ensurePrivateDir, ownerTokenPath, readOwnerToken, readPidFile, resolveDgPaths } from "@dg/common/node";
import { DAEMON_FIXTURE_DIR, runAreas } from "../../../../scripts/daemon-fixtures";

setDefaultTimeout(120_000);

type HandleRow = {
	name: string;
	input: string;
	accepted: boolean;
	text?: string;
	handle?: { pid: number; port: number; instanceId: string; package: string; protocol: number };
};
type AcceptedRow = HandleRow & { text: string; handle: NonNullable<HandleRow["handle"]> };
type FileRow = { name: string; content: string; expected: string | null };

const load = <T>(name: string): T => JSON.parse(readFileSync(join(DAEMON_FIXTURE_DIR, name), "utf8")) as T;

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dg-daemon-core-fixtures-"));
});

afterEach(() => {
	clearNotedSecrets();
	rmSync(home, { recursive: true, force: true });
});

const pathsOf = () => {
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	ensurePrivateDir(paths.daemonDir);
	return paths;
};

describe("daemon handle fixture rows", () => {
	const { rows } = load<{ rows: HandleRow[] }>("handle/pid-file.json");

	for (const row of rows) {
		it(`readPidFile gives the fixture verdict for ${row.name}`, () => {
			const paths = pathsOf();
			writeFileSync(paths.pidPath, row.input);

			const handle = readPidFile(paths);

			expect(handle !== undefined).toBe(row.accepted);
		});
	}

	for (const row of rows.filter((entry): entry is AcceptedRow => entry.accepted && entry.text !== undefined && entry.handle !== undefined)) {
		it(`readPidFile accepts the bytes of the C# pid file format for ${row.name}`, () => {
			const paths = pathsOf();
			writeFileSync(paths.pidPath, row.text);

			const handle = readPidFile(paths);

			expect(handle).toEqual({
				pid: row.handle.pid,
				port: row.handle.port,
				instanceId: row.handle.instanceId,
				versions: { package: row.handle.package, protocol: row.handle.protocol },
			});
			expect(JSON.stringify(handle)).toBe(row.text);
		});
	}
});

describe("owner token and daemon id fixture rows", () => {
	const files = load<{ ownerToken: FileRow[]; daemonId: FileRow[] }>("handle/secret-files.json");

	for (const row of files.ownerToken) {
		it(`readOwnerToken reads the file content of ${row.name} as the fixture says`, () => {
			const paths = pathsOf();
			writeFileSync(ownerTokenPath(paths), row.content);

			expect(readOwnerToken(paths) ?? null).toBe(row.expected);
		});
	}

	for (const row of files.daemonId) {
		it(`ensureDaemonId adopts the file content of ${row.name} as the fixture says`, () => {
			const paths = pathsOf();
			writeFileSync(daemonIdPath(paths), row.content);

			expect(ensureDaemonId(paths)).toBe(row.expected as string);
			expect(readFileSync(daemonIdPath(paths), "utf8")).toBe(row.content);
		});
	}

	it("ensureDaemonId mints a 43 character base64url value that a second call returns again", () => {
		const paths = pathsOf();

		const first = ensureDaemonId(paths);

		expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(ensureDaemonId(paths)).toBe(first);
	});
});

describe("daemon fixture registry check", () => {
	let copy: string;
	let exit: ReturnType<typeof spyOn>;
	let errors: ReturnType<typeof spyOn>;

	beforeEach(() => {
		copy = join(home, "fixtures");
		cpSync(DAEMON_FIXTURE_DIR, copy, { recursive: true });
		exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
			throw new Error(`exit ${code}`);
		}) as never);
		errors = spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		exit.mockRestore();
		errors.mockRestore();
	});

	it("reports success for the committed fixtures", async () => {
		expect(await runAreas(DAEMON_FIXTURE_DIR, true, ["core"])).toBe(0);
	});

	it("rejects an unknown area name before it records anything", async () => {
		expect(await runAreas(copy, true, ["nope"])).toBe(2);
		expect(errors.mock.calls.flat().join("\n")).toContain("unknown fixture area: nope");
	});

	it("exits with 1 when a fixture file differs", async () => {
		const file = join(copy, "redact", "redact.json");
		writeFileSync(file, `${readFileSync(file, "utf8")} `);

		await expect(runAreas(copy, true, ["core"])).rejects.toThrow("exit 1");
		expect(errors.mock.calls.flat().join("\n")).toContain("redact.json");
	});

	it("exits with 1 when a fixture file is missing", async () => {
		rmSync(join(copy, "json", "parse", "parse.json"));

		await expect(runAreas(copy, true, ["core"])).rejects.toThrow("exit 1");
	});

	it("exits with 1 when an orphan fixture file sits in an owned folder", async () => {
		writeFileSync(join(copy, "handle", "orphan.json"), "{}");

		await expect(runAreas(copy, true, ["core"])).rejects.toThrow("exit 1");
		expect(errors.mock.calls.flat().join("\n")).toContain("orphan");
	});

	it("writes a missing fixture again and leaves a file of another area alone", async () => {
		rmSync(join(copy, "handle", "pid-file.json"));
		writeFileSync(join(copy, "handle", "keep.txt"), "other area");

		expect(await runAreas(copy, false, ["core"])).toBe(0);

		expect(readFileSync(join(copy, "handle", "pid-file.json"), "utf8")).toBe(readFileSync(join(DAEMON_FIXTURE_DIR, "handle", "pid-file.json"), "utf8"));
		expect(readFileSync(join(copy, "handle", "keep.txt"), "utf8")).toBe("other area");
	});
});
