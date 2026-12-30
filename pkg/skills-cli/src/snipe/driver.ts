import { DEFAULT_EXT_DEPS, type ExtDeps, runExt } from "../pw/ext";

export type { ExtDeps };

export const DRIVER_VERBS = ["open", "reload", "current", "selection", "count", "click", "fill", "check", "unmask"] as const;
/** The verbs of a direct run. None of them acts on an element of a page or replaces the page of a tab. */
export const DIRECT_VERBS = ["new", "tabs", "current", "selection", "count", "fetch"] as const;
export type RecipeVerb = (typeof DRIVER_VERBS)[number];
export type DirectVerb = (typeof DIRECT_VERBS)[number];
export type DriverVerb = RecipeVerb | DirectVerb;

export const DEADLINE_MS: Record<DriverVerb, number> = {
	current: 5000,
	selection: 5000,
	count: 5000,
	click: 15_000,
	fill: 15_000,
	check: 15_000,
	reload: 30_000,
	open: 75_000,
	unmask: 75_000,
	new: 75_000,
	fetch: 5000,
	tabs: 5000,
};

export type ReplyClass =
	| "ok"
	| "not-found"
	| "ambiguous"
	| "disabled"
	| "page-changed"
	| "reply-lost"
	| "stopped-by-human"
	| "phi-site"
	| "site-not-allowed"
	| "no-session"
	| "no-tab"
	| "timeout"
	| "browser-error";

export type DriverReply = { class: ReplyClass; text: string };
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;
export type DriverDeps<V extends DriverVerb = RecipeVerb> = { ext?: Partial<ExtDeps>; sleep: Sleep; verbs?: readonly V[]; shop?: string };
export type SendOptions = { credential?: string; minutes?: number; off?: boolean; tab?: string; values?: boolean };
export type Driver<V extends DriverVerb = RecipeVerb> = { send(verb: V, args: readonly string[], timeoutMs?: number, options?: SendOptions): Promise<DriverReply> };

export const sleepFor: Sleep = (ms, signal) =>
	new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
	});

const FORBIDDEN_FLAG = /^--(trusted|value-env|value-stdin|values|session|tab)(?:=|$)/;

const ERROR_CLASSES: readonly [RegExp, ReplyClass][] = [
	[/^(?:pw --ext failed in the browser: )?(?:The person clicked Stop in the browser|The last tab of this agent's group was closed in the browser)/, "stopped-by-human"],
	[/is flagged as PHI for this session|is listed in \[pw\] phi_sites|was flagged as PHI by the person|flagged this site as PHI while|The page turned PHI while|hidden: PHI site/, "phi-site"],
	[/\bthe agent may not use .* Nothing ran\./s, "site-not-allowed"],
	[/^pw --ext needs (a dg daemon session|a paired session)/, "no-session"],
	[/^This agent(?: has no tab yet|'s selected tab was closed or moved out of its group)\.|^pw --ext: tab \d+ is not in this agent's tab group;/, "no-tab"],
	[/^No element matches /, "not-found"],
	[/ matches \d+ elements; use a ref/, "ambiguous"],
	[/ is disabled\.$/m, "disabled"],
	[/^pw --ext fetch sends requests only to the tab's own origin/, "page-changed"],
	[/\bnothing (?:was done|ran|was filled|was read)\. Retry\.?$/im, "page-changed"],
	[/^pw --ext failed in the browser: .*(?:no frame with id|cannot access contents|showing error page)/im, "page-changed"],
	[/^pw --ext failed in the browser: .*(?:\bframe\b.*\bremoved|the page returned an unexpected result)/im, "reply-lost"],
];

function optionFlags(verb: DriverVerb, options: SendOptions): string[] {
	if (options.credential !== undefined && verb !== "fill") throw new Error("The snipe driver sends credential only with fill.");
	if ((options.minutes !== undefined || options.off !== undefined) && verb !== "unmask") throw new Error("The snipe driver sends minutes and off only with unmask.");
	if (options.minutes !== undefined && options.off) throw new Error("The snipe driver sends unmask with minutes or off, not both.");
	if (options.values !== undefined && verb !== "fetch") throw new Error("The snipe driver sends values only with fetch.");
	if (options.tab !== undefined && (!/^\d+$/.test(options.tab) || verb === "tabs" || verb === "new")) throw new Error("The snipe driver sends a tab id only with a verb that acts on one tab.");
	return [
		...(options.tab === undefined ? [] : ["--tab", options.tab]),
		...(options.values ? ["--values"] : []),
		...(options.credential === undefined ? [] : ["--credential", options.credential]),
		...(options.minutes === undefined ? [] : ["--minutes", String(options.minutes)]),
		...(options.off ? ["--off"] : []),
	];
}

function classify(code: number, err: string, timedOut: boolean): ReplyClass {
	if (timedOut) return "timeout";
	if (code === 0) return "ok";
	return ERROR_CLASSES.find(([pattern]) => pattern.test(err))?.[1] ?? "browser-error";
}

/** Sends one verb at a time through `runExt` in this process, and only a verb of its list. Recipe text goes after `--`, so it is never read as an option. */
export function createDriver<V extends DriverVerb = RecipeVerb>(deps: DriverDeps<V>): Driver<V> {
	const allowed: readonly string[] = deps.verbs ?? DRIVER_VERBS;
	return {
		async send(verb, args, timeoutMs = DEADLINE_MS[verb], options = {}) {
			if (!allowed.includes(verb)) throw new Error(`The snipe driver does not send ${verb}.`);
			const flag = args.map((arg) => FORBIDDEN_FLAG.exec(arg)?.[1]).find((name) => name !== undefined);
			if (flag) throw new Error(`The snipe driver does not pass the ${flag} flag.`);
			if (verb === "fetch" && !(URL.canParse(args[0] ?? "") && new URL(args[0] as string).origin === deps.shop)) throw new Error("The snipe driver fetches only a full address of the shop.");

			const flags = optionFlags(verb, options);
			const out: string[] = [];
			const err: string[] = [];
			const controller = new AbortController();
			let timedOut = false;
			let interrupt: (() => void) | undefined;
			const ext: ExtDeps = {
				...DEFAULT_EXT_DEPS,
				...deps.ext,
				onInterrupt(handler) {
					interrupt = handler;
					if (timedOut) handler();
					return () => {
						interrupt = undefined;
					};
				},
			};
			void deps.sleep(timeoutMs, controller.signal).then(() => {
				if (controller.signal.aborted) return;
				timedOut = true;
				interrupt?.();
			});
			let code: number;
			try {
				code = await runExt(["--ext", verb, ...flags, "--", ...args], { cwd: process.cwd(), out: (text) => void out.push(text), err: (text) => void err.push(text) }, ext);
			} finally {
				controller.abort();
			}
			const reply = classify(code, err.join("\n"), timedOut);
			return { class: reply, text: (reply === "ok" ? out : err).join("\n") };
		},
	};
}

const COUNT_HEAD = /^.* matches (\d+) elements?$/;
const COUNT_ENTRY = /^1\. <[a-z0-9-]+(?: [a-z]+="[^"]*")*>(?: (.*))?$/;
const COUNT_LABEL = /^\S+ "(.*)"$/;

/** Reads a `count` reply: the number of matches and the quoted name of the first one, when it has a name. */
export function parseCount(text: string): { matches: number; label: string | undefined } {
	const lines = text.split("\n");
	const head = lines.indexOf("### Result");
	const summary = head < 0 ? null : COUNT_HEAD.exec(lines[head + 1] ?? "");
	if (!summary) throw new Error("The count reply cannot be read.");
	const shown = COUNT_ENTRY.exec(lines[head + 2] ?? "")?.[1];
	return { matches: Number(summary[1]), label: shown === undefined ? undefined : COUNT_LABEL.exec(shown)?.[1] };
}

/** The id of the first element in a `count` reply. It can differ from the one of the page, because a reply trims, cuts and masks it. */
export const countId = (text: string): string | undefined => /^1\. <.*? id="([^"]*)"/m.exec(text)?.[1];

/** Reads the `### Page` block of a reply. */
export function parseCurrent(text: string): { url: string; title: string } {
	const lines = text.split("\n");
	const head = lines.indexOf("### Page");
	const url = head < 0 ? undefined : /^- Page URL: (.+)$/.exec(lines[head + 1] ?? "")?.[1];
	if (url === undefined) throw new Error("The page reply cannot be read.");
	return { url, title: /^- Page Title: (.*)$/.exec(lines[head + 2] ?? "")?.[1] ?? "" };
}

const TAB_ROW = /^- (?:\[selected\] )?(\d+): (.*)$/;
const TAB_URL = /^(?:.* — )?(https?:\/\/\S+)$/;

/** The address of one tab in a `tabs` reply: undefined for a page that is not a web page, null when the list does not have the tab. */
export function tabAddress(text: string, tab: string): string | undefined | null {
	const [head, ...lines] = text.split("\n");
	const rows = lines.map((line) => TAB_ROW.exec(line));
	const own = rows.filter((row) => row?.[1] === tab);
	if (head !== "### Tabs" || own.length > 1 || (own.length === 0 && rows.includes(null))) throw new Error("The tab list cannot be read.");
	if (own.length === 0) return null;
	const url = TAB_URL.exec(own[0]?.[2] ?? "")?.[1];
	return url !== undefined && URL.canParse(url) ? url : undefined;
}

/** The title of one tab in a `tabs` reply, with its address when it has one. */
export const tabTitle = (text: string, tab: string): string => text.split("\n").map((line) => TAB_ROW.exec(line)).find((row) => row?.[1] === tab)?.[2] ?? "";

/** The tab that an `open` or a `new` reply names. */
export const openedTab = (text: string): string | undefined => /^Opened .+ in tab (\d+)$/m.exec(text)?.[1];

/** The page address and title that a reply names. In a `count` reply they stand after the matches. */
export function pageOf(text: string): { address: string | undefined; title: string } {
	const lines = text.split("\n");
	const head = lines[0] === "### Page" ? 0 : lines.lastIndexOf("### Page");
	const [url, title] = head < 0 ? [] : lines.slice(head + 1, head + 3);
	return { address: /^- Page URL: (.+)$/.exec(url ?? "")?.[1], title: /^- Page Title: (.*)$/.exec(title ?? "")?.[1] ?? "" };
}
