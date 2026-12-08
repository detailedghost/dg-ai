import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { generateSecretKey, nip19 } from "nostr-tools";
import { resolveDgPaths } from "@dg/common/node";
import { PhoneDb } from "../pkg/dg-agent/src/phone/db";
import { markKeyInStore } from "../pkg/dg-agent/src/phone/keys";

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
};

const NOW = () => Math.floor(Date.now() / 1000);
const POLL_MS = 2;
const READY_TIMEOUT_MS = 15_000;
const KEY_ID = "default";
const GRANTED = ["phone-friend", "phone-vault"];

type Stub = { port: number; requests: () => number; stop: () => void };

export function startStub(nsec: string): Stub {
	let requests = 0;
	const server = Bun.serve<undefined>({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request, srv) {
			if (srv.upgrade(request)) return undefined;
			return new Response("upgrade required", { status: 426 });
		},
		websocket: {
			message(ws, raw) {
				const text = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
				const parsed = JSON.parse(text) as unknown;
				if (Array.isArray(parsed)) {
					if (parsed[0] === "REQ") {
						requests++;
						ws.send(JSON.stringify(["EOSE", parsed[1]]));
					} else if (parsed[0] === "EVENT") {
						ws.send(JSON.stringify(["OK", (parsed[1] as { id: string }).id, true, ""]));
					}
					return;
				}
				const frame = parsed as { type: string; requestId: string; operation: string; name?: string };
				if (frame.type !== "cli-credentials-request") return;
				const value = frame.operation === "get" && frame.name?.startsWith("phone-friend/") ? { value: nsec } : null;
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
	return { port: server.port as number, requests: () => requests, stop: () => void server.stop(true) };
}

export function seedListenerHome(env: Record<string, string>, relayUrl: string, secret: Uint8Array): void {
	const paths = resolveDgPaths({ env });
	mkdirSync(paths.phoneRoot, { recursive: true });
	const db = PhoneDb.open(paths, NOW);
	try {
		db.set("roster", false);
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
		await child.exited;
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
