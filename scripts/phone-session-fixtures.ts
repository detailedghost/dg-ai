import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCredentialClient, resolveDgPaths } from "@dg/common/node";
import type { KeyClient } from "../pkg/dg-agent/src/phone/keys";

const SESSION_ID = "fixture-session";
const SESSION_TOKEN = "fixture-session-token";
const REQUEST_ID = "@requestId@";
const KEY_VALUE = "ab".repeat(32);
const SESSION_HEADERS = ["X-Dg-Session-Id", "X-Dg-Session-Token", "X-Dg-Grant-Prefix", "X-Dg-Grant-Token"];

type Case = {
	label?: string;
	createdBy?: string;
	operation: "get" | "set" | "grant" | "delete";
	name?: string;
	value?: string;
	prefix?: string;
	run: (client: KeyClient & { grant(prefix: string): Promise<unknown> }) => Promise<unknown>;
};

const CASES: Case[] = [
	{ operation: "get", name: "Phone-Vault/2027-W02", run: (client) => client.get("Phone-Vault/2027-W02") },
	{
		operation: "set",
		name: "phone-vault/2027-w02",
		value: KEY_VALUE,
		run: (client) => client.set("phone-vault/2027-w02", KEY_VALUE, { createdBy: "dg phone vault" }),
	},
	{
		label: "set-key",
		operation: "set",
		name: "phone-friend/agent-ada/nostr-key",
		value: KEY_VALUE,
		createdBy: "dg phone",
		run: (client) => client.set("phone-friend/agent-ada/nostr-key", KEY_VALUE, { createdBy: "dg phone" }),
	},
	{ operation: "grant", prefix: "phone-vault", run: (client) => client.grant("phone-vault") },
	{ operation: "delete", name: "phone-vault/2027-w02", run: (client) => client.delete("phone-vault/2027-w02") },
];

async function capture(entry: Case) {
	const home = mkdtempSync(join(tmpdir(), "phone-session-fixture-"));
	let headers: Record<string, string> = {};
	let frame = "";
	const server = Bun.serve<undefined>({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request, srv) {
			if (new URL(request.url).pathname === "/healthz") return Response.json({ instanceId: "fixture" });
			headers = Object.fromEntries(
				SESSION_HEADERS.flatMap((name) => {
					const value = request.headers.get(name);
					return value === null ? [] : [[name, value]];
				}),
			);
			return srv.upgrade(request) ? undefined : new Response("upgrade required", { status: 426 });
		},
		websocket: {
			message(ws, raw) {
				const text = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
				const parsed = JSON.parse(text) as { requestId: string; operation: string };
				frame = text.replace(parsed.requestId, REQUEST_ID);
				const value = parsed.operation === "get" ? { value: KEY_VALUE } : parsed.operation === "delete" ? true : null;
				ws.send(JSON.stringify({ type: "cli-credentials-result", sessionId: SESSION_ID, requestId: parsed.requestId, ok: true, value }));
			},
		},
	});
	try {
		const paths = resolveDgPaths({ env: { DG_HOME: home } });
		mkdirSync(join(paths.pidPath, ".."), { recursive: true });
		writeFileSync(paths.pidPath, JSON.stringify({ pid: process.pid, port: server.port, instanceId: "fixture", versions: { package: "0.0.0", protocol: 1 } }));
		mkdirSync(paths.sessionsDir, { recursive: true });
		writeFileSync(join(paths.sessionsDir, `${SESSION_ID}.json`), JSON.stringify({ sessionId: SESSION_ID, token: SESSION_TOKEN, cwd: home, agentIdentity: "agent" }));
		const client = createCredentialClient({ paths, session: SESSION_ID });
		try {
			await entry.run(client);
		} finally {
			client.close();
		}
		return {
			label: entry.label ?? entry.operation,
			operation: entry.operation,
			...(entry.operation === "set" ? { createdBy: entry.createdBy ?? "dg phone vault" } : {}),
			name: entry.name ?? null,
			value: entry.value ?? null,
			prefix: entry.prefix ?? null,
			headers,
			frame,
		};
	} finally {
		server.stop(true);
		rmSync(home, { recursive: true, force: true });
	}
}

export async function sessionFixtureFiles(): Promise<Record<string, string>> {
	const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
	const rows = [];
	for (const entry of CASES) rows.push(await capture(entry));
	return {
		"vault/session.json": render({
			source: "createCredentialClient from @dg/common/node with a session, against a stub CLI socket: the upgrade headers and the cli-credentials-request frame the Bun vault sends for get, set, grant and delete; the request id is replaced by @requestId@",
			requestId: REQUEST_ID,
			sessionId: SESSION_ID,
			token: SESSION_TOKEN,
			rows,
		}),
	};
}
