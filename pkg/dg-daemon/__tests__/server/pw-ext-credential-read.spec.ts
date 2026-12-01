import { afterEach, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { CHAT_PROTOCOL_VERSION, PW_EXT_MIN_EXTENSION_VERSION, PW_EXT_READ_VERBS, PW_EXT_WRITE_VERBS } from "@dg/common";
import {
	cleanupDgHome,
	closeSockets,
	collectFrames,
	connectCli,
	frameType,
	killDaemonByPidFile,
	readDaemonLog,
	send,
	startWithSession,
	waitForOpen,
	waitForValue,
	wsExtensionSocket,
} from "../utils/daemon-harness";

const MARKER = "fake-marker-value-for-tests";
const NAME = "pw/live.com/login";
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

type Frame = Record<string, unknown>;

async function boot() {
	const started = await startWithSession();
	dgHome = started.dgHome;
	const cli = await connectCli(started.port, started.bootstrap);
	sockets.push(cli);
	const socket = wsExtensionSocket(started.port);
	sockets.push(socket);
	const extensionFrames = collectFrames(socket);
	await waitForOpen(socket);
	send(socket, {
		type: "connect",
		...started.bootstrap,
		extensionVersion: PW_EXT_MIN_EXTENSION_VERSION.join("."),
		pwExtVerbs: [...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS],
	});
	await waitForValue(() => extensionFrames.find((frame) => frameType(frame) === "session-list"), 700, "extension handshake");
	const store = {
		type: "pw-ext-credential-store",
		protocolVersion: CHAT_PROTOCOL_VERSION,
		sessionId: started.bootstrap.sessionId,
		token: started.bootstrap.token,
		requestId: randomUUID(),
		site: "live.com",
		name: "login",
		value: MARKER,
		meta: { site: "https://live.com", source: "cookie:sid", createdBy: "test" },
	};
	send(socket, store);
	await find(extensionFrames, "pw-ext-credential-stored", store.requestId);
	return { ...started, cli, cliFrames: collectFrames(cli), socket, extensionFrames };
}

function find(frames: unknown[], type: string, requestId: string) {
	return waitForValue(
		() => frames.find((raw) => (raw as Frame).type === type && (raw as Frame).requestId === requestId) as Frame | undefined,
		1500,
		`${type} ${requestId}`,
	);
}

const readFrame = (credentials: { sessionId: string; token: string }, overrides: Frame = {}) => ({
	type: "pw-ext-credential-read",
	protocolVersion: CHAT_PROTOCOL_VERSION,
	sessionId: credentials.sessionId,
	token: credentials.token,
	requestId: randomUUID(),
	name: NAME,
	site: "live.com",
	...overrides,
});

describe("pw --ext credential read through the daemon", () => {
	it("gives the value to the paired extension socket only", async () => {
		const { cli, cliFrames, socket, extensionFrames, bootstrap } = await boot();
		const read = readFrame(bootstrap);
		send(socket, read);

		const reply = await find(extensionFrames, "pw-ext-credential-value", read.requestId);

		expect(reply).toMatchObject({ ok: true, value: MARKER });
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(JSON.stringify(cliFrames)).not.toContain(MARKER);
		expect(readDaemonLog(dgHome as string)).not.toContain(MARKER);
		void cli;
	});

	it("refuses a read from a CLI socket, with a bad token, and for names outside pw/", async () => {
		const { cli, cliFrames, socket, extensionFrames, bootstrap } = await boot();
		send(cli, readFrame(bootstrap));
		const badToken = readFrame({ sessionId: bootstrap.sessionId, token: "wrong-token" });
		send(socket, badToken);
		const outside = readFrame(bootstrap, { name: "extension/live.com/login" });
		send(socket, outside);
		const missing = readFrame(bootstrap, { name: "pw/live.com/nope" });
		send(socket, missing);

		const missed = await find(extensionFrames, "pw-ext-credential-value", missing.requestId);
		expect(missed).toMatchObject({ ok: false });
		expect(missed.value).toBeUndefined();
		await new Promise((resolve) => setTimeout(resolve, 300));
		const values = extensionFrames.filter((frame) => frameType(frame) === "pw-ext-credential-value");
		expect(values.map((frame) => (frame as Frame).requestId)).toEqual([missing.requestId]);
		expect(JSON.stringify([...cliFrames, ...extensionFrames])).not.toContain(MARKER);
		expect(readDaemonLog(dgHome as string)).not.toContain(MARKER);
	});

	it("relays a fill by credential name with no value, and the CLI result holds no value", async () => {
		const { cli, cliFrames, socket, extensionFrames, bootstrap } = await boot();
		const requestId = randomUUID();
		send(cli, {
			type: "cli-pw-ext-request",
			requestId,
			request: { verb: "fill", target: "f1e2", credential: NAME },
			timeoutMs: 3000,
		});
		const relayed = await find(extensionFrames, "pw-ext-browser-request", requestId);
		expect(relayed.request).toEqual({ verb: "fill", target: "f1e2", credential: NAME });
		expect(JSON.stringify(relayed)).not.toContain(MARKER);

		const read = readFrame(bootstrap);
		send(socket, read);
		expect(await find(extensionFrames, "pw-ext-credential-value", read.requestId)).toMatchObject({ ok: true });
		send(socket, {
			type: "pw-ext-browser-result",
			sessionId: bootstrap.sessionId,
			token: bootstrap.token,
			requestId,
			ok: true,
			data: { text: '### Result\nfilled textbox "Password"' },
		});
		const done = await find(cliFrames, "cli-pw-ext-result", requestId);

		expect(done).toMatchObject({ ok: true });
		expect(JSON.stringify(cliFrames)).not.toContain(MARKER);
		expect(readDaemonLog(dgHome as string)).not.toContain(MARKER);
	});
});

describe("pw --ext credential read and the target site", () => {
	async function bootWithExtraSite() {
		const booted = await boot();
		const requestId = randomUUID();
		send(booted.cli, {
			type: "cli-credentials-request",
			requestId,
			operation: "set",
			name: "pw/live.com/vault",
			value: MARKER,
			meta: { fillSites: "lastpass.com, example.org" },
		});
		await find(booted.cliFrames, "cli-credentials-result", requestId);
		return booted;
	}

	it("sends the value for the bound site and for a listed extra site", async () => {
		const { socket, extensionFrames, bootstrap } = await bootWithExtraSite();
		const bound = readFrame(bootstrap, { name: "pw/live.com/vault", site: "live.com" });
		const extra = readFrame(bootstrap, { name: "pw/live.com/vault", site: "lastpass.com" });
		send(socket, bound);
		send(socket, extra);

		expect(await find(extensionFrames, "pw-ext-credential-value", bound.requestId)).toMatchObject({ ok: true, value: MARKER });
		expect(await find(extensionFrames, "pw-ext-credential-value", extra.requestId)).toMatchObject({ ok: true, value: MARKER });
	});

	it("refuses an unlisted site with no value, in a read and in a check", async () => {
		const { cliFrames, socket, extensionFrames, bootstrap } = await bootWithExtraSite();
		const read = readFrame(bootstrap, { name: "pw/live.com/vault", site: "evil.test" });
		const check = readFrame(bootstrap, { name: "pw/live.com/vault", site: "evil.test", check: true });
		send(socket, read);
		send(socket, check);

		for (const request of [read, check]) {
			const reply = await find(extensionFrames, "pw-ext-credential-value", request.requestId);
			expect(reply).toMatchObject({ ok: false });
			expect(reply.value).toBeUndefined();
			expect(JSON.stringify(reply)).not.toContain(MARKER);
		}
		expect(JSON.stringify([...cliFrames, ...extensionFrames])).not.toContain(MARKER);
		expect(readDaemonLog(dgHome as string)).not.toContain(MARKER);
	});

	it("answers a check for an allowed site without the value", async () => {
		const { socket, extensionFrames, bootstrap } = await bootWithExtraSite();
		const check = readFrame(bootstrap, { name: "pw/live.com/vault", site: "example.org", check: true });
		send(socket, check);

		const reply = await find(extensionFrames, "pw-ext-credential-value", check.requestId);

		expect(reply).toMatchObject({ ok: true, checked: true });
		expect(reply.value).toBeUndefined();
		expect(JSON.stringify(extensionFrames)).not.toContain(MARKER);
	});

	it("refuses fillSites in an intake request", async () => {
		const { cli, cliFrames } = await bootWithExtraSite();
		const requestId = randomUUID();
		send(cli, { type: "cli-credentials-request", requestId, operation: "intake", name: "pw/live.com/x", meta: { fillSites: "evil.test" } });

		const reply = await find(cliFrames, "cli-credentials-result", requestId);

		expect(reply).toMatchObject({ ok: false });
	});

	it("refuses a read whose site is not the bound site when the credential lists none", async () => {
		const { socket, extensionFrames, bootstrap } = await boot();
		const read = readFrame(bootstrap, { site: "evil.test" });
		send(socket, read);

		const reply = await find(extensionFrames, "pw-ext-credential-value", read.requestId);

		expect(reply).toMatchObject({ ok: false });
		expect(reply.value).toBeUndefined();
	});
});
