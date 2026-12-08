import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveDgPaths, type DgPaths } from "@dg/common/node";
import { phoneStatus, type PhoneDeps } from "../../src/phone/commands";
import { PhoneDb } from "../../src/phone/db";
import type { KeyClient } from "../../src/phone/keys";
import { isListenerArgs, listenerDrift, listenerPidPath, readListenerPid } from "../../src/phone/listener";
import { DG_AGENT_PACKAGE_VERSION } from "../../src/version";
import { makeHomeTracker, parseNdjson } from "./fake-pool";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "common", "fixtures", "phone");
const NOW = 1_800_000_000;

type PidRecord = {
	name: string;
	pid: number;
	hook: { argv: string[]; timeoutMs: number } | null;
	relays: string[];
	keys: { id: string; pub: string }[];
	since: number;
	json: string;
};
type PidFixture = {
	versionPlaceholder: string;
	keys: { id: string; secretKey: string; nsec: string; publicKey: string }[];
	records: PidRecord[];
};
type ArgsFixture = { rows: { args: string[]; note: string; isListener: boolean }[] };
type SchemaFixture = { userVersion: number; statements: string[] };

const load = <T>(name: string): T => JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T;
const pidFixture = load<PidFixture>("listener/pid.json");
const argsFixture = load<ArgsFixture>("listener/args.json");
const schemaFixture = load<SchemaFixture>("db/schema.json");

let tracker: ReturnType<typeof makeHomeTracker>;
let out: string[];

beforeEach(() => {
	tracker = makeHomeTracker("dg-phone-native-fixtures-");
	out = [];
});

afterEach(() => {
	tracker.cleanup();
});

function harness(): { paths: DgPaths; deps: PhoneDeps; db: PhoneDb } {
	const paths = resolveDgPaths({ env: { DG_HOME: tracker.freshHome() } });
	const db = PhoneDb.open(paths, () => NOW);
	tracker.trackDb(db);
	const deps: PhoneDeps = {
		paths,
		db,
		sessionClient: async () => undefined,
		grantClient: (): KeyClient => {
			throw new Error("no grant");
		},
		createPool: () => {
			throw new Error("no pool");
		},
		write: (text) => out.push(text),
		readStdin: async () => undefined,
		now: () => NOW,
	};
	return { paths, deps, db };
}

function writeNativePid(paths: DgPaths, row: PidRecord, version: string): void {
	const text = row.json
		.replace(`"version":"${pidFixture.versionPlaceholder}"`, `"version":"${version}"`)
		.replace(`"pid":${row.pid},`, `"pid":${process.pid},`);
	expect(text).not.toBe(row.json);
	mkdirSync(paths.phoneRoot, { recursive: true });
	writeFileSync(listenerPidPath(paths), text);
}

function seedKeys(db: PhoneDb, row: PidRecord): void {
	for (const key of row.keys) {
		const secret = pidFixture.keys.find((candidate) => candidate.id === key.id);
		if (!secret) throw new Error(`fixture key ${key.id} is missing`);
		db.putKey({ id: key.id, nsec: secret.nsec, in_store: 0 });
	}
}

describe("a listener.pid the C# listener wrote", () => {
	for (const row of pidFixture.records) {
		it(`${row.name} is a live listener for status, with the keys, relays and hook it recorded`, async () => {
			const { paths, deps, db } = harness();
			seedKeys(db, row);
			writeNativePid(paths, row, DG_AGENT_PACKAGE_VERSION);

			const record = readListenerPid(paths, () => true);
			await phoneStatus(deps);

			expect(record).toMatchObject({ pid: process.pid, since: row.since, relays: row.relays, version: DG_AGENT_PACKAGE_VERSION });
			expect(record?.keyPubs).toEqual([...row.keys].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
			expect(parseNdjson(out)[0]).toMatchObject({
				listener: { pid: process.pid, since: row.since, stale: false },
				hook: row.hook === null ? null : { kind: "command", argv: row.hook.argv, timeout_s: Math.round(row.hook.timeoutMs / 1000) },
			});
		});

		it(`${row.name} shows no drift for the same version and keys`, async () => {
			const { paths, deps, db } = harness();
			seedKeys(db, row);
			writeNativePid(paths, row, DG_AGENT_PACKAGE_VERSION);

			const drift = await listenerDrift(deps, readListenerPid(paths, () => true)!);

			expect(drift).toEqual({ restart: false });
		});
	}

	it("is stale when the version is not the one this Bun build ships", async () => {
		const { paths, deps, db } = harness();
		const row = pidFixture.records[0];
		seedKeys(db, row);
		writeNativePid(paths, row, `${DG_AGENT_PACKAGE_VERSION}-other`);

		const drift = await listenerDrift(deps, readListenerPid(paths, () => true)!);

		expect(drift).toMatchObject({ restart: true, reason: "listener binary version differs" });
	});

	it("is stale when the database keys are not the keys the listener recorded", async () => {
		const { paths, deps, db } = harness();
		const row = pidFixture.records[0];
		seedKeys(db, row);
		const extra = pidFixture.keys.find((candidate) => !row.keys.some((key) => key.id === candidate.id))!;
		db.putKey({ id: extra.id, nsec: extra.nsec, in_store: 0 });
		writeNativePid(paths, row, DG_AGENT_PACKAGE_VERSION);

		const drift = await listenerDrift(deps, readListenerPid(paths, () => true)!);

		expect(drift).toMatchObject({ restart: true, reason: "listener keys differ from the database" });
	});
});

describe("the listener command line", () => {
	for (const row of argsFixture.rows) {
		it(`${row.note} ${row.isListener ? "is" : "is not"} a listener`, () => {
			expect(isListenerArgs(row.args)).toBe(row.isListener);
		});
	}

	it("accepts the line the C# listener runs under", () => {
		expect(isListenerArgs(["/usr/local/bin/dg", "agent", "phone", "listen"])).toBe(true);
	});
});

describe("a phone database built from the schema fixture", () => {
	it("is the newest schema, so Bun opens it without migrating and writes to it", () => {
		const paths = resolveDgPaths({ env: { DG_HOME: tracker.freshHome() } });
		mkdirSync(paths.phoneRoot, { recursive: true });
		const raw = new Database(PhoneDb.path(paths), { create: true });
		for (const statement of schemaFixture.statements) raw.run(statement);
		raw.run(`PRAGMA user_version = ${schemaFixture.userVersion}`);
		raw.close();

		const db = PhoneDb.open(paths, () => NOW);
		tracker.trackDb(db);

		expect(db.addMessage({ id: "m1", direction: "in", ts: NOW, sender: "npub1a", contact: "npub1a", text: "hi", call: 0 })).toBe(true);
		const check = new Database(PhoneDb.path(paths), { readonly: true });
		const { user_version: version } = check.query("PRAGMA user_version").get() as { user_version: number };
		check.close();
		expect(version).toBe(schemaFixture.userVersion);
	});
});
