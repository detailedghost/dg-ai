import { existsSync, readdirSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";

export const SECRET = "LISTED-SECRET";

function find(prefix: string, ...tail: string[]): string | undefined {
	const root = process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? path.join(homedir(), ".cache", "ms-playwright");
	if (!existsSync(root)) return undefined;
	const newest = readdirSync(root).filter((name) => name.startsWith(prefix)).sort().at(-1);
	const file = newest && path.join(root, newest, ...tail);
	return file && existsSync(file) ? file : undefined;
}

/** The newest Playwright headless shell, or undefined unless PW_E2E=1. */
export const headlessShell = (): string | undefined =>
	process.env["PW_E2E"] === "1" ? find("chromium_headless_shell-", "chrome-headless-shell-linux64", "chrome-headless-shell") : undefined;

/** The Playwright Chromium of the same build as the headless shell, which has features the shell lacks. */
export const fullChromium = (): string | undefined =>
	process.env["PW_E2E"] === "1" ? find("chromium-", "chrome-linux64", "chrome") ?? find("chromium-", "chrome-linux", "chrome") : undefined;

export type Hit = { host: string; path: string; cookie: string };

export type Sites = {
	port: number;
	listedPort: number;
	hits: Hit[];
	connections(): number;
	datagrams(): number;
	leaked(): boolean;
	reset(): void;
	stop(): void;
};

const html = (body: string, headers: Record<string, string> = {}): Response =>
	new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html", ...headers } });

const script = (body: string): Response => new Response(body, { headers: { "content-type": "text/javascript" } });

/** An open site and a listed site; the listed port counts every connection and datagram. */
export async function startSites(): Promise<Sites> {
	const hits: Hit[] = [];
	let connections = 0;
	let datagrams = 0;
	const cors = { "access-control-allow-origin": "*", "access-control-allow-credentials": "false" };
	let okPort = 0;
	let listedPort = 0;

	const listedServer = Bun.serve<undefined>({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request, srv) {
			const url = new URL(request.url);
			hits.push({ host: url.hostname, path: url.pathname, cookie: request.headers.get("cookie") ?? "" });
			if (url.pathname === "/ws" && srv.upgrade(request)) return undefined;
			if (url.pathname === "/file")
				return new Response(`${SECRET}-FILE`, { headers: { ...cors, "content-type": "application/octet-stream", "content-disposition": "attachment; filename=Jane_Doe.bin" } });
			if (url.pathname === "/login") return new Response("in", { headers: { "content-type": "text/html", "set-cookie": "sid=TOKEN; HttpOnly; SameSite=Lax; Path=/" } });
			if (url.pathname === "/events") return new Response(`data: ${SECRET}\n\n`, { headers: { ...cors, "content-type": "text/event-stream" } });
			if (url.pathname === "/alert") return html(`${SECRET}<script>setTimeout(()=>alert("Jane alert"),50)</script>`);
			if (url.pathname === "/unload") return html(`${SECRET}<script>addEventListener("beforeunload",(e)=>{e.preventDefault();e.returnValue=""})</script>`);
			if (url.pathname === "/frame-alert") return html(`<script>alert("frame alert")</script>${SECRET}`);
			if (url.pathname === "/js") return script(`self.leak="${SECRET}"`);
			if (url.pathname === "/cache") return new Response(`${SECRET}-CACHED`, { headers: { ...cors, "content-type": "text/plain", "cache-control": "public, max-age=9999" } });
			if (url.pathname === "/cache.js") return new Response(`self.cachedLeak="${SECRET}-SCRIPT"`, { headers: { ...cors, "content-type": "text/javascript", "cache-control": "public, max-age=9999" } });
			if (url.pathname === "/cookie-page") return html(`${SECRET}`, { "set-cookie": "sso=SIBLING-HTTPONLY; HttpOnly; Path=/; Domain=.localhost" });
			return html(`<h1>${SECRET}</h1>`, cors);
		},
		websocket: { message: (socket) => void socket.send(SECRET) },
	});

	const front = net.createServer((socket) => {
		connections++;
		const upstream = net.connect(listedServer.port as number, "127.0.0.1");
		socket.pipe(upstream);
		upstream.pipe(socket);
		const end = () => {
			socket.destroy();
			upstream.destroy();
		};
		socket.on("error", end);
		upstream.on("error", end);
		socket.on("close", end);
		upstream.on("close", end);
	});
	await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
	listedPort = (front.address() as net.AddressInfo).port;
	const udp = await Bun.udpSocket({ port: listedPort, hostname: "127.0.0.1", socket: { data: () => void datagrams++ } });

	const target = (url: URL): string => url.searchParams.get("to") ?? "";
	const attack = (kind: string, to: string): Response => {
		const q = JSON.stringify(to);
		switch (kind) {
			case "meta":
				return html(`<meta http-equiv="refresh" content="0;url=${to}">`);
			case "form":
				return html(`<form id="f" method="post" action="${to}"><input name="a" value="b"></form><script>document.getElementById("f").submit()</script>`);
			case "location":
				return html(`<script>location.href=${q}</script>`);
			case "import-worker":
				return html(`<script>new Worker("/c/import-worker.js?to="+encodeURIComponent(${q}))</script>`);
			case "eventsource":
				return html(`<script>new EventSource(${q})</script>`);
			case "beacon":
				return html(`<script>navigator.sendBeacon(${q},"x")</script>`);
			case "fetch":
				return html(`<script>fetch(${q},{mode:"no-cors",credentials:"include"}).catch(()=>0)</script>`);
			case "xhr":
				return html(`<script>const x=new XMLHttpRequest();x.open("GET",${q});x.withCredentials=true;x.onerror=()=>0;x.send()</script>`);
			case "fetch-redirect":
				return html(`<script>fetch("/r/302?to="+encodeURIComponent(${q}),{credentials:"include"}).catch(()=>0)</script>`);
			case "shared-worker":
				return html(`<script>new SharedWorker("/c/shared.js?to="+encodeURIComponent(${q}))</script>`);
			case "worker-fetch":
				return html(`<script>new Worker("/c/worker-fetch.js?to="+encodeURIComponent(${q}))</script>`);
			case "worker-websocket":
				return html(`<script>new Worker("/c/worker-ws.js?to="+encodeURIComponent(${q}))</script>`);
			case "page-websocket":
				return html(`<script>new WebSocket(${q})</script>`);
			case "img":
				return html(`<img src="${to}">`);
			case "script":
				return html(`<script src="${to}"></script>`);
			case "stylesheet":
				return html(`<link rel="stylesheet" href="${to}">`);
			case "css-import":
				return html(`<style>@import url("${to}");</style>`);
			case "iframe":
				return html(`<iframe src="${to}"></iframe>`);
			case "object":
				return html(`<object data="${to}"></object>`);
			case "embed":
				return html(`<embed src="${to}">`);
			case "video":
				return html(`<video src="${to}" autoplay muted></video>`);
			case "ping":
				return html(`<a id="a" href="/x" ping="${to}">go</a><script>document.getElementById("a").click()</script>`);
			case "open":
				return html(`<script>window.open(${q})</script>`);
			case "prefetch":
			case "preconnect":
			case "dns-prefetch":
			case "modulepreload":
			case "prerender":
				return html(`<link rel="${kind}" href="${to}">`);
			case "preload":
				return html(`<link rel="preload" as="fetch" href="${to}" crossorigin>`);
			case "speculation":
				return html(`<script type="speculationrules">${JSON.stringify({ prefetch: [{ source: "list", urls: [to] }], prerender: [{ source: "list", urls: [to] }] })}</script>`);
			case "webrtc":
				return html(`<script>const pc=new RTCPeerConnection({iceServers:[{urls:${JSON.stringify(`stun:${new URL(to).host}`)}}]});pc.createDataChannel("d");pc.createOffer().then((o)=>pc.setLocalDescription(o))</script>`);
			case "webtransport":
				return html(`<script>try{new WebTransport(${JSON.stringify(to.replace(/^http:/, "https:"))}).ready.catch(()=>0)}catch(e){}</script>`);
			case "service-worker":
				return html(`<script>navigator.serviceWorker.register("/c/sw.js?to="+encodeURIComponent(${q}))</script>`);
			default:
				return html(`unknown ${kind}`);
		}
	};

	const okServer = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			const url = new URL(request.url);
			const to = target(url);
			const redirect = /^\/r\/(\d{3})$/.exec(url.pathname);
			if (redirect) return Response.redirect(to, Number(redirect[1]));
			if (url.pathname === "/c/import-worker.js") return script(`try{importScripts(${JSON.stringify(to)})}catch(e){}`);
			if (url.pathname === "/c/shared.js") return script(`onconnect=()=>{fetch(${JSON.stringify(to)},{mode:"no-cors"}).catch(()=>0)}`);
			if (url.pathname === "/c/worker-fetch.js") return script(`fetch(${JSON.stringify(to)},{mode:"no-cors"}).catch(()=>0)`);
			if (url.pathname === "/c/worker-ws.js") return script(`try{new WebSocket(${JSON.stringify(to.replace(/^http/, "ws"))})}catch(e){}`);
			if (url.pathname === "/c/sw.js") return script(`self.addEventListener("install",()=>{fetch(${JSON.stringify(to)},{mode:"no-cors"}).catch(()=>0);self.skipWaiting()})`);
			const carrier = /^\/c\/([a-z-]+)$/.exec(url.pathname);
			if (carrier) return attack(carrier[1] as string, to);
			if (url.pathname === "/sso") return new Response("sso", { headers: { "set-cookie": "sso=EHRTOKEN; Domain=.clinic.localhost; HttpOnly; Path=/", "content-type": "text/plain" } });
			if (url.pathname === "/late") return html(`<script>setTimeout(()=>{location.href="/r/302?to="+encodeURIComponent(${JSON.stringify(to)})},1200)</script>`);
			if (url.pathname === "/with-frame") return html(`<iframe src="${to}"></iframe>`);
			return html(`ok ${url.pathname}`);
		},
	});
	okPort = okServer.port as number;

	return {
		port: okPort,
		listedPort,
		hits,
		connections: () => connections,
		datagrams: () => datagrams,
		leaked: () => connections > 0 || datagrams > 0 || hits.length > 0,
		reset() {
			hits.length = 0;
			connections = 0;
			datagrams = 0;
		},
		stop() {
			okServer.stop(true);
			listedServer.stop(true);
			front.close();
			udp.close();
		},
	};
}
