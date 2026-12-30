import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CHAT_PROTOCOL_VERSION, PW_EXT_MIN_EXTENSION_VERSION } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import {
	cleanupDgHome,
	closeSockets,
	collectFrames,
	connectCli,
	frameType,
	killDaemonByPidFile,
	send,
	startWithSession,
	subprocessEnv,
	waitForOpen,
	waitForValue,
	wsExtensionSocket,
} from "../utils/daemon-harness";

type Frame = Record<string, unknown>;
const PHI = "https://chart.phi.test";
const OTHER = "http://records.phi.test:8080";
const sockets: WebSocket[] = [];
let dgHome: string | undefined;

afterEach(() => {
	closeSockets(sockets);
	if (dgHome) {
		killDaemonByPidFile(dgHome);
		cleanupDgHome(dgHome);
	}
	dgHome = undefined;
});

async function boot() {
	const started = await startWithSession();
	dgHome = started.dgHome;
	const home = started.dgHome;
	const configPath = resolveDgPaths({ env: subprocessEnv(home, started.port) }).configTomlPath;
	const writeConfig = (text: string) => {
		mkdirSync(dirname(configPath), { recursive: true });
		writeFileSync(configPath, text);
	};
	const connect = async () => {
		const socket = wsExtensionSocket(started.port);
		sockets.push(socket);
		const frames = collectFrames(socket);
		await waitForOpen(socket);
		send(socket, { type: "connect", ...started.bootstrap, extensionVersion: PW_EXT_MIN_EXTENSION_VERSION.join(".") });
		await waitForValue(() => frames.find((frame) => frameType(frame) === "session-list"), 1500, "session list");
		return { socket, frames };
	};
	const keepalive = (socket: WebSocket) => send(socket, { type: "keepalive", ...started.bootstrap });
	return { ...started, configPath, writeConfig, connect, keepalive };
}

const phiFrames = (frames: unknown[]) => frames.filter((frame) => frameType(frame) === "phi-sites") as Frame[];
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("the PHI site list that the daemon sends to the extension", () => {
	it("sends the configured list right after the session list when the extension connects to a fresh home", async () => {
		const h = await boot();
		h.writeConfig(`[pw]\nphi_sites = ["${PHI}", "${OTHER}"]\n`);

		const { frames } = await h.connect();
		const frame = await waitForValue(() => phiFrames(frames)[0], 1500, "phi-sites frame");

		expect(frame).toMatchObject({ type: "phi-sites", sessionId: h.bootstrap.sessionId, protocolVersion: CHAT_PROTOCOL_VERSION, sites: [PHI, OTHER], readable: true });
		expect(frames.map(frameType).indexOf("phi-sites")).toBeGreaterThan(frames.map(frameType).indexOf("session-list"));
		expect(JSON.stringify(frame)).not.toContain(h.bootstrap.token);
	});

	it("sends a readable empty list when no site is listed and when there is no config file", async () => {
		const h = await boot();

		const { frames } = await h.connect();

		expect(await waitForValue(() => phiFrames(frames)[0], 1500, "phi-sites frame")).toMatchObject({ sites: [], readable: true });
	});

	it("says the list is unreadable, with no sites, when config.toml does not parse", async () => {
		const h = await boot();
		h.writeConfig("[pw\nphi_sites = ");

		const { frames } = await h.connect();

		expect(await waitForValue(() => phiFrames(frames)[0], 1500, "phi-sites frame")).toMatchObject({ sites: [], readable: false });
	});

	it.skipIf(process.platform === "win32")("says the list is unreadable when config.toml is a link to a file that is gone", async () => {
		const h = await boot();
		mkdirSync(dirname(h.configPath), { recursive: true });
		symlinkSync(join(dirname(h.configPath), "gone.toml"), h.configPath);

		const { frames } = await h.connect();

		expect(await waitForValue(() => phiFrames(frames)[0], 1500, "phi-sites frame")).toMatchObject({ sites: [], readable: false });
	});

	it("sends the new list on the next keepalive after config.toml changes, and nothing while it stays the same", async () => {
		const h = await boot();
		h.writeConfig(`[pw]\nphi_sites = ["${PHI}"]\n`);
		const { socket, frames } = await h.connect();
		await waitForValue(() => phiFrames(frames)[0], 1500, "first frame");
		h.keepalive(socket);
		await settle();
		expect(phiFrames(frames)).toHaveLength(1);

		h.writeConfig(`[pw]\nphi_sites = ["${PHI}", "${OTHER}"]\n`);
		h.keepalive(socket);
		await waitForValue(() => (phiFrames(frames).length === 2 ? true : undefined), 1500, "second frame");
		h.keepalive(socket);
		await settle();

		expect(phiFrames(frames).map((frame) => frame.sites)).toEqual([[PHI], [PHI, OTHER]]);
	});

	it("turns unreadable on a keepalive after config.toml breaks, and readable again when it is fixed", async () => {
		const h = await boot();
		h.writeConfig(`[pw]\nphi_sites = ["${PHI}"]\n`);
		const { socket, frames } = await h.connect();
		await waitForValue(() => phiFrames(frames)[0], 1500, "first frame");

		h.writeConfig("[pw\nphi_sites = ");
		h.keepalive(socket);
		await waitForValue(() => (phiFrames(frames).length === 2 ? true : undefined), 1500, "unreadable frame");
		h.writeConfig(`[pw]\nphi_sites = ["${PHI}"]\n`);
		h.keepalive(socket);
		await waitForValue(() => (phiFrames(frames).length === 3 ? true : undefined), 1500, "readable frame");

		expect(phiFrames(frames).map((frame) => [frame.readable, frame.sites])).toEqual([
			[true, [PHI]],
			[false, []],
			[true, [PHI]],
		]);
	});

	it("sends the list again when the extension connects again", async () => {
		const h = await boot();
		h.writeConfig(`[pw]\nphi_sites = ["${PHI}"]\n`);
		const first = await h.connect();
		await waitForValue(() => phiFrames(first.frames)[0], 1500, "first frame");
		const second = await h.connect();

		expect((await waitForValue(() => phiFrames(second.frames)[0], 1500, "second frame")).sites).toEqual([PHI]);
	});

	it("sends the list to no socket that is not the extension", async () => {
		const h = await boot();
		h.writeConfig(`[pw]\nphi_sites = ["${PHI}"]\n`);
		await h.connect();
		const cli = await connectCli(h.port, h.bootstrap);
		sockets.push(cli);
		const frames = collectFrames(cli);
		h.keepalive(cli);
		await settle();

		expect(phiFrames(frames)).toEqual([]);
	});
});
