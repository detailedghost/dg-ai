import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateSecretKey } from "nostr-tools";
import { resolveDgPaths } from "@dg/common/node";
import { PhoneDb } from "../../dg-agent/src/phone/db";
import { checkFallbacks, FALLBACK_SCENARIOS, makeRelayCert, seedListenerHome, seedLoadedHome, startStub, writeDaemonHandle } from "../../../scripts/native-listener-ram";
import { makeTempDir, removeTempDirs } from "./test-support";

afterEach(removeTempDirs);

function exchange(port: number, frame: unknown, url = `ws://127.0.0.1:${port}`, expected = 1): Promise<unknown[]> {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		const got: unknown[] = [];
		socket.onopen = () => socket.send(JSON.stringify(frame));
		socket.onmessage = (event) => {
			got.push(JSON.parse(String(event.data)));
			if (got.length >= expected) socket.close();
		};
		socket.onclose = () => resolve(got);
		socket.onerror = () => reject(new Error("socket failed"));
	});
}

describe("native listener ram gate", () => {
	test("answers a relay subscription with end of stored events and counts it", async () => {
		const stub = startStub("nsec1x");
		try {
			const got = await exchange(stub.port, ["REQ", "sub-1", { kinds: [1059] }]);

			expect(got).toEqual([["EOSE", "sub-1"]]);
			expect(stub.requests()).toBe(1);
		} finally {
			stub.stop();
		}
	});

	test("serves the phone key to a credential get and nothing to another name", async () => {
		const stub = startStub("nsec1stored");
		try {
			const hit = await exchange(stub.port, {
				type: "cli-credentials-request",
				requestId: "r1",
				operation: "get",
				name: "phone-friend/default/nostr-key",
			});
			const miss = await exchange(stub.port, {
				type: "cli-credentials-request",
				requestId: "r2",
				operation: "get",
				name: "phone-vault/2026-w01",
			});

			expect(hit).toEqual([{ type: "cli-credentials-result", requestId: "r1", ok: true, value: { value: "nsec1stored" } }]);
			expect(miss).toEqual([{ type: "cli-credentials-result", requestId: "r2", ok: true, value: null }]);
		} finally {
			stub.stop();
		}
	});

	test("replays the backlog before the end of stored events", async () => {
		const stub = startStub("nsec1x", { backlog: [{ id: "a" }, { id: "b" }] });
		try {
			const got = await exchange(stub.port, ["REQ", "sub-1", { kinds: [1059] }], undefined, 3);

			expect(got).toEqual([["EVENT", "sub-1", { id: "a" }], ["EVENT", "sub-1", { id: "b" }], ["EOSE", "sub-1"]]);
		} finally {
			stub.stop();
		}
	});

	test("serves each key its own secret from the credential map", async () => {
		const stub = startStub("nsec1fallback", { secrets: new Map([["phone-friend/extra-1/nostr-key", "nsec1own"]]) });
		try {
			const own = await exchange(stub.port, { type: "cli-credentials-request", requestId: "r1", operation: "get", name: "phone-friend/extra-1/nostr-key" });
			const other = await exchange(stub.port, { type: "cli-credentials-request", requestId: "r2", operation: "get", name: "phone-friend/default/nostr-key" });

			expect(own).toEqual([{ type: "cli-credentials-result", requestId: "r1", ok: true, value: { value: "nsec1own" } }]);
			expect(other).toEqual([{ type: "cli-credentials-result", requestId: "r2", ok: true, value: { value: "nsec1fallback" } }]);
		} finally {
			stub.stop();
		}
	});

	test("pushes live events to every open subscription", async () => {
		const stub = startStub("nsec1x");
		try {
			const received = new Promise<unknown[]>((resolve, reject) => {
				const socket = new WebSocket(`ws://127.0.0.1:${stub.port}`);
				const got: unknown[] = [];
				socket.onopen = () => socket.send(JSON.stringify(["REQ", "sub-1", {}]));
				socket.onmessage = (event) => {
					got.push(JSON.parse(String(event.data)));
					if (got.length === 1) stub.push([{ id: "live" }]);
					if (got.length === 2) socket.close();
				};
				socket.onclose = () => resolve(got);
				socket.onerror = () => reject(new Error("socket failed"));
			});

			expect(await received).toEqual([["EOSE", "sub-1"], ["EVENT", "sub-1", { id: "live" }]]);
		} finally {
			stub.stop();
		}
	});

	test("seeds many keys, contacts and wrapped messages for the loaded case", () => {
		const home = makeTempDir("native-listener-ram-loaded-");
		const env = { DG_HOME: join(home, "dg"), DG_PATH_FENCE: home, HOME: home };

		const seeded = seedLoadedHome(env, ["wss://127.0.0.1:1", "wss://127.0.0.1:2"], { keys: 4, senders: 2 });

		const db = PhoneDb.open(resolveDgPaths({ env }), () => 1_800_000_000);
		try {
			expect(db.get<string[]>("relays")).toEqual(["wss://127.0.0.1:1", "wss://127.0.0.1:2"]);
			expect(db.getKey("extra-3")).toMatchObject({ nsec: null, in_store: 1 });
			expect(db.listContacts()).toHaveLength(2);
		} finally {
			db.close();
		}
		expect([...seeded.secrets.keys()].sort()).toEqual([
			"phone-friend/default/nostr-key",
			"phone-friend/extra-1/nostr-key",
			"phone-friend/extra-2/nostr-key",
			"phone-friend/extra-3/nostr-key",
		]);
		expect(seeded.wraps(3, 0)).toHaveLength(3);
	});

	test.skipIf(process.platform === "win32")("serves a TLS relay with a generated certificate", async () => {
		const tls = makeRelayCert(makeTempDir("native-listener-ram-tls-"));
		if (!tls) return;
		const stub = startStub("nsec1x", { tls });
		try {
			const got = await new Promise<unknown[]>((resolve, reject) => {
				const socket = new WebSocket(`wss://127.0.0.1:${stub.port}`, { tls: { rejectUnauthorized: false } } as never);
				const frames: unknown[] = [];
				socket.onopen = () => socket.send(JSON.stringify(["REQ", "sub-1", {}]));
				socket.onmessage = (event) => {
					frames.push(JSON.parse(String(event.data)));
					socket.close();
				};
				socket.onclose = () => resolve(frames);
				socket.onerror = () => reject(new Error("socket failed"));
			});

			expect(got).toEqual([["EOSE", "sub-1"]]);
		} finally {
			stub.stop();
		}
	});

	test("seeds a phone db the native listener accepts and a daemon handle it can read", () => {
		const home = makeTempDir("native-listener-ram-");
		const env = { DG_HOME: join(home, "dg"), DG_PATH_FENCE: home, HOME: home };
		const secret = generateSecretKey();

		seedListenerHome(env, "ws://127.0.0.1:1", secret);
		writeDaemonHandle(env, 4321);

		const paths = resolveDgPaths({ env });
		const db = PhoneDb.open(paths, () => 1_800_000_000);
		try {
			expect(db.get<boolean>("roster")).not.toBe(false);
			expect(db.get<string>("number_key")).toBe("default");
			expect(db.get<string[]>("relays")).toEqual(["ws://127.0.0.1:1"]);
			expect(db.getKey("default")).toMatchObject({ nsec: null, in_store: 1 });
		} finally {
			db.close();
		}
		expect(existsSync(join(paths.grantsDir, "phone-friend.token"))).toBe(true);
		expect(existsSync(join(paths.grantsDir, "phone-vault.token"))).toBe(true);
		const handle = JSON.parse(readFileSync(paths.pidPath, "utf8")) as { port: number; instanceId: string };
		expect(handle.port).toBe(4321);
		expect(handle.instanceId).toBe("ram-gate");
	});

	test.skipIf(process.platform === "win32")("passes when every opt-out and the missing library reach dg-core", async () => {
		const dir = makeTempDir("native-listener-ram-fallback-");
		const fake = join(dir, "dg");
		writeFileSync(fake, "#!/bin/sh\necho 'dg-core not found' >&2\nexit 127\n", { mode: 0o755 });

		const failures = await checkFallbacks({ bin: fake, root: dir, env: { PATH: process.env.PATH ?? "" } });

		expect(failures).toEqual([]);
	});

	test.skipIf(process.platform === "win32")("names every scenario whose listener keeps running instead of reaching dg-core", async () => {
		const dir = makeTempDir("native-listener-ram-stays-");
		const fake = join(dir, "dg");
		writeFileSync(fake, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });

		const failures = await checkFallbacks({ bin: fake, root: dir, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 300 });

		expect(failures).toHaveLength(FALLBACK_SCENARIOS.length);
		for (const scenario of FALLBACK_SCENARIOS) expect(failures.join("\n")).toContain(scenario.name);
	});
});
