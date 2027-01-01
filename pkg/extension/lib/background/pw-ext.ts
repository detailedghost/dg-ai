import {
	PW_EXT_NO_TAB_ERROR as NO_TAB,
	PW_EXT_READ_ONLY_LEAD,
	PW_EXT_READ_ONLY_TAIL,
	pwExtReadGrantCovers,
	approvalClassOf,
	BUILT_IN_SCRIPTS,
	formatNetwork,
	formatStorage,
	isDgToolName,
	PW_EXT_CREDENTIAL_SITE,
	parsePwExtCredentialRef,
	DG_SITE_BUSY,
	dgSiteAnswer,
	isPhiSite,
	phiPageAddress,
	withoutTextDirective,
	isPwExtModuleVerb,
	isPwExtWebUrl,
	mailboxToolAllowed,
	matchesCoverOrigin,
	isPwExtSecretTooShort,
	PW_EXT_MAX_TEXT_CHARS,
	PW_EXT_MAX_TOOLS,
	PW_EXT_MIN_SECRET_CHARS,
	PW_EXT_UNMASK_DEFAULT_MINUTES,
	type PW_EXT_RELAY,
	type PwExtModuleVerb,
	type PwExtRequest,
	type PwExtResponse,
	type PwExtTool,
	type PwExtVerb,
	describeError,
	emitRedacted,
	maskJsonStrings,
	redactLiterals,
	redactSecrets,
	PHI_CREDENTIAL_REFUSED,
	phiLookupRefusal,
	redactText,
	validateNetworkEntries,
	validatePwExtRequest,
	validateStorageResult,
	type KeyChord,
	parseKeyChord,
} from "@dg/common";
import { VERBS as INPUT_VERBS } from "@dg/common/pw-ext-verbs/input";
import { VERBS as NAVIGATION_VERBS } from "@dg/common/pw-ext-verbs/navigation";
import { VERBS as PAGE_MODULE_VERBS } from "@dg/common/pw-ext-verbs/page";
import { VERBS as POINTER_VERBS } from "@dg/common/pw-ext-verbs/pointer";
import { VERBS as STORAGE_VERBS } from "@dg/common/pw-ext-verbs/storage";
import {
	type PwExtDialogAction,
	type PwExtDialogRecord,
	type PwExtDialogState,
	pwExtDialogs,
} from "@/lib/features/pw-ext-dialog-main";
import { type PwExtNetworkAction, pwExtNetwork } from "@/lib/features/pw-ext-network-main";
import {
	type PwExtWebMcpResult,
	pwExtConsoleHook,
	pwExtWebMcp,
} from "@/lib/features/pw-ext-main";
import {
	type PwExtPageAction,
	type PwExtPageResult,
	pwExtCancel,
	pwExtPageAction,
} from "@/lib/features/pw-ext-page";
import {
	AgentGroupFullError,
	AgentSessionEndedError,
	AgentTabOpenCanceledError,
	agentSessionOfGroup,
	type AgentTab,
	type AgentTabs,
	type AgentTabsBrowserApi,
	type AgentTabsLock,
	type AgentTabsStorage,
	type BrowserTab,
	createAgentTabs,
	groupTitle,
	MAX_AGENT_TABS,
} from "./agent-tabs";
import { defaultIsChromium } from "@/lib/browser-call";
import { type ApprovalAnswer, type ApprovalChoice, type Approvals, browserApprovals } from "./approval";
import { readCloseGroupOnStop } from "@/lib/config";
import { type CaptureRule, forgetAgentTabsAndShims, forgetDialogShim, syncDialogShim, unsealTabs } from "./dialog-shim";
import { createSessionControl, ENDED_MESSAGE, stopExpired, type EndedBy, type SessionControl } from "./session-control";
import { fitPreviewDataUrl } from "./proto";
import type { RelayHandler } from "./relay-dispatch";
import {
	bindFrame,
	createFrameRegistry,
	effectiveFrameUrl,
	frameAddressUnknown,
	watchFrames,
	FRAME_GONE,
	FRAME_REF,
	type FrameBinding,
	type FrameGate,
	type FrameInfo,
	type FrameProbe,
	type FramesApi,
	frameTarget,
	inFrame,
	isFrameProbe,
	listEveryFrame,
	listFrames,
	MAX_FRAMES,
	matchIframes,
	namedBy,
	pwExtFrameProbe,
} from "./frames";
import { guardedInject, type InjectTarget, TAB_CHANGED } from "./inject-guard";
import {
	type DebuggerApi,
	type IframeRect,
	isRelease,
	keySequence,
	mouseSequence,
	releaseOf,
	type ProbeResult,
	pwExtFocusedFrame,
	pwExtHitTest,
	pwExtHitTestIframe,
	pwExtIframeRect,
	pwExtPointInfo,
	pwExtTrustedProbe,
	type Point,
	type Step,
	topPoint,
	typeSequence,
	wheelSequence,
	withinViewport,
} from "./trusted-input";
import { createInputHandler } from "./pw-verbs/input";
import { createNavigationHandler } from "./pw-verbs/navigation";
import { createPageVerbHandler } from "./pw-verbs/page";
import { createPointerHandler } from "./pw-verbs/pointer";
import { createStorageVerbHandler } from "./pw-verbs/storage";
import { denyReasonSuffix, siteDenyText } from "./deny-reason";
import { createSharedGrants, type SharedGrants } from "./grant-store";
import { phiSiteOf, siteOf } from "./site-key";
import { createOpenQuestions } from "./open-questions";
import { allowanceMoment, LIST_WAS_UNKNOWN, PHI_ASK_PERSON, type PhiAllowances } from "./phi-allowance";
import { PHI_ALLOWANCE_LABELS } from "@/lib/phi-allowance-messages";
import { createPhiGate, hiddenAround, type PhiGate, type PhiQuestion } from "./phi-gate";
import { PHI_BROWSER_FAILED, PHI_CHANGED_DURING, PHI_HIDDEN, phiAddress, refNotFound, REVOKED_DURING } from "./phi-hidden";
import { type CapturePass, PhiCaptureRefusedError, type SiteAllow } from "./site-allow-prompt";
import { createDgBrowserUse, type DgBrowserUse } from "./dg-browser-use";
import { runningThirdPartyMatches, STOPPED_SCRIPTS_KEY, type WebMcpStoppedScript } from "./webmcp-scripts";
import {
	createRememberedWebMcpGrants,
	createWebMcpGrants,
	type RememberedWebMcpGrants,
	type RememberStorage,
	requestWebMcpApproval,
	webMcpGrantOf,
	type WebMcpGrant,
	type WebMcpGrants,
} from "./webmcp-approval";
import { createWebMcpSigner } from "./webmcp-signing";
import { createIdbGrantNonces } from "./webmcp-grant-nonces";
import { createUnmaskGrants, MAX_FILLED_SECRETS, type UnmaskGrant, type UnmaskGrants } from "./unmask-grants";
import {
	allowedPage,
	discardedTab,
	mailbox,
	notInGroup,
	outlookWeb,
	PW_EXT_BLOCKED_ERROR,
	PW_EXT_MAILBOX_ERROR,
	PW_EXT_PRIVATE_ERROR,
} from "./tab-guards";

type LiveTab = BrowserTab & {
	id: number;
	signal?: AbortSignal;
	sessionId?: string;
};
const STOPPED_WORK = "The request was canceled before it ran.";

type TabEvent<T> = {
	addListener(listener: T): void;
	removeListener(listener: T): void;
};

/** Promise-based Chromium MV3 surface the handler needs. */
export type PwExtBrowserApi = AgentTabsBrowserApi & FramesApi & {
	/** Chromium only; Firefox has no debugger API. */
	debugger?: DebuggerApi;
	windows: {
		update(
			windowId: number,
			props: { focused: boolean; state?: "normal" },
		): Promise<unknown>;
	};
	tabs: {
		captureVisibleTab(
			windowId: number,
			options: { format: "jpeg"; quality: number },
		): Promise<string>;
		onActivated: TabEvent<(info: { tabId: number; windowId: number }) => void>;
		onUpdated: TabEvent<(tabId: number, change: { url?: string; status?: string; groupId?: number }) => void>;
		onRemoved: TabEvent<(tabId: number) => void>;
	};
	scripting: {
		executeScript(details: {
			target: { tabId: number; frameIds?: number[]; documentIds?: string[] };
			world?: "MAIN" | "ISOLATED";
			injectImmediately?: boolean;
			func: (...args: never[]) => unknown;
			args: unknown[];
		}): Promise<Array<{ result?: unknown }>>;
	};
	tabGroups: AgentTabsBrowserApi["tabGroups"] & {
		onUpdated: TabEvent<(group: { id: number }) => void>;
	};
	storage: AgentTabsStorage;
	cookies?: {
		get(details: { url: string; name: string }): Promise<{ value: string; expirationDate?: number } | null>;
	};
};

export type PwExtResult =
	| { ok: true; data: PwExtResponse }
	| { ok: false; error: string };

const NEW_TAB_URL = "chrome://newtab/";
const CANCELED: PwExtResult = {
	ok: false,
	error: "The request was canceled before it ran.",
};
const NO_SESSION = "pw --ext needs a paired session.";
const DG_SITE_UNAVAILABLE = "This extension cannot ask about the browser that dg opens.";
const DG_SITE_NOT_LISTED = "That site is not on the PHI site list, so there is nothing to ask.";
const DG_SITE_DENIED = "The person did not allow this site in the browser that dg opens.";
const DG_SITE_ENDED = "The person ended the access of this session to the browser that dg opens. A new question can open after 20 seconds.";
const DG_LOGIN_DENIED = "The person did not allow the shared login in the browser that dg opens.";
const DG_SITE_HELD = "The person was asked a short time ago and did not allow it. The question does not show again for 10 minutes.";
const DG_SITE_UNOPENED = "The extension could not open the question.";
const STOPPED: PwExtResult = { ok: false, error: ENDED_MESSAGE.stop };
const SITE_REFUSED = {
	deny: "The user clicked Deny in the browser",
	closed: "The approval window was closed without an answer",
	timeout: "No answer in the browser within 60 seconds",
	unopened: "The approval window could not open",
} satisfies Record<Exclude<ApprovalAnswer, "allow">, string>;
const withReason = (text: string, choice: Pick<ApprovalChoice, "answer" | "reason">): string =>
	choice.answer === "deny" ? `${text}${denyReasonSuffix(choice.reason)}` : text;
type Asked<T> = { granted: T } | { suffix: string };
const NO_KEPT_GROUP = "No kept tab group has that key; run pw --ext groups.";
const NO_SITE_ASK: ReadonlySet<PwExtVerb> = new Set(["tabs", "select", "close", "groups"]);
const WEB_MCP_VERBS: ReadonlySet<PwExtVerb> = new Set(["tools", "call"]);
const UNMASK_REFUSED = {
	deny: "The user clicked Deny in the browser; nothing was unmasked.",
	closed: "The approval window was closed without an answer; nothing was unmasked.",
	timeout: "No answer in the browser within 60 seconds; nothing was unmasked.",
	unopened: "The approval window could not open; nothing was unmasked.",
} satisfies Record<Exclude<ApprovalAnswer, "allow">, string>;
const SECRET_TOO_SHORT = `pw --ext fills a secret of at least ${PW_EXT_MIN_SECRET_CHARS} characters only.`;
const SECRETS_FULL = `This session already filled ${MAX_FILLED_SECRETS} secret values; start a new dg session to fill more.`;
const TOP_UNMASK_FIRST =
	"pw --ext fills a password or secret field only during an unmask grant. Run pw --ext unmask; the user approves it in the browser.";
const EXTRA_SITE_FILL_MS = 120_000;
const TRUSTED_GRANT_MS = 12 * 60 * 60_000;
const SHOT_CHANGED = "The tab changed during the screenshot; it was discarded.";
const NO_DEBUGGER = "pw --ext --trusted needs the browser's debugger API, which this browser does not offer.";
const OTHER_EXTENSION_FRAME =
	"Another extension shows a frame on this page (for example a password manager's save prompt). Chrome blocks real input while it is open. Close it in the browser, then run the command again. Nothing was sent.";
const SELECTOR_VERBS: ReadonlySet<string> = new Set([...POINTER_VERBS, ...INPUT_VERBS]);
const TRUSTED_ON_PHI = `pw --ext sends no real input on a PHI site (${PHI_HIDDEN}). Nothing was sent.`;
const TRUSTED_DENIED = "The person did not allow trusted input on this site; nothing was sent.";
const EXTRA_SITE_DENIED = "The person did not allow this password fill; nothing was filled.";
const FRAME_UNMASK_DENIED = "The person did not allow a password fill in this iframe; nothing was filled.";
const UNMASK_ENDED = "The unmask ended before the fill ran; nothing was filled. Run pw --ext unmask again.";
const FRAMES_UNKNOWN =
	"The frames of this page cannot be listed, so a screenshot cannot be checked for a PHI frame. Nothing was captured.";
const SELECTED_GONE =
	"This agent's selected tab was closed or moved out of its group. Run pw --ext tabs, then pw --ext select <id>.";
const GROUP_FULL = `This agent's tab group is full (${MAX_AGENT_TABS} tabs). Close some with pw --ext close <id>.`;

const PAGE_VERBS = [
	"snapshot",
	"click",
	"pick",
	"count",
	"fill",
	"press",
	"upload",
	"selection",
	"console",
	"tools",
	"call",
	"dialog",
	"network",
	"storage",
	"fetch",
	"credential",
] as const satisfies readonly PwExtVerb[];
const BLOCKS_BROWSER_PAGE: ReadonlySet<PwExtVerb> = new Set([
	...PAGE_VERBS,
	"current",
	"screenshot",
	"select",
	"unmask",
]);
const BLOCKS_MAILBOX: ReadonlySet<PwExtVerb> = new Set([
	...PAGE_VERBS,
	"screenshot",
	"close",
	"open",
	"unmask",
]);
const NEEDS_LOADED_TAB: ReadonlySet<PwExtVerb> = new Set([
	...PAGE_VERBS,
	"screenshot",
]);

type WebMcpVerb = "webmcp-tools" | "webmcp-call";
type TabVerbRequest = PwExtRequest & {
	verb: Exclude<PwExtVerb, "tabs" | "new" | "groups" | WebMcpVerb | PwExtModuleVerb>;
};
type WebMcpRequest = PwExtRequest & { verb: WebMcpVerb };
type ModuleRequest = PwExtRequest & { verb: PwExtModuleVerb };
const MODULE_SITE_ASK: ReadonlySet<PwExtVerb> = new Set([...NAVIGATION_VERBS, ...POINTER_VERBS, ...INPUT_VERBS]);
const PAGE_DATA_VERBS: ReadonlySet<PwExtVerb> = new Set([
	"snapshot",
	"screenshot",
	"selection",
	"console",
	"count",
	"network",
	"storage",
	"fetch",
	"call",
	"tools",
	"eval",
]);

const readsPageData = (request: PwExtRequest): boolean => PAGE_DATA_VERBS.has(request.verb) || (request.verb === "dialog" && request.answer === undefined);

const BUILT_INS_KEY = "webmcpScripts";

async function storedEnabledBuiltIns(storage: unknown): Promise<Set<string>> {
	const local = (storage as { local?: { get(key: string): Promise<Record<string, unknown>> } }).local;
	if (!local) return new Set();
	const stored = (await local.get(BUILT_INS_KEY))[BUILT_INS_KEY];
	const records = Array.isArray(stored) ? (stored as { id?: unknown; source?: unknown; enabled?: unknown }[]) : [];
	return new Set(
		BUILT_IN_SCRIPTS.filter((script) => {
			const record = records.find((entry) => entry?.id === script.id && entry.source === "built-in");
			return typeof record?.enabled === "boolean" ? record.enabled : script.enabledByDefault;
		}).map((script) => script.id),
	);
}

/** Sites of enabled third-party scripts, and of stopped ones whose tools may live on in documents loaded earlier. */
export type ThirdPartySites = { active: string[]; stopped: WebMcpStoppedScript[] };

const textList = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

async function storedThirdPartySites(storage: unknown): Promise<ThirdPartySites> {
	const local = (storage as { local?: { get(keys: string[]): Promise<Record<string, unknown>> } }).local;
	if (!local) return { active: [], stopped: [] };
	const stored = await local.get([BUILT_INS_KEY, STOPPED_SCRIPTS_KEY]);
	const records = Array.isArray(stored[BUILT_INS_KEY])
		? (stored[BUILT_INS_KEY] as { source?: unknown; enabled?: unknown; matches?: unknown }[])
		: [];
	const stopped = Array.isArray(stored[STOPPED_SCRIPTS_KEY])
		? (stored[STOPPED_SCRIPTS_KEY] as { matches?: unknown; stoppedAt?: unknown }[])
		: [];
	return {
		active: records.flatMap((record) =>
			record?.source !== "built-in" && record?.enabled === true ? textList(record.matches) : [],
		),
		stopped: stopped.map((entry) => ({
			matches: textList(entry?.matches),
			stoppedAt: typeof entry?.stoppedAt === "number" ? entry.stoppedAt : Number.POSITIVE_INFINITY,
		})),
	};
}

function pwExtDocumentStart(): number {
	return performance.timeOrigin;
}

function isTabVerb(request: PwExtRequest): request is TabVerbRequest {
	return request.verb !== "tabs" && request.verb !== "new" && request.verb !== "groups" && !isWebMcpVerb(request) && !isModuleRequest(request);
}

function isModuleRequest(request: PwExtRequest): request is ModuleRequest {
	return isPwExtModuleVerb(request.verb);
}

function isWebMcpVerb(request: PwExtRequest): request is WebMcpRequest {
	return request.verb === "webmcp-tools" || request.verb === "webmcp-call";
}

class Refusal extends Error {}

/** A page failure; the handler masks it again with the held secrets of the moment. */
class PageError extends Error {}

const MAX_PAGE_RESULT_CHARS = 150_000;
const MAX_SNAPSHOT_TREE_CHARS = 100_000;
const MAX_SNAPSHOT_TEXT_CHARS = 40_000;
const PAGE_RESULT_KEYS = [
	["tree", "text"],
	["pickRef"],
	["detail"],
	["text"],
	["started", "entries"],
	["element"],
	["error"],
];
const ELEMENT_KEYS = ["href", "name", "role", "tag", "text"];
const TOOL_TIMEOUT_MS = 30_000;
const PAGE_DEADLINE_MS = 15_000;
const pageStuck = (seconds: number) =>
	`The page did not answer within ${seconds} seconds. It may show a dialog that pw --ext could not catch, for example one that opened while the page loaded. Close it in the browser, then retry.`;
const DIALOG_TEXT_SECRET =
	"pw --ext dialog --text holds a value that this session filled as a secret; the page could read it. Nothing was set.";
const DIALOG_TYPES = ["alert", "confirm", "prompt"];
const BAD_NETWORK = "The page returned an unexpected network result.";
const VALUES_REFUSED = {
	deny: "The user clicked Deny in the browser",
	closed: "The approval window was closed without an answer",
	timeout: "No answer in the browser within 60 seconds",
	unopened: "The approval window could not open",
} satisfies Record<Exclude<ApprovalAnswer, "allow">, string>;
const valuesRefused = (answer: Exclude<ApprovalAnswer, "allow">, site: string) =>
	`${VALUES_REFUSED[answer]}; pw --ext network --values shows values on ${site} only after the user clicks Allow in the dg approval window. Run it again to ask once more. Without --values, network shows the shape only.`;
const valuesSiteOf = (url: string) => siteOf(url).key;
const BAD_STORAGE = "The page returned an unexpected storage result.";
const FETCH_DEADLINE_MS = 35_000;
const NOT_SAVED = "Nothing was saved.";

/** The site segment of a saved credential name: the registrable domain, or the host when it has none. */
function credentialSite(url: string): string | undefined {
	const site = siteOf(url);
	const host = site.grouped ? site.key.replace(/^[a-z]+:\/\//, "").replace(/:\d+$/, "") : new URL(url).hostname;
	return PW_EXT_CREDENTIAL_SITE.test(host) ? host : undefined;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function httpsOrLoopback(url: string): boolean {
	const { protocol, hostname } = new URL(url);
	return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
}

function jsonPath(raw: string, path: string): string | undefined {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return undefined;
	}
	for (const part of path.split(".")) {
		if (typeof value !== "object" || value === null || !Object.hasOwn(value, part)) return undefined;
		value = (value as Record<string, unknown>)[part];
	}
	return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

function jwtExpiry(value: string): string | undefined {
	const part = value.replace(/^Bearer\s+/i, "").split(".")[1];
	if (!part) return undefined;
	try {
		const exp = (JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown }).exp;
		return typeof exp === "number" && Number.isFinite(exp) ? new Date(exp * 1000).toISOString() : undefined;
	} catch {
		return undefined;
	}
}
const DIALOG_ANSWERS = ["accept", "dismiss"];

type PhiScoped<T> = T & { phiSites: readonly string[]; acted: { tab?: LiveTab }; gate: PhiGate; revokes: Revokes };
/** The revokes since the request began, by address and by Web MCP tool. */
type Revokes = { site(url: string): boolean; tool(grant: WebMcpGrant, grantedBy?: string): boolean };

/** Per-request seams that need the session capability. */
export type PwExtContext = {
	sessionId: string;
	agentIdentity: string;
	fetchAsset(assetId: string): Promise<Blob>;
	deleteAsset(assetId: string): Promise<void>;
	/** Sends a captured value to dg daemon's credential store and resolves to its store name; the value goes nowhere else. */
	storeCredential(entry: { site: string; name: string; value: string; meta: Record<string, unknown> }): Promise<string>;
	/** Asks dg daemon about one stored pw/ credential for a target site. A check answers nothing or throws; a read gives the value, only to fill it into a page. */
	readCredential(request: { name: string; site: string; check: true }): Promise<undefined>;
	readCredential(request: { name: string; site: string }): Promise<string>;
};

/** A snapshot of several frames whose parts are masked already, each by its own frame's grant. */
type Framed = { tree: string; text: string; cleaned: true };
/** A frame action's reply whose detail must be masked with that frame's grant, not the page's. */
type FrameDetail = { detail: string; frameUnmasked: boolean };
const isFrameDetail = (value: unknown): value is FrameDetail => typeof value === "object" && value !== null && "frameUnmasked" in value;
const isFramed = (value: unknown): value is Framed => typeof value === "object" && value !== null && "cleaned" in value;

function pageResult(raw: unknown): PwExtPageResult {
	const fail = () => {
		throw new Error("The page returned an unexpected result.");
	};
	if (typeof raw !== "object" || raw === null) fail();
	const keys = Object.keys(raw as object).sort().join(",");
	if (!PAGE_RESULT_KEYS.some((shape) => [...shape].sort().join(",") === keys))
		fail();
	for (const [key, value] of Object.entries(raw as object)) {
		if (key === "element") {
			if (
				typeof value !== "object" ||
				value === null ||
				Object.keys(value).sort().join(",") !== ELEMENT_KEYS.join(",") ||
				Object.values(value).some((field) => typeof field !== "string")
			)
				fail();
			continue;
		}
		if (key === "started" ? typeof value !== "boolean" : key === "entries"
			? !Array.isArray(value) || value.some((entry) => typeof entry !== "string")
			: typeof value !== "string")
			fail();
	}
	if (JSON.stringify(raw).length > MAX_PAGE_RESULT_CHARS) fail();
	return raw as PwExtPageResult;
}
const JPEG_QUALITY = 70;
const CAPTURE_DEADLINE_MS = 10_000;
const BRING_FORWARD = "Bring the browser window with the agent tab to the front, then retry.";
const SHOT_INACTIVE = `The agent tab did not become the active tab in its window, so it cannot be captured. ${BRING_FORWARD}`;
const SHOT_MINIMIZED = `The browser window stayed minimized, so the agent tab cannot be captured. Restore the window, then retry.`;
const shotStuck = (seconds: number, reason: string) =>
	`The screenshot did not finish within ${seconds} seconds because ${reason}. ${BRING_FORWARD}`;

function cap(text: string): string {
	const marker = "\n[truncated]";
	return text.length > PW_EXT_MAX_TEXT_CHARS
		? `${text.slice(0, PW_EXT_MAX_TEXT_CHARS - marker.length)}${marker}`
		: text;
}

const SECRET_PAIR = {
	pattern: /\b((?:access_|refresh_|id_)?token|secret|password|passwd|api[-_]?key|session)(\s*[:=]\s*)[^\s&,;"']+/gi,
	replacement: "$1$2[redacted]",
};

const NAMED_SECRET = {
	pattern: /((?:password|passwd|secret|token|api[-_]?key|session)\s*[:=]\s*)[^\s&,;"']+/gi,
	replacement: "$1[redacted]",
};

const UNSIGNED_JWT = {
	pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g,
	replacement: "[redacted]",
};

/** Redacts page output; an unmask grant leaves email addresses, and a secret fill value is always removed. */
function mask(
	text: string,
	{ unmasked = false, secrets = [] }: { unmasked?: boolean; secrets?: string[] } = {},
): string {
	const redact = unmasked ? redactSecrets : redactText;
	return redactLiterals(
		redact(text, [], { literals: secrets, extraPatterns: [SECRET_PAIR, NAMED_SECRET, UNSIGNED_JWT] }),
		secrets,
	);
}

function clean(text: string, options: { unmasked?: boolean; secrets?: string[] } = {}): string {
	return cap(mask(text, options));
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

const CONSOLE_ENTRIES = 50;
const RAW_ENTRY_MAX = 2000;
const RAW_ERROR_MAX = 2000;
const ENTRY_MAX = 500;
const TOOL_OUTPUT_MAX = 50_000;
const RAW_OUTPUT_MAX = 100_000;

/** Masks raw MAIN-world text cut at rawMax; the word at the cut is masked too, as a partial token may not match. */
function maskRaw(raw: string, rawMax: number, options: { unmasked: boolean; secrets: string[] }): string {
	const masked = mask(clip(raw, rawMax), options);
	if (!masked.endsWith("…") || (raw.length <= rawMax && !raw.endsWith("…"))) return masked;
	let start = masked.length - 1;
	while (start > 0 && !/\s/.test(masked[start - 1] as string)) start--;
	return `${masked.slice(0, start)}[redacted]…`;
}

/** Masks a JSON tool output value by value so it stays valid JSON; other text goes through maskRaw. */
function maskOutput(raw: string, options: { unmasked: boolean; secrets: string[] }): string {
	const masked = maskJsonStrings(raw, (value) => mask(value, options)) ?? maskRaw(raw, RAW_OUTPUT_MAX, options);
	return clip(masked, TOOL_OUTPUT_MAX);
}

/** Masks raw MAIN-world console entries before it shortens them, so a cut cannot split a held secret. */
function consoleWarnings(raw: unknown, options: { unmasked: boolean; secrets: string[] }): string[] {
	const entries = (raw as { entries?: unknown } | null | undefined)?.entries;
	if (!Array.isArray(entries)) return [];
	return entries
		.slice(-CONSOLE_ENTRIES)
		.filter((entry): entry is string => typeof entry === "string")
		.map((entry) => clip(maskRaw(entry, RAW_ENTRY_MAX, options).replace(/\s+/g, " "), ENTRY_MAX));
}

function wholeJson(raw: string | undefined, max: number, options: { unmasked: boolean; secrets: string[] }): string | undefined {
	if (raw === undefined) return undefined;
	const out = mask(raw, options);
	if (out.length > max) return undefined;
	try {
		JSON.parse(out);
		return out;
	} catch {
		return undefined;
	}
}

/** Masks raw MAIN-world tool text, then bounds each field. */
function boundTools(tools: PwExtTool[], options: { unmasked: boolean; secrets: string[] }): PwExtTool[] {
	return tools.map((tool) => {
		const entry: PwExtTool = {
			name: clip(maskRaw(tool.name, 256, options), 128),
			description: clip(maskRaw(tool.description, 2000, options), 1000),
		};
		if (tool.title !== undefined) entry.title = clip(maskRaw(tool.title, 400, options), 200);
		const schema = wholeJson(tool.inputSchema, 4000, options);
		if (schema) entry.inputSchema = schema;
		const annotations = wholeJson(tool.annotations, 500, options);
		if (annotations) entry.annotations = annotations;
		return entry;
	});
}

const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);

function unmaskLine(grant: UnmaskGrant): string {
	return `### Unmask
unmasked on ${grant.origin} until ${clock(grant.until)} (approved in the browser)`;
}

function shownUrl(tab: Pick<BrowserTab, "url">, unmasked = false, secrets: string[] = []): string {
	if (!allowedPage(tab.url)) return "(browser page)";
	if (mailbox(tab.url)) return "(protected mailbox)";
	return mask(tab.url as string, { unmasked, secrets });
}

const OUTLOOK_WORDS = new Set([
	"mail",
	"inbox",
	"calendar",
	"people",
	"tasks",
	"to do",
	"files",
	"search",
	"settings",
	"outlook",
]);

function outlookTitle(title: string): string {
	const [first = "", ...rest] = title.split(" - ");
	const count = /^\(\d+\) /.exec(first)?.[0] ?? "";
	const word = first.slice(count.length);
	const head = count + (OUTLOOK_WORDS.has(word.trim().toLowerCase()) ? word : "[redacted]");
	return rest.length ? `${head} - [redacted]` : head;
}

/** The title parts outlookTitle hides, as literals to mask elsewhere on the page. */
function outlookIdentity(title: string | undefined): string[] {
	const [, ...rest] = (title ?? "").split(" - ");
	return rest
		.map((part) => part.trim())
		.filter((part) => part.length >= 3 && !OUTLOOK_WORDS.has(part.toLowerCase()));
}

function shownTitle(tab: Pick<BrowserTab, "url" | "title">, unmasked = false, secrets: string[] = []): string {
	if (!allowedPage(tab.url) || mailbox(tab.url)) return "";
	const title = tab.title ?? "";
	return mask(!unmasked && outlookWeb(tab.url) && title ? outlookTitle(title) : title, { unmasked, secrets });
}

function pageLines(tab: Pick<BrowserTab, "url" | "title">, unmasked: boolean, secrets: string[], phi: boolean): string[] {
	if (phi) return ["### Page", `- Page URL: ${phiAddress(tab.url)}`, `- Page Title: (${PHI_HIDDEN})`];
	const title = shownTitle(tab, unmasked, secrets);
	return [
		"### Page",
		`- Page URL: ${shownUrl(tab, unmasked, secrets)}`,
		...(title ? [`- Page Title: ${title}`] : []),
	];
}

function base64Of(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

function withTools(result: PwExtResult, tools: PwExtTool[]): PwExtResult {
	return result.ok ? { ok: true, data: { ...result.data, tools } } : result;
}

function mapTools(tools: PwExtTool[], transform: (value: string) => string): PwExtTool[] {
	return tools.map(
		(tool) => Object.fromEntries(Object.entries(tool).map(([key, value]) => [key, transform(value)])) as PwExtTool,
	);
}

const MAILBOX_TOOL_FAILED = "The WebMCP tool failed on the protected mailbox tab.";
const MAX_WEBMCP_TABS = 20;
const MAX_WEBMCP_LIST_BYTES = 600_000;
const noWebMcpTab = (tool: string) =>
	`No open browser tab exposes ${tool}. Open the site in a normal browser tab with its Web MCP script turned on, then retry.`;

const phiToolRefusal = (tool: string) =>
	`The tab that offers ${tool} is a PHI site; the agent may not use it.`;

function approvalTabTitle(tab: Pick<BrowserTab, "url" | "title">): string {
	if (mailbox(tab.url)) return "(protected mailbox)";
	return shownTitle(tab) || "(no title)";
}

function webMcpResult(raw: unknown): PwExtWebMcpResult {
	const value = raw as Record<string, unknown> | null;
	if (typeof value !== "object" || value === null)
		throw new Error("The page returned an unexpected WebMCP result.");
	if (typeof value.error === "string") return { error: value.error };
	if (!["modelContext", "modelContextTesting", "none"].includes(value.api as string))
		throw new Error("The page returned an unexpected WebMCP result.");
	if (JSON.stringify(value).length > MAX_PAGE_RESULT_CHARS)
		throw new Error("The page returned too much WebMCP data.");
	if (Array.isArray(value.tools)) {
		for (const tool of value.tools as unknown[]) {
			const entry = tool as Record<string, unknown> | null;
			if (
				typeof entry !== "object" ||
				entry === null ||
				Object.values(entry).some((field) => typeof field !== "string") ||
				typeof entry.name !== "string"
			)
				throw new Error("The page returned an unexpected WebMCP tool.");
		}
		return value as PwExtWebMcpResult;
	}
	if (typeof value.output === "string") return value as PwExtWebMcpResult;
	throw new Error("The page returned an unexpected WebMCP result.");
}

const BAD_DIALOG = "The page returned an unexpected dialog result.";

function dialogState(raw: unknown): PwExtDialogState | { error: string } {
	const fail = () => {
		throw new Refusal(BAD_DIALOG);
	};
	const value = raw as { dialogs?: unknown; pending?: unknown; error?: unknown } | null;
	if (typeof value !== "object" || value === null) fail();
	const state = value as { dialogs?: unknown; pending?: unknown; error?: unknown };
	if (typeof state.error === "string") return { error: state.error };
	if (!Array.isArray(state.dialogs) || state.dialogs.length > 10) fail();
	for (const entry of state.dialogs as unknown[]) {
		const dialog = entry as Record<string, unknown> | null;
		if (
			typeof dialog !== "object" ||
			dialog === null ||
			!DIALOG_TYPES.includes(dialog.type as string) ||
			typeof dialog.message !== "string" ||
			(dialog.defaultValue !== undefined && typeof dialog.defaultValue !== "string") ||
			!DIALOG_ANSWERS.includes(dialog.answer as string) ||
			(dialog.by !== "policy" && dialog.by !== "default") ||
			typeof dialog.seen !== "boolean" ||
			typeof dialog.at !== "number"
		)
			fail();
	}
	const pending = state.pending as { answer?: unknown; withText?: unknown } | undefined;
	if (
		pending !== undefined &&
		(typeof pending !== "object" ||
			pending === null ||
			!DIALOG_ANSWERS.includes(pending.answer as string) ||
			typeof pending.withText !== "boolean")
	)
		fail();
	return state as PwExtDialogState;
}

function dialogLine(dialog: PwExtDialogRecord, options: { unmasked: boolean; secrets: string[] }, phi: boolean): string {
	const how = dialog.by === "policy" ? "by your answer" : "by default";
	const outcome = `${dialog.answer === "accept" ? "accepted" : "dismissed"} ${how}`;
	if (phi) return `${dialog.type} (message ${PHI_HIDDEN}), ${outcome}`;
	const quoted = (text: string) => `"${maskRaw(text, RAW_ENTRY_MAX, options).replace(/\s+/g, " ")}"`;
	const given = dialog.defaultValue === undefined ? "" : ` (default ${quoted(dialog.defaultValue)})`;
	return `${dialog.type} ${quoted(dialog.message)}${given}, ${outcome}`;
}

function dialogNotice(
	state: PwExtDialogState | undefined,
	options: { unmasked: boolean; secrets: string[] },
	phi: boolean,
): string[] {
	if (!state) return [];
	const fresh = state.dialogs.filter((dialog) => !dialog.seen).map((dialog) => `- ${dialogLine(dialog, options, phi)}`);
	const lines = [...fresh, ...pendingLine(state)];
	return lines.length ? ["### Dialog", ...lines] : [];
}

function pendingLine(state: PwExtDialogState): string[] {
	return state.pending ? [`- next: ${state.pending.answer}${state.pending.withText ? ", with your text" : ""}`] : [];
}

function nextFrame(): Promise<void> {
	return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** Runs one pw --ext verb against the agent's own tab group. */
export function createPwExtHandler({
	browserApi: api,
	agentTabs = createAgentTabs({ browserApi: api, storage: api.storage }),
	isChromium = defaultIsChromium,
	approvals,
	now = Date.now,
	grants = createUnmaskGrants({ storage: api.storage, now }),
	webmcpGrants = createWebMcpGrants({ storage: api.storage }),
	rememberedWebMcpGrants = createRememberedWebMcpGrants({
		storage: api.storage as unknown as RememberStorage,
		signer: createWebMcpSigner(),
		nonces: createIdbGrantNonces(),
		now,
	}),
	sharedGrants = createSharedGrants({ storage: api.storage }),
	enabledBuiltIns = () => storedEnabledBuiltIns(api.storage),
	thirdPartySites = () => storedThirdPartySites(api.storage),
	runningThirdParty = () => runningThirdPartyMatches(),
	pageDeadlineMs = PAGE_DEADLINE_MS,
	captureDeadlineMs = CAPTURE_DEADLINE_MS,
	lock,
	control = createSessionControl({ storage: api.storage }),
	onStop,
	siteAllow,
	dgUse,
	allowances,
	configSites,
	listLostSince,
	closeGroupOnStop = readCloseGroupOnStop,
}: {
	browserApi: PwExtBrowserApi;
	agentTabs?: AgentTabs;
	isChromium?: () => boolean;
	approvals?: Pick<Approvals, "ask">;
	now?: () => number;
	grants?: UnmaskGrants;
	webmcpGrants?: WebMcpGrants;
	rememberedWebMcpGrants?: RememberedWebMcpGrants;
	sharedGrants?: SharedGrants;
	enabledBuiltIns?: () => Promise<Set<string>>;
	thirdPartySites?: () => Promise<ThirdPartySites>;
	runningThirdParty?: () => Promise<string[]>;
	pageDeadlineMs?: number;
	captureDeadlineMs?: number;
	lock?: AgentTabsLock;
	control?: SessionControl;
	onStop?: (sessionId: string) => void;
	dgUse?: Pick<DgBrowserUse, "record" | "refuses" | "alive" | "remove">;
	siteAllow?: Pick<SiteAllow, "requestSiteAllow" | "assertCaptureAllowed" | "siteMarked"> & Partial<Pick<SiteAllow, "forget" | "dropGroup" | "requestDgBrowser">>;
	allowances?: Pick<PhiAllowances, "levelOf" | "endedSince"> & Partial<Pick<PhiAllowances, "clearAll">>;
	configSites?: (pass?: CapturePass) => Promise<readonly string[]>;
	listLostSince?: (since: number) => boolean;
	closeGroupOnStop?: () => Promise<boolean>;
}) {
	const frameRegistry = createFrameRegistry();
	const navigation = createNavigationHandler({ browserApi: api as never, agentTabs, control });
	const pointer = createPointerHandler({ browserApi: api as never, agentTabs, control, frames: frameRegistry, frameGate: (input) => frameGate(input) });
	const input = createInputHandler({ browserApi: api as never, agentTabs, control, frames: frameRegistry, frameGate: (input) => frameGate(input) });
	const pageVerbs = createPageVerbHandler({ browserApi: api as never, agentTabs, control });
	const storageVerbs = createStorageVerbHandler({ browserApi: api as never, agentTabs, control });
	type Running = { controller: AbortController; stopped(): void };
	const live = new Map<string, Set<Running>>();
	const halted = new Map<string, { at: number; by: EndedBy }>();
	const isHalted = (sessionId: string): boolean => {
		const held = halted.get(sessionId);
		return held !== undefined && !stopExpired(held.at);
	};
	const isStopped = async (sessionId: string) => isHalted(sessionId) || (await control.stopped(sessionId));
	const resultOfEnd = (by: EndedBy = "stop"): PwExtResult => ({ ok: false, error: ENDED_MESSAGE[by] });
	const endedResult = async (sessionId: string): Promise<PwExtResult> =>
		resultOfEnd(halted.get(sessionId)?.by ?? (await control.endedBy(sessionId)));
	const asking = createOpenQuestions<ApprovalChoice>();
	const deniedThrough = new Map<string, { verb: number; reason?: string }>();
	let verbs = 0;

	/** Opens one approval question, unless the person revoked what the request uses. */
	function askPerson({ gate }: PhiScoped<PwExtContext>, question: Parameters<Approvals["ask"]>[0]): Promise<ApprovalChoice> {
		if (gate.revoked()) throw new Refusal(REVOKED_DURING);
		return (approvals ?? browserApprovals()).ask(question);
	}

	/** Asks the person once per registrable domain and session before the agent reads or changes a page there. */
	async function allowSite(
		url: string | undefined,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal,
		verb: number,
		request: Pick<PwExtRequest, "verb" | "values">,
	): Promise<void> {
		if (!url || !isPwExtWebUrl(url)) return;
		context.gate.watch(url);
		const site = siteOf(url);
		const named = site.grouped ? `${site.name} and its subdomains` : site.name;
		if (await control.allowed(context.sessionId, site.key)) return;
		const readOnly = await control.readAllowed(context.sessionId, site.key, now());
		const readPasses = pwExtReadGrantCovers(request) || ((request.verb === "network" || request.verb === "storage") && request.values === true);
		if (readOnly && readPasses) return;
		const key = `${context.sessionId}\n${site.key}`;
		const denied = deniedThrough.get(key);
		if (denied !== undefined && denied.verb >= verb)
			throw new Refusal(`${siteDenyText(named)}${denyReasonSuffix(denied.reason)}`);
		if (context.gate.revoked()) throw new Refusal(REVOKED_DURING);
		if (siteAllow) {
			const { answer, reason, access } = await siteAllow.requestSiteAllow({
				sessionId: context.sessionId,
				siteKey: site.key,
				named,
				...(readOnly ? { need: "full" as const } : {}),
			});
			if (signal.aborted) throw new Refusal("The request was canceled before it ran.");
			if (answer !== "allow") {
				if (answer === "deny") deniedThrough.set(key, { verb: verbs, ...(reason === undefined ? {} : { reason }) });
				if (answer === "deny") throw new Refusal(`${siteDenyText(named)}${denyReasonSuffix(reason)}`);
				throw new Refusal(`${SITE_REFUSED[answer]}; the agent may not use ${named}. Nothing ran.`);
			}
			if (context.gate.revoked()) throw new Refusal(REVOKED_DURING);
			if (access === "read") {
				if (readPasses) return;
				throw new Refusal(`${PW_EXT_READ_ONLY_LEAD} the agent may not use ${named}. Nothing ran.${PW_EXT_READ_ONLY_TAIL}`);
			}
			await control.allow(context.sessionId, site.key, context.gate.revoked);
			return;
		}
		const { origin, host } = new URL(url);
		const choice = await asking.share(key, context.gate.revoked, async () => {
			const given = await askPerson(context, {
				title: `Allow the agent on ${named} for this session?`,
				origin,
				denyText: siteDenyText(named),
				lines: [
					`Host: ${host}`,
					`Agent: ${context.agentIdentity}`,
					`Tab group: ${groupTitle(context)}`,
					`The agent can read and change pages on ${named}, in its own tab group only.`,
					"Until this dg session ends, or until you click Stop on the page.",
				],
			});
			if (given.answer === "deny")
				deniedThrough.set(key, { verb: verbs, ...(given.reason === undefined ? {} : { reason: given.reason }) });
			if (given.answer === "allow" && !signal.aborted) await control.allow(context.sessionId, site.key, context.gate.revoked);
			return given;
		});
		if (signal.aborted) throw new Refusal("The request was canceled before it ran.");
		if (choice.answer === "deny") throw new Refusal(`${siteDenyText(named)}${denyReasonSuffix(choice.reason)}`);
		if (choice.answer !== "allow") throw new Refusal(`${SITE_REFUSED[choice.answer]}; the agent may not use ${named}. Nothing ran.`);
		if (context.gate.revoked()) throw new Refusal(REVOKED_DURING);
		await control.allow(context.sessionId, site.key, context.gate.revoked);
	}

	/** Checks the site grant again after a popup, for the access the verb needs. */
	async function siteStillAllowed(verb: PwExtVerb, url: string, sessionId: string): Promise<boolean> {
		if (!isPwExtWebUrl(url)) return true;
		const site = siteOf(url).key;
		return (await control.allowed(sessionId, site)) || (pwExtReadGrantCovers({ verb }) && (await control.readAllowed(sessionId, site, now())));
	}

	/** Asks the person once per site and session before values show or the site's sign-in is used or saved; one Allow lasts until the session ends or Stop. */
	async function allowValues(
		verb: PwExtVerb,
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal | undefined,
	): Promise<PwExtResult | undefined> {
		const site = valuesSiteOf(tab.url as string);
		if (await control.valuesAllowed(context.sessionId, site)) return undefined;
		const ownsLive = async () =>
			(await agentTabs.owns({ sessionId: context.sessionId, tabId: tab.id })) && !(await isStopped(context.sessionId));
		const key = `values\n${context.sessionId}\n${site}`;
		const { revoked } = context.gate;
		if (revoked()) return { ok: false, error: REVOKED_DURING };
		const choice = await asking.share(key, revoked, async () => {
			const given = await askPerson(context, {
				title: "Let the agent see values and use your sign-in on this site?",
				origin: site,
				denyText: valuesRefused("deny", site),
				lines: [
					`Agent: ${context.agentIdentity}`,
					`Tab group: ${groupTitle(context)}`,
					"The agent sees request, response and storage values on this site. They can contain personal or health data.",
					"The agent can send its own requests to this site with your sign-in, and they can change data here.",
					"The agent can save a sign-in cookie, header or stored value into the dg credential store. It never sees that value.",
					"Passwords, cookies, sign-in headers and known secrets stay masked in what the agent sees.",
					"You are asked once. It lasts until this dg session ends or you click Stop.",
				],
			});
			const owned = given.answer === "allow" && (await ownsLive());
			if (owned) await control.allowValues(context.sessionId, site, revoked);
			return given;
		});
		if (signal?.aborted) return CANCELED;
		if (choice.answer !== "allow") return { ok: false, error: withReason(valuesRefused(choice.answer, site), choice) };
		if (!(await ownsLive()))
			return { ok: false, error: "The tab left the agent's group while the approval was open; nothing was read." };
		const live = await api.tabs.get(tab.id).catch(() => undefined);
		if (!live || live.groupId !== tab.groupId || live.url !== tab.url)
			return { ok: false, error: "The tab changed while the approval was open; nothing was read. Retry." };
		if (revoked()) return { ok: false, error: REVOKED_DURING };
		if (!(await siteStillAllowed(verb, tab.url as string, context.sessionId)))
			return { ok: false, error: `${site} is no longer allowed for this session; nothing was read.` };
		await inNetworkHook(context, tab, { kind: "seal" }).catch(() => undefined);
		return undefined;
	}

	async function captureRule(tab: BrowserTab): Promise<CaptureRule> {
		if (tab.groupId === undefined || tab.groupId < 0 || !tab.url) return { seal: false };
		const sessionId = await agentSessionOfGroup({ storage: api.storage, groupId: tab.groupId });
		if (!sessionId) return { seal: false };
		const site = valuesSiteOf(tab.url);
		const epoch = await control.captureEpoch(sessionId, site);
		return { seal: await control.valuesAllowed(sessionId, site), epoch };
	}

	const epochOf = ({ sessionId }: { sessionId: string }, tab: LiveTab) => control.captureEpoch(sessionId, valuesSiteOf(tab.url as string));

	/** The only way that a verb calls the network hook of a page, so each call carries the capture epoch. */
	async function inNetworkHook(context: { gate: PhiGate; sessionId: string }, tab: LiveTab, action: PwExtNetworkAction): Promise<unknown> {
		const epoch = await epochOf(context, tab);
		return inMain(context.gate, tab, pwExtNetwork as never, [action, tab.url, tab.groupId ?? -1, epoch]);
	}

	control.onRevoked(() => unsealTabs({ browserApi: api, storage: api.storage, capture: captureRule }));

	/** Drops what pw --ext remembers about a session that has ended. */
	function forget(sessionId: string): void {
		activeSteps.delete(sessionId);
		for (const key of deniedThrough.keys()) if (key.startsWith(`${sessionId}\n`)) deniedThrough.delete(key);
	}

	/** Ends a session's control at once: verbs in flight end, unmask and value grants and sites go, and its tabs return to the person; Web MCP grants stay. */
	async function stop(sessionId: string, by: EndedBy = "stop"): Promise<void> {
		if (by === "last-tab" && isHalted(sessionId)) return;
		halted.set(sessionId, { at: Date.now(), by });
		for (const [id, held] of halted) if (stopExpired(held.at)) halted.delete(id);
		for (const run of live.get(sessionId) ?? []) {
			run.controller.abort();
			run.stopped();
		}
		if (by === "last-tab" && (await control.stopped(sessionId))) {
			halted.set(sessionId, { at: Date.now(), by: await control.endedBy(sessionId) });
			return;
		}
		await allowances?.clearAll?.().catch((error: unknown) =>
			emitRedacted((line) => console.warn(line), `[dg-chat] could not clear the PHI allowance: ${describeError(error)}`),
		);
		if (by === "stop")
			try {
				onStop?.(sessionId);
			} catch {}
		await control.stop(sessionId, by);
		forget(sessionId);
		if (by === "stop" && (await closeGroupOnStop().catch(() => true))) {
			try {
				const { groupKey } = await agentTabs.closeGroup({ sessionId });
				if (groupKey !== undefined) await Promise.all([control.dropKeptSites(groupKey), siteAllow?.dropGroup?.(groupKey, sessionId)]);
			} catch {}
		}
		await Promise.allSettled([
			dgUse?.remove(sessionId),
			grants.forget(sessionId),
			siteAllow?.forget?.(sessionId),
			forgetAgentTabsAndShims({ browserApi: api, storage: api.storage, agentTabs, sessionId, keep: false, capture: captureRule, ...(lock ? { lock } : {}) }),
		]);
	}

	/** Ends a session whose agent group lost its last tab. */
	const endForLastTab = (sessionId: string): Promise<void> => stop(sessionId, "last-tab");

	/** Stops the session whose agent group holds this tab; a tab of no agent group stops nothing. */
	async function stopTab(tabId: number): Promise<void> {
		const tab = await api.tabs.get(tabId);
		if (tab.groupId === undefined || tab.groupId < 0) return;
		const sessionId = await agentSessionOfGroup({ storage: api.storage, groupId: tab.groupId });
		if (sessionId) await stop(sessionId);
	}
	const enabledOrNone = () => enabledBuiltIns().catch(() => new Set<string>());

	async function withDeadline<T>(ms: number, work: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				work,
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Refusal(`The request did not finish within ${Math.round(ms / 1000)} seconds.`)), ms);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function beforeDeadline<T>(work: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				work,
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Refusal(pageStuck(Math.round(pageDeadlineMs / 1000)))), pageDeadlineMs);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function stuckReason(tabId: number, windowId: number): Promise<string> {
		const [shown, window] = await Promise.all([
			api.tabs.get(tabId).catch(() => undefined),
			api.windows.get(windowId).catch(() => undefined),
		]);
		if (window?.state === "minimized") return "the browser window is minimized";
		if (shown?.active === false) return "the agent tab is not the active tab in its window";
		if (window?.focused === false) return "the browser window is not focused";
		return "the browser did not draw the tab; the window may be behind another window or on another desktop";
	}

	async function beforeCaptureDeadline<T>(work: Promise<T>, tabId: number, windowId: number): Promise<T> {
		const late = Symbol("late");
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const result = await Promise.race([
				work,
				new Promise<typeof late>((resolve) => {
					timer = setTimeout(() => resolve(late), captureDeadlineMs);
				}),
			]);
			if (result === late)
				throw new Refusal(shotStuck(Math.round(captureDeadlineMs / 1000), await stuckReason(tabId, windowId)));
			return result;
		} finally {
			clearTimeout(timer);
		}
	}

	type ActiveStep = { id: number; step: string; tabs: Set<number> };
	const activeSteps = new Map<string, ActiveStep[]>();
	const syncShim = (tabId: number, regrouped: boolean) =>
		syncDialogShim({
			browserApi: api,
			storage: api.storage,
			tabId,
			regrouped,
			capture: captureRule,
			step: (sessionId) => {
				const running = activeSteps.get(sessionId) ?? [];
				for (const entry of running) entry.tabs.add(tabId);
				return running.at(-1)?.step;
			},
			...(lock ? { lock } : {}),
		}).catch(() => undefined);

	async function refreshSteps(sessionId: string, tabIds: Iterable<number>, aimedAt: number | "selected" | undefined): Promise<void> {
		const targets = new Set(tabIds);
		if (typeof aimedAt === "number") targets.add(aimedAt);
		else if (aimedAt === "selected") {
			const rows = await agentTabs.list({ sessionId });
			const selected = rows.find((row) => row.selected)?.tabId;
			if (selected !== undefined) targets.add(selected);
		}
		await Promise.all([...targets].map((tabId) => syncShim(tabId, false)));
	}

	function beginStep(sessionId: string, entry: ActiveStep, aimedAt?: number): void {
		activeSteps.set(sessionId, [...(activeSteps.get(sessionId) ?? []), entry]);
		void refreshSteps(sessionId, [], aimedAt ?? "selected").catch(() => undefined);
	}

	function endStep(sessionId: string, entry: ActiveStep): void {
		const rest = (activeSteps.get(sessionId) ?? []).filter((other) => other !== entry);
		if (rest.length === 0) activeSteps.delete(sessionId);
		else activeSteps.set(sessionId, rest);
		void refreshSteps(sessionId, entry.tabs, undefined).catch(() => undefined);
	}

	api.tabs.onUpdated.addListener((tabId, change) => {
		const regrouped = change.groupId !== undefined;
		if (regrouped || change.status === "loading" || change.status === "complete") void syncShim(tabId, regrouped);
	});
	api.tabGroups.onUpdated.addListener((group) => {
		void api.tabs
			.query({ groupId: group.id })
			.then((groupTabs) => Promise.all(groupTabs.flatMap((tab) => (tab.id === undefined ? [] : [syncShim(tab.id, false)]))))
			.catch(() => undefined);
	});
	api.tabs.onRemoved.addListener((tabId) => void forgetDialogShim(api.storage, tabId).catch(() => undefined));

	function scrub(result: PwExtResult, secrets: string[]): PwExtResult {
		if (result.ok)
			return {
				...result,
				data: {
					...result.data,
					text: cap(redactLiterals(result.data.text, secrets)),
					...(result.data.tools ? { tools: mapTools(result.data.tools, (value) => redactLiterals(value, secrets)) } : {}),
				},
			};
		return secrets.length ? { ...result, error: redactLiterals(result.error, secrets) } : result;
	}

	const ok = (text: string, image?: string): PwExtResult => ({
		ok: true,
		data: { text: mask(text), ...(image ? { image } : {}) },
	});

	function watchTab(tab: LiveTab) {
		let changed = false;
		const onActivated = (info: { tabId: number; windowId: number }) => {
			if (info.windowId === tab.windowId && info.tabId !== tab.id) changed = true;
		};
		const onUpdated = (tabId: number, change: { url?: string; status?: string }) => {
			if (tabId === tab.id && (change.url !== undefined || change.status === "loading"))
				changed = true;
		};
		const onRemoved = (tabId: number) => {
			if (tabId === tab.id) changed = true;
		};
		api.tabs.onActivated.addListener(onActivated);
		api.tabs.onUpdated.addListener(onUpdated);
		api.tabs.onRemoved.addListener(onRemoved);
		return {
			changed: () => changed,
			stop() {
				api.tabs.onActivated.removeListener(onActivated);
				api.tabs.onUpdated.removeListener(onUpdated);
				api.tabs.onRemoved.removeListener(onRemoved);
			},
		};
	}

	const fills = new Map<string, { active: number; kept: boolean }>();

	/** Counts in-flight secret fills of one value, so one failed fill cannot unmask a value another fill wrote. */
	function holdFill(sessionId: string, secret: string) {
		const key = `${sessionId}\n${secret}`;
		const entry = fills.get(key) ?? { active: 0, kept: false };
		entry.active++;
		fills.set(key, entry);
		return {
			alone: () => entry.active === 1 && !entry.kept,
			done(kept: boolean) {
				if (kept) entry.kept = true;
				if (--entry.active === 0) fills.delete(key);
			},
		};
	}

	/** Runs an action that waits in the page. A Stop, a cancel, a deadline or a revoke of what the request uses marks it as canceled there, so it starts nothing more. */
	async function cancelable<T>(gate: PhiGate, tab: LiveTab, where: { target: InjectTarget; world?: "MAIN" }, send: (nonce: string) => Promise<T>): Promise<T> {
		const nonce = crypto.randomUUID();
		const cancel = () => void api.scripting.executeScript({ ...where, func: pwExtCancel as never, args: [nonce] }).catch(() => undefined);
		const signals = [gate.ended, ...(tab.signal ? [tab.signal] : [])];
		for (const signal of signals) signal.addEventListener("abort", cancel, { once: true });
		try {
			return await send(nonce);
		} catch (error) {
			cancel();
			throw error;
		} finally {
			for (const signal of signals) signal.removeEventListener("abort", cancel);
		}
	}

	/** What must still hold at the instant of an injection: the tab is the agent's, and optionally a grant for a page or one frame URL. */
	type InjectGuard = { sessionId: string; gate: PhiGate; grant?: { frameUrl?: string }; phi: boolean; frameAddress?: string };

	/** The one place a page injection of the isolated-world page actions happens; see guardedInject for the ordering guarantee. */
	async function runIn(
		tab: LiveTab,
		action: PwExtPageAction,
		frame: FrameBinding | undefined,
		unmasked: boolean,
		secrets: string[],
		guard: InjectGuard,
	): Promise<PwExtPageResult> {
		const injected = await guardedInject(
			{ tabs: api.tabs, agentTabs },
			{
				tabId: tab.id,
				phi: { gate: guard.gate, address: guard.frameAddress ?? tab.url },
				sessionId: guard.sessionId,
				...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
				...(tab.url === undefined ? {} : { url: tab.url }),
				...(tab.signal ? { signal: tab.signal } : {}),
				page: { scripting: api.scripting, target: inFrame(tab.id, frame) },
				holds: async () => {
					if (!guard.grant) return true;
					const grant =
						guard.grant.frameUrl === undefined
							? await grants.active(guard.sessionId, tab)
							: await grants.activeFrame(guard.sessionId, { url: guard.grant.frameUrl, groupId: tab.groupId });
					return grant !== undefined;
				},
				heldError: UNMASK_ENDED,
			},
			(target) => {
				const send = (sent: PwExtPageAction) =>
					beforeDeadline(
						api.scripting.executeScript({
							target,
							func: pwExtPageAction,
							args: [sent, frame === undefined ? (tab.url as string) : frame.url || null, unmasked, secrets, Date.now() + pageDeadlineMs, ...(guard.phi ? [PHI_HIDDEN] : [])],
						}),
					);
				return action.kind === "pick"
					? cancelable(guard.gate, tab, { target }, (cancel) => send({ ...action, cancel }))
					: send(action);
			},
		);
		if (!injected.ok) {
			if (injected.canceled) throw new Refusal(STOPPED_WORK);
			return { error: injected.error };
		}
		return pageResult(injected.value[0]?.result);
	}

	const liveCheck = (tab: LiveTab, { sessionId, gate }: PhiScoped<PwExtContext>, address: string | undefined) => ({
		tabId: tab.id,
		phi: { gate, address },
		sessionId,
		...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
		...(tab.url === undefined ? {} : { url: tab.url }),
		...(tab.signal ? { signal: tab.signal } : {}),
	});

	async function probeFrame(tab: LiveTab, frame: FrameBinding | undefined, context: PhiScoped<PwExtContext>, address: string | undefined = tab.url): Promise<FrameProbe | undefined> {
		try {
			const injected = await guardedInject(
				{ tabs: api.tabs, agentTabs },
				liveCheck(tab, context, address),
				() =>
					beforeDeadline(
						api.scripting.executeScript({
							target: inFrame(tab.id, frame),
							func: pwExtFrameProbe,
							args: [frame === undefined ? (tab.url ?? null) : frame.url || null],
						}),
					),
			);
			if (!injected.ok) {
				if (injected.canceled) throw new Refusal(STOPPED_WORK);
				return undefined;
			}
			return isFrameProbe(injected.value[0]?.result) ? injected.value[0].result : undefined;
		} catch (error) {
			if (error instanceof Refusal) throw error;
			return undefined;
		}
	}

	/** Pairs the iframe elements of one frame with its child frames; undefined when the pairing cannot account for every element. */
	async function pairedChildren(tab: LiveTab, listed: readonly FrameInfo[], parent: FrameInfo, context: PhiScoped<PwExtContext>) {
		const byId = new Map(listed.map((entry) => [entry.frameId, entry]));
		const addressOf = (frame: FrameInfo) => effectiveFrameUrl(frame, byId, tab.url);
		const siblings = listed.filter((entry) => entry.parentFrameId === parent.frameId);
		const probes = new Map<number, FrameProbe | undefined>();
		const pass: CapturePass = {};
		for (const sibling of siblings) {
			const blocked = await frameBlock(context.sessionId, tab, sibling, byId, "full", context.phiSites, pass);
			probes.set(sibling.frameId, blocked ? undefined : await probeFrame(tab, bindFrame(sibling), context, addressOf(sibling)));
		}
		const parentProbe = await probeFrame(tab, parent.frameId === listed[0]?.frameId ? undefined : bindFrame(parent), context, addressOf(parent));
		if (!parentProbe || listed.length >= MAX_FRAMES || parentProbe.iframes.length !== siblings.length) return undefined;
		return matchIframes(siblings, probes, parentProbe.iframes, parent.url);
	}

	/** Why pw --ext must not read or act in this frame, or undefined when it may. Phi checks run only when phiSites is given. */
	async function frameBlock(
		sessionId: string,
		tab: Pick<LiveTab, "url">,
		frame: FrameInfo,
		byId: ReadonlyMap<number, FrameInfo>,
		need: "read" | "full",
		phiSites?: readonly string[],
		pass?: CapturePass,
	): Promise<string | undefined> {
		if (frameAddressUnknown(frame, byId)) return "frame address unknown";
		const url = effectiveFrameUrl(frame, byId, tab.url);
		if (!allowedPage(url) || mailbox(url)) return "not a page pw --ext may use";
		if (phiSites && (await phiRefusal(sessionId, url, phiSites, pass))) return "protected site";
		const frameSite = siteOf(url).key;
		if (await control.allowed(sessionId, frameSite)) return undefined;
		if (need === "read" && (await control.readAllowed(sessionId, frameSite, now()))) return undefined;
		return "site not allowed for this session";
	}

	/** Why a screenshot must not be taken because a frame of the tab is on a PHI site, or undefined when none is. */
	async function phiFrameRefusal(tab: LiveTab, context: PhiScoped<PwExtContext>, passed: () => readonly (string | undefined)[] = () => []): Promise<string | undefined> {
		const listed = await listEveryFrame(api, tab.id);
		if (!listed) return FRAMES_UNKNOWN;
		const byId = new Map(listed.map((entry) => [entry.frameId, entry]));
		const checked = new Set<string | undefined>();
		let addresses = [...passed(), ...listed.map((frame) => (frameAddressUnknown(frame, byId) ? undefined : effectiveFrameUrl(frame, byId, tab.url)))];
		const shown = new Map<string, string>();
		const pass: CapturePass = {};
		while (addresses.length > 0) {
			for (const url of addresses) {
				checked.add(url);
				if (url === undefined) return FRAMES_UNKNOWN;
				let site: string;
				try {
					site = siteOf(url).key;
				} catch {
					return FRAMES_UNKNOWN;
				}
				const origin = phiAddress(phiPageAddress(url));
				if (shown.has(origin)) continue;
				context.gate.watch(url);
				const refusal = await phiRefusal(context.sessionId, url, context.phiSites, pass);
				if (refusal) return `${refusal} A frame of this page is on ${site}, and a screenshot would show it. Nothing was captured.`;
				shown.set(origin, url);
			}
			addresses = passed().filter((url) => !checked.has(url));
		}
		const lost = async (): Promise<string | undefined> => {
			for (const url of shown.values()) if (listLostSince?.(context.gate.since) && (await allowances?.levelOf(url)) !== "all") return LIST_WAS_UNKNOWN;
			return undefined;
		};
		const listLost = await lost();
		if (listLost) return listLost;
		context.gate.require(lost);
		for (const url of shown.values()) context.gate.use(url);
		return undefined;
	}

	const frameGate: FrameGate = async ({ sessionId, tabId, frameId, phiSites }) => {
		const tab = await api.tabs.get(tabId).catch(() => undefined);
		const frames = await listFrames(api, tabId);
		const frame = frames.find((entry) => entry.frameId === frameId);
		if (!tab || !frame) return FRAME_GONE;
		const byId = new Map(frames.map((entry) => [entry.frameId, entry]));
		return (await frameBlock(sessionId, tab, frame, byId, "full", phiSites ?? [])) ?? { ...bindFrame(frame), address: effectiveFrameUrl(frame, byId, tab.url) };
	};

	/** Builds the frame numbering and ambiguity flags off to the side and publishes them only when the snapshot succeeds; frame writes wait out the refresh. */
	async function snapshotFrames(
		tab: LiveTab,
		unmasked: boolean,
		secrets: string[],
		context: PhiScoped<PwExtContext>,
	): Promise<PwExtPageResult | Framed> {
		frameRegistry.beginRefresh(tab.id);
		try {
			return await snapshotFramesRun(tab, unmasked, secrets, context);
		} finally {
			frameRegistry.endRefresh(tab.id);
		}
	}

	async function snapshotFramesRun(
		tab: LiveTab,
		unmasked: boolean,
		secrets: string[],
		context: PhiScoped<PwExtContext>,
	): Promise<PwExtPageResult | Framed> {
		const listed = await listFrames(api, tab.id);
		const frames: FrameInfo[] = listed.length > 0 ? listed : [{ frameId: 0, parentFrameId: -1 }];
		const byId = new Map(frames.map((frame) => [frame.frameId, frame]));
		const reasons: (string | undefined)[] = [];
		const pass: CapturePass = {};
		for (const [n, frame] of frames.entries()) {
			const parent = frames.findIndex((entry) => entry.frameId === frame.parentFrameId);
			reasons[n] =
				n === 0
					? undefined
					: reasons[parent]
						? "inside a frame that was not read"
						: await frameBlock(context.sessionId, tab, frame, byId, "read", context.phiSites, pass);
		}
		const frameGrants = await Promise.all(
			frames.map((frame, n) =>
				n === 0 || reasons[n]
					? undefined
					: grants.activeFrame(context.sessionId, { url: effectiveFrameUrl(frame, byId, tab.url), groupId: tab.groupId }),
			),
		);
		const bound = (n: number) => (n === 0 ? undefined : bindFrame(frames[n] as FrameInfo));
		const results = await Promise.all(
			frames.map((_, n) =>
				n === 0
					? runIn(tab, { kind: "snapshot" }, undefined, unmasked, secrets, { sessionId: context.sessionId, gate: context.gate, phi: false })
					: reasons[n]
						? undefined
						: runIn(tab, { kind: "snapshot", refPrefix: `f${n}` }, bound(n), frameGrants[n] !== undefined, secrets, { sessionId: context.sessionId, gate: context.gate, phi: false, frameAddress: effectiveFrameUrl(frames[n] as FrameInfo, byId, tab.url) }).catch(
								(error: unknown) => {
									if (error instanceof Refusal) throw error;
									return undefined;
								},
							),
			),
		);
		const top = results[0];
		if (!top || !("tree" in top)) return top ?? { error: "The page returned an unexpected result." };
		const probed = new Map<number, FrameProbe | undefined>(
			frames.length === 1
				? []
				: await Promise.all(
				frames.map(async (frame, n) => [frame.frameId, reasons[n] ? undefined : await probeFrame(tab, n === 0 ? (frames[0]?.documentId ? bindFrame(frames[0] as FrameInfo) : undefined) : bound(n), context, effectiveFrameUrl(frame, byId, tab.url))] as const),
			),
		);
		const fresh = await Promise.all(
			frames.map((frame, n) =>
				n === 0 || reasons[n]
					? undefined
					: grants.activeFrame(context.sessionId, { url: effectiveFrameUrl(frame, byId, tab.url), groupId: tab.groupId }),
			),
		);
		const clean1 = (text: string, n: number) =>
			clean(text, { unmasked: n === 0 ? unmasked : fresh[n] !== undefined && frameGrants[n] !== undefined, secrets });
		const snapshots = results.map((result, n) =>
			result && "tree" in result ? { tree: clean1(result.tree, n), text: clean1(result.text, n) } : undefined,
		);
		const texts: string[] = [];
		const guessed = new Set<number>();
		const placement = new Map<number, { parentFrameId: number; index: number }>();
		const treeOf = (n: number): string => {
			const children = frames.filter((frame, index) => index > 0 && frame.parentFrameId === frames[n]?.frameId);
			const probe = probed.get((frames[n] as FrameInfo).frameId);
			const matched = probe ? matchIframes(children, probed, probe.iframes, frames[n]?.url) : undefined;
			const paired = matched?.paired;
			for (const [index, frameId] of paired ?? []) placement.set(frameId, { parentFrameId: (frames[n] as FrameInfo).frameId, index });
			for (const frameId of matched?.tied ?? []) guessed.add(frameId);
			for (const frameId of matched?.redirectable ?? []) guessed.add(frameId);
			if (!matched && children.length > 1) for (const child of children) guessed.add(child.frameId);
			return (snapshots[n]?.tree ?? "")
				.split("\n")
				.flatMap((line) => {
					const marked = /^(\s*- iframe.*?) \[frame=(\d+)\]$/.exec(line);
					if (!marked) return [line];
					const at = Number(marked[2]);
					const frameId = paired ? paired.get(at) : children[at]?.frameId;
					const child = frames.findIndex((frame) => frame.frameId === frameId);
					if (child < 1) return [marked[1] as string];
					if (reasons[child]) return [`${marked[1]} [not read: ${reasons[child]}]`];
					const shown = snapshots[child];
					if (!shown) return [marked[1] as string];
					if (shown.text) texts.push(`[frame f${child}]\n${shown.text}`);
					const inner = treeOf(child);
					const label = guessed.has((frames[child] as FrameInfo).frameId) ? `${marked[1]} [ambiguous frame: read only]` : (marked[1] as string);
					if (!inner) return [label];
					const pad = `${/^\s*/.exec(line)?.[0] ?? ""}  `;
					return [`${label}:`, ...inner.split("\n").map((row) => pad + row)];
				})
				.join("\n");
		};
		const tree = treeOf(0);
		const ambiguous = new Set(guessed);
		for (const frame of frames) if (ambiguous.has(frame.parentFrameId)) ambiguous.add(frame.frameId);
		frameRegistry.remember(
			tab.id,
			frames.map((frame) => frame.frameId),
			ambiguous,
			placement,
		);
		return {
			tree: tree.slice(0, MAX_SNAPSHOT_TREE_CHARS),
			text: [snapshots[0]?.text ?? "", ...texts].filter(Boolean).join("\n\n").slice(0, MAX_SNAPSHOT_TEXT_CHARS),
			cleaned: true,
		};
	}

	type Destination =
		| { ok: true; frame: FrameBinding | undefined; target: string; url: string; grant?: UnmaskGrant }
		| { ok: false; error: string };

	/** Resolves a target to the document it lives in, after the frame checks; a frame grant is found, not asked for. */
	async function destinationOf(
		tab: LiveTab,
		target: string,
		context: PhiScoped<PwExtContext>,
		hidden: boolean,
		write = true,
	): Promise<Destination> {
		const located = frameTarget(frameRegistry, tab.id, target, { write, hidden });
		if (!located.ok) return { ok: false, error: located.error };
		if (located.frameId === undefined) return { ok: true, frame: undefined, target, url: tab.url as string };
		const notFound = { ok: false as const, error: refNotFound(target, hidden) };
		const frames = await listFrames(api, tab.id);
		const byId = new Map(frames.map((entry) => [entry.frameId, entry]));
		const frame = byId.get(located.frameId);
		if (!frame) return notFound;
		const block = await frameBlock(context.sessionId, tab, frame, byId, "full", context.phiSites);
		if (block) return { ok: false, error: `${target} is in a frame pw --ext may not use (${block}). Nothing ran.` };
		const url = effectiveFrameUrl(frame, byId, tab.url);
		context.gate.use(url);
		const grant = await grants.activeFrame(context.sessionId, { url, groupId: tab.groupId });
		return { ok: true, frame: bindFrame(frame), target: located.target, url, ...(grant ? { grant } : {}) };
	}

	/** True while the tab is still the agent's, in the same group and on the same page, as when it was validated. */
	async function stillOwned(tab: LiveTab, sessionId: string): Promise<boolean> {
		const live = await api.tabs.get(tab.id).catch(() => undefined);
		return (
			live !== undefined &&
			live.groupId === tab.groupId &&
			live.url === tab.url &&
			(await agentTabs.owns({ sessionId, tabId: tab.id }))
		);
	}

	/** Asks the person to let the agent fill a password in this frame; the grant covers the frame's own origin only. */
	async function askFrameUnmask(
		tab: LiveTab,
		frame: FrameBinding,
		url: string,
		context: PhiScoped<PwExtContext>,
	): Promise<Asked<UnmaskGrant>> {
		const origin = new URL(url).origin;
		const choice = await askPerson(context, {
			title: "Let the agent fill a password in an iframe?",
			origin,
			denyText: FRAME_UNMASK_DENIED,
			lines: [
				`Iframe: ${origin}`,
				`Top page: ${new URL(tab.url as string).origin}`,
				`Agent: ${context.agentIdentity}`,
				`Tab group: ${groupTitle(context)}`,
				`Lets the agent fill password fields inside this iframe, from a value it never echoes. The password goes to ${origin}.`,
				"Shows email addresses in pw --ext output from this iframe's site. It does not reach the top page or other frames.",
				`Ends in ${PW_EXT_UNMASK_DEFAULT_MINUTES} minutes, on pw --ext unmask --off, or when the agent's tab group closes.`,
			],
		});
		if (tab.signal?.aborted) throw new Refusal(STOPPED_WORK);
		if (choice.answer !== "allow") return { suffix: withReason("", choice) };
		await assertTargetUnchanged(tab, frame, origin, context.sessionId);
		if (tab.signal?.aborted) throw new Refusal(STOPPED_WORK);
		if (context.gate.revoked()) throw new Refusal(REVOKED_DURING);
		const granted: UnmaskGrant = { origin, groupId: tab.groupId ?? -1, until: now() + PW_EXT_UNMASK_DEFAULT_MINUTES * 60_000, frame: true };
		await grants.grant(context.sessionId, granted, () => tab.signal?.aborted === true || context.gate.revoked());
		return { granted };
	}

	/** After an approval: the tab is still in its group on its page, a frame is still the same document on the same origin, and each site still has full access. */
	async function assertTargetUnchanged(tab: LiveTab, frame: FrameBinding | undefined, origin: string, sessionId: string): Promise<void> {
		const live = await api.tabs.get(tab.id).catch(() => undefined);
		let stillThere = live !== undefined && live.groupId === tab.groupId && live.url === tab.url;
		if (stillThere && frame !== undefined) {
			const listed = await listFrames(api, tab.id);
			const same = listed.find((entry) => entry.frameId === frame.frameId && entry.documentId === frame.documentId);
			const byId = new Map(listed.map((entry) => [entry.frameId, entry]));
			stillThere = same !== undefined && new URL(effectiveFrameUrl(same, byId, live?.url)).origin === origin;
		}
		if (!stillThere) throw new Refusal("The page changed while the approval was open; nothing was filled. Retry.");
		for (const url of [tab.url as string, origin])
			if (!(await siteStillAllowed("fill", url, sessionId)))
				throw new Refusal(`${siteOf(url).key} is no longer allowed for this session; nothing was filled.`);
	}

	/**
	 * Asks the person for one fill of a credential into a site that is not the credential's own, naming both sites,
	 * on every fill. The answer stores no grant; it covers this one fill for two minutes at most.
	 */
	async function askExtraSite(
		tab: LiveTab,
		where: { frame: FrameBinding | undefined; url: string },
		context: PhiScoped<PwExtContext>,
		credential: { site: string; into: string },
	): Promise<Asked<{ until: number }>> {
		const origin = new URL(where.url).origin;
		const choice = await askPerson(context, {
			title: `Fill the password for ${credential.site} into ${credential.into}?`,
			origin,
			denyText: EXTRA_SITE_DENIED,
			lines: [
				`Password for: ${credential.site}`,
				`Fill into: ${credential.into}`,
				...(where.frame === undefined
					? [`Page: ${origin}`]
					: [`Iframe: ${origin}`, `Top page: ${new URL(tab.url as string).origin}`]),
				`Agent: ${context.agentIdentity}`,
				`Tab group: ${groupTitle(context)}`,
				`The password for ${credential.site} goes to ${origin}, once, from a value the agent never sees. You are asked again for every fill.`,
			],
		});
		if (tab.signal?.aborted) throw new Refusal(STOPPED_WORK);
		if (choice.answer !== "allow") return { suffix: withReason("", choice) };
		await assertTargetUnchanged(tab, where.frame, origin, context.sessionId);
		if (tab.signal?.aborted) throw new Refusal(STOPPED_WORK);
		return { granted: { until: now() + EXTRA_SITE_FILL_MS } };
	}

	/** The frame that holds the focus, followed through iframes, after the same frame checks a pointer target gets. */
	async function focusedDestination(tab: LiveTab, context: PhiScoped<PwExtContext>): Promise<Destination> {
		const uncertain = (why: string): Destination => ({ ok: false, error: `${why} The keys go to the focused element, so nothing was sent.` });
		let frame: FrameBinding | undefined;
		for (let hops = 0; hops <= MAX_FRAMES; hops++) {
			const listed = await listFrames(api, tab.id);
			const byId = new Map(listed.map((entry) => [entry.frameId, entry]));
			const here = frame === undefined ? (listed[0] ?? { frameId: 0, parentFrameId: -1, url: tab.url }) : byId.get(frame.frameId);
			if (!here) return uncertain("The focused frame is gone.");
			const block = await frameBlock(context.sessionId, tab, here, byId, "full", context.phiSites);
			if (block) return { ok: false, error: `The focus is in a frame pw --ext may not use (${block}). Nothing was sent.` };
			const injected = await guardedInject(
				{ tabs: api.tabs, agentTabs },
				liveCheck(tab, context, frame === undefined ? tab.url : effectiveFrameUrl(here, byId, tab.url)),
				() =>
					api.scripting.executeScript({
						target: inFrame(tab.id, frame),
						func: pwExtFocusedFrame as never,
						args: [frame === undefined ? (tab.url ?? null) : frame.url || null],
					}),
			);
			if (!injected.ok) {
				if (injected.canceled) throw new Refusal(STOPPED_WORK);
				return { ok: false, error: injected.error };
			}
			const seen = injected.value[0]?.result as { inner: number | null } | { error: string } | undefined;
			if (!seen || !("inner" in seen)) return { ok: false, error: seen && "error" in seen ? seen.error : "The page returned an unexpected result." };
			if (seen.inner === null)
				return frame === undefined
					? { ok: true, frame: undefined, target: "", url: tab.url as string }
					: { ok: true, frame, target: "", url: effectiveFrameUrl(here, byId, tab.url) };
			const matched = await pairedChildren(tab, listed, here, context);
			const child = matched?.paired.get(seen.inner);
			const info = child === undefined ? undefined : byId.get(child);
			if (!matched || !info || matched.tied.has(info.frameId) || matched.redirectable.has(info.frameId))
				return uncertain("pw --ext cannot tell which iframe holds the focus, or the frame list is incomplete.");
			frame = bindFrame(info);
		}
		return uncertain("The focus is nested too deep.");
	}

	type TrustedVerb = "click" | "dblclick" | "hover" | "mousewheel" | "type" | "press";

	/**
	 * Sends real input through chrome.debugger for one action. The debugger is attached only for this action, is used for
	 * Input.dispatchMouseEvent, Input.dispatchKeyEvent and Input.insertText and for nothing else, and is detached in finally.
	 * Every step reruns the tab, grant, frame and abort checks through guardedInject.
	 */
	async function trustedAction(
		request: PwExtRequest,
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal | undefined,
	): Promise<PwExtResult> {
		if (await context.gate.enter(tab.url, "hide")) return { ok: false, error: TRUSTED_ON_PHI };
		const refuse = async (error: string): Promise<PwExtResult> => ({
			ok: false,
			error: clean(error, { secrets: await grants.secrets(context.sessionId).catch(() => []) }),
		});
		const kind = request.verb as TrustedVerb;
		const inputKind = kind === "type" || kind === "press" ? "keyboard" : "mouse";
		const pointer = request.target !== undefined && inputKind === "mouse";
		let where: Destination = { ok: true, frame: undefined, target: "", url: tab.url as string };
		if (pointer) where = await destinationOf(tab, request.target as string, context, false);
		else if (inputKind === "keyboard") where = await focusedDestination(tab, context);
		if (!where.ok) return refuse(where.error);
		const isFrame = where.frame !== undefined;
		const origin = new URL(where.url).origin;
		const approved = async () =>
			(await grants.activeTrusted(context.sessionId, { url: where.url, groupId: tab.groupId, frame: isFrame, kind: inputKind })) !== undefined;

		if (!(await approved())) {
			const trustedRefused = `Real ${inputKind} input on ${origin} was not allowed; nothing was sent. Ask the person, then run the command again.`;
			const choice = await askPerson(context, {
				title: `Allow real ${inputKind.toUpperCase()} input on ${origin}?`,
				origin,
				denyText: trustedRefused,
				lines: [
					`Agent: ${context.agentIdentity}`,
					`Session: ${context.sessionId}`,
					`Tab group: ${groupTitle(context)}`,
					isFrame ? `Iframe: ${origin} (top page ${new URL(tab.url as string).origin})` : `Page: ${origin}`,
					"Chrome will show a bar that says a debugger is attached, for the few moments each action takes.",
					inputKind === "mouse"
						? "Covers clicks, double clicks, hover and the wheel, sent as if you did them. It never reads page data."
						: "Covers typed text and key presses, sent as if you did them. It never reads page data.",
					"Ends on pw --ext trusted --off, on unmask --off, or when the agent's tab group closes.",
				],
			});
			if (tab.signal?.aborted || signal?.aborted) return CANCELED;
			if (choice.answer !== "allow") return refuse(withReason(trustedRefused, choice));
			await assertTargetUnchanged(tab, where.frame, origin, context.sessionId);
			if (tab.signal?.aborted || signal?.aborted) return CANCELED;
			if (context.gate.revoked()) throw new Refusal(REVOKED_DURING);
			await grants.grant(context.sessionId, {
				origin,
				groupId: tab.groupId ?? -1,
				until: now() + TRUSTED_GRANT_MS,
				trusted: inputKind,
				...(isFrame ? { frame: true as const } : {}),
			}, () => tab.signal?.aborted === true || signal?.aborted === true || context.gate.revoked());
		}
		const debuggerApi = api.debugger;
		if (!debuggerApi) return refuse(NO_DEBUGGER);

		const topInfo: FrameInfo = { frameId: 0, parentFrameId: -1, url: tab.url as string };
		const holds = async (): Promise<boolean> => {
			if (!(await approved())) return false;
			if ((await frameBlock(context.sessionId, tab, topInfo, new Map(), "full", context.phiSites)) !== undefined) return false;
			if (where.ok && where.frame) {
				const gated = await frameGate({ sessionId: context.sessionId, tabId: tab.id, frameId: where.frame.frameId, phiSites: context.phiSites });
				return typeof gated !== "string" && gated.documentId === where.frame.documentId;
			}
			return true;
		};
		const check = {
			tabId: tab.id,
			phi: { gate: context.gate, address: where.url },
			sessionId: context.sessionId,
			...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
			...(tab.url === undefined ? {} : { url: tab.url }),
			...(signal ? { signal } : tab.signal ? { signal: tab.signal } : {}),
			holds,
			heldError: TRUSTED_DENIED,
		};
		const stepped = async <T>(
			inject: () => Promise<T>,
			before?: () => Promise<string | undefined>,
			address: string | undefined = check.phi.address,
		): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
			const refused = await before?.();
			if (refused !== undefined) return { ok: false, error: refused };
			return guardedInject({ tabs: api.tabs, agentTabs }, { ...check, phi: { gate: context.gate, address } }, inject);
		};

		let steps: Step[];
		let label = "the focused element";
		let localPoint: Point | undefined;
		const ancestors: { parent: FrameBinding | undefined; index: number; point: Point; url: string | null; address: string }[] = [];
		const hitCheck = async (): Promise<string | undefined> => {
			if (!localPoint) return undefined;
			const point = localPoint;
			for (const level of ancestors) {
				const seen = await stepped(() =>
					api.scripting.executeScript({
						target: inFrame(tab.id, level.parent),
						func: pwExtHitTestIframe as never,
						args: [level.index, level.point.x, level.point.y, level.url],
					}),
					undefined,
					level.address,
				);
				if (!seen.ok) return seen.error;
				const answer = seen.value[0]?.result as { ok: true } | { error: string } | undefined;
				if (!answer || !("ok" in answer)) return answer && "error" in answer ? answer.error : "The page returned an unexpected result.";
			}
			const tested = await stepped(() =>
				api.scripting.executeScript({
					target: inFrame(tab.id, where.ok ? where.frame : undefined),
					func: pwExtHitTest as never,
					args: [(where as { target: string }).target, point.x, point.y, isFrame ? ((where as { frame: FrameBinding }).frame.url || null) : (tab.url ?? null)],
				}),
			);
			if (!tested.ok) return tested.error;
			const result = tested.value[0]?.result as { ok: true } | { error: string } | undefined;
			return result && "ok" in result ? undefined : (result && "error" in result ? result.error : "The page returned an unexpected result.");
		};
		const pointInfo = async (x: number, y: number): Promise<{ desc: string } | { error: string }> => {
			const seen = await stepped(() =>
				api.scripting.executeScript({ target: inFrame(tab.id, undefined), func: pwExtPointInfo as never, args: [x, y, tab.url ?? null] }),
				undefined,
				tab.url,
			);
			if (!seen.ok) return { error: seen.error };
			const info = seen.value[0]?.result as { vw: number; vh: number; desc: string; overFrame: boolean } | { error: string } | undefined;
			if (!info || "error" in info) return { error: info && "error" in info ? info.error : "The page returned an unexpected result." };
			if (!withinViewport({ x, y }, info)) return { error: `The point ${x},${y} is outside the top viewport (${info.vw}x${info.vh} CSS pixels); nothing was sent.` };
			if (info.overFrame)
				return { error: `The point ${x},${y} is over an iframe (${info.desc}); pw --ext does not aim real input into iframes by position. Use a ref inside it; nothing was sent.` };
			return { desc: info.desc };
		};
		let aim: () => Promise<string | undefined> = async () => undefined;
		if (inputKind === "keyboard")
			aim = async () => {
				const again = await focusedDestination(tab, context);
				if (!again.ok) return again.error;
				return again.frame?.frameId === (where.ok ? where.frame?.frameId : undefined) && again.frame?.documentId === (where.ok ? where.frame?.documentId : undefined)
					? undefined
					: "The focus moved to another frame; nothing was sent.";
			};
		try {
			const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
			if (kind === "type") steps = [...typeSequence(request.text as string), ...(request.submit ? keySequence("Enter", mac) : [])];
			else if (kind === "press") steps = keySequence(request.key as string, mac);
			else if (request.at !== undefined) {
				const [ax, ay] = request.at;
				const placed = await pointInfo(ax, ay);
				if ("error" in placed) return refuse(placed.error);
				label = `at ${ax},${ay} (${placed.desc} in the top page)`;
				aim = async () => (await pointInfo(ax, ay) as { error?: string }).error;
				steps = kind === "mousewheel" ? wheelSequence({ x: ax, y: ay }, request.dx as number, request.dy as number) : mouseSequence(kind as "click" | "dblclick" | "hover", { x: ax, y: ay });
			} else if (kind === "mousewheel" && request.target === undefined) {
				const top = await probeFrame(tab, undefined, context);
				if (!top) return refuse("The page did not report its size; nothing was sent. Retry.");
				const center = { x: top.w / 2, y: top.h / 2 };
				const placed = await pointInfo(center.x, center.y);
				if ("error" in placed) return refuse(placed.error);
				aim = async () => (await pointInfo(center.x, center.y) as { error?: string }).error;
				steps = wheelSequence(center, request.dx as number, request.dy as number);
			}
			else {
				const found = await stepped(() =>
					api.scripting.executeScript({
						target: inFrame(tab.id, where.ok ? where.frame : undefined),
						func: pwExtTrustedProbe as never,
						args: [(where as { target: string }).target, isFrame ? ((where as { frame: FrameBinding }).frame.url || null) : (tab.url ?? null)],
					}),
				);
				if (!found.ok) return refuse(found.error);
				const probe = found.value[0]?.result as ProbeResult | undefined;
				if (!probe || "error" in probe) return refuse(probe && "error" in probe ? probe.error : "The page returned an unexpected result.");
				label = probe.label;
				localPoint = { x: probe.x, y: probe.y };
				const offsets: { left: number; top: number }[] = [];
				let view = { vw: probe.vw, vh: probe.vh };
				if (isFrame) {
					const listed = await listFrames(api, tab.id);
					const byId = new Map(listed.map((entry) => [entry.frameId, entry]));
					const topId = listed[0]?.frameId ?? 0;
					let at = (where as { frame: FrameBinding }).frame.frameId;
					for (let hops = 0; at !== topId; hops++) {
						const placed = frameRegistry.placementOf(tab.id, at);
						const parent = placed ? byId.get(placed.parentFrameId) : undefined;
						if (!placed || !parent || hops >= 16) return refuse(`Ref ${request.target} is not placed in its parent frame. Run dg pw --ext snapshot again.`);
						const again = await pairedChildren(tab, listed, parent, context);
						if (again?.redirectable.has(at))
							return refuse(
								`The iframe of ${request.target} cannot be told apart from an equal-sized sibling that a redirect could swap with it, so pw --ext will not aim real input at it; nothing was sent.`,
							);
						if (!again || again.paired.get(placed.index) !== at || again.tied.has(at))
							return refuse(`The iframe of ${request.target} moved, can no longer be told apart, or has an incomplete frame list since the snapshot; nothing was sent. Run dg pw --ext snapshot again.`);
						const rect = await stepped(() =>
							api.scripting.executeScript({
								target: inFrame(tab.id, parent.frameId === topId ? undefined : bindFrame(parent)),
								func: pwExtIframeRect as never,
								args: [placed.index, parent.frameId === topId ? (tab.url ?? null) : parent.url ? bindFrame(parent).url || null : null],
							}),
							undefined,
							effectiveFrameUrl(parent, byId, tab.url),
						);
						if (!rect.ok) return refuse(rect.error);
						const got = rect.value[0]?.result as IframeRect | { error: string } | null | undefined;
						if (got && "error" in got) return refuse(got.error);
						if (!got) return refuse("The parent frame changed; nothing was sent. Run dg pw --ext snapshot again.");
						offsets.push(got);
						ancestors.push({
							parent: parent.frameId === topId ? undefined : bindFrame(parent),
							index: placed.index,
							point: topPoint({ x: probe.x, y: probe.y }, offsets),
							url: parent.frameId === topId ? (tab.url ?? null) : bindFrame(parent).url || null,
							address: effectiveFrameUrl(parent, byId, tab.url),
						});
						view = { vw: got.vw, vh: got.vh };
						at = placed.parentFrameId;
					}
				}
				aim = hitCheck;
				const at = topPoint({ x: probe.x, y: probe.y }, offsets);
				if (!withinViewport(at, view)) return refuse(`${label} is not visible in the top viewport; nothing was sent.`);
				steps = kind === "mousewheel" ? wheelSequence(at, request.dx as number, request.dy as number) : mouseSequence(kind as "click" | "dblclick" | "hover", at);
			}
		} catch (error) {
			if (error instanceof Refusal) throw error;
			return refuse(error instanceof Error ? error.message : "Trusted input failed before it sent anything.");
		}

		const covered = await aim();
		if (covered) return refuse(covered);
		const target = { tabId: tab.id };
		const blocked = (error: unknown): string | undefined =>
			error instanceof Error && /chrome-extension:\/\/|different extension/i.test(error.message) ? OTHER_EXTENSION_FRAME : undefined;
		let attached: Awaited<ReturnType<typeof stepped<void>>>;
		try {
			attached = await stepped(() => debuggerApi.attach(target, "1.3"));
		} catch (error) {
			await debuggerApi.detach(target).catch(() => undefined);
			return refuse(blocked(error) ?? (error instanceof Error ? error.message : "The browser would not attach the debugger."));
		}
		if (!attached.ok) return refuse(attached.error);
		const held: Step[] = [];
		let sentAny = false;
		const stop = (error: string): Promise<PwExtResult> =>
			refuse(
				sentAny
					? `${error.replace(/[;,]? ?nothing was sent\.?/gi, "").trim()} Part of the input was already sent; every key or button it held was released.`
					: error,
			);
		try {
			for (const [index, step] of steps.entries()) {
				const sent = await stepped(async () => {
					const release = releaseOf(steps, index);
					if (release) held.push(release);
					sentAny = true;
					await debuggerApi.sendCommand(target, step.method, step.params);
					if (isRelease(step)) held.splice(0, held.length, ...held.filter((entry) => entry !== step));
				}, isRelease(step) ? undefined : aim);
				if (!sent.ok) return await stop(sent.error);
			}
		} catch (error) {
			return await stop(blocked(error) ?? (error instanceof Error ? error.message : "The browser refused the input."));
		} finally {
			for (const release of held.reverse()) await debuggerApi.sendCommand(target, release.method, release.params).catch(() => undefined);
			await debuggerApi.detach(target).catch(() => undefined);
		}
		const done: Record<TrustedVerb, () => string> = {
			click: () => `clicked ${label}`,
			dblclick: () => `double-clicked ${label}`,
			hover: () => `hovered ${label}`,
			mousewheel: () => `scrolled the wheel by ${request.dx}, ${request.dy}${request.at !== undefined ? ` ${label}` : ""}`,
			type: () => {
				const count = [...(request.text as string)].length;
				return `typed ${count} character${count === 1 ? "" : "s"}`;
			},
			press: () => `pressed ${request.key}`,
		};
		return ok(`### Result\n${done[kind]()} with real input`);
	}

	async function inPage(
		tab: LiveTab,
		action: PwExtPageAction,
		unmasked: boolean,
		secrets: string[],
		context: PhiScoped<PwExtContext>,
		phi: boolean,
		validated?: Destination,
	) {
		if (tab.signal?.aborted) throw new Refusal(STOPPED_WORK);
		if (action.kind === "snapshot") return snapshotFrames(tab, unmasked, secrets, context);
		if (!("target" in action)) return runIn(tab, action, undefined, unmasked, secrets, { sessionId: context.sessionId, gate: context.gate, phi });
		const where = validated ?? (await destinationOf(tab, action.target, context, phi, action.kind !== "count"));
		if (!where.ok) return { error: where.error };
		if (where.frame === undefined)
			return runIn(tab, action, undefined, unmasked, secrets, {
				sessionId: context.sessionId,
				gate: context.gate,
				phi,
				...(action.kind === "fill" && action.secret && unmasked ? { grant: {} } : {}),
			});
		let grant = where.grant;
		if (action.kind === "fill" && action.secret && !grant) {
			const asked = await askFrameUnmask(tab, where.frame, where.url, context);
			if (!("granted" in asked)) return { error: `${FRAME_UNMASK_DENIED}${asked.suffix}` };
			grant = asked.granted;
		}
		const sent: PwExtPageAction =
			action.kind === "fill"
				? {
						kind: "fill",
						target: where.target,
						value: action.value,
						...(action.secret ? { secret: true, ...(grant ? { until: grant.until } : {}) } : {}),
					}
				: { ...action, target: where.target };
		try {
			const result = await runIn(tab, sent, where.frame, grant !== undefined, secrets, {
				sessionId: context.sessionId,
				gate: context.gate,
				phi,
				frameAddress: where.url,
				...(action.kind === "fill" && action.secret ? { grant: { frameUrl: where.url } } : {}),
			});
			const stillGranted = await grants.activeFrame(context.sessionId, { url: where.url, groupId: tab.groupId });
			const frameUnmasked = grant !== undefined && stillGranted !== undefined;
			if ("error" in result) return { error: namedBy(result.error, where.target, action.target), frameUnmasked };
			if (!("detail" in result)) return result;
			return { detail: result.detail, frameUnmasked };
		} catch (error) {
			if (error instanceof Refusal) throw error;
			return { error: refNotFound(action.target, phi) };
		}
	}

	async function dialogs(
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		action: PwExtDialogAction,
		options: { unmasked: boolean; secrets: string[] },
	): Promise<PwExtDialogState> {
		await beforeDeadline(syncShim(tab.id, false));
		const state = dialogState(
			await beforeDeadline(inMain(context.gate, tab, pwExtDialogs as never, [action, tab.url, tab.groupId ?? -1, await epochOf(context, tab)])),
		);
		if ("error" in state) throw new PageError(maskRaw(state.error, RAW_ERROR_MAX, options));
		return state;
	}

	/** A MAIN-world injection into an agent tab; a tab of the person's own, which carries no session, is checked for abort only. Arguments from a function get the nonce of an action that can be canceled. */
	async function inMain(
		gate: PhiGate,
		tab: LiveTab,
		func: (...args: never[]) => unknown,
		args: unknown[] | ((cancel: string) => unknown[]),
	): Promise<unknown> {
		const injected = await guardedInject(
			{ tabs: api.tabs, agentTabs },
			{
				tabId: tab.id,
				phi: { gate, address: tab.url },
				...(tab.sessionId === undefined ? {} : { sessionId: tab.sessionId }),
				...(tab.sessionId === undefined || tab.groupId === undefined ? {} : { groupId: tab.groupId }),
				...(tab.signal ? { signal: tab.signal } : {}),
				page: { scripting: api.scripting, target: { tabId: tab.id } },
			},
			(target) => {
				const where = { target, world: "MAIN" as const };
				return typeof args === "function"
					? cancelable(gate, tab, where, (cancel) => api.scripting.executeScript({ ...where, func, args: args(cancel) }))
					: api.scripting.executeScript({ ...where, func, args });
			},
		);
		if (!injected.ok) {
			if (injected.canceled) throw new Refusal(STOPPED_WORK);
			throw new Refusal(injected.error);
		}
		return injected.value[0]?.result;
	}

	/** One line that turns screenshot pixels into the CSS pixels of the top viewport, which --at takes; empty when either size is unknown. */
	async function screenshotScale(tabId: number, dataUrl: string): Promise<string[]> {
		try {
			const live = (await api.tabs.get(tabId)) as BrowserTab;
			const bitmap = await (globalThis as { createImageBitmap?: (blob: Blob) => Promise<{ width: number; height: number; close?: () => void }> }).createImageBitmap?.(
				await (await fetch(dataUrl)).blob(),
			);
			if (!bitmap) return [];
			const [imageWidth, imageHeight] = [bitmap.width, bitmap.height];
			bitmap.close?.();
			if (!imageWidth || !imageHeight || !live.width || !live.height) return [];
			const scale = Number((imageWidth / live.width).toFixed(3));
			return [
				`- Screenshot scale: the image is ${imageWidth}x${imageHeight} pixels and the viewport ${live.width}x${live.height} CSS pixels; divide image coordinates by ${scale} for --at`,
			];
		} catch {
			return [];
		}
	}

	async function tabListing(rows: readonly AgentTab[], secrets: string[], context: PhiScoped<PwExtContext>): Promise<string> {
		const pass: CapturePass = {};
		const lines = await Promise.all(
			rows.slice(0, MAX_AGENT_TABS).map(async (row) => {
				const mark = row.selected ? "[selected] " : "";
				if (await context.gate.hides(row.url, "hide", pass)) return `- ${mark}${row.tabId}: (${PHI_HIDDEN}) — ${phiAddress(row.url)}`;
				context.gate.use(row.url, "hide");
				const title = shownTitle(row, false, secrets);
				return `- ${mark}${row.tabId}: ${title ? `${title} — ` : ""}${shownUrl(row, false, secrets)}`;
			}),
		);
		const hidden = rows.length - MAX_AGENT_TABS;
		return ["### Tabs", ...lines, ...(hidden > 0 ? [`- … ${hidden} more`] : [])].join(
			"\n",
		);
	}

	async function liveTab(tabId: number): Promise<LiveTab> {
		return { ...(await api.tabs.get(tabId)), id: tabId };
	}

	async function resolveTab(
		request: PwExtRequest,
		sessionId: string,
	): Promise<LiveTab | undefined> {
		if (request.tabId !== undefined) {
			if (!(await agentTabs.owns({ sessionId, tabId: request.tabId })))
				throw new Refusal(notInGroup(request.tabId));
			return liveTab(request.tabId);
		}
		const selected = await agentTabs.selected({ sessionId });
		return selected ? liveTab(selected.tabId) : undefined;
	}

	async function guard(verb: PwExtVerb, tab: LiveTab, tool?: string): Promise<void> {
		if (tab.incognito) throw new Refusal(PW_EXT_PRIVATE_ERROR);
		if (BLOCKS_BROWSER_PAGE.has(verb) && !allowedPage(tab.url))
			throw new Refusal(PW_EXT_BLOCKED_ERROR);
		if (BLOCKS_MAILBOX.has(verb) && mailbox(tab.url) && !(await mailboxPasses(verb, tab, tool)))
			throw new Refusal(PW_EXT_MAILBOX_ERROR);
		if (NEEDS_LOADED_TAB.has(verb) && tab.discarded)
			throw new Refusal(discardedTab(tab.id));
	}

	async function mailboxPasses(verb: PwExtVerb, tab: LiveTab, tool: string | undefined): Promise<boolean> {
		if (verb === "tools") return true;
		return verb === "call" && tool !== undefined && mailboxToolAllowed(tool, new URL(tab.url as string).origin, await enabledOrNone());
	}

	async function openInGroup(
		address: string,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal,
	): Promise<PwExtResult> {
		const { sessionId, agentIdentity, gate } = context;
		const url = withoutTextDirective(address);
		if (mailbox(url)) throw new Refusal(PW_EXT_MAILBOX_ERROR);
		const canceled = () => signal.aborted || gate.revoked();
		const { tabId, recoveredTabIds } = await agentTabs
			.open({ sessionId, agentIdentity, url, canceled })
			.catch((error: unknown) => {
				if (error instanceof AgentGroupFullError) throw new Refusal(GROUP_FULL);
				if (error instanceof AgentTabOpenCanceledError || error instanceof AgentSessionEndedError) throw new Refusal(error.message);
				throw error;
			});
		try {
			await agentTabs.select({ sessionId, tabId, canceled });
			if (canceled()) throw new AgentTabOpenCanceledError();
		} catch (error) {
			if (error instanceof AgentTabOpenCanceledError) await agentTabs.close({ sessionId, tabId }).catch(() => undefined);
			throw error;
		}
		void syncShim(tabId, false);
		for (const recovered of recoveredTabIds) void syncShim(recovered, true);
		return ok(`### Result\nOpened ${url} in tab ${tabId}`);
	}

	async function run(
		request: TabVerbRequest,
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal | undefined,
	): Promise<PwExtResult> {
		const grant = await grants.active(context.sessionId, tab);
		const readsPage = readsPageData(request);
		const hiddenBefore = await context.gate.enter(tab.url, readsPage ? "read" : "hide");
		if (hiddenBefore && readsPage) throw new Refusal(PHI_CHANGED_DURING);
		if (hiddenBefore) refuseLookup(request);
		const filling = request.verb === "fill" && request.secret ? (request.value as string) : undefined;
		const hold = filling === undefined ? undefined : holdFill(context.sessionId, filling);
		let dropped = false;
		let result: PwExtResult;
		try {
			const reserved = filling === undefined ? "held" : await grants.reserve(context.sessionId, filling);
			if (reserved === "full") throw new Refusal(SECRETS_FULL);
			const release = async () => {
				dropped = true;
				if (reserved === "added" && hold?.alone()) await grants.release(context.sessionId, filling as string);
			};
			result = await perform(request, tab, context, signal, grant, release, hiddenBefore);
		} finally {
			hold?.done(!dropped);
		}
		if (!grant) return result;
		const live = await api.tabs.get(tab.id).catch(() => undefined);
		if (live && (await grants.active(context.sessionId, live))) return result;
		return result.ok
			? {
					...result,
					data: {
						...result.data,
						text: mask(result.data.text.replace(`${unmaskLine(grant)}\n`, "")),
						...(result.data.tools ? { tools: mapTools(result.data.tools, (value) => mask(value)) } : {}),
					},
				}
			: { ...result, error: mask(result.error) };
	}

	async function perform(
		request: TabVerbRequest,
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal | undefined,
		grant: UnmaskGrant | undefined,
		release: () => Promise<void>,
		phi: boolean,
	): Promise<PwExtResult> {
		const unmasked = grant !== undefined;
		const secrets = await grants.secrets(context.sessionId);
		const hidden = !unmasked && outlookWeb(tab.url) ? [...secrets, ...outlookIdentity(tab.title)] : secrets;
		if (signal?.aborted) {
			await release();
			return CANCELED;
		}
		const ended = (): PwExtResult | undefined => {
			if (signal?.aborted) return CANCELED;
			return context.gate.revoked() ? { ok: false, error: REVOKED_DURING } : undefined;
		};
		const closedMeanwhile = async (): Promise<PwExtResult | undefined> =>
			(await context.gate.open()) ? ended() : { ok: false, error: PHI_CHANGED_DURING };
		const approveValues = async () => (await allowValues(request.verb, tab, context, signal)) ?? (await closedMeanwhile());
		const allowance = allowedPage(tab.url) ? await allowances?.levelOf(phiPageAddress(tab.url as string)) : undefined;
		const page = (bare = unmasked) => [
			...pageLines(tab, bare, secrets, phi),
			...(allowance ? [`- PHI allowance: ${PHI_ALLOWANCE_LABELS[allowance].toLowerCase()} (set by the person)`] : []),
		];
		const pageError = (error: string): PwExtResult =>
			mailbox(tab.url)
				? { ok: false, error: MAILBOX_TOOL_FAILED }
				: failed(maskRaw(error, RAW_ERROR_MAX, { unmasked, secrets }));
		const shown = (text: string): PwExtResult => ({
			ok: true,
			data: { text: clean(grant ? `${unmaskLine(grant)}\n${text}` : text, { unmasked, secrets: hidden }) },
		});
		const shownOutput = (head: string, output: string, tail: string): PwExtResult => {
			const options = { unmasked, secrets: hidden };
			const top = mask(grant ? `${unmaskLine(grant)}\n${head}` : head, options);
			return { ok: true, data: { text: cap([top, output, mask(tail, options)].join("\n")) } };
		};
		const failed = (error: string): PwExtResult => ({ ok: false, error: clean(error, { unmasked, secrets: hidden }) });
		const webMcpHint = async (): Promise<string[]> => {
			const names = (await webMcpToolsOf(tab, secrets, context.gate)).map((tool) => tool.name);
			return names.length === 0
				? []
				: [
						"### WebMCP",
						`This page exposes WebMCP tools: ${names.join(", ")}. Prefer one that fits over more snapshots: dg pw --ext tools, then dg pw --ext call <tool> <json-args>.`,
					];
		};
		switch (request.verb) {
			case "current":
				return shown(page().join("\n"));
			case "unmask": {
				const origin = new URL(tab.url as string).origin;
				if (request.off) {
					const dropped = await grants.revokeGroup(context.sessionId, tab.groupId ?? -1);
					return ok(`### Result\n${dropped ? "Ended the unmask" : "No unmask was active"} on ${origin}, including any iframe grants of this tab group.`);
				}
				const minutes = request.minutes ?? PW_EXT_UNMASK_DEFAULT_MINUTES;
				const choice = await askPerson(context, {
					title: "Let the agent see personal data?",
					origin,
					denyText: UNMASK_REFUSED.deny,
					lines: [
						`Agent: ${context.agentIdentity}`,
						`Tab group: ${groupTitle(context)}`,
						"Shows email addresses in pw --ext output on this site.",
						"Lets the agent fill password fields here, from a value it never echoes.",
						`Ends in ${minutes} minutes, on pw --ext unmask --off, or when the agent's tab group closes.`,
					],
				});
				if (signal?.aborted) return CANCELED;
				if (choice.answer !== "allow") return { ok: false, error: withReason(UNMASK_REFUSED[choice.answer], choice) };
				const until = now() + minutes * 60_000;
				await grants.grant(context.sessionId, { origin, groupId: tab.groupId ?? -1, until }, () => ended() !== undefined);
				return ended() ?? ok(`### Result\nUnmasked on ${origin} until ${clock(until)}, approved in the browser.`);
			}
			case "trusted": {
				const dropped = await grants.revokeTrusted(context.sessionId, tab.groupId ?? -1);
				return ok(`### Result\n${dropped ? "Ended the trusted-input approvals" : "No trusted-input approval was active"} of this tab group.`);
			}
			case "open": {
				const address = withoutTextDirective(request.url as string);
				const over = ended();
				if (over) return over;
				await api.tabs.update(tab.id, { url: address });
				return ok(`### Result\nOpened ${address} in tab ${tab.id}`);
			}
			case "select": {
				await agentTabs.select({ sessionId: context.sessionId, tabId: tab.id, canceled: () => ended() !== undefined });
				void syncShim(tab.id, false);
				return ok(`### Result\nSelected tab ${tab.id}`);
			}
			case "close": {
				const { selectedTabId } = await agentTabs.close({
					sessionId: context.sessionId,
					tabId: tab.id,
					canceled: () => ended() !== undefined,
				});
				return ok(
					[
						"### Result",
						`Closed tab ${tab.id}`,
						...(selectedTabId === undefined ? [] : [`Selected tab ${selectedTabId}`]),
					].join("\n"),
				);
			}
			case "upload": {
				const destination = await destinationOf(tab, request.target as string, context, phi);
				if (!destination.ok) return { ok: false, error: destination.error };
				if (new URL(destination.url).protocol !== "https:")
					return { ok: false, error: "pw --ext uploads files only to https pages." };
				let blob: Blob;
				try {
					blob = await context.fetchAsset(request.assetId as string);
				} finally {
					await context.deleteAsset(request.assetId as string).catch(() => {});
				}
				if (signal?.aborted) return CANCELED;
				if (blob.size !== request.fileSize)
					return {
						ok: false,
						error: "The staged file size does not match the declared size; nothing was uploaded.",
					};
				const base64 = base64Of(new Uint8Array(await blob.arrayBuffer()));
				if (signal?.aborted) return CANCELED;
				const result = await inPage(tab, {
					kind: "upload",
					target: request.target as string,
					base64,
					fileName: request.fileName as string,
					fileType: request.fileType as string,
				}, false, [], context, phi, destination);
				if ("error" in result) return failed((result as { error: string }).error);
				if (!("detail" in result))
					return { ok: false, error: "The page returned an unexpected result." };
				return shown([`### Result`, result.detail, ...page()].join("\n"));
			}
			case "tools": {
				const listed = webMcpResult(
					await inMain(context.gate, tab, pwExtWebMcp as never, [{ kind: "tools" }, tab.url]),
				);
				if ("error" in listed) return pageError(listed.error);
				const found = "tools" in listed ? listed.tools : [];
				const enabled = mailbox(tab.url) ? await enabledOrNone() : undefined;
				const origin = new URL(tab.url as string).origin;
				const listedTools = boundTools(
					enabled ? found.filter((tool) => mailboxToolAllowed(tool.name, origin, enabled)) : found,
					{ unmasked, secrets },
				);
				if (listedTools.length === 0)
					return withTools(
						shown([...page(), "### WebMCP tools", "This page exposes no WebMCP tools."].join("\n")),
						[],
					);
				const rows = listedTools.flatMap((tool) => [
					`- ${tool.name}: ${tool.description}`,
					...(tool.inputSchema ? [`  input: ${tool.inputSchema}`] : []),
					...(tool.annotations ? [`  hints: ${tool.annotations}`] : []),
				]);
				return withTools(
					shown([...page(), `### WebMCP tools (${listed.api})`, ...rows].join("\n")),
					listedTools,
				);
			}
			case "call": {
				const tool = request.tool as string;
				if (tool.startsWith("dg_") && !isDgToolName(tool)) return failed(`Unknown dg tool name ${tool}.`);
				const withheld = await approveDgTool(request, tab, context, signal);
				if (withheld) return withheld;
				const called = webMcpResult(
					await inMain(context.gate, tab, pwExtWebMcp as never, (cancel) => [
						{
							kind: "call",
							tool: request.tool,
							args: request.args,
							timeoutMs: TOOL_TIMEOUT_MS,
							cancel,
						},
						tab.url,
					]),
				);
				if ("error" in called)
					return mailboxToolAllowed(tool, new URL(tab.url as string).origin, await enabledOrNone())
						? failed(maskRaw(called.error, RAW_ERROR_MAX, { unmasked, secrets }))
						: pageError(called.error);
				if (!("output" in called))
					return { ok: false, error: "The page returned an unexpected WebMCP result." };
				return shownOutput(
					`### Result\nWebMCP tool ${request.tool} returned:`,
					maskOutput(called.output, { unmasked, secrets: hidden }),
					page().join("\n"),
				);
			}
			case "dialog": {
				if (request.answer === undefined) {
					await assertPageDataAllowed(context.sessionId, tab.url as string, context.phiSites);
					const state = await dialogs(tab, context, { kind: "read", markSeen: true }, { unmasked, secrets });
					const last = state.dialogs.at(-1);
					return shown(
						[
							...page(),
							"### Dialog",
							last
								? `- last: ${dialogLine(last, { unmasked, secrets }, phi)}`
								: "No dialog on this page since pw --ext began to watch it.",
							...pendingLine(state),
						].join("\n"),
					);
				}
				if (request.text !== undefined && redactLiterals(request.text, secrets) !== request.text)
					return { ok: false, error: DIALOG_TEXT_SECRET };
				await dialogs(
					tab,
					context,
					{
						kind: "answer",
						answer: request.answer,
						...(request.text === undefined ? {} : { text: request.text }),
						until: Date.now() + pageDeadlineMs,
					},
					{ unmasked, secrets },
				);
				return shown(
					[
						"### Result",
						`The next dialog on this page gets ${request.answer}${request.text === undefined ? "" : ", with your text"}. A new page starts again at dismiss.`,
						...page(),
					].join("\n"),
				);
			}
			case "network": {
				const options = { unmasked, secrets };
				const values = request.values === true;
				if (values) {
					const refused = await approveValues();
					if (refused) return refused;
				}
				await beforeDeadline(syncShim(tab.id, false));
				const action =
					request.since === "clear"
						? { kind: "clear" as const }
						: { kind: "read" as const, values, ...(request.since === undefined ? {} : { since: request.since }) };
				const raw = (await beforeDeadline(
					inNetworkHook(context, tab, action),
				)) as { error?: unknown; cleared?: unknown } | null;
				if (typeof raw?.error === "string") return failed(maskRaw(raw.error, RAW_ERROR_MAX, options));
				if (request.since === "clear") {
					if (!Number.isSafeInteger(raw?.cleared)) throw new Refusal(BAD_NETWORK);
					return shown([...page(), "### Network", `Cleared ${raw?.cleared} captured requests on this page.`].join("\n"));
				}
				let entries: ReturnType<typeof validateNetworkEntries>;
				try {
					entries = validateNetworkEntries(raw);
				} catch {
					throw new Refusal(BAD_NETWORK);
				}
				const lines = formatNetwork(entries, {
					values,
					value: (text) => maskRaw(maskRaw(text, RAW_OUTPUT_MAX, options).replace(/%40/gi, "@"), RAW_OUTPUT_MAX, options),
					...(request.filter === undefined ? {} : { filter: request.filter }),
					...(request.limit === undefined ? {} : { limit: request.limit }),
				});
				return shown([...page(), "### Network", ...lines].join("\n"));
			}
			case "storage": {
				const options = { unmasked, secrets };
				const values = request.values === true;
				if (values) {
					const refused = await approveValues();
					if (refused) return refused;
				}
				const area = request.area ?? "local";
				await beforeDeadline(syncShim(tab.id, false));
				const raw = (await beforeDeadline(
					inNetworkHook(context, tab, {
						kind: "storage",
						area,
						...(request.key === undefined ? {} : { key: request.key }),
						...(request.keysOnly ? { keysOnly: true } : {}),
						values,
					}),
				)) as { error?: unknown } | null;
				if (typeof raw?.error === "string") return failed(maskRaw(raw.error, RAW_ERROR_MAX, options));
				let result: ReturnType<typeof validateStorageResult>;
				try {
					result = validateStorageResult(raw);
				} catch {
					throw new Refusal(BAD_STORAGE);
				}
				const lines = formatStorage(result.items, result.total, {
					values,
					value: (text) => maskRaw(maskRaw(text, RAW_OUTPUT_MAX, options).replace(/%40/gi, "@"), RAW_OUTPUT_MAX, options),
				});
				return shown([...page(), `### Storage (${area})`, ...lines].join("\n"));
			}
			case "fetch": {
				const options = { unmasked, secrets };
				const values = request.values === true;
				const method = request.method ?? "GET";
				let target: URL;
				try {
					target = new URL(request.url as string, tab.url);
				} catch {
					return failed("The address is not valid; nothing was sent.");
				}
				if (target.origin !== new URL(tab.url as string).origin)
					return failed(`pw --ext fetch sends requests only to the tab's own origin, ${new URL(tab.url as string).origin}; nothing was sent.`);
				if (values || request.auth === "page" || (method !== "GET" && method !== "HEAD")) {
					const refused = await approveValues();
					if (refused) return refused;
				}
				await beforeDeadline(syncShim(tab.id, false));
				const raw = (await withDeadline(FETCH_DEADLINE_MS, inNetworkHook(context, tab, {
					kind: "fetch",
					url: target.href,
					method,
					...(request.body === undefined ? {} : { body: request.body }),
					...(request.contentType === undefined ? {} : { contentType: request.contentType }),
					headers: request.headers ?? [],
					auth: request.auth === "page",
					values,
				}))) as { error?: unknown } | null;
				if (typeof raw?.error === "string") return failed(maskRaw(raw.error, RAW_ERROR_MAX, options));
				let entries: ReturnType<typeof validateNetworkEntries>;
				try {
					entries = validateNetworkEntries(raw);
				} catch {
					throw new Refusal(BAD_NETWORK);
				}
				const lines = formatNetwork(entries, {
					values,
					value: (text) => maskRaw(maskRaw(text, RAW_OUTPUT_MAX, options).replace(/%40/gi, "@"), RAW_OUTPUT_MAX, options),
				}).slice(1, -1);
				return shown([...page(), "### Fetch", ...lines].join("\n"));
			}
			case "credential": {
				if (phi && (request.source === "local" || request.source === "session")) return failed(PHI_CREDENTIAL_REFUSED);
				const refused = await approveValues();
				if (refused) return refused;
				if (new URL(tab.url as string).protocol !== "https:")
					return failed(`pw --ext credential save works only on https pages. ${NOT_SAVED}`);
				const site = credentialSite(tab.url as string);
				if (!site) return failed(`pw --ext credential save needs a site with a domain name or an IP address. ${NOT_SAVED}`);
				const source = request.source as NonNullable<PwExtRequest["source"]>;
				const key = request.key as string;
				const label = `${source} ${source === "header" ? key.toLowerCase() : key}`;
				let value: string | undefined;
				let expiresAt: string | undefined;
				try {
					if (source === "cookie") {
						if (!api.cookies) return failed(`This browser gives pw --ext no cookie access. ${NOT_SAVED}`);
						const cookie = await api.cookies.get({ url: tab.url as string, name: key });
						value = cookie?.value || undefined;
						if (cookie?.expirationDate !== undefined) expiresAt = new Date(cookie.expirationDate * 1000).toISOString();
					} else {
						await beforeDeadline(syncShim(tab.id, false));
						const raw = (await beforeDeadline(
							inNetworkHook(
								context,
								tab,
								source === "header"
									? { kind: "sealed-get", name: key.toLowerCase() }
									: { kind: "storage-get", area: source, key },
							),
						)) as { value?: unknown } | null;
						value = typeof raw?.value === "string" && raw.value !== "" ? raw.value : undefined;
					}
				} catch (error) {
					if (error instanceof Refusal) throw error;
					return failed(`Could not read the ${label}. ${NOT_SAVED}`);
				}
				if (value === undefined)
					return failed(
						source === "header"
							? `No ${key.toLowerCase()} header was seen on this page since the approval. Act in the page, for example open a folder, then retry. ${NOT_SAVED}`
							: `No ${label} on this site. ${NOT_SAVED}`,
					);
				if (request.path !== undefined) {
					value = jsonPath(value, request.path);
					if (value === undefined || value === "")
						return failed(`The ${label} has no string or number at --path ${request.path}. ${NOT_SAVED}`);
				}
				expiresAt ??= jwtExpiry(value);
				const meta = {
					site: new URL(tab.url as string).origin,
					source: `${source}:${source === "header" ? key.toLowerCase() : key}${request.path === undefined ? "" : `#${request.path}`}`,
					createdBy: "pw --ext credential save",
					capturedAt: new Date(now()).toISOString(),
					...(expiresAt === undefined ? {} : { expiresAt }),
				};
				if (signal?.aborted) return CANCELED;
				if (await isStopped(context.sessionId)) return await endedResult(context.sessionId);
				const live = await api.tabs.get(tab.id).catch(() => undefined);
				if (
					!live ||
					live.url !== tab.url ||
					!(await agentTabs.owns({ sessionId: context.sessionId, tabId: tab.id })) ||
					!(await control.valuesAllowed(context.sessionId, valuesSiteOf(tab.url as string)))
				)
					return failed(`The tab or its approval changed during the save. ${NOT_SAVED}`);
				if ((await grants.reserve(context.sessionId, value)) === "full")
					return failed(`This session already holds ${MAX_FILLED_SECRETS} secret values; start a new dg session to save more. ${NOT_SAVED}`);
				if (signal?.aborted) return CANCELED;
				if (await isStopped(context.sessionId)) return await endedResult(context.sessionId);
				const closed = await closedMeanwhile();
				if (closed) return closed;
				let stored: string;
				try {
					stored = await context.storeCredential({ site, name: request.name as string, value, meta });
				} catch (error) {
					const reason = error instanceof Error ? error.message : "dg daemon refused the save.";
					return { ok: false, error: clip(redactLiterals(reason, [value]), 300) };
				}
				return ok(
					[
						"### Result",
						`Saved ${stored} from the ${label}${request.path === undefined ? "" : ` at ${request.path}`}${expiresAt === undefined ? "" : `, expires ${expiresAt}`}.`,
						`The value was not shown. Use it with: dg credentials exec ${stored}=NAME -- <command>`,
					].join("\n"),
				);
			}
			case "screenshot": {
				if (signal?.aborted) return CANCELED;
				const windowId = tab.windowId as number;
				const frameWatch = watchFrames(api, tab.id);
				if (!frameWatch) return { ok: false, error: FRAMES_UNKNOWN };
				let captured: string;
				try {
					const phiBefore = await phiFrameRefusal(tab, context);
					if (phiBefore) return { ok: false, error: phiBefore };
					const before = ended();
					if (before) return before;
					await api.tabs.update(tab.id, { active: true });
					const { state } = await api.windows.get(windowId);
					const active = ended();
					if (active) return active;
					await api.windows.update(windowId, {
						focused: true,
						...(state === "minimized" ? { state: "normal" as const } : {}),
					});
					if (signal?.aborted) return CANCELED;
					const [front, frontWindow] = await Promise.all([api.tabs.get(tab.id), api.windows.get(windowId)]);
					if (frontWindow.state === "minimized") return { ok: false, error: SHOT_MINIMIZED };
					if (front.active === false) return { ok: false, error: SHOT_INACTIVE };
					const shown = ended();
					if (shown) return shown;
					await beforeCaptureDeadline(
						api.scripting.executeScript({
							target: { tabId: tab.id },
							func: nextFrame,
							args: [],
						}),
						tab.id,
						windowId,
					);
					const watch = watchTab(tab);
					try {
						const phiNow = await phiFrameRefusal(tab, context, frameWatch.loaded);
						if (phiNow) return { ok: false, error: phiNow };
						if (watch.changed()) return { ok: false, error: SHOT_CHANGED };
						const over = ended();
						if (over) return over;
						captured = await beforeCaptureDeadline(
							api.tabs.captureVisibleTab(windowId, {
								format: "jpeg",
								quality: JPEG_QUALITY,
							}),
							tab.id,
							windowId,
						);
						const after = await api.tabs.get(tab.id);
						const [current] = await api.tabs.query({ active: true, windowId });
						if (
							watch.changed() ||
							after.url !== tab.url ||
							after.active === false ||
							current?.id !== tab.id
						)
							return { ok: false, error: SHOT_CHANGED };
						const phiAfter = await phiFrameRefusal(tab, context, frameWatch.loaded);
						if (phiAfter) return { ok: false, error: phiAfter };
					} finally {
						watch.stop();
					}
				} finally {
					frameWatch.stop();
				}
				const fitted = await fitPreviewDataUrl(captured);
				if (!fitted.dataUrl)
					return { ok: false, error: `Screenshot failed: ${fitted.reason}.` };
				return ok([...page(false), ...(await screenshotScale(tab.id, fitted.dataUrl))].join("\n"), fitted.dataUrl);
			}
			default: {
				if (request.verb === "fill" && request.credential !== undefined) {
					const ref = parsePwExtCredentialRef(request.credential);
					const where = await destinationOf(tab, request.target as string, context, phi);
					if (!where.ok) return failed(where.error);
					const origin = new URL(where.url).origin;
					if (!httpsOrLoopback(where.url))
						return failed(`${request.target} is on ${origin}, which is not https. pw --ext fills a stored credential only into https pages, or http on localhost. Nothing was filled.`);
					const targetSite = credentialSite(where.url);
					if (!targetSite) return failed(`${request.target} is on ${origin}, which has no site a credential can bind to. Nothing was filled.`);
					const extra = targetSite !== ref.site;
					if (extra)
						try {
							await context.readCredential({ name: request.credential, site: targetSite, check: true });
						} catch (error) {
							const reason = error instanceof Error ? error.message : "dg daemon refused the check.";
							return failed(`${clip(reason, 300)} The target is ${origin}. Nothing was filled.`);
						}
					let held: { until: number } | undefined;
					if (extra) {
						const asked = await askExtraSite(tab, where, context, { site: ref.site, into: targetSite });
						if (!("granted" in asked)) return failed(`${EXTRA_SITE_DENIED}${asked.suffix}`);
						held = asked.granted;
					} else {
						held = where.frame === undefined ? grant : where.grant;
						if (!held) {
							if (where.frame === undefined) return failed(TOP_UNMASK_FIRST);
							const asked = await askFrameUnmask(tab, where.frame, where.url, context);
							if (!("granted" in asked)) return failed(`${FRAME_UNMASK_DENIED}${asked.suffix}`);
							held = asked.granted;
						}
					}
					if (await isStopped(context.sessionId)) return await endedResult(context.sessionId);
					const over = ended();
					if (over) return over;
					let value: string;
					try {
						value = await context.readCredential({ name: request.credential, site: targetSite });
					} catch (error) {
						return failed(clip(error instanceof Error ? error.message : "dg daemon refused the read.", 300));
					}
					if (isPwExtSecretTooShort(value)) return failed(SECRET_TOO_SHORT);
					const liveTab = await api.tabs.get(tab.id).catch(() => undefined);
					if (!liveTab || !(await stillOwned(tab, context.sessionId))) return failed(TAB_CHANGED);
					const stillHeld = extra
						? now() < held.until
							? held
							: undefined
						: where.frame === undefined
							? await grants.active(context.sessionId, liveTab)
							: await grants.activeFrame(context.sessionId, { url: where.url, groupId: liveTab.groupId });
					if (!stillHeld) return failed(UNMASK_ENDED);
					held = stillHeld;
					if (signal?.aborted) return CANCELED;
					const hold = holdFill(context.sessionId, value);
					let kept = false;
					try {
						const reserved = await grants.reserve(context.sessionId, value);
						if (reserved === "full") return failed(SECRETS_FULL);
						const masks = [...hidden, value];
						const bad = async (text: string): Promise<PwExtResult> => ({
							ok: false,
							error: clean(text, {
								unmasked:
									where.frame === undefined
										? unmasked
										: (await grants.activeFrame(context.sessionId, { url: where.url, groupId: tab.groupId })) !== undefined,
								secrets: masks,
							}),
						});
						const drop = async () => {
							if (reserved === "added" && hold.alone()) await grants.release(context.sessionId, value);
						};
						if (signal?.aborted) {
							await drop();
							return CANCELED;
						}
						let result: PwExtPageResult;
						try {
							result = await runIn(
								tab,
								{ kind: "fill", target: where.target, value, secret: true, until: held.until },
								where.frame,
								true,
								masks,
								{ sessionId: context.sessionId, gate: context.gate, phi, ...(where.frame === undefined ? {} : { frameAddress: where.url }), ...(extra ? {} : { grant: where.frame === undefined ? {} : { frameUrl: where.url } }) },
							);
						} catch (error) {
							kept = true;
							throw error;
						}
						if ("error" in result) {
							await drop();
							return await bad(namedBy(result.error, where.target, request.target as string));
						}
						if (!("detail" in result)) {
							kept = true;
							return await bad("The page returned an unexpected result.");
						}
						kept = true;
						return {
							ok: true,
							data: { text: clean([`### Result`, result.detail, ...page()].join("\n"), { unmasked, secrets: masks }) },
						};
					} finally {
						hold.done(kept);
					}
				}
				const action: PwExtPageAction =
					request.verb === "click" || request.verb === "count"
						? { kind: request.verb, target: request.target as string }
						: request.verb === "pick"
							? { kind: "pick", target: request.target as string, option: request.value as string, ...(request.trusted ? { handOff: true } : {}) }
						: request.verb === "fill"
							? {
									kind: "fill",
									target: request.target as string,
									value: request.value as string,
									...(request.secret ? { secret: true, ...(grant ? { until: grant.until } : {}) } : {}),
								}
							: request.verb === "press"
								? { kind: "press", chord: request.key as string, ...(parseKeyChord(request.key as string) as KeyChord) }
								: request.verb === "console"
									? { kind: "console", epoch: await epochOf(context, tab) }
									: { kind: request.verb as "selection" | "snapshot" };
				if (request.verb === "fill" && request.secret && grant) {
					const live = await api.tabs.get(tab.id).catch(() => undefined);
					if (!live || !(await grants.active(context.sessionId, live))) {
						await release();
						return failed(UNMASK_ENDED);
					}
				}
				const seen =
					request.verb === "snapshot"
						? await dialogs(tab, context, { kind: "read", markSeen: true }, { unmasked, secrets }).catch((error: unknown) => {
								if (error instanceof Refusal && error.message.startsWith("The page did not answer")) throw error;
								return undefined;
							})
						: undefined;
				const result = await inPage(tab, action, unmasked, hidden, context, phi);
				if ("pickRef" in result) {
					const framed = FRAME_REF.exec(request.target as string);
					const optionTarget = framed ? `f${framed[1]}${result.pickRef}` : result.pickRef;
					return trustedAction({ verb: "click", target: optionTarget, trusted: true } as PwExtRequest, tab, context, signal);
				}
				if ("error" in result) {
					await release();
					const failure = result as { error: string; frameUnmasked?: boolean };
					return failure.frameUnmasked === undefined
						? failed(failure.error)
						: { ok: false, error: clean(failure.error, { unmasked: failure.frameUnmasked, secrets: hidden }) };
				}
				if (isFrameDetail(result)) {
					const text = [
						clean(grant ? `${unmaskLine(grant)}\n### Result` : "### Result", { unmasked, secrets: hidden }),
						clean(result.detail, { unmasked: result.frameUnmasked, secrets: hidden }),
						clean(page().join("\n"), { unmasked, secrets: hidden }),
					].join("\n");
					return { ok: true, data: { text: cap(text) } };
				}
				if (isFramed(result)) {
					const head = [...page(), ...dialogNotice(seen, { unmasked, secrets }, phi), "### Snapshot"].join("\n");
					const hint = await webMcpHint();
					return {
						ok: true,
						data: {
							text: cap(
								[
									clean(grant ? `${unmaskLine(grant)}\n${head}` : head, { unmasked, secrets: hidden }),
									result.tree,
									"### Visible text",
									result.text,
									...hint,
								].join("\n"),
							),
						},
					};
				}
				if ("tree" in result)
					return shown(
						[
							...page(),
							...dialogNotice(seen, { unmasked, secrets }, phi),
							"### Snapshot",
							result.tree,
							"### Visible text",
							(result as { text: string }).text,
							...(await webMcpHint()),
						].join("\n"),
					);
				if ("detail" in result)
					return shown([`### Result`, result.detail, ...page()].join("\n"));
				if ("entries" in result) {
					const warnings = consoleWarnings(await inMain(context.gate, tab, pwExtConsoleHook as never, [tab.url, await epochOf(context, tab)]), {
						unmasked,
						secrets,
					});
					const entries = [...result.entries, ...warnings];
					return shown(
						[
							...page(),
							"### Console",
							result.started
								? "Capture started on this tab. Errors and console warnings from now on show on the next console call."
								: entries.length
									? entries.join("\n")
									: "No errors or warnings since capture started.",
						].join("\n"),
					);
				}
				if (!("text" in result))
					return { ok: false, error: "The page returned an unexpected result." };
				return shown([...page(), "### Selection", result.text].join("\n"));
			}
		}
	}

	/** A tool keeps its class-table class only when its enabled built-in covers the origin and no third-party script ran in this document. */
	async function builtInOwned(tab: LiveTab, tool: string, origin: string, gate: PhiGate): Promise<boolean> {
		if (!mailboxToolAllowed(tool, origin, await enabledOrNone())) return false;
		const sites = await thirdPartySites().catch(() => undefined);
		if (!sites || matchesCoverOrigin(sites.active, origin)) return false;
		const stopped = sites.stopped.filter((entry) => matchesCoverOrigin(entry.matches, origin));
		if (stopped.length === 0) return true;
		if (gate.revoked()) throw new Refusal(REVOKED_DURING);
		const started = await api.scripting
			.executeScript({ target: { tabId: tab.id }, func: pwExtDocumentStart, args: [] })
			.then(([frame]) => frame?.result)
			.catch(() => undefined);
		return typeof started === "number" && stopped.every((entry) => entry.stoppedAt < started);
	}

	async function askDgTool(
		tool: string,
		args: Record<string, unknown>,
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		tabTitle?: string,
	): Promise<PwExtResult | undefined> {
		if (tab.url === undefined) return { ok: false, error: `This tab has no page address; ${tool} did not run.` };
		const origin = new URL(tab.url).origin;
		const tableClass = approvalClassOf(tool, origin, args) ?? "each";
		const approvalClass = tableClass !== "each" && (await builtInOwned(tab, tool, origin, context.gate)) ? tableClass : "each";
		if (approvalClass === "read") return undefined;
		const groupKey = await control.groupKey(context.sessionId);
		const { grant } = webMcpGrantOf({ tool, origin, class: approvalClass });
		if (grant) context.gate.rely(() => context.revokes.tool(grant));
		if (context.gate.revoked()) throw new Refusal(REVOKED_DURING);
		const { answer, reason: denyReason, sharedBy = [] } = await requestWebMcpApproval({
			approvals: approvals ?? browserApprovals(),
			grants: webmcpGrants,
			shared: sharedGrants,
			remembered: rememberedWebMcpGrants,
			sessionId: context.sessionId,
			...(groupKey === undefined ? {} : { groupKey }),
			agentIdentity: context.agentIdentity,
			tool,
			args,
			origin,
			class: approvalClass,
			revoked: context.gate.revoked,
			...(tabTitle === undefined ? {} : { tabTitle }),
		});
		if (grant) for (const grantedBy of sharedBy) context.gate.rely(() => context.revokes.tool(grant, grantedBy));
		if (answer === "allow") return undefined;
		const reason =
			answer === "timeout"
				? "No answer in the browser within 60 seconds"
				: answer === "closed"
					? "The approval window was closed"
					: answer === "unopened"
						? "The approval window could not open"
						: "";
		return {
			ok: false,
			error: answer === "deny" ? `The user denied ${tool} in the browser.${denyReasonSuffix(denyReason)}` : `${reason || "The approval was not given"}; ${tool} did not run.`,
		};
	}

	async function approveDgTool(
		request: TabVerbRequest,
		tab: LiveTab,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal | undefined,
	): Promise<PwExtResult | undefined> {
		const tool = request.tool as string;
		const refused = await askDgTool(tool, request.args ?? {}, tab, context);
		if (signal?.aborted) return CANCELED;
		if (refused) return refused;
		const live = await api.tabs.get(tab.id).catch(() => undefined);
		if (
			!live ||
			live.groupId !== tab.groupId ||
			!(await agentTabs.owns({ sessionId: context.sessionId, tabId: tab.id }))
		)
			return { ok: false, error: `The tab left the agent's group; ${tool} did not run.` };
		if (live.url !== tab.url)
			return { ok: false, error: `The page changed while the approval was open; ${tool} did not run. Retry.` };
		return (await context.gate.open()) ? undefined : { ok: false, error: PHI_CHANGED_DURING };
	}

	/** The person's normal tabs that an enabled built-in or approved third-party script covers, the focused one first, then the most recently used. */
	async function webMcpTabs(): Promise<LiveTab[]> {
		const [all, enabled, running, focused] = await Promise.all([
			api.tabs.query({}),
			enabledOrNone(),
			runningThirdParty().catch(() => []),
			api.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined),
		]);
		const covered = (url: string) => {
			const origin = new URL(url).origin;
			return (
				BUILT_IN_SCRIPTS.some((script) => enabled.has(script.id) && matchesCoverOrigin(script.matches, origin)) ||
				matchesCoverOrigin(running, origin)
			);
		};
		const focusedFirst = (tab: BrowserTab) => (tab.active && focused?.id !== undefined && tab.windowId === focused.id ? 1 : 0);
		return all
			.filter(
				(tab): tab is LiveTab =>
					tab.id !== undefined && !tab.incognito && !tab.discarded && allowedPage(tab.url) && covered(tab.url),
			)
			.sort((a, b) => focusedFirst(b) - focusedFirst(a) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
			.slice(0, MAX_WEBMCP_TABS);
	}

	/** The dg_ tools a tab exposes; on a mailbox tab only those of an enabled built-in that covers it. */
	async function webMcpToolsOf(tab: LiveTab, secrets: string[], gate: PhiGate): Promise<PwExtTool[]> {
		const listed = await beforeDeadline(inMain(gate, tab, pwExtWebMcp as never, [{ kind: "tools" }, tab.url]))
			.then(webMcpResult)
			.catch(() => undefined);
		if (!listed || !("tools" in listed)) return [];
		const origin = new URL(tab.url as string).origin;
		const enabled = mailbox(tab.url) ? await enabledOrNone() : undefined;
		return boundTools(
			listed.tools.filter((tool) => isDgToolName(tool.name) && (!enabled || mailboxToolAllowed(tool.name, origin, enabled))),
			{ unmasked: false, secrets },
		);
	}

	/** Lists or calls Web MCP dg_ tools on the person's own tabs; it never opens, focuses, groups or injects into a tab. */
	async function webMcp(request: WebMcpRequest, context: PhiScoped<PwExtContext>, signal: AbortSignal): Promise<PwExtResult> {
		const [covered, secrets] = await Promise.all([webMcpTabs(), grants.secrets(context.sessionId)]);
		const gates = new Map(covered.map((tab) => [tab, gateFor(context.sessionId, context.phiSites, context.revokes.site)] as const));
		const gateOf = (tab: LiveTab) => gates.get(tab) as PhiGate;
		const pass: CapturePass = {};
		const refused = await Promise.all(covered.map((tab) => gateOf(tab).enter(tab.url, "read", pass)));
		if (covered.some((tab) => gateOf(tab).unsure)) throw new Refusal(PHI_BROWSER_FAILED);
		const tabs = covered.filter((_, index) => !refused[index]);
		if (signal.aborted) return CANCELED;
		const toolsOf = (tab: LiveTab) => webMcpToolsOf(tab, secrets, gateOf(tab));
		if (request.verb === "webmcp-tools") {
			const found = new Map<string, PwExtTool>();
			let bytes = 0;
			const listings = await Promise.all(tabs.map(toolsOf));
			const open = await Promise.all(tabs.map(async (tab) => (await gateOf(tab).open()) && !gateOf(tab).revoked()));
			for (const [index, tab] of tabs.entries()) if (open[index]) context.gate.use(tab.url);
			for (const [index, tools] of listings.entries())
				for (const tool of open[index] ? tools : []) {
					if (found.has(tool.name) || found.size >= PW_EXT_MAX_TOOLS) continue;
					const size = new TextEncoder().encode(JSON.stringify(tool)).length;
					if (bytes + size > MAX_WEBMCP_LIST_BYTES) continue;
					bytes += size;
					found.set(tool.name, tool);
				}
			const tools = [...found.values()];
			const rows = tools.length
				? tools.map((tool) => `- ${tool.name}`)
				: ["No open browser tab exposes a dg Web MCP tool."];
			return { ok: true, data: { text: clean(["### WebMCP tools", ...rows].join("\n"), { secrets }), tools } };
		}
		const tool = request.tool as string;
		const listings = await Promise.all(tabs.map(toolsOf));
		if (signal.aborted) return CANCELED;
		const tab = tabs.find((_, index) => listings[index]?.some((entry) => entry.name === tool));
		if (!tab) {
			const refusedTabs = covered.filter((_, index) => refused[index]);
			const refusedListings = await Promise.all(refusedTabs.map(toolsOf));
			for (const tab of covered) context.gate.watch(tab.url as string);
			if (signal.aborted) return CANCELED;
			const offered = refusedListings.some((tools) => tools.some((entry) => entry.name === tool));
			return { ok: false, error: offered ? phiToolRefusal(tool) : noWebMcpTab(tool) };
		}
		context.acted.tab = tab;
		await guard("call", tab, tool);
		if (await context.gate.enter(tab.url, "read")) throw new Refusal(PHI_CHANGED_DURING);
		const denied = await askDgTool(tool, request.args ?? {}, tab, context, approvalTabTitle(tab));
		if (signal.aborted) return CANCELED;
		if (denied) return denied;
		const live = await api.tabs.get(tab.id).catch(() => undefined);
		if (!live || live.incognito || live.url !== tab.url)
			return { ok: false, error: `The page changed while the approval was open; ${tool} did not run. Retry.` };
		tab.signal = signal;
		const called = webMcpResult(
			await inMain(context.gate, tab, pwExtWebMcp as never, (cancel) => [
				{ kind: "call", tool, args: request.args, timeoutMs: TOOL_TIMEOUT_MS, cancel },
				tab.url,
			]),
		);
		const options = { unmasked: false, secrets };
		if ("error" in called)
			return { ok: false, error: mailbox(tab.url) ? MAILBOX_TOOL_FAILED : clean(maskRaw(called.error, RAW_ERROR_MAX, options), options) };
		if (!("output" in called)) return { ok: false, error: "The page returned an unexpected WebMCP result." };
		return {
			ok: true,
			data: {
				text: cap(`${mask(`### Result\nWebMCP tool ${tool} returned:`, options)}\n${maskOutput(called.output, options)}`),
			},
		};
	}

	/** The one PHI decision for an address and a session: the refusal text, or undefined. Any other failure of the check is thrown. */
	async function phiRefusal(sessionId: string, url: string, phiSites: readonly string[], pass?: CapturePass, since = allowanceMoment()): Promise<string | undefined> {
		const address = phiPageAddress(url);
		const refusal = await phiMark(sessionId, address, phiSites, pass);
		if (!refusal) return undefined;
		const level = await allowances?.levelOf(address);
		if (level === "all" && !allowances?.endedSince(address, "all", since)) return undefined;
		return level === "capture"
			? `${refusal} The person allowed recording and prototypes only on ${siteOf(address).key}; reads, titles and lookups stay refused.`
			: `${refusal} ${PHI_ASK_PERSON}`;
	}

	async function phiMark(sessionId: string, address: string, phiSites: readonly string[], pass: CapturePass = {}): Promise<string | undefined> {
		if (isPhiSite(address, configSites ? [...phiSites, ...(await configSites(pass))] : phiSites)) return new PhiCaptureRefusedError(siteOf(address).key, "config").message;
		try {
			await siteAllow?.assertCaptureAllowed(sessionId, address, pass);
		} catch (error) {
			if (error instanceof PhiCaptureRefusedError) return error.message;
			throw error;
		}
		const { key } = phiSiteOf(address);
		if (await siteAllow?.siteMarked(key, pass)) return new PhiCaptureRefusedError(key, "marked").message;
		return undefined;
	}

	async function isPhi(url: string | undefined, sessionId: string, phiSites: readonly string[], pass?: CapturePass, since?: number): Promise<boolean> {
		return (await phiRefusal(sessionId, url as string, phiSites, pass, since)) !== undefined;
	}

	const gateFor = (sessionId: string, phiSites: readonly string[], revoked?: (url: string) => boolean): PhiGate => {
		const since = allowanceMoment();
		return createPhiGate((url, question, pass) => (question === "read" ? isPhi : hidesPage)(url, sessionId, phiSites, pass, since), revoked, allowanceMoment);
	};

	const siteKeyOf = (url: string): string | undefined => {
		try {
			return siteOf(phiPageAddress(url)).key;
		} catch {
			return undefined;
		}
	};

	async function assertPageDataAllowed(sessionId: string, url: string, phiSites: readonly string[]): Promise<void> {
		const refusal = await phiRefusal(sessionId, url, phiSites);
		if (refusal) throw new Refusal(refusal);
	}

	/** True when titles, addresses and element names of this page must not reach the agent. A check that cannot be made hides the page. */
	async function hidesPage(url: string | undefined, sessionId: string, phiSites: readonly string[], pass?: CapturePass, since?: number): Promise<boolean> {
		if (!allowedPage(url) || mailbox(url)) return false;
		try {
			return (await phiRefusal(sessionId, url, phiSites, pass, since)) !== undefined;
		} catch {
			return true;
		}
	}

	/** Refuses a target that could search a PHI page by text or value. */
	function refuseLookup(request: PwExtRequest): void {
		const refusal = phiLookupRefusal([request.target, request.to], { byValue: request.verb === "pick", selectorsOnly: SELECTOR_VERBS.has(request.verb) });
		if (refusal) throw new Refusal(refusal);
	}

	/** True when a frame or the tab the request acted on, or else the one it targets, was or is a PHI page, when the request opens one, or when that cannot be told. */
	async function targetHidden(request: PwExtRequest, sessionId: string, phiSites: readonly string[], { tab: acted }: PhiScoped<PwExtContext>["acted"], gate: PhiGate): Promise<boolean> {
		try {
			if (gate.entersHidden || !(await gate.open())) return true;
			if (request.url !== undefined && (await hidesPage(request.url, sessionId, phiSites))) return true;
			if (acted) return await hiddenAround(gate, acted.url, () => api.tabs.get(acted.id), "hide");
			const tab = await resolveTab(request, sessionId);
			return tab !== undefined && (await hiddenAround(gate, tab.url, async () => tab, "hide"));
		} catch {
			return true;
		}
	}

	async function runModule(
		request: ModuleRequest,
		{ sessionId, phiSites, gate }: PhiScoped<PwExtContext>,
		signal: AbortSignal,
		pageUrl: string | undefined,
	): Promise<PwExtResult> {
		const at = { sessionId, signal, phiSites, gate, ...(pageUrl === undefined ? {} : { pageUrl }) };
		if ((NAVIGATION_VERBS as readonly string[]).includes(request.verb)) return navigation(request as never, at);
		if ((POINTER_VERBS as readonly string[]).includes(request.verb)) return pointer(request as never, at);
		if ((INPUT_VERBS as readonly string[]).includes(request.verb)) return input(request, at);
		if ((PAGE_MODULE_VERBS as readonly string[]).includes(request.verb)) {
			const result = await pageVerbs(request, at);
			if (result.ok && request.verb === "tab-select") void syncShim(request.tabId as number, false);
			return result;
		}
		return storageVerbs(request, at);
	}

	/** Navigation, pointer and input ask the site question first; eval and storage writes need a site already allowed. */
	async function moduleVerb(
		request: ModuleRequest,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal,
		verb: number,
	): Promise<PwExtResult> {
		let checked: LiveTab | undefined;
		if (MODULE_SITE_ASK.has(request.verb)) {
			const tab = await resolveTab(request, context.sessionId);
			if (!tab) throw new Refusal((await agentTabs.list({ sessionId: context.sessionId })).length ? SELECTED_GONE : NO_TAB);
			checked = tab;
			context.acted.tab = tab;
			if (tab.incognito) throw new Refusal(PW_EXT_PRIVATE_ERROR);
			if (!allowedPage(tab.url)) throw new Refusal(PW_EXT_BLOCKED_ERROR);
			if (mailbox(tab.url)) throw new Refusal(PW_EXT_MAILBOX_ERROR);
			if (tab.discarded) throw new Refusal(discardedTab(tab.id));
			await allowSite(tab.url, context, signal, verb, request);
			const live = await api.tabs.get(tab.id).catch(() => undefined);
			if (!live || live.groupId !== tab.groupId || !(await agentTabs.owns({ sessionId: context.sessionId, tabId: tab.id })))
				throw new Refusal(SELECTED_GONE);
			if (live.url !== tab.url) throw new Refusal("The page changed while the site question was open; nothing ran. Retry.");
			request = { ...request, tabId: tab.id };
			if (request.trusted === true) {
				tab.signal = signal;
				tab.sessionId = context.sessionId;
				if (signal.aborted) return CANCELED;
				return trustedAction(request, tab, context, signal);
			}
		}
		if (PAGE_DATA_VERBS.has(request.verb)) {
			const tab = await resolveTab(request, context.sessionId);
			if (tab?.url) await assertPageDataAllowed(context.sessionId, tab.url, context.phiSites);
			checked = tab;
		}
		if ((STORAGE_VERBS as readonly string[]).includes(request.verb)) checked = await resolveTab(request, context.sessionId);
		context.acted.tab = checked;
		if (checked && request.tabId === undefined) request = { ...request, tabId: checked.id };
		if (signal.aborted) return CANCELED;
		if (!checked || (await context.gate.enter(checked.url, PAGE_DATA_VERBS.has(request.verb) ? "read" : "hide"))) refuseLookup(request);
		const result = await runModule(request, context, signal, checked?.url);
		const options = { secrets: await grants.secrets(context.sessionId).catch(() => []) };
		return result.ok
			? { ok: true, data: { ...result.data, text: clean(result.data.text, options) } }
			: { ok: false, error: clean(result.error, options) };
	}

	async function execute(
		request: PwExtRequest,
		context: PhiScoped<PwExtContext>,
		signal: AbortSignal,
		verb: number,
	): Promise<PwExtResult> {
		if (signal.aborted) return CANCELED;
		if (isWebMcpVerb(request)) return webMcp(request, context, signal);
		if (isModuleRequest(request)) return moduleVerb(request, context, signal, verb);
		if (request.verb === "new") {
			await allowSite(request.url, context, signal, verb, request);
			if (signal.aborted) return CANCELED;
			return openInGroup(request.url ?? NEW_TAB_URL, context, signal);
		}
		if (request.verb === "groups") {
			const kept = await agentTabs.listParked();
			return ok(
				["### Kept groups", ...(kept.length ? kept.map((group) => JSON.stringify(group)) : ["No kept tab groups"])].join("\n"),
			);
		}
		if (request.verb === "close" && (request.keptKey !== undefined || request.keptAll === true)) {
			const kept = (await agentTabs.listParked()).map(({ groupKey }) => groupKey);
			const keys = request.keptAll === true ? kept : kept.filter((groupKey) => groupKey === request.keptKey);
			if (request.keptAll !== true && !keys.length) throw new Refusal(NO_KEPT_GROUP);
			if (!keys.length) return ok("### Result\nNo kept tab groups");
			let closed = 0;
			for (const groupKey of keys) {
				if (signal.aborted) return CANCELED;
				const outcome = await agentTabs.closeParked({ groupKey, canceled: () => signal.aborted });
				if (outcome.removed) await Promise.all([control.dropKeptSites(groupKey), siteAllow?.dropGroup?.(groupKey)]);
				closed += outcome.closed;
			}
			return ok(
				`### Result\nClosed ${closed} tab${closed === 1 ? "" : "s"} of ${keys.length} kept group${keys.length === 1 ? "" : "s"}`,
			);
		}
		if (request.verb === "close" && request.group === true) {
			const { closed, released, groupKey } = await agentTabs.closeGroup({ sessionId: context.sessionId });
			if (groupKey !== undefined) await control.dropKeptSites(groupKey);
			if (!closed && !released) throw new Refusal(NO_TAB);
			const gaveBack = released ? `; gave back ${released} tab${released === 1 ? "" : "s"} the agent did not open` : "";
			return ok(`### Result\nClosed ${closed} tab${closed === 1 ? "" : "s"} of the agent's group${gaveBack}`);
		}
		if (!isTabVerb(request)) {
			const rows = await agentTabs.list({ sessionId: context.sessionId });
			if (!rows.length) throw new Refusal(NO_TAB);
			return ok(await tabListing(rows, await grants.secrets(context.sessionId), context));
		}
		const tab = await resolveTab(request, context.sessionId);
		if (signal?.aborted) return CANCELED;
		if (!tab) {
			const rows = await agentTabs.list({ sessionId: context.sessionId });
			if (rows.length) throw new Refusal(SELECTED_GONE);
			if (request.verb === "open") {
				await allowSite(request.url, context, signal, verb, request);
				if (signal.aborted) return CANCELED;
				return openInGroup(request.url as string, context, signal);
			}
			throw new Refusal(NO_TAB);
		}
		context.acted.tab = tab;
		await guard(request.verb, tab, request.tool);
		if (!NO_SITE_ASK.has(request.verb)) {
			if (!WEB_MCP_VERBS.has(request.verb))
				await allowSite(request.verb === "open" ? request.url : tab.url, context, signal, verb, request);
			const live = await api.tabs.get(tab.id).catch(() => undefined);
			if (!live || live.groupId !== tab.groupId || !(await agentTabs.owns({ sessionId: context.sessionId, tabId: tab.id })))
				throw new Refusal(SELECTED_GONE);
			if (live.url !== tab.url)
				throw new Refusal("The page changed while the site question was open; nothing ran. Retry.");
		}
		if (readsPageData(request)) await assertPageDataAllowed(context.sessionId, tab.url as string, context.phiSites);
		tab.signal = signal;
		tab.sessionId = context.sessionId;
		if (signal.aborted) return CANCELED;
		if (request.trusted === true && request.verb !== "pick") return trustedAction(request, tab, context, signal);
		return run(request, tab, context, signal);
	}

	/** Answers the pw daemon of a dg browser. It touches no grant, allowed site, PHI mark or tab of the real browser, and it starts no step. */
	async function dgSite(request: PwExtRequest, sessionId: string, agentIdentity: string, phiSites: readonly string[], signal: AbortSignal | undefined): Promise<PwExtResult> {
		if (await isStopped(sessionId)) return endedResult(sessionId);
		if (request.mode === "alive") return (await dgUse?.alive(sessionId)) === false ? { ok: false, error: DG_SITE_ENDED } : { ok: true, data: { text: "alive" } };
		const askedAt = Date.now();
		if (await dgUse?.refuses(sessionId)) return { ok: false, error: DG_SITE_ENDED };
		const ask = siteAllow?.requestDgBrowser;
		const entry = request.url;
		if (!ask || entry === undefined || request.session === undefined || request.id === undefined) return { ok: false, error: DG_SITE_UNAVAILABLE };
		if (!(configSites ? await configSites() : phiSites).includes(entry)) return { ok: false, error: DG_SITE_NOT_LISTED };
		const controller = new AbortController();
		const relay = () => controller.abort();
		signal?.addEventListener("abort", relay, { once: true });
		if (signal?.aborted) return CANCELED;
		let markStopped = () => undefined as void;
		const stopped = new Promise<"stopped">((resolve) => {
			markStopped = () => resolve("stopped");
		});
		const run: Running = { controller, stopped: markStopped };
		const running = live.get(sessionId) ?? new Set<Running>();
		running.add(run);
		live.set(sessionId, running);
		const login = request.mode === "login";
		const who = agentIdentity.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 40);
		try {
			const outcome = await Promise.race([
				ask(
					{ browser: "dg", kind: login ? "login" : "allow", sessionId, id: request.id, agent: `${who} (${sessionId.slice(0, 8)})`, siteKey: entry, browserSession: request.session, ...(login && request.site !== undefined ? { site: request.site } : {}) },
					controller.signal,
				),
				stopped,
			]);
			if (outcome === "stopped" || (await isStopped(sessionId))) return await endedResult(sessionId);
			if (outcome === "canceled" || controller.signal.aborted) return CANCELED;
			if (outcome === "allow" || outcome === "always") {
				const recorded = await dgUse?.record(sessionId, who, outcome === "always", askedAt);
				if (await isStopped(sessionId)) {
					await dgUse?.remove(sessionId);
					return await endedResult(sessionId);
				}
				if (recorded === false) return { ok: false, error: DG_SITE_ENDED };
			}
			if (outcome === "allow" || outcome === "always") return { ok: true, data: { text: dgSiteAnswer({ mode: login ? "login" : "ask", id: request.id, url: entry, session: request.session, site: request.site }) } };
			return { ok: false, error: outcome === "busy" ? DG_SITE_BUSY : outcome === "held" ? DG_SITE_HELD : outcome === "unopened" ? DG_SITE_UNOPENED : login ? DG_LOGIN_DENIED : DG_SITE_DENIED };
		} finally {
			signal?.removeEventListener("abort", relay);
			running.delete(run);
			if (running.size === 0) live.delete(sessionId);
		}
	}

	const handler = async ({
		request: raw,
		signal,
		context,
	}: Parameters<RelayHandler<typeof PW_EXT_RELAY>>[0]): Promise<PwExtResult> => {
		let request: PwExtRequest;
		let phiSites: readonly string[] = [];
		let step: string | undefined;
		try {
			({ phiSites = [], step, ...request } = validatePwExtRequest(raw));
		} catch {
			return { ok: false, error: "Unsupported pw --ext request." };
		}
		if (!isChromium())
			return {
				ok: false,
				error: "pw --ext works only in Chromium-family browsers (Chrome, Edge, Brave, Vivaldi).",
			};
		if (!context?.sessionId) return { ok: false, error: NO_SESSION };
		if (request.verb === "fill" && request.secret && isPwExtSecretTooShort(request.value as string))
			return { ok: false, error: SECRET_TOO_SHORT };
		const { sessionId } = context;
		if (request.verb === "dg-site") return dgSite(request, sessionId, context.agentIdentity, phiSites, signal);
		if (isHalted(sessionId)) return await endedResult(sessionId);
		const typed = request.verb === "fill" && request.secret ? [request.value as string] : [];
		const held = async () => [...typed, ...(await grants.secrets(sessionId).catch(() => []))];
		const verb = ++verbs;
		const acted: { tab?: LiveTab } = {};
		const [siteRevoked, toolRevoked] = [control.revokeMark(), webmcpGrants.revokeMark()];
		let groupKey: string | undefined;
		const revokes: Revokes = {
			site(url) {
				const site = siteKeyOf(url);
				return site !== undefined && siteRevoked(site, sessionId, groupKey);
			},
			tool: (grant, grantedBy = sessionId) => toolRevoked(grant, grantedBy),
		};
		const gate = gateFor(sessionId, phiSites, revokes.site);
		const unwatch = [control.atRevoke(gate.atRevoke), webmcpGrants.atRevoke(gate.atRevoke)];
		void agentTabs.touch({ sessionId }).catch(() => undefined);
		const activeStep: ActiveStep | undefined = step === undefined ? undefined : { id: verb, step, tabs: new Set() };
		const controller = new AbortController();
		const relay = () => controller.abort();
		signal?.addEventListener("abort", relay, { once: true });
		if (signal?.aborted) controller.abort();
		let markStopped = () => undefined as void;
		const stopped = new Promise<"stopped">((resolve) => {
			markStopped = () => resolve("stopped");
		});
		const run: Running = { controller, stopped: markStopped };
		const running = live.get(sessionId) ?? new Set<Running>();
		running.add(run);
		live.set(sessionId, running);
		const outcome = await (async (): Promise<PwExtResult> => {
			try {
				if (await isStopped(sessionId)) return await endedResult(sessionId);
				groupKey = await control.groupKey(sessionId);
				if (activeStep) beginStep(sessionId, activeStep, request.tabId);
				const result = await Promise.race([execute(request, { ...context, phiSites, acted, gate, revokes }, controller.signal, verb), stopped]);
				if (result === "stopped" || (await isStopped(sessionId))) return await endedResult(sessionId);
				const reply = scrub(result, await held());
				return (await gate.open()) ? reply : { ok: false, error: gate.refusal ?? PHI_CHANGED_DURING };
			} catch (error) {
				if (await isStopped(sessionId).catch(() => false)) return await endedResult(sessionId);
				if (error instanceof Refusal || error instanceof AgentTabOpenCanceledError) return { ok: false, error: error.message };
				const masks = { secrets: await held() };
				if (await targetHidden(request, sessionId, phiSites, acted, gate)) return { ok: false, error: PHI_BROWSER_FAILED };
				if (error instanceof PageError) return { ok: false, error: clean(error.message, masks) };
				return {
					ok: false,
					error: clean(
						`pw --ext failed in the browser: ${error instanceof Error ? error.message : String(error)}`,
						masks,
					).slice(0, 2048),
				};
			}
		})();
		signal?.removeEventListener("abort", relay);
		for (const end of unwatch) end();
		if (activeStep) endStep(sessionId, activeStep);
		running.delete(run);
		if (running.size === 0) live.delete(sessionId);
		if (isHalted(sessionId)) return resultOfEnd(halted.get(sessionId)?.by);
		return gate.revoked() ? { ok: false, error: REVOKED_DURING } : outcome;
	};
	/** Gives tabs a session took back from its parked group their dialog shim and ghost. */
	function adopted(tabIds: readonly number[]): void {
		for (const tabId of tabIds) void syncShim(tabId, true);
	}

	return Object.assign(handler, { stop, stopTab, endForLastTab, forget, adopted, captureRule });
}
