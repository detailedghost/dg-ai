import {
	CHAT_ASSETS_PATH,
	CHAT_DEFAULT_PORT,
	CHAT_MAX_ASSET_BYTES,
	CHAT_PROTOCOL_VERSION,
	type FeatureNamed,
	RELAY_FEATURES,
	type RelayFeatureName,
	type SessionAdopt,
	type SessionBootstrap,
	type SessionPresence,
	describeError,
	emitRedacted,
	noteSecret,
	PW_EXT_DG_VERBS,
	PW_EXT_READ_VERBS,
	PW_EXT_WEBMCP_VERBS,
	PW_EXT_WRITE_VERBS,
	agentDisplayName,
	validateChatFrame,
} from "@dg/common";
import { codedPageUrl } from "@dg/pages/chat-marker";
import {
	fetchDaemonHealth,
	findDaemonPort,
	findPinnedDaemonPort,
	portHasDaemonId,
} from "@dg/pages/daemon-port";
import {
	handshakeOutcome,
	redactSecrets,
} from "@dg/pages/chat/chat-connection";
import { browser } from "wxt/browser";
import {
	type AgentTabsBrowserApi,
	type AgentTabsStorage,
	agentSessionIds,
	createAgentTabs,
} from "./agent-tabs";
import { createInboxHandler, type InboxBrowserApi } from "./inbox";
import {
	asSessionBootstrap,
	createPairingStore,
	type PairedBootstrap,
	type PairingStorage,
	type PairingStore,
} from "./pairing-store";
import {
	createPages,
	type OverwatchOpenCompletion,
	openLocalPage,
	type PagesBrowserApi,
} from "./local-pages";
import { isExtensionPageSender, isOwnPageSender, isPopupSender } from "./popup-sender";
import { createProtoHandler, type ProtoBrowserApi } from "./proto";
import {
	createPwExtHandler,
	type PwExtBrowserApi,
	type PwExtContext,
} from "./pw-ext";
import { createUnmaskGrants } from "./unmask-grants";
import {
	createRememberedWebMcpGrants,
	createWebMcpGrants,
	type RememberedWebMcpGrants,
	type RememberStorage,
} from "./webmcp-approval";
import { createGrantStore, createSharedGrants, type GrantStore } from "./grant-store";
import { createDgBrowserUse } from "./dg-browser-use";
import { createWebMcpSigner } from "./webmcp-signing";
import { createIdbGrantNonces } from "./webmcp-grant-nonces";
import { forgetAgentTabsAndShims } from "./dialog-shim";
import { closeApprovalSession, type PopupWindowApi, popupWindows } from "./approval";
import { createSessionControl } from "./session-control";
import type { FramesApi } from "./frames";
import { createPhiAllowances, createPhiGate, type PhiAllowances, type PhiGate } from "./phi-allowance";
import { createSiteAllow, type SiteAllow } from "./site-allow-prompt";
import { PW_EXT_STOP_MESSAGE } from "@/lib/features/pw-ext-ghost";
import {
	createRelayDispatcher,
	type RelayHandler,
	type RelayRun,
} from "./relay-dispatch";
import {
	type ConfigRelayReply,
	type PairingSession,
	MSG,
	type WebMcpGrantsReply,
	type WebMcpGrantView,
} from "@dg/pages/chat-messages";
import { DG_BROWSER_MSG } from "@/lib/dg-browser-messages";
import {
	type ChatClient,
	type ChatClientSocket,
	createChatClient,
	defaultOpenSocket,
} from "@dg/pages/chat/chat-client";

const DEFAULT_KEEPALIVE_INTERVAL_MS = 20_000;
const LINK_RETRY_ALARM = "dg-link-retry";
const GROUP_PRUNE_ALARM = "dg-agent-group-prune";
const GROUP_PRUNE_PERIOD_MINUTES = 24 * 60;
const GROUP_IDLE_ALARM = "dg-agent-group-idle";
const GROUP_IDLE_PERIOD_MINUTES = 5;
const GROUP_IDLE_MS = 60 * 60 * 1000;
const NOT_DRIVING = "This session drives no agent tab.";
const LINK_RETRY_PERIOD_MINUTES = 0.5;
const DAEMON_ID_KEY = "daemon:id";
const DAEMON_CHANGED_AGAIN =
	"A different daemon is running now than the one the popup showed. Nothing was trusted. Open the popup again.";
const DAEMON_UNREACHABLE =
	"Daemon unreachable. Start it with dg agent start, then retry.";


export type ChatBrowserApi = PagesBrowserApi & {
	runtime: {
		onMessage: {
			addListener(
				listener: (
					message: unknown,
					sender: unknown,
					sendResponse: (response: unknown) => void,
				) => boolean | undefined,
			): void;
		};
		id?: string;
		getManifest?(): { version: string };
		onStartup?: { addListener(listener: () => void): void };
		onInstalled?: { addListener(listener: () => void): void };
	};
	alarms?: {
		create(name: string, info: { periodInMinutes: number }): unknown;
		clear(name: string): unknown;
		get?(name: string): Promise<unknown>;
		onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
	};
	storage: {
		local: PairingStorage;
		session: Omit<PairingStorage, "get"> & Partial<Pick<PairingStorage, "get">>;
	};
};

export type RegisterDaemonLinkOptions = {
	browserApi?: ChatBrowserApi;
	openSocket?: (url: string) => ChatClientSocket;
	keepaliveIntervalMs?: number;
	relayHandlers?: Partial<{
		[N in RelayFeatureName]: RelayHandler<FeatureNamed<N>>;
	}>;
	pairingStore?: PairingStore;
	rememberedWebMcpGrants?: RememberedWebMcpGrants;
	rememberedSiteGrants?: GrantStore;
};

function withoutPin({ daemonId: _pinned, ...bootstrap }: PairedBootstrap): SessionBootstrap {
	return bootstrap;
}

function keepaliveFrame(bootstrap: SessionBootstrap): string {
	return JSON.stringify({
		type: "keepalive",
		sessionId: bootstrap.sessionId,
		token: bootstrap.token,
		protocolVersion: CHAT_PROTOCOL_VERSION,
	});
}

type ConfigWaiter = { key: string; settle(reply: ConfigRelayReply): void };

const CONFIG_ROUND_TRIP_TIMEOUT_MS = 5000;

function stagedAsset(
	bootstrap: SessionBootstrap,
	assetId: string,
	init?: { method: "DELETE" },
): Promise<Response> {
	return fetch(
		`http://127.0.0.1:${bootstrap.port}${CHAT_ASSETS_PATH}/${encodeURIComponent(assetId)}`,
		{
			...init,
			headers: {
				"X-Dg-Session-Id": bootstrap.sessionId,
				"X-Dg-Session-Token": bootstrap.token,
			},
		},
	);
}

const SITE_ALLOW_POPUP = { width: 480, height: 600 };

function pwExtContext({
	bootstrap,
}: {
	bootstrap: SessionBootstrap;
}): Omit<PwExtContext, "storeCredential" | "readCredential"> {
	return {
		sessionId: bootstrap.sessionId,
		agentIdentity: agentDisplayName(bootstrap),
		async fetchAsset(assetId) {
			const response = await stagedAsset(bootstrap, assetId);
			if (!response.ok) throw new Error("the staged file is not available");
			const blob = await response.blob();
			if (blob.size > CHAT_MAX_ASSET_BYTES)
				throw new Error("the staged file is too large");
			return blob;
		},
		async deleteAsset(assetId) {
			await stagedAsset(bootstrap, assetId, { method: "DELETE" });
		},
	};
}

/** Wires the daemon socket and the runtime message routing. */
export function registerDaemonLink(
	options: RegisterDaemonLinkOptions = {},
): {
	client: ChatClient;
	adopt(bootstrap: SessionBootstrap): Promise<void>;
	daemonPort(): Promise<number | undefined>;
	pending(sessionId?: string): RelayRun[];
	siteAllow: SiteAllow;
	allowances: PhiAllowances;
	phiGate: PhiGate;
	lastTabClosed(sessionId: string): void;
	/** Gives a tab that joined an agent's group its dialog shim, network hook and ghost. */
	tabAdopted(tabId: number): void;
} {
	const api = options.browserApi ?? (browser as unknown as ChatBrowserApi);
	const openSocket = options.openSocket ?? defaultOpenSocket;
	const keepaliveIntervalMs =
		options.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;

	const pairingStore =
		options.pairingStore ?? createPairingStore({ storage: api.storage });
	const pages = createPages({ browserApi: api });
	const agentTabs = createAgentTabs({
		browserApi: api as unknown as AgentTabsBrowserApi,
		storage: api.storage as unknown as AgentTabsStorage,
		busy: ({ sessionId }) => dispatcher.pending(sessionId).length > 0,
	});
	const unmaskGrants = createUnmaskGrants({
		storage: api.storage as unknown as AgentTabsStorage,
	});
	const webmcpGrants = createWebMcpGrants({
		storage: api.storage as unknown as AgentTabsStorage,
	});
	const rememberedWebMcpGrants =
		options.rememberedWebMcpGrants ??
		createRememberedWebMcpGrants({
			storage: api.storage as unknown as RememberStorage,
			signer: createWebMcpSigner(),
			nonces: createIdbGrantNonces(),
		});
	const sharedGrants = createSharedGrants({
		storage: api.storage as unknown as AgentTabsStorage,
	});
	const rememberedSiteGrants =
		options.rememberedSiteGrants ??
		createGrantStore({
			storage: api.storage as unknown as RememberStorage,
			storageKey: "siteRemembered",
			kind: "site",
			signer: createWebMcpSigner(),
			nonces: createIdbGrantNonces(undefined, "dg-site-grants"),
		});
	const pwExtApi = api as unknown as PwExtBrowserApi;
	const sessionControl = createSessionControl({ storage: api.storage as unknown as AgentTabsStorage });
	const dgUse = createDgBrowserUse({ storage: api.storage as unknown as AgentTabsStorage });
	const allowances = createPhiAllowances({ storage: api.storage as unknown as AgentTabsStorage });
	const siteAllow = createSiteAllow({
		allowances,
		control: sessionControl,
		always: { signer: createWebMcpSigner(), nonces: createIdbGrantNonces(undefined, "dg-always") },
		storage: api.storage as unknown as AgentTabsStorage,
		windows: popupWindows(api as unknown as PopupWindowApi, SITE_ALLOW_POPUP),
		pageUrl: (path) => api.runtime.getURL(path),
		grants: {
			shared: sharedGrants,
			remembered: rememberedSiteGrants,
			groupKeyOf: (sessionId) => sessionControl.groupKey(sessionId),
		},
	});
	const phiGate = createPhiGate({ siteAllow, allowances, storage: api.storage as unknown as AgentTabsStorage, frames: api as unknown as FramesApi });
	const pwExtRelay = createPwExtHandler({
		browserApi: pwExtApi,
		agentTabs,
		grants: unmaskGrants,
		webmcpGrants,
		rememberedWebMcpGrants,
		sharedGrants,
		control: sessionControl,
		allowances,
		configSites: (pass) => phiGate.configSites(pass),
		listLostSince: phiGate.listLostSince,
		onStop: sendPwExtStop,
		siteAllow,
		dgUse,
	});
	const relayHandlers: {
		[N in RelayFeatureName]: RelayHandler<FeatureNamed<N>>;
	} = {
		inbox: createInboxHandler({
			browserApi: api as unknown as InboxBrowserApi,
		}),
		proto: createProtoHandler({
			gate: phiGate,
			browserApi: api as unknown as ProtoBrowserApi,
		}),
		"pw-ext": pwExtRelay,
		...options.relayHandlers,
	};
	const bootstrapsBySession = new Map<string, PairedBootstrap>();
	function holdBootstrap(bootstrap: PairedBootstrap): void {
		noteSecret(bootstrap.token);
		bootstrapsBySession.set(bootstrap.sessionId, bootstrap);
	}
	const presenceBySession = new Map<string, SessionPresence | undefined>();
	const keepaliveEligible = new Set<string>();
	const configWaiters: ConfigWaiter[] = [];
	const pendingOverwatchOpenCompletions: OverwatchOpenCompletion[] = [];
	let currentSocket: ChatClientSocket | undefined;
	let keepaliveTimer: ReturnType<typeof setInterval> | undefined;

	const dispatcher = createRelayDispatcher({
		features: RELAY_FEATURES,
		handlers: relayHandlers,
		send: (frame) => currentSocket?.send(JSON.stringify(frame)),
		bootstrapFor: (sessionId) => bootstrapsBySession.get(sessionId),
		live(sessionId) {
			const socket = currentSocket;
			const bootstrap = bootstrapsBySession.get(sessionId);
			if (!socket || !bootstrap || !keepaliveEligible.has(sessionId))
				return undefined;
			return () =>
				currentSocket === socket &&
				bootstrapsBySession.get(sessionId) === bootstrap &&
				keepaliveEligible.has(sessionId);
		},
		contextFor: {
			"pw-ext": ({ bootstrap }) => ({
				...pwExtContext({ bootstrap }),
				storeCredential: (entry) => storeCredential(bootstrap, entry),
				readCredential: ((request: { name: string; site: string; check?: true }) => readCredential(bootstrap, request)) as PwExtContext["readCredential"],
			}),
		},
	});

	function stopKeepalive(): void {
		if (keepaliveTimer !== undefined) clearInterval(keepaliveTimer);
		keepaliveTimer = undefined;
		keepaliveEligible.clear();
	}

	function sendKeepalives(): void {
		if (!currentSocket) return;
		for (const sessionId of keepaliveEligible) {
			const bootstrap = bootstrapsBySession.get(sessionId);
			if (bootstrap) currentSocket.send(keepaliveFrame(bootstrap));
		}
	}

	function failPendingConfigRequests(error: string): void {
		for (const waiter of configWaiters.splice(0)) {
			waiter.settle({ key: waiter.key, error });
		}
	}

	function openSocketWithKeepaliveTeardown(url: string): ChatClientSocket {
		const socket = openSocket(url);
		currentSocket = socket;
		const cleanup = () => {
			if (currentSocket !== socket) return;
			currentSocket = undefined;
			dispatcher.cancelSession();
			stopKeepalive();
			failPendingConfigRequests("the daemon connection closed");
		};
		socket.addEventListener("close", cleanup);
		socket.addEventListener("error", cleanup);
		return socket;
	}

	function firstConfirmedBootstrap(): SessionBootstrap | undefined {
		for (const sessionId of keepaliveEligible) {
			const bootstrap = bootstrapsBySession.get(sessionId);
			if (bootstrap) return withoutPin(bootstrap);
		}
		return undefined;
	}

	function sendOverwatchOpenCompletion(
		result: OverwatchOpenCompletion,
		socket = currentSocket,
		bootstrap = firstConfirmedBootstrap(),
	): boolean {
		if (!socket || !bootstrap) return false;
		socket.send(
			JSON.stringify({
				type: "overwatch-open-result",
				sessionId: bootstrap.sessionId,
				token: bootstrap.token,
				protocolVersion: CHAT_PROTOCOL_VERSION,
				...result,
			}),
		);
		return true;
	}

	function flushOverwatchOpenCompletions(): void {
		while (pendingOverwatchOpenCompletions.length > 0) {
			const result = pendingOverwatchOpenCompletions[0];
			if (!result || !sendOverwatchOpenCompletion(result)) return;
			pendingOverwatchOpenCompletions.shift();
		}
	}

	const credentialWaiters = new Map<string, (reply: { ok: boolean; name?: string; error?: string }) => void>();

	/** Sends a captured value straight to the daemon store over the extension socket; the reply carries only the name. */
	function storeCredential(
		bootstrap: SessionBootstrap,
		entry: { site: string; name: string; value: string; meta: Record<string, unknown> },
	): Promise<string> {
		const socket = currentSocket;
		if (!socket) return Promise.reject(new Error("dg daemon is not connected; nothing was saved."));
		const requestId = crypto.randomUUID();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				credentialWaiters.delete(requestId);
				reject(new Error("dg daemon did not confirm the save in time; check dg credentials list."));
			}, CONFIG_ROUND_TRIP_TIMEOUT_MS);
			credentialWaiters.set(requestId, (reply) => {
				clearTimeout(timer);
				credentialWaiters.delete(requestId);
				if (reply.ok && reply.name) resolve(reply.name);
				else reject(new Error(reply.error ?? "dg daemon refused the save; nothing was saved."));
			});
			try {
				socket.send(
					JSON.stringify({
						type: "pw-ext-credential-store",
						sessionId: bootstrap.sessionId,
						token: bootstrap.token,
						protocolVersion: CHAT_PROTOCOL_VERSION,
						requestId,
						...entry,
					}),
				);
			} catch {
				clearTimeout(timer);
				credentialWaiters.delete(requestId);
				reject(new Error("The save could not be sent to dg daemon; nothing was saved."));
			}
		});
	}

	const credentialReadWaiters = new Map<string, (reply: { ok: boolean; value?: string; checked?: true; error?: string }) => void>();

	/** Asks the daemon for one stored pw/ value over the extension socket; the value goes back to the caller only. */
	function readCredential(
		bootstrap: SessionBootstrap,
		request: { name: string; site: string; check?: true },
	): Promise<string | undefined> {
		const socket = currentSocket;
		if (!socket) return Promise.reject(new Error("dg daemon is not connected; nothing was filled."));
		const requestId = crypto.randomUUID();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				credentialReadWaiters.delete(requestId);
				reject(new Error("dg daemon did not answer the credential read in time; nothing was filled."));
			}, CONFIG_ROUND_TRIP_TIMEOUT_MS);
			credentialReadWaiters.set(requestId, (reply) => {
				clearTimeout(timer);
				credentialReadWaiters.delete(requestId);
				if (reply.ok && request.check && reply.checked) resolve(undefined);
				else if (reply.ok && reply.value !== undefined) resolve(reply.value);
				else reject(new Error(reply.error ?? "dg daemon refused the credential read; nothing was filled."));
			});
			try {
				socket.send(
					JSON.stringify({
						type: "pw-ext-credential-read",
						sessionId: bootstrap.sessionId,
						token: bootstrap.token,
						protocolVersion: CHAT_PROTOCOL_VERSION,
						requestId,
						name: request.name,
						site: request.site,
						...(request.check ? { check: true } : {}),
					}),
				);
			} catch {
				clearTimeout(timer);
				credentialReadWaiters.delete(requestId);
				reject(new Error("The credential read could not be sent to dg daemon; nothing was filled."));
			}
		});
	}

	function requestDaemonConfig(
		kind: "config-get" | "config-set",
		key: string,
		value?: string,
	): Promise<ConfigRelayReply> {
		const socket = currentSocket;
		const bootstrap = firstConfirmedBootstrap();
		if (!socket || !bootstrap) {
			return Promise.resolve({
				key,
				error: "no chat session is open — start one to configure this",
			});
		}
		return new Promise((resolve) => {
			let settled = false;
			const waiter: ConfigWaiter = {
				key,
				settle(reply) {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					const idx = configWaiters.indexOf(waiter);
					if (idx !== -1) configWaiters.splice(idx, 1);
					resolve(reply);
				},
			};
			const timer = setTimeout(
				() =>
					waiter.settle({ key, error: "daemon config round trip timed out" }),
				CONFIG_ROUND_TRIP_TIMEOUT_MS,
			);
			configWaiters.push(waiter);
			socket.send(
				JSON.stringify({
					type: kind,
					sessionId: bootstrap.sessionId,
					token: bootstrap.token,
					protocolVersion: CHAT_PROTOCOL_VERSION,
					key,
					...(kind === "config-set" ? { value } : {}),
				}),
			);
		});
	}

	let pinnedDaemonId: string | undefined;
	const adoptingSessions = new Set<string>();

	async function pinDaemon(daemonId: string): Promise<void> {
		pinnedDaemonId = daemonId;
		await api.storage.local
			.set({ [DAEMON_ID_KEY]: daemonId })
			.catch(logStoreError);
	}

	const client = createChatClient({
		openSocket: openSocketWithKeepaliveTeardown,
		validateFrame: validateChatFrame,
		admitPort: async (port) => {
			await ready;
			if (pinnedDaemonId !== undefined) {
				return portHasDaemonId(port, pinnedDaemonId);
			}
			const daemonId = (await fetchDaemonHealth(port))?.daemonId;
			if (daemonId === undefined) return false;
			void pinDaemon(daemonId);
			return true;
		},
		findPort: async () => {
			await ready;
			return pinnedDaemonId === undefined
				? findDaemonPort()
				: findPinnedDaemonPort(pinnedDaemonId);
		},
		link: { onSessionAdopt: (bootstrap) => void adoptPushed(bootstrap) },
		extensionVersion: api.runtime.getManifest?.().version,
		pwExtVerbs: [...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS, ...PW_EXT_WEBMCP_VERBS, ...PW_EXT_DG_VERBS],
		keepaliveIntervalMs,
	});

	function knownTokens(): string[] {
		return [...bootstrapsBySession.values()].map((bootstrap) => bootstrap.token);
	}

	function safeError(error: unknown): string {
		const message = describeError(error);
		return redactSecrets(message, knownTokens());
	}

	function logStoreError(error: unknown): void {
		emitRedacted(
			(line) => console.warn(line),
			`[dg-chat] pairing storage failed: ${describeError(error)}`,
			knownTokens(),
		);
	}

	function logStopReportError(error: unknown): void {
		emitRedacted(
			(line) => console.warn(line),
			`[dg-chat] could not report a Stop to the daemon: ${describeError(error)}`,
			knownTokens(),
		);
	}

	async function revokeGrant(site: string, grant: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }> {
		const { kind, sessionId, tool, scope, groupKey } = grant;
		if (kind === "scoped") {
			if (typeof sessionId !== "string") return { ok: false, error: "Unknown Web MCP grant." };
			await sessionControl.revokeScoped(sessionId, site);
			return { ok: true };
		}
		if (kind === "site") {
			if (scope === "all") await sessionControl.dropSite(site, undefined, () => rememberedSiteGrants.revoke({ scope, site }));
			else if (scope === "group" && typeof groupKey === "string")
				await sessionControl.dropSite(site, groupKey, () => rememberedSiteGrants.revoke({ scope, groupKey, site }));
			else return { ok: false, error: "Unknown Web MCP grant." };
			return { ok: true };
		}
		if (kind === "shared") {
			const { target } = grant;
			if (target === "site") await sessionControl.dropSite(site, undefined, () => sharedGrants.remove({ kind: "site", site }));
			else if (target === "tool" && typeof tool === "string")
				await webmcpGrants.revoking({ site, tool }, () => sharedGrants.remove({ kind: "tool", site, tool }));
			else return { ok: false, error: "Unknown Web MCP grant." };
			return { ok: true };
		}
		if (typeof tool !== "string") return { ok: false, error: "Unknown Web MCP grant." };
		if (kind === "remembered") await webmcpGrants.revoking({ site, tool }, () => rememberedWebMcpGrants.revoke({ site, tool }));
		else if (kind === "session" && typeof sessionId === "string")
			await webmcpGrants.revoke(sessionId, { site, tool }, () => sharedGrants.remove({ kind: "tool", site, tool }, sessionId));
		else return { ok: false, error: "Unknown Web MCP grant." };
		return { ok: true };
	}

	async function answerWebMcpGrants(payload: Record<string, unknown>): Promise<unknown> {
		if (payload.type === MSG.webmcpRevokeAll) {
			siteAllow.revokeAll();
			await Promise.all([
				dgUse.clear(),
				siteAllow.turnOffDgSharedLoginsAlways(),
				allowances.clearAll(),
				webmcpGrants.revoking(undefined, () =>
					sessionControl.dropAllSites(() =>
						Promise.all([webmcpGrants.forgetAll(), rememberedWebMcpGrants.forgetAll(), rememberedSiteGrants.forgetAll(), sharedGrants.clear()]),
					),
				),
			]);
			return { ok: true };
		}
		if (payload.type === MSG.webmcpRevoke) {
			const { site } = (payload.grant ?? {}) as Record<string, unknown>;
			if (typeof site !== "string") return { ok: false, error: "Unknown Web MCP grant." };
			const [revoked, cleared] = await Promise.allSettled([revokeGrant(site, payload.grant as Record<string, unknown>), allowances.clearAll()]);
			if (revoked.status === "rejected") throw revoked.reason;
			if (cleared.status === "rejected") throw cleared.reason;
			return revoked.value;
		}
		const [held, remembered, sites, shared, scoped] = await Promise.all([
			webmcpGrants.list(),
			rememberedWebMcpGrants.list(),
			rememberedSiteGrants.list(),
			sharedGrants.list(),
			sessionControl.listScoped(),
		]);
		const grants: WebMcpGrantView[] = [
			...held.map((grant) => ({ kind: "session" as const, ...grant })),
			...shared.map(({ sessionId, grant: { kind, site, tool, phi } }) => ({
				kind: "shared" as const,
				target: kind,
				sessionId,
				site,
				...(tool === undefined ? {} : { tool }),
				...(phi === true ? { phi } : {}),
			})),
			...remembered.map(({ site, tool, expiresAt }) => ({ kind: "remembered" as const, site, tool, expiresAt })),
			...sites.map(({ scope, groupKey, site, phi, expiresAt }) => ({
				kind: "site" as const,
				scope,
				...(groupKey === undefined ? {} : { groupKey }),
				site,
				phi: phi === true,
				expiresAt,
			})),
			...scoped.map(({ sessionId, site, access, source, expiresAt }) => ({
				kind: "scoped" as const,
				sessionId,
				site,
				access,
				source,
				...(expiresAt === undefined ? {} : { expiresAt }),
			})),
		];
		return { grants } satisfies WebMcpGrantsReply;
	}

	const stopReportedOn = new Map<string, ChatClientSocket>();

	function sendPwExtStop(sessionId: string): void {
		const socket = currentSocket;
		const bootstrap = bootstrapsBySession.get(sessionId);
		if (!socket || !bootstrap || !keepaliveEligible.has(sessionId)) return;
		try {
			socket.send(
				JSON.stringify({
					type: "pw-ext-stop",
					sessionId,
					token: bootstrap.token,
					protocolVersion: CHAT_PROTOCOL_VERSION,
				}),
			);
			stopReportedOn.set(sessionId, socket);
		} catch (error) {
			logStopReportError(error);
		}
	}

	async function reportPendingStops(listed: ReadonlySet<string>): Promise<void> {
		await sessionControl.releaseGone(listed);
		await siteAllow.releaseGone(listed, await returnableGroupKeys(listed)).catch(logCleanupError);
		const stopped = await sessionControl.stoppedIds();
		for (const sessionId of stopReportedOn.keys()) if (!stopped.includes(sessionId)) stopReportedOn.delete(sessionId);
		for (const sessionId of stopped) if (stopReportedOn.get(sessionId) !== currentSocket) sendPwExtStop(sessionId);
	}

	function forgetStoredPairing(sessionId: string): void {
		void pairingStore.remove({ sessionId }).catch(logStoreError);
	}

	const logCleanupError = (error: unknown) =>
		emitRedacted(
			(line) => console.warn(line),
			`[dg-chat] agent tab cleanup failed: ${describeError(error)}`,
			knownTokens(),
		);

	async function returnableGroupKeys(listed: ReadonlySet<string>): Promise<Set<string> | undefined> {
		try {
			const keys = new Set((await agentTabs.listParked()).map((parked) => parked.groupKey));
			for (const sessionId of listed) {
				const groupKey = await sessionControl.phiGroupKey(sessionId);
				if (groupKey === undefined) return undefined;
				keys.add(groupKey);
			}
			return keys;
		} catch {
			return undefined;
		}
	}

	async function pruneParkedGroups(): Promise<void> {
		const pruned = await agentTabs.pruneParked();
		await Promise.allSettled(pruned.flatMap((groupKey) => [sessionControl.dropKeptSites(groupKey), siteAllow.dropGroup(groupKey)]));
	}

	async function closeIdleGroups(): Promise<void> {
		const closed = await agentTabs.closeIdle({ idleMs: GROUP_IDLE_MS });
		await Promise.allSettled(closed.flatMap(({ groupKey, sessionId }) => [sessionControl.dropKeptSites(groupKey), siteAllow.dropGroup(groupKey, sessionId)]));
	}

	async function closeSessionGroup(sessionId: string): Promise<void> {
		const { groupKey } = await agentTabs.closeGroup({ sessionId });
		if (groupKey !== undefined) await Promise.all([sessionControl.dropKeptSites(groupKey), siteAllow.dropGroup(groupKey, sessionId)]);
	}

	const pendingForgets = new Set<Promise<unknown>>();

	/** Keeps the group key of the session, by which the PHI flags of the group are found; it rejects when it cannot. */
	async function keepGroupKey({ sessionId, groupKey, groupLabel }: SessionAdopt["bootstrap"]): Promise<void> {
		if (groupKey === undefined || groupLabel === undefined) return;
		await Promise.allSettled([...pendingForgets]);
		await sessionControl.adoptSites(sessionId, groupKey);
	}

	async function bindGroup(bootstrap: SessionAdopt["bootstrap"]): Promise<boolean> {
		const { sessionId, groupKey, groupLabel } = bootstrap;
		if (groupKey === undefined || groupLabel === undefined) return false;
		const tabIds = await agentTabs.bind({
			sessionId,
			agentIdentity: agentDisplayName(bootstrap),
			groupKey,
			groupLabel,
		});
		pwExtRelay.adopted(tabIds);
		return true;
	}

	async function unbindGroup(sessionId: string): Promise<void> {
		await agentTabs.forget({ sessionId });
		await sessionControl.forget(sessionId);
	}

	function forgetAgentTabs(sessionId: string): void {
		const cleared = allowances.clearAll().catch(logCleanupError);
		const pending: Promise<unknown> = closeSessionGroup(sessionId)
			.catch(logCleanupError)
			.then(() => Promise.all([cleared, runAgentTabCleanups(sessionId)]))
			.finally(() => pendingForgets.delete(pending));
		pendingForgets.add(pending);
	}

	function runAgentTabCleanups(sessionId: string): Promise<unknown> {
		const cleanups = [
			() =>
				forgetAgentTabsAndShims({
					browserApi: pwExtApi,
					storage: api.storage as unknown as AgentTabsStorage,
					agentTabs,
					sessionId,
					capture: pwExtRelay.captureRule,
				}),
			() => unmaskGrants.forget(sessionId),
			() => webmcpGrants.forget(sessionId),
			() => sharedGrants.forget(sessionId),
			() => sessionControl.forget(sessionId),
			() => siteAllow.forget(sessionId),
			() => closeApprovalSession(sessionId),
			() => pwExtRelay.forget(sessionId),
		].map((cleanup) => Promise.resolve().then(cleanup).catch(logCleanupError));
		return Promise.allSettled(cleanups);
	}

	async function daemonPort(): Promise<number | undefined> {
		await ready;
		const daemonId = pinnedDaemonId;
		if (daemonId === undefined) return findDaemonPort();
		const hinted =
			firstConfirmedBootstrap()?.port ??
			[...bootstrapsBySession.values()][0]?.port;
		if (hinted !== undefined && (await portHasDaemonId(hinted, daemonId))) {
			return hinted;
		}
		return findPinnedDaemonPort(daemonId);
	}

	async function pinToDaemon(bootstrap: SessionBootstrap): Promise<PairedBootstrap> {
		const daemonId = (await fetchDaemonHealth(bootstrap.port))?.daemonId;
		if (daemonId === undefined) {
			throw new Error("The daemon at this port did not identify itself.");
		}
		await ready;
		if (pinnedDaemonId !== undefined && pinnedDaemonId !== daemonId) {
			throw new Error("This agent belongs to a different daemon than your other pairings.");
		}
		if (pinnedDaemonId === undefined) void pinDaemon(daemonId);
		return { ...bootstrap, daemonId };
	}

	function holdAndConnect(bootstrap: PairedBootstrap): void {
		holdBootstrap(bootstrap);
		client.connect(bootstrap);
		broadcastPairingStatus();
	}

	async function adopt(bootstrap: SessionBootstrap): Promise<void> {
		const checked = asSessionBootstrap(bootstrap);
		if (!checked) throw new Error("The pairing bootstrap is not valid.");
		holdAndConnect(await pinToDaemon(checked));
	}

	async function adoptPushed(bootstrap: SessionAdopt["bootstrap"]): Promise<void> {
		await ready;
		const { sessionId } = bootstrap;
		if (
			bootstrap.daemonId !== pinnedDaemonId ||
			bootstrapsBySession.has(sessionId) ||
			adoptingSessions.has(sessionId)
		) {
			return;
		}
		adoptingSessions.add(sessionId);
		try {
			if (await pairingStore.isDismissed({ sessionId })) return;
			const ended = (await sessionControl.stopped(sessionId)) && (await sessionControl.endedBy(sessionId)) === "last-tab";
			if (!ended) await keepGroupKey(bootstrap);
			const bound =
				!ended &&
				(await bindGroup(bootstrap).catch((error: unknown) => {
					logStoreError(error);
					return true;
				}));
			try {
				await adopt(withoutPin(bootstrap));
			} catch (error) {
				if (bound) await unbindGroup(sessionId).catch(logStoreError);
				throw error;
			}
		} catch (error) {
			logStoreError(error);
		} finally {
			adoptingSessions.delete(sessionId);
		}
	}

	async function changedDaemonId(): Promise<string | undefined> {
		if (
			pinnedDaemonId === undefined ||
			client.getConnectionState() === "connected"
		) {
			return undefined;
		}
		if ((await findPinnedDaemonPort(pinnedDaemonId)) !== undefined) return undefined;
		const port = await findDaemonPort();
		return port === undefined ? undefined : (await fetchDaemonHealth(port))?.daemonId;
	}

	async function trustLiveDaemon(
		shown: unknown,
	): Promise<{ ok: true } | { ok: false; error: string }> {
		const port = await findDaemonPort();
		const daemonId =
			port === undefined ? undefined : (await fetchDaemonHealth(port))?.daemonId;
		if (port === undefined || daemonId === undefined) {
			return { ok: false, error: DAEMON_UNREACHABLE };
		}
		if (typeof shown !== "string" || shown === "" || shown !== daemonId) {
			return { ok: false, error: DAEMON_CHANGED_AGAIN };
		}
		await pinDaemon(daemonId);
		for (const held of [...bootstrapsBySession.values()]) {
			if (held.daemonId === daemonId) continue;
			client.forgetSession(held.sessionId);
			bootstrapsBySession.delete(held.sessionId);
			presenceBySession.delete(held.sessionId);
			keepaliveEligible.delete(held.sessionId);
			dispatcher.cancelSession(held.sessionId);
			forgetStoredPairing(held.sessionId);
			forgetAgentTabs(held.sessionId);
		}
		client.openLink?.(port);
		broadcastPairingStatus();
		return { ok: true };
	}

	async function openChat(
		sessionId: unknown,
	): Promise<{ ok: true } | { ok: false; error: string }> {
		const bootstrap =
			typeof sessionId === "string"
				? bootstrapsBySession.get(sessionId)
				: undefined;
		if (!bootstrap) return { ok: false, error: "This agent is not paired." };
		const verifiedPort = await daemonPort();
		if (verifiedPort === undefined) {
			return { ok: false, error: DAEMON_UNREACHABLE };
		}
		const live =
			client.getConnectionState() === "connected" ? client.getPort?.() : undefined;
		const port = live ?? verifiedPort;
		const url = await codedPageUrl({
			port,
			path: "/chat",
			bootstrap: withoutPin(bootstrap),
		});
		await openLocalPage(api, {
			url,
			query: { url: `http://127.0.0.1:${port}/chat*` },
		});
		return { ok: true };
	}

	function pairingStatus() {
		const state = client.getConnectionState();
		const sessions: PairingSession[] = [...bootstrapsBySession.values()].map(
			(bootstrap) => ({
				sessionId: bootstrap.sessionId,
				agentIdentity: agentDisplayName(bootstrap),
				connected: state === "connected" && keepaliveEligible.has(bootstrap.sessionId),
				presence: presenceBySession.get(bootstrap.sessionId),
				runs: dispatcher.pending(bootstrap.sessionId),
			}),
		);
		return {
			state,
			connected: sessions.some((session) => session.connected),
			sessions,
		};
	}

	function broadcastPairingStatus(detail?: string): void {
		void api.runtime
			.sendMessage({
				type: MSG.connection,
				...pairingStatus(),
				...(detail ? { detail } : {}),
			})
			.catch(() => {});
	}

	let linkRetryArmed = false;
	function syncLinkRetryAlarm(state: ReturnType<ChatClient["getConnectionState"]>): void {
		if (!api.alarms) return;
		if (state === "connected") {
			if (!linkRetryArmed) return;
			linkRetryArmed = false;
			void Promise.resolve(api.alarms.clear(LINK_RETRY_ALARM)).catch(() => {});
		} else if (!linkRetryArmed) {
			linkRetryArmed = true;
			api.alarms.create(LINK_RETRY_ALARM, {
				periodInMinutes: LINK_RETRY_PERIOD_MINUTES,
			});
		}
	}

	client.onConnectionChange((state, detail) => {
		syncLinkRetryAlarm(state);
		broadcastPairingStatus(detail);
	});

	client.onFrame((frame) => {
		if (dispatcher.dispatch(frame)) return;
		if (frame.type === "pw-ext-credential-value") {
			credentialReadWaiters.get(frame.requestId)?.({
				ok: frame.ok,
				...(frame.value === undefined ? {} : { value: frame.value }),
				...(frame.checked ? { checked: true as const } : {}),
				...(frame.error === undefined ? {} : { error: frame.error }),
			});
			return;
		}
		if (frame.type === "phi-sites") {
			if (bootstrapsBySession.has(frame.sessionId))
				void phiGate.noteConfigList({ sites: frame.sites, readable: frame.readable }).catch(logStoreError);
			return;
		}
		if (frame.type === "pw-ext-credential-stored") {
			credentialWaiters.get(frame.requestId)?.({
				ok: frame.ok,
				...(frame.name === undefined ? {} : { name: frame.name }),
				...(frame.error === undefined ? {} : { error: frame.error }),
			});
			return;
		}
		if (frame.type === "error" && handshakeOutcome(frame) === "drop") {
			client.forgetSession(frame.sessionId);
			bootstrapsBySession.delete(frame.sessionId);
			dispatcher.cancelSession(frame.sessionId);
			keepaliveEligible.delete(frame.sessionId);
			presenceBySession.delete(frame.sessionId);
			if (frame.code === "invalid-session") {
				forgetStoredPairing(frame.sessionId);
				forgetAgentTabs(frame.sessionId);
			}
			if (keepaliveEligible.size === 0) stopKeepalive();
			broadcastPairingStatus();
		}
		const requestSocket = currentSocket;
		const confirmedBootstrap = firstConfirmedBootstrap();
		const livePort = client.getPort?.();
		const requestBootstrap =
			confirmedBootstrap && livePort !== undefined
				? { ...confirmedBootstrap, port: livePort }
				: confirmedBootstrap;
		pages.onFrame(frame, {
			bootstrap: requestBootstrap,
			sendCompletion(result) {
				if (
					currentSocket === requestSocket &&
					sendOverwatchOpenCompletion(result, requestSocket, requestBootstrap)
				) {
					return;
				}
				pendingOverwatchOpenCompletions.push(result);
				flushOverwatchOpenCompletions();
			},
		});
		if (frame.type === "config-result") {
			configWaiters
				.find((w) => w.key === frame.key)
				?.settle({ key: frame.key, value: frame.value, error: frame.error });
			return;
		}
		if (frame.type === "session-closed") {
			void pairingStore
				.release({ sessionId: frame.sessionId })
				.catch(logStoreError);
		}
		if (frame.type === "session-closed" || frame.type === "session-disconnected") {
			bootstrapsBySession.delete(frame.sessionId);
			presenceBySession.delete(frame.sessionId);
			dispatcher.cancelSession(frame.sessionId);
			keepaliveEligible.delete(frame.sessionId);
			forgetStoredPairing(frame.sessionId);
			forgetAgentTabs(frame.sessionId);
			if (keepaliveEligible.size === 0) stopKeepalive();
			broadcastPairingStatus();
			return;
		}
		if (frame.type !== "session-list") return;
		void reportPendingStops(new Set(frame.sessions.map(({ sessionId }) => sessionId))).catch(logStopReportError);
		const presenceChanged = frame.sessions.some(
			({ sessionId, presence }) =>
				bootstrapsBySession.has(sessionId) &&
				presenceBySession.get(sessionId) !== presence,
		);
		for (const { sessionId, presence } of frame.sessions) {
			if (bootstrapsBySession.has(sessionId)) {
				presenceBySession.set(sessionId, presence);
			}
		}
		if (presenceChanged) broadcastPairingStatus();
		const sessionId = frame.sessionId;
		const bootstrap = bootstrapsBySession.get(sessionId);
		if (!bootstrap || keepaliveEligible.has(sessionId)) return;
		keepaliveEligible.add(sessionId);
		void pairingStore.put(bootstrap).catch(logStoreError);
		broadcastPairingStatus();
		currentSocket?.send(keepaliveFrame(bootstrap));
		flushOverwatchOpenCompletions();
		if (keepaliveTimer === undefined) {
			keepaliveTimer = setInterval(sendKeepalives, keepaliveIntervalMs);
		}
	});

	const ready = (async () => {
		const stored = await pairingStore.list();
		const kept = (await api.storage.local.get(DAEMON_ID_KEY))?.[DAEMON_ID_KEY];
		const daemonId =
			typeof kept === "string" && kept.length > 0 ? kept : stored[0]?.daemonId;
		if (daemonId === undefined) return;
		if (daemonId === kept) pinnedDaemonId = daemonId;
		else void pinDaemon(daemonId);
		for (const bootstrap of stored) {
			if (bootstrap.daemonId !== daemonId) continue;
			if (bootstrapsBySession.has(bootstrap.sessionId)) continue;
			holdBootstrap(bootstrap);
			client.connect(bootstrap);
		}
	})().catch(logStoreError);

	async function startLink(): Promise<void> {
		await ready;
		if (client.getPort?.() !== undefined) return;
		const port = await daemonPort();
		if (client.getPort?.() !== undefined) return;
		client.openLink?.(port ?? CHAT_DEFAULT_PORT);
	}
	void startLink();
	syncLinkRetryAlarm(client.getConnectionState());
	const alarmApi = api.alarms;
	if (alarmApi?.get)
		void alarmApi
			.get(GROUP_PRUNE_ALARM)
			.then((existing) => {
				if (!existing) alarmApi.create(GROUP_PRUNE_ALARM, { periodInMinutes: GROUP_PRUNE_PERIOD_MINUTES });
			})
			.catch(logCleanupError);
	if (alarmApi?.get)
		void alarmApi
			.get(GROUP_IDLE_ALARM)
			.then((existing) => {
				if (!existing) alarmApi.create(GROUP_IDLE_ALARM, { periodInMinutes: GROUP_IDLE_PERIOD_MINUTES });
			})
			.catch(logCleanupError);
	api.alarms?.onAlarm.addListener((alarm) => {
		if (alarm.name === GROUP_IDLE_ALARM) {
			void closeIdleGroups().catch(logCleanupError);
			return;
		}
		if (alarm.name === GROUP_PRUNE_ALARM) {
			void pruneParkedGroups().catch(logCleanupError);
			return;
		}
		if (alarm.name !== LINK_RETRY_ALARM) return;
		if (client.getConnectionState() === "connected") return;
		void (async () => {
			await ready;
			const port = await daemonPort();
			client.openLink?.(port ?? CHAT_DEFAULT_PORT);
		})();
	});
	const wakeWorker = () => void ready;
	api.runtime.onStartup?.addListener(wakeWorker);
	api.runtime.onInstalled?.addListener(wakeWorker);

	api.runtime.onMessage.addListener((message, sender, sendResponse) => {
		if (typeof message !== "object" || message === null) return undefined;
		if ((message as { type?: unknown }).type === PW_EXT_STOP_MESSAGE) {
			const from = sender as { id?: unknown; tab?: { id?: unknown } } | null;
			const tabId = from?.tab?.id;
			const stopper = relayHandlers["pw-ext"] as Partial<Pick<typeof pwExtRelay, "stopTab">>;
			if (api.runtime.id !== undefined && from?.id === api.runtime.id && typeof tabId === "number")
				void stopper.stopTab?.(tabId).catch((error: unknown) =>
					emitRedacted((line) => console.warn(line), `[dg-chat] pw --ext stop failed: ${describeError(error)}`),
				);
			return undefined;
		}
		if (!isExtensionPageSender(sender, api.runtime.getURL(""))) return undefined;
		const payload = message as Record<string, unknown>;
		try {
			switch (payload.type) {
				case MSG.connectionRequest:
					void ready
						.then(changedDaemonId)
						.then((daemonId) =>
							sendResponse({
								...pairingStatus(),
								daemonChanged: daemonId !== undefined,
								...(daemonId === undefined ? {} : { daemonId }),
							}),
						);
					return true;
				case MSG.trustDaemon:
					if (!isPopupSender(sender, api.runtime.getURL(""))) return undefined;
					void trustLiveDaemon((payload as { daemonId?: unknown }).daemonId).then(sendResponse, (error: unknown) =>
						sendResponse({ ok: false, error: safeError(error) }),
					);
					return true;
				case MSG.connectionRetry: {
					void (async () => {
						const port = await daemonPort();
						if (port === undefined) {
							sendResponse({ ok: false, error: DAEMON_UNREACHABLE });
							return;
						}
						for (const bootstrap of bootstrapsBySession.values()) {
							const next = { ...bootstrap, port };
							holdBootstrap(next);
							client.connect(next);
							if (keepaliveEligible.has(bootstrap.sessionId)) {
								void pairingStore.put(next).catch(logStoreError);
							}
						}
						client.retryNow();
						broadcastPairingStatus();
						sendResponse({ ok: true, state: client.getConnectionState() });
					})();
					return true;
				}
				case MSG.openChat:
					if (!isPopupSender(sender, api.runtime.getURL(""))) return undefined;
					void openChat(payload.sessionId).then(sendResponse, (error: unknown) =>
						sendResponse({ ok: false, error: safeError(error) }),
					);
					return true;
				case MSG.sessionDisconnect: {
					if (!isPopupSender(sender, api.runtime.getURL(""))) return undefined;
					if (
						typeof payload.sessionId !== "string" ||
						!bootstrapsBySession.has(payload.sessionId)
					) {
						sendResponse({ ok: false });
						return undefined;
					}
					const sessionId = payload.sessionId;
					void (async () => {
						try {
							await client.disconnectSession(sessionId);
						} catch {
							client.forgetSession(sessionId);
						}
						dispatcher.cancelSession(sessionId);
						const removal = Promise.all([
							pairingStore.remove({ sessionId }),
							pairingStore.dismiss({ sessionId }),
						]);
						forgetAgentTabs(sessionId);
						await dgUse.remove(sessionId).catch(() => undefined);
						bootstrapsBySession.delete(sessionId);
						presenceBySession.delete(sessionId);
						keepaliveEligible.delete(sessionId);
						if (keepaliveEligible.size === 0) stopKeepalive();
						broadcastPairingStatus();
						try {
							await removal;
							sendResponse({ ok: true });
						} catch (error) {
							logStoreError(error);
							sendResponse({ ok: false });
						}
					})();
					return true;
				}
				case MSG.pwExtStop: {
					if (
						!isOwnPageSender(sender, api.runtime.id, api.runtime.getURL("popup.html")) ||
						typeof payload.sessionId !== "string"
					)
						return undefined;
					const sessionId = payload.sessionId;
					const stopper = relayHandlers["pw-ext"] as Partial<Pick<typeof pwExtRelay, "stop">>;
					void (async () => {
						const held = await agentSessionIds({ storage: api.storage as unknown as AgentTabsStorage });
						if (!stopper.stop || !(held.has(sessionId) || (await dgUse.has(sessionId)))) return { ok: false, error: NOT_DRIVING };
						await stopper.stop(sessionId);
						return { ok: true };
					})().then(sendResponse, (error: unknown) =>
						sendResponse({ ok: false, error: safeError(error) }),
					);
					return true;
				}
				case DG_BROWSER_MSG.use: {
					if (!isOwnPageSender(sender, api.runtime.id, api.runtime.getURL("popup.html"))) return undefined;
					void dgUse.list().then(
						(sessions) => sendResponse({ ok: true, sessions }),
						(error: unknown) => sendResponse({ ok: false, error: safeError(error) }),
					);
					return true;
				}
				case DG_BROWSER_MSG.always: {
					if (!isOwnPageSender(sender, api.runtime.id, api.runtime.getURL("options.html"))) return undefined;
					void (async () => {
						if (payload.turnOff === true) {
							await siteAllow.turnOffDgSharedLoginsAlways();
							await dgUse.removeAlways();
						}
						return { ok: true, on: await siteAllow.dgSharedLoginsAlways() };
					})().then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: safeError(error) }));
					return true;
				}
				case MSG.agentGroupClose: {
					if (
						!isOwnPageSender(sender, api.runtime.id, api.runtime.getURL("popup.html")) ||
						typeof payload.groupKey !== "string"
					)
						return undefined;
					const groupKey = payload.groupKey;
					void (async () => {
						const { removed } = await agentTabs.closeParked({ groupKey });
						if (removed) await Promise.all([sessionControl.dropKeptSites(groupKey), siteAllow.dropGroup(groupKey)]);
						return { ok: true };
					})().then(sendResponse, (error: unknown) =>
						sendResponse({ ok: false, error: safeError(error) }),
					);
					return true;
				}
				case MSG.webmcpGrantsRequest:
				case MSG.webmcpRevoke:
				case MSG.webmcpRevokeAll: {
					if (
						!isOwnPageSender(sender, api.runtime.id, api.runtime.getURL("popup.html")) &&
						!isOwnPageSender(sender, api.runtime.id, api.runtime.getURL("options.html"))
					)
						return undefined;
					void answerWebMcpGrants(payload).then(sendResponse, (error: unknown) =>
						sendResponse({ ok: false, error: safeError(error) }),
					);
					return true;
				}
				case MSG.sessionClose:
					if (typeof payload.sessionId !== "string") return undefined;
					client.closeSession(payload.sessionId);
					sendResponse({ ok: true });
					return undefined;
				case MSG.configRequest: {
					const kind = payload.request;
					if (kind !== "config-get" && kind !== "config-set") return undefined;
					if (typeof payload.key !== "string" || payload.key.length === 0) {
						return undefined;
					}
					if (kind === "config-set" && typeof payload.value !== "string") {
						return undefined;
					}
					void requestDaemonConfig(
						kind,
						payload.key,
						typeof payload.value === "string" ? payload.value : undefined,
					).then(sendResponse);
					return true;
				}
				default:
					return undefined;
			}
		} catch (error) {
			sendResponse({
				ok: false,
				error: safeError(error),
			});
		}
		return undefined;
	});

	function lastTabClosed(sessionId: string): void {
		const ender = relayHandlers["pw-ext"] as Partial<Pick<typeof pwExtRelay, "endForLastTab">>;
		void ender.endForLastTab?.(sessionId).catch((error: unknown) =>
			emitRedacted((line) => console.warn(line), `[dg-chat] pw --ext last-tab end failed: ${describeError(error)}`),
		);
	}

	return {
		client,
		adopt,
		daemonPort,
		pending: dispatcher.pending,
		siteAllow,
		allowances,
		phiGate,
		lastTabClosed,
		tabAdopted: (tabId) => pwExtRelay.adopted([tabId]),
	};
}
