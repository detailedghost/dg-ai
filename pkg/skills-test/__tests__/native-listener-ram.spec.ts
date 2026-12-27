import { afterEach, describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { resolveDgPaths } from "@dg/common/node";
import { PhoneDb } from "../../dg-agent/src/phone/db";
import { checkFallbacks, FALLBACK_SCENARIOS, linkNetwork, makeRelayCert, measureListener, readLinkStates, shortLinkEnv, shortLinkRoot, seedLinkedHome, seedListenerHome, seedLoadedHome, startStub, writeDaemonHandle } from "../../../scripts/native-listener-ram";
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

	test("forwards a published event to the subscription of its recipient only", async () => {
		const stub = startStub("nsec1x", { forward: true });
		const url = `ws://127.0.0.1:${stub.port}`;
		const event = { id: "e1", tags: [["p", "bob"]] };
		const sockets: WebSocket[] = [];
		const subscribe = (pub: string, got: unknown[]) =>
			new Promise<void>((resolve) => {
				const socket = new WebSocket(url);
				sockets.push(socket);
				socket.onopen = () => socket.send(JSON.stringify(["REQ", pub, { "#p": [pub] }]));
				socket.onmessage = (message) => {
					got.push(JSON.parse(String(message.data)));
					resolve();
				};
			});
		try {
			const bob: unknown[] = [];
			const carol: unknown[] = [];
			await Promise.all([subscribe("bob", bob), subscribe("carol", carol)]);

			await exchange(stub.port, ["EVENT", event]);
			await Bun.sleep(50);

			expect(bob).toEqual([["EOSE", "bob"], ["EVENT", "bob", event]]);
			expect(carol).toEqual([["EOSE", "carol"]]);
		} finally {
			for (const socket of sockets) socket.close();
			stub.stop();
		}
	});

	test("reads the link states over the local socket", async () => {
		const path = join(makeTempDir("link-sock-"), "l.sock");
		const requests: unknown[] = [];
		const frame = (id: number, body: unknown) => {
			const payload = Buffer.from(JSON.stringify(body));
			const header = Buffer.from([1, 0, 0, 1, 0, 0, 0, id, 0, 0, 0, payload.length]);
			return Buffer.concat([header, payload]);
		};
		const server = createServer((socket) => {
			let buffer: Buffer = Buffer.alloc(0);
			socket.on("data", (chunk) => {
				buffer = Buffer.concat([buffer, chunk as Buffer]);
				while (buffer.length >= 12 && buffer.length >= 12 + buffer.readUInt32BE(8)) {
					const end = 12 + buffer.readUInt32BE(8);
					const request = JSON.parse(buffer.subarray(12, end).toString()) as { op: string };
					buffer = buffer.subarray(end);
					requests.push(request);
					socket.write(
						request.op === "hello"
							? frame(1, { op: "hello", ok: true, protocol: 1 })
							: frame(2, { op: "links", ok: true, links: [{ peer: "npub1x", state: "live" }] }),
					);
				}
			});
		});
		await new Promise<void>((resolve) => server.listen(path, resolve));
		try {
			expect(await readLinkStates(path)).toEqual([{ peer: "npub1x", state: "live" }]);
			expect(requests).toEqual([{ op: "hello", protocol: 1 }, { op: "links" }]);
			expect(await readLinkStates(`${path}.missing`)).toEqual([]);
		} finally {
			server.close();
		}
	});

	test.skipIf(process.platform === "win32")("makes a relay certificate for the address of the link network", () => {
		const tls = makeRelayCert(makeTempDir("linked-cert-"), "10.213.7.1");
		if (!tls) return;

		const cert = new X509Certificate(readFileSync(tls.cert));

		expect(cert.checkIP("10.213.7.1")).toBe("10.213.7.1");
		expect(cert.checkIP("127.0.0.1")).toBeUndefined();
	});

	test("undoes the link network by deleting the namespace that it made", () => {
		const { add, up, down } = linkNetwork();
		const name = `dg-ram-${process.pid}`;

		expect(add).toEqual([["ip", "netns", "add", name]]);
		expect(down).toEqual([["ip", "netns", "delete", name]]);
		for (const step of up) expect(step[0]).toBe("ip");
	});

	test("seeds a linked home with one contact that is opted in", () => {
		const home = makeTempDir("native-listener-linked-");
		const env = { DG_HOME: join(home, "dg"), DG_PATH_FENCE: home, HOME: home };
		const peer = getPublicKey(generateSecretKey());

		seedLinkedHome(env, "ws://127.0.0.1:1", generateSecretKey(), peer);

		const db = PhoneDb.open(resolveDgPaths({ env }), () => 0);
		try {
			expect(db.get<string[]>("direct_links")).toEqual([nip19.npubEncode(peer)]);
			expect(db.listContacts().map((contact) => contact.npub)).toEqual([nip19.npubEncode(peer)]);
		} finally {
			db.close();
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

	test.skipIf(process.platform === "win32")("keeps the linked listener socket path inside the 104 byte limit under a long temp folder", () => {
		const root = shortLinkRoot();
		try {
			const long = makeTempDir(`native-listener-ram-${"x".repeat(80)}-`);
			const env = shortLinkEnv({ PATH: "/usr/bin", TMPDIR: long, DG_HOME: join(long, "dg"), DG_PATH_FENCE: long }, root);
			for (const index of [0, 1]) {
				const phoneRoot = resolveDgPaths({ env: { ...env, DG_HOME: `${env.DG_HOME}${index}` } }).phoneRoot;
				expect(phoneRoot.startsWith(root)).toBe(true);
				expect(Buffer.byteLength(join(phoneRoot, "listener.sock"))).toBeLessThanOrEqual(104);
			}
			expect(env.DG_PATH_FENCE).toBe(root);
			expect(env.HOME.startsWith(root)).toBe(true);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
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

	test.skipIf(process.platform === "win32")("ends a listener that ignores the stop signal and reports no measurement", async () => {
		const root = makeTempDir("native-listener-ram-hangs-");
		const env = { PATH: process.env.PATH ?? "", HOME: root, DG_PATH_FENCE: root };
		const paths = resolveDgPaths({ env: { ...env, DG_HOME: join(root, "listener-0") } });
		const pidFile = join(paths.phoneRoot, "listener.pid");
		const script = join(root, "hangs.ts");
		writeFileSync(
			script,
			`import { readFileSync, writeFileSync } from "node:fs";
			process.on("SIGTERM", () => {});
			setInterval(() => {}, 1000);
			const { port } = JSON.parse(readFileSync(${JSON.stringify(paths.pidPath)}, "utf8"));
			const socket = new WebSocket("ws://127.0.0.1:" + port);
			socket.onopen = () => {
				for (const id of ["a", "b"]) socket.send(JSON.stringify(["REQ", id, {}]));
				writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid }));
			};`,
		);
		const bin = join(root, "dg");
		writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${script}'\n`, { mode: 0o755 });

		const measured = await measureListener({ bin, root, env, helper: undefined, runs: 1, marker: "m", rssUnitBytes: 1, idleMs: 10, stopMs: 300 });

		expect(measured).toBeUndefined();
		const { pid } = JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number };
		expect(() => process.kill(pid, 0)).toThrow();
	});

	test.skipIf(process.platform === "win32").each([
		["stops with exit 0", 'trap "exit 0" TERM', 0],
		["stops with a failure", 'trap "exit 3" TERM', 1],
		["ignores the stop signal", 'trap "" TERM', 1],
	])("ends the second listener of the linked case when it %s", async (_, trap, code) => {
		const root = makeTempDir("native-listener-ram-peer-");
		const env = { PATH: process.env.PATH ?? "", HOME: root, DG_HOME: join(root, "home"), DG_PATH_FENCE: root };
		const [bin, ready] = [join(root, "dg"), join(root, "ready")];
		writeFileSync(bin, `#!/bin/sh\n${trap}\ntouch '${ready}'\ni=0\nwhile [ $i -lt 400 ]; do i=$((i + 1)); sleep 0.05; done\n`, { mode: 0o755 });
		const script = join(import.meta.dir, "../../../scripts/native-listener-ram.ts");
		const peer = Bun.spawn([process.execPath, script, "peer"], { cwd: root, env, stdin: "pipe", stdout: "ignore", stderr: "inherit" });

		peer.stdin.write(`${JSON.stringify({ bin, root, env, nsec: "unused", stopMs: 300 })}\n`);
		peer.stdin.flush();
		const deadline = performance.now() + 10_000;
		while (!existsSync(ready) && performance.now() < deadline) await Bun.sleep(20);
		peer.stdin.end();

		expect(existsSync(ready)).toBe(true);
		expect(await peer.exited).toBe(code);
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
