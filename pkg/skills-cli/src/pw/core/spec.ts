import type { BrowserContext, Page, Response, Route } from "playwright-core";
import type { Events } from "./events";

export type FlagSpec = {
	name: string;
	type: "string" | "boolean";
	help: string;
	multiple?: boolean;
};

export type CommandGroup =
	| "core"
	| "navigation"
	| "keyboard"
	| "mouse"
	| "tabs"
	| "storage"
	| "network"
	| "devtools"
	| "session"
	| "state";

export type CommandSpec = {
	name: string;
	group: CommandGroup;
	side: "client" | "daemon";
	positionals: { name: string; required: boolean; variadic?: boolean }[];
	flags: FlagSpec[];
	help: string;
	changesPage: boolean;
	readsPage?: true;
	/** Indexes of the positionals that name an element. */
	targets?: readonly number[];
	/** The verb picks an option by its text. */
	looksUpValue?: true;
	/** The first positional is an address the browser will load. */
	opensAddress?: true;
	/** The verb runs agent code with the real Playwright page. */
	runsCode?: true;
	/** The verb starts a recording of pages, which would hold a new tab page that is open. */
	recordsPages?: true;
	/** The verb starts a trace, which can hold a login that a listed site shares with other sites. */
	startsTrace?: true;
	/** On a listed page the reply must not depend on what the verb did there, so the dialogs that it opens are dismissed. */
	hidesOutcome?: true;
};

export type ParsedArgs = {
	session: string;
	command: string;
	positionals: string[];
	flags: Record<string, string | boolean>;
	raw: boolean;
	codegen: boolean;
};

export type RouteEntry = {
	pattern: string;
	status?: number;
	body?: string;
	contentType?: string;
	addHeaders?: Record<string, string>;
	removeHeaders?: string[];
	handler: (route: Route) => Promise<void>;
};

export type DaemonState = {
	routes: RouteEntry[];
	tracing: boolean;
	traceDiscarded?: true;
	videoDiscarded?: true;
	video?: { page: Page; file: string; recording: string; discarded?: true; stopping?: Promise<void> | undefined };
};

export type Ctx = {
	context: BrowserContext;
	page(): Page;
	selectTab(index: number): void;
	outputDir: string;
	clientCwd: string;
	events: Events;
	state: DaemonState;
	restricted?: boolean;
	phiSites: readonly string[];
	/** The whole configured list, also the entries that the person allowed in this browser; it keeps cookies and traces hidden. */
	listedSites: readonly string[];
	/** True for an address on a host that stays closed because an allowed entry can share a login with it. */
	closedSister?: (address: string) => boolean;
	/** True for a cookie that dg put back for a login that the person approved; no verb shows it. */
	hiddenCookie?: (cookie: { name: string; domain: string; path: string }) => boolean;
	/** The listed origin or the browser page label of a page that the command used since it began, or undefined. */
	listedSince?(): string | undefined;
	/** True when the list changed, or could not be read, since the command began. */
	listMoved?(): boolean;
};

export type SnapshotRequest = {
	target?: string;
	depth?: number;
	filename?: string;
};

export type HandlerResult = {
	result?: unknown;
	code?: string;
	error?: string;
	snapshot?: true | SnapshotRequest;
	/** The answer that a goto got. */
	answered?: Response;
};

export type DaemonHandler = (
	ctx: Ctx,
	args: ParsedArgs,
) => Promise<HandlerResult>;

export type ClientEnv = {
	cwd: string;
	out(text: string): void;
	err(text: string): void;
};

export type ClientHandler = (
	args: ParsedArgs,
	env: ClientEnv,
) => Promise<number>;

export type Loader = () => Promise<{ default: DaemonHandler | ClientHandler }>;

export const defineCommand = (spec: CommandSpec): CommandSpec => spec;
