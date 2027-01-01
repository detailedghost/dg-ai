import { describeError } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import { type GrantAnswer, type GrantLookup, type GrantStore, parseGrantAnswer, type SharedGrants } from "./grant-store";
import { createOpenQuestions } from "./open-questions";
import { isOwnPageSender } from "./popup-sender";
import type { GrantNonces } from "./webmcp-grant-nonces";
import type { WebMcpSigner } from "./webmcp-signing";
import type { SessionControl } from "./session-control";
import { phiKeysOf, phiSiteKey, siteOf } from "./site-key";
import { STOP_TTL_MS } from "./session-control";
import type { PhiAllowances } from "./phi-allowance";

/** named is how the agent's refusal calls the site; marked is set on the request the page reads when the person already flagged the site as PHI; readable names the addresses of the site with an Everything allowance; groupAvailable is set on the request the page reads: false means this session for 30 days cannot be kept. */
export type SiteAllowRequest = { sessionId: string; siteKey: string; named?: string; groupAvailable?: boolean; marked?: boolean; readable?: string[]; need?: "full" };
/** deny is a Deny click; closed, timeout and unopened say why no click came. */
export type SiteAllowOutcome = "allow" | "deny" | "closed" | "timeout" | "unopened";
/** reason is the person's typed note on a Deny; access is set only on an allow that grants read-only. */
export type SiteAllowAnswer = { answer: SiteAllowOutcome; reason?: string; access?: "read" };

/** One pass over several addresses; it holds the PHI flags and the grants, so they are read and verified once. A later pass needs a new one. */
/** The PHI list that the storage holds. readable is undefined while it holds no complete list. */
export type StoredPhiList = { readable: boolean | undefined; sites: string[]; keys: string[] };

/** The storage reads that one check shares. */
export type CapturePass = { list?: Promise<StoredPhiList>; flags?: Promise<string[]>; remembered?: Promise<GrantLookup>; shared?: ReturnType<SharedGrants["read"]> };

export type SiteGrantLookup = {
	shared: SharedGrants;
	remembered: GrantStore;
	groupKeyOf(sessionId: string): Promise<string | undefined>;
};

/** The question for dg's own browser: kind allow asks about a listed entry, kind login asks about a shared login. The page builds its text from this, not from a flag that an agent sets. */
export type DgSiteRequest = {
	browser: "dg";
	kind: "allow" | "login";
	sessionId: string;
	agent: string;
	id: string;
	siteKey: string;
	browserSession: string;
	site?: string;
};
export type PromptRequest = SiteAllowRequest | DgSiteRequest;
/** held: no popup, the person said no a short time ago. busy: joined another asker's popup. canceled: the asker went away, so no answer and no hold. */
export type DgSiteOutcome = SiteAllowOutcome | "held" | "busy" | "always" | "canceled";

/** Most dg browser questions open at once; each further one gets the busy refusal and no hold. */
export const DG_OPEN_MAX = 3;
const ALWAYS_BINDING = { site: "dg-browser", tool: "shared-logins-always" } as const;
const alwaysBytes = (nonce: string): Uint8Array => new TextEncoder().encode(`dg-always:v1:${nonce}`);

export const DG_HOLD_MS = 10 * 60_000;
export const DG_ALWAYS_KEY = "dgSharedLoginsAlways";
const DG_HOLD_PREFIX = "dgSiteHold:";

export const SITE_ALLOW_TIMEOUT_MS = 60_000;
export const SITE_ALLOW_PAGE = "/site-allow.html";
export const SITE_ALLOW_MSG = {
	get: "dg-site-allow:get",
	answer: "dg-site-allow:answer",
} as const;

const PHI_PREFIX = "agentWindowPhi:";
const CAPTURE_MARK_PREFIX = "phiCaptureMark:";
const captureMarkKey = (siteKey: string) => `${CAPTURE_MARK_PREFIX}${phiSiteKey(siteKey)}`;
const PHI_VERBS = "page data verbs (snapshot, screenshot, selection, console, count, network, storage, fetch, call, tools, eval, dialog)";

export class PhiCaptureRefusedError extends Error {
	constructor(site: string, source: "session" | "config" | "marked" = "session") {
		super(
			source === "config"
				? `${site} is listed in [pw] phi_sites in config.toml; ${PHI_VERBS} are refused there.`
				: source === "marked"
					? `${site} was flagged as PHI by the person; ${PHI_VERBS} are refused there in every session until the browser restarts.`
					: `${site} is flagged as PHI for this session; ${PHI_VERBS} are refused there.`,
		);
	}
}

export type SiteAllowWindows = {
	open(url: string): Promise<number | undefined>;
	close(windowId: number): Promise<void>;
	onRemoved(listener: (windowId: number) => void): void;
};

type Decision = {
	answer: SiteAllowOutcome;
	always?: boolean;
	phi: boolean;
	scope: GrantAnswer["scope"];
	remember: boolean;
	reason?: string;
	access?: "read";
};

type Pending = {
	request: PromptRequest;
	resolve(decision: Pick<Decision, "answer"> & Partial<Decision>): void;
	windowId?: number;
};

const phiPrefix = (sessionId: string) => `${PHI_PREFIX}${sessionId}:`;
const phiKey = (sessionId: string, siteKey: string) => `${phiPrefix(sessionId)}${phiSiteKey(siteKey)}`;
const GROUP_PHI_PREFIX = "agentGroupPhi:";
const groupPhiPrefix = (groupKey: string) => `${GROUP_PHI_PREFIX}${groupKey}:`;
const groupPhiKey = (groupKey: string, siteKey: string) => `${groupPhiPrefix(groupKey)}${phiSiteKey(siteKey)}`;
const FLAGGED_SITE = /:(https?:\/\/[^/]*)$/;
const flaggedSite = (flag: string) => FLAGGED_SITE.exec(flag)?.[1] ?? "";
const groupKeyOf = (flag: string) => flag.slice(GROUP_PHI_PREFIX.length).replace(FLAGGED_SITE, "");
const stampedAt = (held: unknown): number | undefined => {
	const at = (held as { at?: unknown } | null | undefined)?.at;
	return typeof at === "number" && Number.isFinite(at) ? at : undefined;
};

/** Asks the person to allow each new site per session before the agent opens it. */
export function createSiteAllow({
	control,
	storage,
	windows,
	pageUrl,
	grants,
	allowances,
	timeoutMs = SITE_ALLOW_TIMEOUT_MS,
	always,
	newId = () => crypto.randomUUID(),
	now = () => Date.now(),
}: {
	control: Pick<SessionControl, "allowed" | "allow" | "removeSite" | "phiGroupKey" | "groupHeld" | "revokeMark" | "grantScoped" | "revokeScoped">;
	storage: Pick<AgentTabsStorage, "session" | "local">;
	windows: SiteAllowWindows;
	pageUrl(path: string): string;
	grants?: SiteGrantLookup;
	allowances?: Pick<PhiAllowances, "all">;
	timeoutMs?: number;
	always?: { signer: WebMcpSigner; nonces: GrantNonces };
	newId?: () => string;
	now?: () => number;
}) {
	const pending = new Map<string, Pending>();
	let admitting: Promise<unknown> = Promise.resolve();
	const asking = createOpenQuestions<SiteAllowAnswer>();
	const epochs = new Map<string, number>();
	let revokedAll = 0;
	const epochOf = (sessionId: string) => (epochs.get(sessionId) ?? 0) + revokedAll;

	windows.onRemoved((windowId) => {
		for (const entry of pending.values()) if (entry.windowId === windowId) entry.resolve({ answer: "closed" });
	});

	function prompt(request: PromptRequest, signal?: AbortSignal): Promise<Decision> {
		const id = newId();
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				console.warn(
					`[dg-ai-extension] site allow prompt timed out after ${timeoutMs} ms; window ${entry.windowId ?? "never opened"}`,
				);
				entry.resolve({ answer: "timeout" });
			}, timeoutMs);
			const entry: Pending = {
				request,
				resolve({ answer, always = false, phi = false, scope = "session", remember = false, reason, access }) {
					if (pending.get(id) !== entry) return;
					pending.delete(id);
					clearTimeout(timer);
					const allowed = answer === "allow";
					resolve({
						answer,
						always: allowed && always,
						phi: allowed && phi,
						scope: allowed ? scope : "session",
						remember: allowed && remember,
						...(answer === "deny" && reason !== undefined ? { reason } : {}),
						...(allowed && access === "read" ? { access } : {}),
					});
					if (entry.windowId !== undefined) void windows.close(entry.windowId).catch(() => undefined);
				},
			};
			pending.set(id, entry);
			const cancel = () => entry.resolve({ answer: "closed" });
			if (signal?.aborted) return cancel();
			signal?.addEventListener("abort", cancel, { once: true });
			windows
				.open(pageUrl(`${SITE_ALLOW_PAGE}?id=${encodeURIComponent(id)}`))
				.then((windowId) => {
					if (windowId === undefined) entry.resolve({ answer: "unopened" });
					else if (pending.get(id) === entry) entry.windowId = windowId;
					else void windows.close(windowId).catch(() => undefined);
				})
				.catch((error: unknown) => {
					console.warn("[dg-ai-extension] site allow window failed", describeError(error));
					entry.resolve({ answer: "unopened" });
				});
		});
	}

	async function flagKeys(): Promise<string[]> {
		const held = [
			...Object.entries(await storage.session.get(null)),
			...Object.entries((await storage.local?.get(null)) ?? {}),
		];
		return held.flatMap(([key, value]) =>
			value !== undefined && value !== false && (key.startsWith(PHI_PREFIX) || key.startsWith(GROUP_PHI_PREFIX)) ? [key] : [],
		);
	}

	/** Site keys the person flagged as PHI in this session, or in the tab group it belongs to. */
	async function phiSites(sessionId: string, pass: CapturePass = {}): Promise<string[]> {
		const groupKey = storage.local ? await control.phiGroupKey(sessionId) : undefined;
		const prefixes = [phiPrefix(sessionId), ...(groupKey === undefined ? [] : [groupPhiPrefix(groupKey)])];
		pass.flags ??= flagKeys();
		const sites = (await pass.flags).flatMap((key) => prefixes.filter((prefix) => key.startsWith(prefix)).map((prefix) => phiSiteKey(key.slice(prefix.length))));
		return [...new Set(sites)];
	}

	async function isFlagged(sessionId: string, siteKey: string, pass?: CapturePass): Promise<boolean> {
		return (await phiSites(sessionId, pass)).includes(phiSiteKey(siteKey));
	}

	const markListeners = new Set<() => void>();

	/** The marks of this worker. They count at once, whatever the storage does. */
	const markedHere = new Set<string>();

	async function captureMarked(siteKey: string): Promise<boolean> {
		if (markedHere.has(phiSiteKey(siteKey))) return true;
		const key = captureMarkKey(siteKey);
		if ((await storage.session.get(key))[key] === true) return true;
		if ((await storage.local?.get(key))?.[key] !== true) return false;
		await storage.session.set({ [key]: true }).then(() => storage.local?.remove(key)).catch(() => undefined);
		return true;
	}

	/** Marks the site for every session. When storage.session takes no change, storage.local keeps the mark for the next worker, which moves it back. */
	async function markCapture(siteKey: string): Promise<void> {
		const key = captureMarkKey(siteKey);
		if (!markedHere.has(phiSiteKey(siteKey))) {
			markedHere.add(phiSiteKey(siteKey));
			for (const listener of markListeners) listener();
		}
		try {
			await storage.session.set({ [key]: true });
		} catch (error) {
			await storage.local?.set({ [key]: true });
			throw error;
		}
	}

	async function mark(sessionId: string, siteKey: string): Promise<void> {
		const flag = phiKey(sessionId, siteKey);
		await markCapture(siteKey);
		await storage.session.set({ [flag]: true });
		if (!storage.local) return;
		await storage.local.set({ [flag]: { at: now() } });
		const groupKey = await control.phiGroupKey(sessionId);
		if (groupKey !== undefined) await storage.local.set({ [groupPhiKey(groupKey, siteKey)]: { at: now() } });
	}

	async function unmark(sessionId: string, siteKey: string): Promise<void> {
		const flag = phiKey(sessionId, siteKey);
		await storage.session.remove(flag);
		if (!storage.local) return;
		await storage.local.remove(flag);
		const groupKey = await control.phiGroupKey(sessionId);
		if (groupKey !== undefined) await storage.local.remove(groupPhiKey(groupKey, siteKey));
	}

	/** One admission at a time, so a failed one takes back only the group flag that it wrote. */
	function admit(sessionId: string, siteKey: string, phi: boolean, stale: () => boolean): Promise<SiteAllowOutcome> {
		const admitted = admitting.then(() => admitNow(sessionId, siteKey, phi, stale));
		admitting = admitted.catch(() => undefined);
		return admitted;
	}

	async function admitNow(sessionId: string, siteKey: string, phi: boolean, stale: () => boolean): Promise<SiteAllowOutcome> {
		if (stale()) return "closed";
		const flagged = phi && (await isFlagged(sessionId, siteKey));
		if (phi) await mark(sessionId, siteKey);
		let allowed = false;
		try {
			if (stale()) return "closed";
			await control.allow(sessionId, siteKey, stale);
			allowed = await control.allowed(sessionId, siteKey);
			if (allowed && stale()) {
				await control.removeSite(sessionId, siteKey);
				allowed = false;
				return "closed";
			}
		} finally {
			if (!allowed && phi && !flagged) await unmark(sessionId, siteKey);
		}
		if (allowed) return "allow";
		return stale() ? "closed" : "deny";
	}

	async function admitRead(sessionId: string, siteKey: string, stale: () => boolean): Promise<SiteAllowAnswer> {
		if (!(await control.grantScoped(sessionId, { site: siteKey, access: "read", source: "prompt" }))) return { answer: "deny" };
		if (stale()) {
			await control.revokeScoped(sessionId, siteKey);
			return { answer: "closed" };
		}
		return { answer: "allow", access: "read" };
	}

	async function keep(sessionId: string, siteKey: string, decision: Decision, groupKey: string | undefined, stale: () => boolean): Promise<void> {
		if (!grants) return;
		const phi = decision.phi ? { phi: true } : {};
		if (decision.scope === "all" && decision.remember)
			await grants.remembered.add({ scope: "all", site: siteKey, ...phi }, stale).catch(() => undefined);
		else if (decision.scope === "all")
			await grants.shared.add(sessionId, { kind: "site", site: siteKey, ...phi }, stale).catch(() => undefined);
		else if (decision.remember && groupKey !== undefined)
			await grants.remembered.add({ scope: "group", groupKey, site: siteKey, ...phi }, stale).catch(() => undefined);
	}

	/** True when the person marked this site as PHI in any session, group or grant, also a grant that cannot be verified. */
	async function siteMarked(siteKey: string, pass: CapturePass = {}): Promise<boolean> {
		if (await captureMarked(siteKey)) return true;
		const marked = phiSiteKey(siteKey);
		pass.flags ??= flagKeys();
		if ((await pass.flags).some((key) => phiSiteKey(flaggedSite(key)) === marked)) return true;
		if (!grants) return false;
		pass.remembered ??= grants.remembered.read((grant) => grant.phi === true);
		pass.shared ??= grants.shared.read();
		const [shared, remembered] = await Promise.all([pass.shared, pass.remembered]);
		return shared({ kind: "site", site: siteKey })?.phi === true || remembered.phiSites.some((site) => phiSiteKey(site) === marked);
	}

	async function readableOrigins(siteKey: string): Promise<string[]> {
		return Object.entries((await allowances?.all()) ?? {}).flatMap(([origin, level]) => (level === "all" && siteOf(origin).key === phiSiteKey(siteKey) ? [origin] : []));
	}

	/** Asks again when an Everything allowance came on behind an open question, because its PHI answer promises no page reads. */
	async function ask(request: SiteAllowRequest, groupKey: string | undefined, stale: () => boolean): Promise<SiteAllowAnswer> {
		const { sessionId, siteKey, named, need } = request;
		if (stale()) return { answer: "closed" };
		const marked = await siteMarked(siteKey).catch(() => true);
		const readable = await readableOrigins(siteKey);
		if (stale()) return { answer: "closed" };
		const decision = await prompt({
			sessionId,
			siteKey,
			...(named === undefined ? {} : { named }),
			...(need === undefined ? {} : { need }),
			groupAvailable: groupKey !== undefined,
			...(marked ? { marked } : {}),
			...(readable.length > 0 ? { readable } : {}),
		});
		if (decision.phi) await markCapture(siteKey);
		if (decision.answer !== "allow") return { answer: decision.answer, ...(decision.reason === undefined ? {} : { reason: decision.reason }) };
		if (stale()) return { answer: "closed" };
		if (decision.access === "read") return admitRead(sessionId, siteKey, stale);
		if (decision.phi && (await readableOrigins(siteKey)).some((origin) => !readable.includes(origin))) return ask(request, groupKey, stale);
		const answer = await admit(sessionId, siteKey, decision.phi, stale);
		if (answer === "allow") await keep(sessionId, siteKey, decision, groupKey, stale);
		return { answer };
	}

	async function grantedBefore(siteKey: string, groupKey: string | undefined): Promise<{ phi: boolean } | undefined> {
		if (!grants) return undefined;
		const query = { site: siteKey, ...(groupKey === undefined ? {} : { groupKey }) };
		const found = (await Promise.all([grants.shared.find({ kind: "site", site: siteKey }), grants.remembered.find(query)])).filter((grant) => grant !== undefined);
		return found.length === 0 ? undefined : { phi: found.some((grant) => grant.phi === true) };
	}

	async function mayBePhi(siteKey: string, groupKey: string | undefined, pass: CapturePass): Promise<boolean> {
		if (!grants) return false;
		pass.remembered ??= grants.remembered.read((grant) => grant.phi === true);
		pass.shared ??= grants.shared.read();
		const [shared, remembered] = await Promise.all([pass.shared, pass.remembered]);
		return shared({ kind: "site", site: siteKey })?.phi === true || remembered.mayBePhi({ site: siteKey, ...(groupKey === undefined ? {} : { groupKey }) });
	}

	async function requestSiteAllow(request: SiteAllowRequest): Promise<SiteAllowAnswer> {
		const epoch = epochOf(request.sessionId);
		const revoked = control.revokeMark();
		if (await control.allowed(request.sessionId, request.siteKey)) return { answer: "allow" };
		const groupKey = await grants?.groupKeyOf(request.sessionId);
		const stale = () => epochOf(request.sessionId) !== epoch || revoked(request.siteKey, request.sessionId, groupKey);
		const granted = await grantedBefore(request.siteKey, groupKey);
		if (granted) return { answer: await admit(request.sessionId, request.siteKey, granted.phi, stale) };
		return asking.share(`${request.sessionId}\n${request.siteKey}`, stale, () => ask(request, groupKey, stale));
	}

	const holds = new Map<string, number>();
	const dgAsking = new Map<string, { request: DgSiteRequest; outcome: Promise<DgSiteOutcome> }>();
	const sameQuestion = (a: DgSiteRequest, b: DgSiteRequest): boolean =>
		(["id", "kind", "sessionId", "agent", "siteKey", "browserSession", "site"] as const).every((field) => a[field] === b[field]);
	const holdKey = (kind: DgSiteRequest["kind"], siteKey: string) => `${DG_HOLD_PREFIX}${kind}:${siteKey}`;

	async function dgHeld(kind: DgSiteRequest["kind"], siteKey: string): Promise<boolean> {
		const key = holdKey(kind, siteKey);
		const stored = stampedAt((await storage.local?.get(key))?.[key]);
		const at = Math.max(holds.get(key) ?? 0, stored ?? 0);
		return at > 0 && now() - at < DG_HOLD_MS;
	}

	async function dgHold(kind: DgSiteRequest["kind"], siteKey: string): Promise<void> {
		const key = holdKey(kind, siteKey);
		holds.set(key, now());
		await storage.local?.set({ [key]: { at: now() } }).catch(() => undefined);
	}

	/** True only for a value that this extension signed and whose nonce is still live; a content script can write the key but cannot make either part. */
	async function alwaysOn(): Promise<boolean> {
		if (!always) return false;
		try {
			const { nonce, mac } = ((await storage.local?.get(DG_ALWAYS_KEY))?.[DG_ALWAYS_KEY] ?? {}) as { nonce?: unknown; mac?: unknown };
			if (typeof nonce !== "string" || typeof mac !== "string") return false;
			return (await always.signer.verify(alwaysBytes(nonce), mac)) && (await always.nonces.has(nonce, ALWAYS_BINDING));
		} catch {
			return false;
		}
	}

	let alwaysChange: Promise<unknown> = Promise.resolve();
	/** One change of Always at a time, so the last action of the person wins. */
	function changeAlways(change: () => Promise<void>): Promise<void> {
		const changed = alwaysChange.then(change);
		alwaysChange = changed.catch(() => undefined);
		return changed;
	}

	const turnOnAlways = () => changeAlways(async () => {
		if (!always || !storage.local) return;
		const nonce = newId();
		await always.nonces.add(nonce, ALWAYS_BINDING);
		await storage.local.set({ [DG_ALWAYS_KEY]: { nonce, mac: await always.signer.sign(alwaysBytes(nonce)) } });
	});

	const turnOffAlways = () => changeAlways(async () => {
		await always?.nonces.removeGrant(ALWAYS_BINDING).catch(() => undefined);
		await storage.local?.remove(DG_ALWAYS_KEY);
	});

	async function askDg(request: DgSiteRequest, signal?: AbortSignal): Promise<DgSiteOutcome> {
		const revokes = revokedAll;
		const decision = await prompt(request, signal);
		if (signal?.aborted) return "canceled";
		if (decision.answer === "allow") {
			if (request.kind === "login" && decision.always === true) {
				await turnOnAlways().catch(() => undefined);
				if (revokedAll !== revokes) await turnOffAlways();
			}
			return revokedAll === revokes ? "allow" : "deny";
		}
		if (decision.answer !== "unopened") await dgHold(request.kind, request.siteKey);
		return decision.answer;
	}

	/** Asks about a list entry or a shared login for dg's own browser. It reads and writes no grant, no allowed site and no PHI mark of the real browser. */
	async function requestDgBrowser(request: DgSiteRequest, signal?: AbortSignal): Promise<DgSiteOutcome> {
		if (request.kind === "login" && (await alwaysOn())) return "always";
		if (await dgHeld(request.kind, request.siteKey)) return "held";
		const key = `${request.kind}\n${request.siteKey}`;
		let held = dgAsking.get(key);
		if (!held) {
			if (dgAsking.size >= DG_OPEN_MAX || [...dgAsking.values()].some((open) => open.request.sessionId === request.sessionId)) return "busy";
			const created = { request, outcome: askDg(request, signal) };
			held = created;
			dgAsking.set(key, created);
			const done = () => void (dgAsking.get(key) === created && dgAsking.delete(key));
			void created.outcome.then(done, done);
		}
		const outcome = await held.outcome;
		if (sameQuestion(held.request, request)) return outcome;
		if (outcome === "allow" || outcome === "canceled") return "busy";
		return outcome !== "unopened" && held.request.site !== request.site ? "held" : outcome;
	}

	return {
		requestSiteAllow,
		requestDgBrowser,

		async dgSharedLoginsAlways(): Promise<boolean> {
			return alwaysOn();
		},

		turnOffDgSharedLoginsAlways: turnOffAlways,

		async assertCaptureAllowed(sessionId: string, url: string, pass: CapturePass = {}): Promise<void> {
			for (const key of phiKeysOf(url))
				if ((await isFlagged(sessionId, key, pass)) || (await mayBePhi(key, await control.phiGroupKey(sessionId), pass)))
					throw new PhiCaptureRefusedError(siteOf(url).key);
		},

		siteMarked,

		onMark(listener: () => void): void {
			markListeners.add(listener);
		},

		phiSites: (sessionId: string) => phiSites(sessionId),

		/** Removes the flags of sessions the daemon no longer lists, and the flags of group keys that cannot come back; a flag with no readable time gets one now. groupKeys is every key held by a parked group or a live session, or undefined when that cannot be told. */
		async releaseGone(listed: ReadonlySet<string>, groupKeys?: ReadonlySet<string>): Promise<void> {
			if (!storage.local) return;
			const held = await storage.local.get(null);
			const at = now();
			for (const [key, value] of Object.entries(held)) {
				const group = key.startsWith(GROUP_PHI_PREFIX);
				const session = key.startsWith(PHI_PREFIX);
				if (!group && !session) continue;
				if (stampedAt(value) === undefined) {
					await storage.local.set({ [key]: { at } });
					continue;
				}
				if (group) {
					if (groupKeys === undefined || [...groupKeys].some((groupKey) => key.startsWith(groupPhiPrefix(groupKey)))) continue;
					if (await control.groupHeld(groupKeyOf(key))) continue;
				} else {
					const rest = key.slice(PHI_PREFIX.length);
					if (at - (stampedAt(value) as number) <= STOP_TTL_MS || listed.has(rest.slice(0, rest.indexOf(":")))) continue;
				}
				await storage.local.remove(key);
				await storage.session.remove(key);
			}
		},

		/** Removes the flags of one group key once its tab group is gone for good, unless a live session other than the ended one still holds the key. */
		async dropGroup(groupKey: string, ended?: string): Promise<void> {
			if (!storage.local || (await control.groupHeld(groupKey, ended))) return;
			const prefix = groupPhiPrefix(groupKey);
			for (const key of Object.keys(await storage.local.get(null))) if (key.startsWith(prefix)) await storage.local.remove(key);
		},

		/** Invalidates every Allow and grant read still in flight, so none lands after Revoke all, and answers each open dg browser question with No. */
		revokeAll(): void {
			revokedAll += 1;
			for (const entry of [...pending.values()]) if ("browser" in entry.request) entry.resolve({ answer: "deny" });
		},

		async forget(sessionId: string): Promise<void> {
			epochs.set(sessionId, epochOf(sessionId) + 1);
			for (const entry of [...pending.values()]) if (entry.request.sessionId === sessionId) entry.resolve({ answer: "closed" });
			const prefix = phiPrefix(sessionId);
			const kept = Object.keys((await storage.local?.get(null)) ?? {}).filter((key) => key.startsWith(prefix));
			const keys = Object.keys(await storage.session.get(null)).filter((key) => key.startsWith(prefix));
			await Promise.all(keys.map((key) => storage.session.remove(key)));
			for (const key of kept) await storage.local?.remove(key);
		},

		/** What the prompt page shows; undefined once answered or expired. */
		show(id: string): PromptRequest | undefined {
			return pending.get(id)?.request;
		},

		answer(id: string, given: GrantAnswer): void {
			const entry = pending.get(id);
			const asked = entry?.request;
			if (asked && "browser" in asked) {
				entry?.resolve({
					answer: given.choice === "allow" ? "allow" : "deny",
					always: given.always === true && asked.kind === "login",
				});
				return;
			}
			const full = given.choice === "allow" || given.choice === "phi";
			const read = given.choice === "read" && asked?.need !== "full";
			entry?.resolve({
				answer: full || read ? "allow" : "deny",
				...(read ? { access: "read" as const } : {}),
				phi: given.choice === "phi",
				scope: read ? "session" : given.scope,
				remember: !read && given.remember === "30d",
				...(given.reason === undefined ? {} : { reason: given.reason }),
			});
		},
	};
}

export type SiteAllow = ReturnType<typeof createSiteAllow>;

type SiteAllowRuntime = {
	id?: string;
	getURL(path: string): string;
	onMessage: {
		addListener(
			listener: (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => unknown,
		): void;
	};
};

/** Answers the prompt page; only the extension's own site-allow page may read or answer a request. */
export function registerSiteAllow({ siteAllow, runtime }: { siteAllow: SiteAllow; runtime: SiteAllowRuntime }): void {
	const page = runtime.getURL(SITE_ALLOW_PAGE);
	runtime.onMessage.addListener((message, sender, sendResponse) => {
		const { type, id } = (message ?? {}) as Record<string, unknown>;
		if (type !== SITE_ALLOW_MSG.get && type !== SITE_ALLOW_MSG.answer) return undefined;
		if (!isOwnPageSender(sender, runtime.id, page) || typeof id !== "string") {
			sendResponse(undefined);
			return undefined;
		}
		if (type === SITE_ALLOW_MSG.get) sendResponse(siteAllow.show(id));
		else {
			siteAllow.answer(id, parseGrantAnswer(message as Record<string, unknown>));
			sendResponse(true);
		}
		return undefined;
	});
}
