import { STOREFRONT_PATH, storefrontBody } from "./direct";
import { DEFAULT_EXT_DEPS, type ExtDeps, runExt } from "../pw/ext";

export type { ExtDeps };

export const DRIVER_VERBS = ["open", "reload", "current", "selection", "count", "click", "fill", "check", "unmask", "fetch", "tabs", "snapshot", "new"] as const;
export type DriverVerb = (typeof DRIVER_VERBS)[number];

export const DEADLINE_MS: Record<DriverVerb, number> = {
	current: 5000,
	selection: 5000,
	count: 5000,
	click: 15_000,
	fill: 15_000,
	check: 15_000,
	reload: 30_000,
	open: 75_000,
	new: 75_000,
	unmask: 75_000,
	fetch: 5000,
	tabs: 5000,
	snapshot: 5000,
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
export type DriverDeps = { ext?: Partial<ExtDeps>; sleep: Sleep };
export type SendOptions = { credential?: string; minutes?: number; off?: boolean; values?: boolean; head?: boolean; variantsOf?: string };
export type Driver = { send(verb: DriverVerb, args: readonly string[], timeoutMs?: number, options?: SendOptions): Promise<DriverReply> };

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
	[/The person clicked Stop in the browser/, "stopped-by-human"],
	[/is flagged as PHI for this session|is listed in \[pw\] phi_sites/, "phi-site"],
	[/\bthe agent may not use .* Nothing ran\./s, "site-not-allowed"],
	[/^pw --ext needs (a dg daemon session|a paired session)/, "no-session"],
	[/^This agent(?: has no tab yet|'s selected tab was closed or moved out of its group)\./, "no-tab"],
	[/^No element matches /, "not-found"],
	[/ matches \d+ elements; use a ref/, "ambiguous"],
	[/ is disabled\.$/m, "disabled"],
	[/\bnothing (?:was done|ran|was filled|was read)\. Retry\.?$/im, "page-changed"],
	[/^pw --ext failed in the browser: .*(?:no frame with id|cannot access contents|showing error page)/im, "page-changed"],
	[/^pw --ext failed in the browser: .*(?:\bframe\b.*\bremoved|the page returned an unexpected result)/im, "reply-lost"],
];

function optionFlags(verb: DriverVerb, options: SendOptions): string[] {
	if (options.credential !== undefined && verb !== "fill") throw new Error("The snipe driver sends credential only with fill.");
	if ((options.minutes !== undefined || options.off !== undefined) && verb !== "unmask") throw new Error("The snipe driver sends minutes and off only with unmask.");
	if (options.minutes !== undefined && options.off) throw new Error("The snipe driver sends unmask with minutes or off, not both.");
	if ((options.values !== undefined || options.head !== undefined || options.variantsOf !== undefined) && verb !== "fetch") throw new Error("The snipe driver sends values, head and a product query only with fetch.");
	return [
		...(options.credential === undefined ? [] : ["--credential", options.credential]),
		...(options.minutes === undefined ? [] : ["--minutes", String(options.minutes)]),
		...(options.off ? ["--off"] : []),
		...(options.values ? ["--values"] : []),
		...(options.head ? ["--method", "HEAD"] : []),
		...(options.variantsOf === undefined ? [] : ["--json", storefrontBody(options.variantsOf)]),
	];
}

function classify(code: number, err: string, timedOut: boolean): ReplyClass {
	if (timedOut) return "timeout";
	if (code === 0) return "ok";
	return ERROR_CLASSES.find(([pattern]) => pattern.test(err))?.[1] ?? "browser-error";
}

/** Sends one verb at a time through `runExt` in this process. Recipe text goes after `--`, so it is never read as an option. */
export function createDriver(deps: DriverDeps): Driver {
	return {
		async send(verb, args, timeoutMs = DEADLINE_MS[verb], options = {}) {
			if (!(DRIVER_VERBS as readonly string[]).includes(verb)) throw new Error(`The snipe driver does not send ${verb}.`);
			const flag = args.map((arg) => FORBIDDEN_FLAG.exec(arg)?.[1]).find((name) => name !== undefined);
			if (flag) throw new Error(`The snipe driver does not pass the ${flag} flag.`);

			if (options.variantsOf !== undefined && args[0] !== STOREFRONT_PATH) throw new Error("The snipe driver sends a product query only to the Storefront API.");
			if (verb === "fetch" && !/^\/(?!\/)/.test(args[0] ?? "")) throw new Error("The snipe driver reads only a path of the open shop with fetch.");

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

const REF = /^\s*- .*\[ref=(e\d+)\]/;

/** The first, the middle and the last ref of the top page in a `snapshot` reply. */
export function markerRefs(text: string): string[] {
	const refs = text.split("\n").flatMap((line) => REF.exec(line)?.[1] ?? []);
	return [...new Set([refs[0], refs[refs.length >> 1], refs.at(-1)])].filter((ref) => ref !== undefined);
}

/** True when a `count` of a ref says that its document has no such ref. */
export const isRefGone = (reply: DriverReply, ref: string): boolean => reply.class !== "ok" && reply.text.startsWith(`Ref ${ref} not found.`);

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

/** Reads the `### Page` block of a reply. */
export function parseCurrent(text: string): { url: string; title: string } {
	const lines = text.split("\n");
	const head = lines.indexOf("### Page");
	const url = head < 0 ? undefined : /^- Page URL: (.+)$/.exec(lines[head + 1] ?? "")?.[1];
	if (url === undefined) throw new Error("The page reply cannot be read.");
	return { url, title: /^- Page Title: (.*)$/.exec(lines[head + 2] ?? "")?.[1] ?? "" };
}
