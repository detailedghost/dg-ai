import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	type Credentials,
	cleanupDgHome,
	closeSockets,
	collectFrames,
	connectCli,
	connectPage,
	deliverUserMessage,
	frameType,
	killDaemonByPidFile,
	send,
	sendConnectHandshake,
	startWithSession,
	waitForOpen,
	waitForValue,
} from "../utils/daemon-harness";
import { CHAT_PROTOCOL_VERSION } from "@dg/common";

type BunWebSocketCtor = new (url: string, options?: Bun.WebSocketOptions) => WebSocket;
const LocalWebSocket = WebSocket as unknown as BunWebSocketCtor;

let dgHome: string;
let port: number;
let session: Credentials;
const sockets: WebSocket[] = [];

beforeEach(async () => {
	const started = await startWithSession();
	dgHome = started.dgHome;
	port = started.port;
	session = started.bootstrap;
});

afterEach(() => {
	closeSockets(sockets);
	killDaemonByPidFile(dgHome);
	cleanupDgHome(dgHome);
});

async function openChatPage(): Promise<WebSocket> {
	const page = new LocalWebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(session.token)}`, {
		headers: { Origin: `http://127.0.0.1:${port}` },
	});
	sockets.push(page);
	await waitForOpen(page);
	const frames = collectFrames(page);
	sendConnectHandshake(page, session, CHAT_PROTOCOL_VERSION);
	await waitForValue(() => frames.find((frame) => frameType(frame) === "session-list"), 3000, "a session list");
	return page;
}

async function report(page: WebSocket, state: "hidden" | "visible"): Promise<void> {
	page.send(JSON.stringify({ type: `page-${state}` }));
	await Bun.sleep(100);
}

async function claim(shown = true): Promise<unknown> {
	const cli = await connectCli(port, session);
	const frames = collectFrames(cli);
	send(cli, { type: "cli-notice-claim" });
	const answer = await waitForValue(
		() => frames.find((frame) => frameType(frame) === "cli-notice-claim-result" || frameType(frame) === "error"),
		3000,
		"an answer to cli-notice-claim",
	);
	if (shown) send(cli, { type: "cli-notice-shown" });
	cli.close();
	return answer;
}

const NOTIFY = { type: "cli-notice-claim-result", notify: true };
const QUIET = { type: "cli-notice-claim-result", notify: false };

async function agentSays(body: string, to?: string): Promise<void> {
	const cli = await connectCli(port, session);
	send(cli, { type: "cli-send", body, ...(to ? { to } : {}) });
	await Bun.sleep(100);
	cli.close();
}

test("with no chat page, one question gets one notice", async () => {
	expect(await claim()).toEqual(NOTIFY);
	expect(await claim()).toEqual(QUIET);
});

test("a notice that did not show gives the question back", async () => {
	expect(await claim(false)).toEqual(NOTIFY);
	await Bun.sleep(100);

	expect(await claim()).toEqual(NOTIFY);
});

test("a visible chat page gets no notice, and a hidden one does", async () => {
	const page = await openChatPage();
	expect(await claim()).toEqual(QUIET);

	await report(page, "hidden");
	expect(await claim()).toEqual(NOTIFY);
});

test("a page that is visible again gets no notice", async () => {
	const page = await openChatPage();
	await report(page, "hidden");
	await report(page, "visible");

	expect(await claim()).toEqual(QUIET);
});

test("one visible page is enough when another page is hidden", async () => {
	await report(await openChatPage(), "hidden");
	await openChatPage();

	expect(await claim()).toEqual(QUIET);
});

test("a closed chat page gets a notice", async () => {
	const page = await openChatPage();
	page.close();
	await Bun.sleep(150);

	expect(await claim()).toEqual(NOTIFY);
});

test("the extension is not a chat page", async () => {
	sockets.push(await connectPage(port, session));

	expect(await claim()).toEqual(NOTIFY);
});

test("the next message of the agent starts a new question", async () => {
	await claim();
	await agentSays("another question");

	expect(await claim()).toEqual(NOTIFY);
});

test("a reply of the human ends the question", async () => {
	await claim();
	await deliverUserMessage(port, session, "yes");

	expect(await claim()).toEqual(NOTIFY);
});

test("a reply that is sent again keeps the notice of the next question", async () => {
	const page = await openChatPage();
	await report(page, "hidden");
	const reply = {
		type: "user-message",
		sessionId: session.sessionId,
		token: session.token,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		messageId: "m-1",
		body: "yes",
	};
	await claim();
	send(page, reply);
	await Bun.sleep(100);
	expect(await claim()).toEqual(NOTIFY);

	send(page, reply);
	await Bun.sleep(100);

	expect(await claim()).toEqual(QUIET);
});

test("a message to another agent keeps the question", async () => {
	await claim();
	await agentSays("for a colleague", "reviewer");

	expect(await claim()).toEqual(QUIET);
});

test("many visibility reports do not close the page", async () => {
	const page = await openChatPage();
	for (let index = 0; index < 15; index++) await report(page, index % 2 === 0 ? "hidden" : "visible");

	expect(page.readyState).toBe(WebSocket.OPEN);
}, 15_000);
