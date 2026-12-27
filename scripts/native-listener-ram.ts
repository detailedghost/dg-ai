import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { resolveDgPaths } from "@dg/common/node";
import { wrapTagged } from "../pkg/dg-agent/src/phone/chat";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";
import { markKeyInStore } from "../pkg/dg-agent/src/phone/keys";
import { addContact } from "../pkg/dg-agent/src/phone/store";

export type ListenerSample = { peak: number | undefined; readyMs: number };
export type ListenerMeasurement = { peakRssBytes?: number; p50Ms: number };

export type FallbackOptions = {
	bin: string;
	root: string;
	env: Record<string, string>;
	timeoutMs?: number;
};

export type ListenerOptions = {
	bin: string;
	root: string;
	env: Record<string, string>;
	helper: string | undefined;
	runs: number;
	marker: string;
	rssUnitBytes: number;
	idleMs?: number;
	stopMs?: number;
};

const NOW = () => Math.floor(Date.now() / 1000);
const POLL_MS = 2;
const READY_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 15_000;
const KEY_ID = "default";
const GRANTED = ["phone-friend", "phone-vault"];

export type StubOptions = {
	tls?: { cert: string; key: string };
	secrets?: ReadonlyMap<string, string>;
	backlog?: readonly unknown[];
	forward?: boolean;
	hostname?: string;
};

type Stub = { port: number; requests: () => number; push: (events: readonly unknown[]) => void; stop: () => void };
type Subscription = { socket: Bun.ServerWebSocket<undefined>; id: string; to: readonly string[] };
type WireEvent = { id: string; tags?: string[][] };

export function startStub(nsec: string, options: StubOptions = {}): Stub {
	let requests = 0;
	const subscriptions = new Set<Subscription>();
	const server = Bun.serve<undefined>({
		port: 0,
		hostname: options.hostname ?? "127.0.0.1",
		...(options.tls ? { tls: { cert: Bun.file(options.tls.cert), key: Bun.file(options.tls.key) } } : {}),
		fetch(request, srv) {
			if (new URL(request.url).pathname === "/healthz") return Response.json({ instanceId: "ram-gate" });
			if (srv.upgrade(request)) return undefined;
			return new Response("upgrade required", { status: 426 });
		},
		websocket: {
			close(ws) {
				for (const subscription of subscriptions) if (subscription.socket === ws) subscriptions.delete(subscription);
			},
			message(ws, raw) {
				const text = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
				const parsed = JSON.parse(text) as unknown;
				if (Array.isArray(parsed)) {
					if (parsed[0] === "REQ") {
						requests++;
						const filter = parsed[2] as { "#p"?: string[] } | undefined;
						subscriptions.add({ socket: ws, id: parsed[1] as string, to: filter?.["#p"] ?? [] });
						for (const event of options.backlog ?? []) ws.send(JSON.stringify(["EVENT", parsed[1], event]));
						ws.send(JSON.stringify(["EOSE", parsed[1]]));
					} else if (parsed[0] === "EVENT") {
						const event = parsed[1] as WireEvent;
						ws.send(JSON.stringify(["OK", event.id, true, ""]));
						const to = event.tags?.find((tag) => tag[0] === "p")?.[1];
						if (options.forward && to !== undefined)
							for (const subscription of subscriptions)
								if (subscription.to.includes(to)) subscription.socket.send(JSON.stringify(["EVENT", subscription.id, event]));
					}
					return;
				}
				const frame = parsed as { type: string; requestId: string; operation: string; name?: string };
				if (frame.type !== "cli-credentials-request") return;
				const stored = frame.name?.startsWith("phone-friend/") ? (options.secrets?.get(frame.name) ?? nsec) : undefined;
				const value = frame.operation === "get" && stored !== undefined ? { value: stored } : null;
				ws.send(
					JSON.stringify({
						type: "cli-credentials-result",
						requestId: frame.requestId,
						ok: true,
						value: frame.operation === "list" ? [] : value,
					}),
				);
			},
		},
	});
	return {
		port: server.port as number,
		requests: () => requests,
		push(events) {
			for (const subscription of subscriptions)
				for (const event of events) subscription.socket.send(JSON.stringify(["EVENT", subscription.id, event]));
		},
		stop: () => void server.stop(true),
	};
}

export function seedListenerHome(env: Record<string, string>, relayUrl: string, secret: Uint8Array): void {
	const paths = resolveDgPaths({ env });
	mkdirSync(paths.phoneRoot, { recursive: true });
	const db = PhoneDb.open(paths, NOW);
	try {
		db.set("number_key", KEY_ID);
		db.set("relays", [relayUrl]);
		markKeyInStore(db, KEY_ID, secret);
	} finally {
		db.close();
	}
	mkdirSync(paths.grantsDir, { recursive: true });
	for (const prefix of GRANTED) writeFileSync(join(paths.grantsDir, `${prefix}.token`), "ram-gate-token\n", { mode: 0o600 });
}

export function writeDaemonHandle(env: Record<string, string>, port: number): void {
	const paths = resolveDgPaths({ env });
	mkdirSync(join(paths.pidPath, ".."), { recursive: true });
	writeFileSync(
		paths.pidPath,
		JSON.stringify({ pid: process.pid, port, instanceId: "ram-gate", versions: { package: "0.0.0", protocol: 1 } }),
	);
}

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
	const deadline = performance.now() + timeoutMs;
	while (performance.now() < deadline) {
		if (check()) return true;
		await Bun.sleep(POLL_MS);
	}
	return check();
}

type Exiting = { exited: Promise<unknown> };

async function hasExited(child: Exiting, timeoutMs: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), timeoutMs);
	});
	try {
		return await Promise.race([child.exited.then(() => true), late]);
	} finally {
		clearTimeout(timer);
	}
}

/** False when the process did not stop in time and `force` had to end it. */
async function stopsInTime(child: Exiting, force: () => void, timeoutMs = STOP_TIMEOUT_MS): Promise<boolean> {
	if (await hasExited(child, timeoutMs)) return true;
	force();
	await hasExited(child, timeoutMs);
	return false;
}

/** False also when the process ended with a failure. */
async function stopsCleanly(child: Exiting & { exitCode: number | null }, force: () => void, timeoutMs?: number): Promise<boolean> {
	return (await stopsInTime(child, force, timeoutMs)) && child.exitCode === 0;
}

async function once(options: ListenerOptions): Promise<ListenerSample | undefined> {
	const secret = generateSecretKey();
	const nsec = nip19.nsecEncode(secret);
	const stub = startStub(nsec);
	const env = { ...options.env, DG_PHONE_NATIVE: "1" };
	try {
		seedListenerHome(env, `ws://127.0.0.1:${stub.port}`, secret);
		writeDaemonHandle(env, stub.port);
		const paths = resolveDgPaths({ env });
		const pidFile = join(paths.phoneRoot, "listener.pid");
		const started = performance.now();
		const child = Bun.spawn(
			options.helper ? [options.helper, options.bin, "agent", "phone", "listen"] : [options.bin, "agent", "phone", "listen"],
			{ cwd: options.root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
		);
		const reported = new Response(child.stderr).text();
		const ready = await waitFor(() => existsSync(pidFile) && stub.requests() >= 2, READY_TIMEOUT_MS);
		const readyMs = performance.now() - started;
		if (!ready) {
			child.kill("SIGKILL");
			await child.exited;
			console.error(`the listener never became ready: ${await reported}`);
			return undefined;
		}
		await Bun.sleep(options.idleMs ?? 1500);
		const pid = (JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number }).pid;
		process.kill(pid, "SIGTERM");
		if (!(await stopsInTime(child, () => stopListener(child, pidFile), options.stopMs))) {
			console.error("the listener did not stop in time");
			return undefined;
		}
		const stderr = await reported;
		if (!options.helper) return { peak: undefined, readyMs };
		const line = new RegExp(`^${options.marker} (\\d+) (\\d+) (\\d+)$`, "m").exec(stderr);
		if (!line || Number(line[1]) !== 0) {
			console.error(`the listener did not stop cleanly: ${stderr}`);
			return undefined;
		}
		return { peak: Number(line[2]) * options.rssUnitBytes, readyMs };
	} finally {
		stub.stop();
	}
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] as number;
}

export async function measureListener(options: ListenerOptions): Promise<ListenerMeasurement | undefined> {
	const samples: ListenerSample[] = [];
	for (let i = 0; i < options.runs; i++) {
		const home = join(options.root, `listener-${i}`);
		const sample = await once({ ...options, env: { ...options.env, DG_HOME: home } });
		if (!sample) return undefined;
		samples.push(sample);
	}
	const peaks = samples.flatMap((s) => (s.peak === undefined ? [] : [s.peak]));
	return {
		...(peaks.length > 0 ? { peakRssBytes: median(peaks) } : {}),
		p50Ms: Math.round(median(samples.map((s) => s.readyMs)) * 100) / 100,
	};
}

export type LoadedOptions = Omit<ListenerOptions, "idleMs"> & {
	relays: number;
	keys: number;
	senders: number;
	backlog: number;
	live: number;
	holdMs: number;
};

export const LOADED_DEFAULTS = { relays: 3, keys: 28, senders: 5, backlog: 100, live: 100, holdMs: 60_000 } as const;

const OPENSSL_TIMEOUT_MS = 15_000;

export function makeRelayCert(dir: string, address = "127.0.0.1"): { cert: string; key: string } | undefined {
	mkdirSync(dir, { recursive: true });
	const cert = join(dir, "cert.pem");
	const key = join(dir, "key.pem");
	const made = spawnSync("openssl", [
		"req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert,
		"-days", "1", "-subj", `/CN=${address}`, "-addext", `subjectAltName=IP:${address}`,
	], { timeout: OPENSSL_TIMEOUT_MS });
	return made.status === 0 ? { cert, key } : undefined;
}

export type LoadedHome = { secrets: Map<string, string>; wraps: (count: number, from: number) => unknown[] };

export function seedLoadedHome(
	env: Record<string, string>,
	relayUrls: string[],
	counts: { keys: number; senders: number },
): LoadedHome {
	const paths = resolveDgPaths({ env });
	mkdirSync(paths.phoneRoot, { recursive: true });
	const secrets = new Map<string, string>();
	const senders = Array.from({ length: counts.senders }, () => generateSecretKey());
	const numberSecret = generateSecretKey();
	const db = PhoneDb.open(paths, NOW);
	try {
		db.set("roster", false);
		db.set("number_key", KEY_ID);
		db.set("relays", relayUrls);
		for (let i = 0; i < counts.keys; i++) {
			const id = i === 0 ? KEY_ID : `extra-${i}`;
			const secret = i === 0 ? numberSecret : generateSecretKey();
			markKeyInStore(db, id, secret);
			secrets.set(`phone-friend/${id}/nostr-key`, nip19.nsecEncode(secret));
		}
		senders.forEach((secret, index) =>
			addContact(db, {
				npub: nip19.npubEncode(getPublicKey(secret)),
				handle: `sender-${index}`,
				relays: relayUrls,
				keyId: KEY_ID,
				addedAt: NOW(),
				via: "accept",
			}),
		);
	} finally {
		db.close();
	}
	mkdirSync(paths.grantsDir, { recursive: true });
	for (const prefix of GRANTED) writeFileSync(join(paths.grantsDir, `${prefix}.token`), "ram-gate-token\n", { mode: 0o600 });
	const recipient = getPublicKey(numberSecret);
	return {
		secrets,
		wraps: (count, from) =>
			Array.from({ length: count }, (_, i) =>
				wrapTagged(
					{ content: `message ${from + i}: ${"a realistic line of chat text. ".repeat(1 + ((from + i) % 6))}`, tags: [] },
					senders[i % senders.length] as Uint8Array,
					recipient,
				),
			),
	};
}

function stopListener(child: { kill: (signal: "SIGKILL") => void }, pidFile: string): void {
	try {
		process.kill((JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number }).pid, "SIGKILL");
	} catch {}
	child.kill("SIGKILL");
}

async function onceLoaded(options: LoadedOptions, tls: { cert: string; key: string }): Promise<ListenerSample | undefined> {
	const backlog: unknown[] = [];
	const relays = Array.from({ length: options.relays }, () => startStub("", { tls, backlog }));
	let daemon: Stub | undefined;
	let child: ReturnType<typeof Bun.spawn> | undefined;
	try {
		const env = { ...options.env, DG_PHONE_NATIVE: "1", SSL_CERT_FILE: tls.cert };
		const home = seedLoadedHome(
			env,
			relays.map((relay) => `wss://127.0.0.1:${relay.port}`),
			options,
		);
		backlog.push(...home.wraps(options.backlog, 0));
		daemon = startStub("", { secrets: home.secrets });
		writeDaemonHandle(env, daemon.port);
		const paths = resolveDgPaths({ env });
		const pidFile = join(paths.phoneRoot, "listener.pid");
		const started = performance.now();
		const spawned = Bun.spawn([options.helper as string, options.bin, "agent", "phone", "listen"], {
			cwd: options.root,
			env,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
		child = spawned;
		const reported = new Response(spawned.stderr).text();
		const ready = await waitFor(() => existsSync(pidFile) && relays.every((relay) => relay.requests() >= 2), READY_TIMEOUT_MS);
		const readyMs = performance.now() - started;
		if (!ready) {
			stopListener(spawned, pidFile);
			await spawned.exited;
			console.error(`the loaded listener never became ready: ${await reported}`);
			return undefined;
		}
		const live = home.wraps(options.live, options.backlog);
		for (const relay of relays) relay.push(live);
		await Bun.sleep(options.holdMs);
		const pid = (JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number }).pid;
		process.kill(pid, "SIGTERM");
		if (!(await stopsInTime(spawned, () => stopListener(spawned, pidFile), options.stopMs))) {
			console.error("the loaded listener did not stop in time");
			return undefined;
		}
		const stderr = await reported;
		const line = new RegExp(`^${options.marker} (\\d+) (\\d+) (\\d+)$`, "m").exec(stderr);
		if (!line || Number(line[1]) !== 0) {
			console.error(`the loaded listener did not stop cleanly: ${stderr}`);
			return undefined;
		}
		return { peak: Number(line[2]) * options.rssUnitBytes, readyMs };
	} finally {
		if (child && child.exitCode === null && child.signalCode === null) {
			stopListener(child, join(resolveDgPaths({ env: options.env }).phoneRoot, "listener.pid"));
			await hasExited(child, STOP_TIMEOUT_MS);
		}
		for (const relay of relays) relay.stop();
		daemon?.stop();
	}
}

export async function measureLoadedListener(options: LoadedOptions): Promise<ListenerMeasurement | undefined> {
	const tls = makeRelayCert(join(options.root, "loaded-tls"));
	if (!tls || !options.helper) return undefined;
	const samples: ListenerSample[] = [];
	for (let i = 0; i < options.runs; i++) {
		const sample = await onceLoaded(
			{ ...options, env: { ...options.env, DG_HOME: join(options.root, `loaded-${i}`) } },
			tls,
		);
		if (!sample) return undefined;
		samples.push(sample);
	}
	return {
		peakRssBytes: median(samples.map((s) => s.peak as number)),
		p50Ms: Math.round(median(samples.map((s) => s.readyMs)) * 100) / 100,
	};
}

const LOCAL_HEADER_BYTES = 12;
const LOCAL_TIMEOUT_MS = 2_000;

function localFrame(requestId: number, body: unknown): Buffer {
	const payload = Buffer.from(JSON.stringify(body));
	const header = Buffer.alloc(LOCAL_HEADER_BYTES);
	header.writeUInt8(1, 0);
	header.writeUInt32BE(requestId, 4);
	header.writeUInt32BE(payload.length, 8);
	return Buffer.concat([header, payload]);
}

/** Asks a listener for its link states over its local socket. An unreachable socket gives an empty list. */
export function readLinkStates(socketPath: string): Promise<{ peer: string; state: string }[]> {
	return new Promise((resolve) => {
		let buffer: Buffer = Buffer.alloc(0);
		const socket = connect(socketPath);
		const finish = (links: { peer: string; state: string }[]) => {
			socket.destroy();
			resolve(links);
		};
		socket.setTimeout(LOCAL_TIMEOUT_MS, () => finish([]));
		socket.on("error", () => finish([]));
		socket.on("close", () => finish([]));
		socket.on("connect", () => {
			socket.write(localFrame(1, { op: "hello", protocol: 1 }));
			socket.write(localFrame(2, { op: "links" }));
		});
		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, chunk as Buffer]);
			while (buffer.length >= LOCAL_HEADER_BYTES) {
				const end = LOCAL_HEADER_BYTES + buffer.readUInt32BE(8);
				if (buffer.length < end) return;
				const reply = JSON.parse(buffer.subarray(LOCAL_HEADER_BYTES, end).toString("utf8")) as {
					op: string;
					links?: { peer: string; state: string }[];
				};
				buffer = buffer.subarray(end);
				if (reply.op === "links") return finish(reply.links ?? []);
			}
		});
	});
}

export function seedLinkedHome(env: Record<string, string>, relayUrl: string, secret: Uint8Array, peerPub: string): void {
	seedListenerHome(env, relayUrl, secret);
	const npub = nip19.npubEncode(peerPub);
	const db = PhoneDb.open(resolveDgPaths({ env }), NOW);
	try {
		db.set("roster", false);
		addContact(db, { npub, handle: "peer", relays: [relayUrl], keyId: KEY_ID, addedAt: NOW(), via: "accept" });
		db.set("direct_links", [npub]);
	} finally {
		db.close();
	}
}

const LINK_TIMEOUT_MS = 30_000;
const LINK_HOLD_MS = 10_000;

const PEER_NAMESPACE = `dg-ram-${process.pid}`;
const [HOST_LINK, PEER_LINK] = [`dgr${process.pid}a`, `dgr${process.pid}b`];
const HOST_ADDRESS = "10.213.7.1";
const PEER_ADDRESS = "10.213.7.2";

/** A listener never dials its own machine, so the second listener gets its own network namespace. */
export function linkNetwork(): { add: string[][]; up: string[][]; down: string[][] } {
	const inside = ["ip", "netns", "exec", PEER_NAMESPACE, "ip"];
	return {
		add: [["ip", "netns", "add", PEER_NAMESPACE]],
		up: [
			["ip", "link", "add", HOST_LINK, "type", "veth", "peer", "name", PEER_LINK, "netns", PEER_NAMESPACE],
			["ip", "addr", "add", `${HOST_ADDRESS}/24`, "dev", HOST_LINK],
			["ip", "link", "set", HOST_LINK, "up"],
			[...inside, "addr", "add", `${PEER_ADDRESS}/24`, "dev", PEER_LINK],
			[...inside, "link", "set", PEER_LINK, "up"],
			[...inside, "link", "set", "lo", "up"],
		],
		down: [["ip", "netns", "delete", PEER_NAMESPACE]],
	};
}

function asRoot(steps: string[][]): string | undefined {
	for (const step of steps) {
		const done = spawnSync("sudo", ["-n", ...step], { encoding: "utf8" });
		if (done.status !== 0) return `${step.join(" ")}: ${(done.stderr || String(done.error)).trim()}`;
	}
	return undefined;
}

function killPeers(): void {
	const pids = spawnSync("sudo", ["-n", "ip", "netns", "pids", PEER_NAMESPACE], { encoding: "utf8" }).stdout?.split(/\s+/).filter(Boolean) ?? [];
	if (pids.length > 0) asRoot([["kill", "-9", ...pids]]);
}

type PeerJob = { bin: string; root: string; env: Record<string, string>; nsec: string; stopMs?: number };

/** Runs the second listener of the job on stdin until stdin ends. Exit 1 means that it did not stop cleanly. */
async function runPeer(): Promise<void> {
	const lines = console[Symbol.asyncIterator]();
	const job = JSON.parse((await lines.next()).value as string) as PeerJob;
	const daemon = startStub(job.nsec);
	writeDaemonHandle(job.env, daemon.port);
	const child = Bun.spawn([job.bin, "agent", "phone", "listen"], {
		cwd: job.root,
		env: job.env,
		stdin: "ignore",
		stdout: "ignore",
		stderr: "inherit",
	});
	while (!(await lines.next()).done);
	child.kill("SIGTERM");
	if (!(await stopsCleanly(child, () => child.kill("SIGKILL"), job.stopMs))) process.exitCode = 1;
	daemon.stop();
}

function linkedEnv(options: ListenerOptions, index: number, cert: string): Record<string, string> {
	return { ...options.env, DG_PHONE_NATIVE: "1", SSL_CERT_FILE: cert, DG_HOME: `${options.env.DG_HOME}${index}` };
}

/** Two listeners with one live link over a private network of this machine. Run it in CI only. */
async function onceLinked(options: ListenerOptions, tls: { cert: string; key: string }): Promise<ListenerSample | undefined> {
	const [secret, peerSecret] = [generateSecretKey(), generateSecretKey()];
	const relay = startStub("", { tls, forward: true, hostname: HOST_ADDRESS });
	const daemon = startStub(nip19.nsecEncode(secret));
	const relayUrl = `wss://${HOST_ADDRESS}:${relay.port}`;
	const env = linkedEnv(options, 0, tls.cert);
	const peerEnv = linkedEnv(options, 1, tls.cert);
	const roots = [env, peerEnv].map((side) => resolveDgPaths({ env: side }).phoneRoot) as [string, string];
	const pidFile = join(roots[0], "listener.pid");
	let child: ReturnType<typeof Bun.spawn> | undefined;
	const peer = Bun.spawn(
		["sudo", "-n", "ip", "netns", "exec", PEER_NAMESPACE, "sudo", "-n", "-u", userInfo().username, process.execPath, import.meta.path, "peer"],
		{ cwd: options.root, stdin: "pipe", stdout: "ignore", stderr: "inherit" },
	);
	try {
		seedLinkedHome(env, relayUrl, secret, getPublicKey(peerSecret));
		seedLinkedHome(peerEnv, relayUrl, peerSecret, getPublicKey(secret));
		writeDaemonHandle(env, daemon.port);
		const started = performance.now();
		const job: PeerJob = { bin: options.bin, root: options.root, env: peerEnv, nsec: nip19.nsecEncode(peerSecret) };
		peer.stdin.write(`${JSON.stringify(job)}\n`);
		peer.stdin.flush();
		const spawned = Bun.spawn([options.helper as string, options.bin, "agent", "phone", "listen"], {
			cwd: options.root,
			env,
			stdin: "ignore",
			stdout: "ignore",
			stderr: "pipe",
		});
		child = spawned;
		const reported = new Response(spawned.stderr).text();
		const isLive = async () => {
			const states = await Promise.all(roots.map((root) => readLinkStates(join(root, "listener.sock"))));
			return states.every((links) => links.length === 1 && links[0]?.state === "live");
		};
		const deadline = performance.now() + LINK_TIMEOUT_MS;
		while (!(await isLive())) {
			if (performance.now() > deadline) {
				console.error("the two listeners did not reach a live link");
				return undefined;
			}
			await Bun.sleep(50);
		}
		const readyMs = performance.now() - started;
		await Bun.sleep(options.idleMs ?? LINK_HOLD_MS);
		if (!(await isLive())) {
			console.error("the link did not stay live");
			return undefined;
		}
		process.kill((JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number }).pid, "SIGTERM");
		if (!(await stopsInTime(spawned, () => stopListener(spawned, pidFile), options.stopMs))) {
			console.error("the linked listener did not stop in time");
			return undefined;
		}
		const line = new RegExp(`^${options.marker} (\\d+) (\\d+) (\\d+)$`, "m").exec(await reported);
		if (!line || Number(line[1]) !== 0) {
			console.error("the linked listener did not stop cleanly");
			return undefined;
		}
		peer.stdin.end();
		if (!(await stopsCleanly(peer, killPeers, 2 * STOP_TIMEOUT_MS))) {
			console.error("the second linked listener did not stop cleanly");
			return undefined;
		}
		return { peak: Number(line[2]) * options.rssUnitBytes, readyMs };
	} finally {
		if (child && child.exitCode === null && child.signalCode === null) {
			stopListener(child, pidFile);
			await hasExited(child, STOP_TIMEOUT_MS);
		}
		if (peer.exitCode === null && peer.signalCode === null) {
			peer.stdin.end();
			await stopsInTime(peer, killPeers, 2 * STOP_TIMEOUT_MS);
		}
		relay.stop();
		daemon.stop();
	}
}

export function shortLinkRoot(): string {
	return mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "dgl-"));
}

/** Moves every fenced path under `root`, so the listener socket stays inside the 104 byte limit of macOS. */
export function shortLinkEnv(env: Record<string, string>, root: string): Record<string, string> {
	const home = join(root, "h");
	mkdirSync(home, { recursive: true });
	return {
		...env,
		HOME: home,
		USERPROFILE: home,
		DG_HOME: join(root, "d"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		AI_SCRATCH_DIR: join(root, "s"),
		AI_STATE_DIR: join(root, "t"),
		DG_PATH_FENCE: root,
	};
}

export async function measureLinkedListener(options: ListenerOptions): Promise<ListenerMeasurement | undefined> {
	const tls = makeRelayCert(join(options.root, "linked-tls"), HOST_ADDRESS);
	if (!tls || !options.helper) return undefined;
	const network = linkNetwork();
	const samples: ListenerSample[] = [];
	const shortRoot = shortLinkRoot();
	const taken = asRoot(network.add);
	if (taken) {
		rmSync(shortRoot, { recursive: true, force: true });
		console.error(`the link namespace was not made: ${taken}`);
		return undefined;
	}
	try {
		const failure = asRoot(network.up);
		if (failure) {
			console.error(`the link network was not made: ${failure}`);
			return undefined;
		}
		for (let i = 0; i < options.runs; i++) {
			const sample = await onceLinked({ ...options, env: shortLinkEnv(options.env, join(shortRoot, String(i))) }, tls);
			if (!sample) return undefined;
			samples.push(sample);
		}
	} finally {
		asRoot(network.down);
		rmSync(shortRoot, { recursive: true, force: true });
	}
	return {
		peakRssBytes: median(samples.map((s) => s.peak as number)),
		p50Ms: Math.round(median(samples.map((s) => s.readyMs)) * 100) / 100,
	};
}

const CORE_MISSING = "dg-core not found";
const CORE_MISSING_EXIT = 127;

type Scenario = { name: string; env: Record<string, string>; config?: string; alone?: boolean };

export const FALLBACK_SCENARIOS: readonly Scenario[] = [
	{ name: "DG_PHONE_NATIVE=0", env: { DG_PHONE_NATIVE: "0" } },
	{ name: "[phone] native = false", env: {}, config: "[phone]\nnative = false\n" },
	{ name: "DG_FRONT=0", env: { DG_FRONT: "0", DG_PHONE_NATIVE: "1" } },
	{ name: "no SQLite library beside dg", env: { DG_PHONE_NATIVE: "1" }, alone: true },
];

async function reachesCore(options: FallbackOptions, scenario: Scenario, index: number): Promise<string | undefined> {
	const secret = generateSecretKey();
	const stub = startStub(nip19.nsecEncode(secret));
	const home = join(options.root, `fallback-${index}`);
	const env = { ...options.env, DG_HOME: home, ...scenario.env };
	try {
		seedListenerHome(env, `ws://127.0.0.1:${stub.port}`, secret);
		writeDaemonHandle(env, stub.port);
		if (scenario.config !== undefined) {
			mkdirSync(join(home, "config"), { recursive: true });
			writeFileSync(join(home, "config", "config.toml"), scenario.config);
		}
		let bin = options.bin;
		if (scenario.alone) {
			const lone = mkdtempSync(join(options.root, "lone-"));
			bin = join(lone, basename(options.bin));
			copyFileSync(options.bin, bin, 0);
		}
		const child = Bun.spawn([bin, "agent", "phone", "listen"], { cwd: options.root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 10_000);
		const stderr = await new Response(child.stderr).text();
		const code = await child.exited;
		clearTimeout(timer);
		if (code === CORE_MISSING_EXIT && stderr.includes(CORE_MISSING)) return undefined;
		return `${scenario.name}: expected exit ${CORE_MISSING_EXIT} with "${CORE_MISSING}", got exit ${code}: ${stderr.trim()}`;
	} finally {
		stub.stop();
	}
}

export async function checkFallbacks(options: FallbackOptions): Promise<string[]> {
	const failures: string[] = [];
	for (const [index, scenario] of FALLBACK_SCENARIOS.entries()) {
		const failure = await reachesCore(options, scenario, index);
		if (failure) failures.push(failure);
	}
	return failures;
}

if (import.meta.main && process.argv[2] === "peer") await runPeer();
