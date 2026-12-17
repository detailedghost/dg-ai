import { appendFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [, , ...args] = process.argv;
if (args[0] !== "daemon" || args[1] !== "serve") process.exit(1);

const report = process.env.FAKE_DAEMON_REPORT;
const requests = process.env.FAKE_DAEMON_REQUESTS;
const readyDelayMs = Number(process.env.FAKE_DAEMON_READY_DELAY_MS ?? 0);
const port = Number(process.env.DG_PORT);
const bornAt = Date.now();

if (report) {
	writeFileSync(report, `${JSON.stringify({ siblings: readdirSync(dirname(process.execPath)).sort(), native: process.env.DG_DAEMON_NATIVE ?? null })}\n`);
}

Bun.serve({
	hostname: "127.0.0.1",
	port,
	fetch(req) {
		const host = req.headers.get("host") ?? "";
		const url = new URL(req.url);
		if (url.pathname !== "/healthz") return new Response("refused", { status: 400 });
		const loopback = host === `127.0.0.1:${port}` || host === `localhost:${port}`;
		const ready = Date.now() - bornAt >= readyDelayMs;
		const status = !loopback ? 204 : ready ? 200 : 503;
		if (requests) appendFileSync(requests, `${JSON.stringify({ host, status, home: process.env.DG_HOME })}\n`);
		if (status === 204) return new Response(null, { status });
		if (status === 503) return new Response("starting", { status });
		return Response.json({ daemon: "dg-daemon", protocolVersion: 1, instanceId: "i", daemonId: "d" });
	},
});
