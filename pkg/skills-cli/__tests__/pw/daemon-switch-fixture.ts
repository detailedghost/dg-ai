import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import type { Response } from "playwright-core";
import { dgSiteAnswer, type PwExtCliRequest } from "@dg/common";
import { BrowserMissingError, type LaunchSpec, StillOpenError } from "../../src/pw/core/browser";
import type { PhiList } from "../../src/pw/core/phi-guard";
import type { Session } from "../../src/pw/core/session";
import { serveSession } from "../../src/pw/daemon";
import { fakeCtx, FakePage } from "../../src/pw/test-support";

export type SwitchPlan = { chromium?: "missing" | "fails" | "stays" | "stays once"; firstClose?: "fails"; eachClose?: "fails"; lateDialog?: true; download?: true; stuck?: true; limitAtClose?: true; config?: { at: string; count?: number; text: string; undo?: string }; openMs?: number; closeWaitMs?: number };

const spec = JSON.parse(process.argv.at(-1) as string) as LaunchSpec;
const dir = process.env["SWITCH_DIR"] as string;
const plan = JSON.parse(process.env["SWITCH_PLAN"] as string) as SwitchPlan;

let seen = 0;

function writeConfig(text: string): void {
	const file = resolveDgPaths({ env: process.env }).configTomlPath;
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

function log(line: string): void {
	appendFileSync(path.join(dir, "log"), `${line}\n`);
	reach(line);
}

function reach(line: string): void {
	if (!plan.config) return;
	if (seen > 0 && line === plan.config.undo) writeConfig("");
	if (line.startsWith(plan.config.at) && ++seen === (plan.config.count ?? 1)) writeConfig(plan.config.text);
}

async function gate(name: string): Promise<void> {
	while (existsSync(path.join(dir, name))) await Bun.sleep(5);
}

function session(browser: string, current: LaunchSpec, sites: readonly string[], list: PhiList): Session {
	const blood = browser === "blood";
	let end: () => void = () => undefined;
	const closed = new Promise<void>((resolve) => (end = resolve));
	let open = true;
	let snapshots = 0;
	let closes = 0;
	let answered: Response | undefined;
	const download = path.join(current.outputDir, `${browser}-download.pdf`);
	const page = new FakePage();
	page.urlOverride = "about:blank";
	const check = (): void => {
		if (!open) throw new Error("Target page, context or browser has been closed");
	};
	page.goto = (async (url: string) => {
		check();
		log(`${browser} goto ${url}`);
		await gate(`goto-${browser}`);
		check();
		if (!blood && url.endsWith("?dies")) {
			open = false;
			end();
			check();
		}
		page.urlOverride = url;
		if (plan.download) writeFileSync(download, "x");
		const status = blood && url.includes("/refused") ? 403 : 200;
		answered = { status: () => status } as Response;
		return answered;
	}) as unknown as typeof page.goto;
	page.ariaSnapshot = async () => {
		check();
		log(`${browser} snapshot`);
		if (blood && page.url().endsWith("/later") && ++snapshots > 1) throw new Error("ariaSnapshot: RangeError: Page memory limit exceeded");
		return "- generic [ref=e1]";
	};
	let dialog = false;
	let limited = false;
	const { ctx } = fakeCtx(current.outputDir, page, {
		document: () => answered,
		hasDialog: () => dialog,
		purgeDownloads: () => {
			if (list.get().length > 0) rmSync(download, { force: true });
		},
		undeleted: () => (blood && plan.stuck ? ["/out/blood.pdf"] : []),
		rateLimited: () => limited,
		modal: () => {
			reach(`${browser} modal`);
			dialog = plan.lateDialog === true && !blood;
			return [];
		},
	});
	return {
		handle: {
			context: ctx.context,
			closed,
			close: async () => {
				log(`${browser} close`);
				await gate(`close-${browser}`);
				limited = plan.limitAtClose === true;
				if (blood && (plan.eachClose || (plan.firstClose && ++closes === 1))) throw new Error("close failed");
				open = false;
				end();
			},
		},
		ctx,
		events: ctx.events,
		state: {},
		guard: undefined,
		unguarded: blood,
		blood: blood ? { fallback: current.fallback === true } : undefined,
		launchSites: sites,
		checkedAt: list.changes(),
	};
}

const browser = () => ({
	newBrowserCDPSession: async () => ({
		send: async (method: string) => (method === "Storage.getCookies" ? { cookies: [] } : { browserContextId: "probe" }),
		detach: async () => undefined,
	}),
});

await serveSession(spec, {
	ask: {
		connect: async () => ({
			async request({ request }: PwExtCliRequest) {
				const mode = request.mode as "ask" | "login" | "alive";
				log(mode === "alive" ? "alive" : `ask ${request.url}`);
				if (mode === "alive" && existsSync(path.join(dir, "never"))) await new Promise(() => undefined);
				if (mode === "alive") await gate("alive");
				if (existsSync(path.join(dir, "stopped"))) return { ok: false, error: "stopped" };
				return { ok: true, data: { text: dgSiteAnswer({ mode, id: request.id, url: request.url, session: request.session, site: request.site }) } };
			},
			close() {},
		}),
	},
	...(plan.openMs === undefined ? {} : { swapOpenMs: plan.openMs }),
	...(plan.closeWaitMs === undefined ? {} : { closeWaitMs: plan.closeWaitMs }),
	pickLaunch: () => {
		log("pick");
		if (plan.chromium === "missing") throw new BrowserMissingError([]);
		return { executablePath: "/dl/chromium/chrome" };
	},
	openSession: async (current, list, logins) => {
		const sites = list.refresh();
		const opened = session(current.browser, current, sites, list);
		list.onChange(opened.events.purgeDownloads);
		Object.assign(opened.ctx.context, { browser });
		await logins?.flush(opened.ctx.context);
		log(`open ${current.browser}${sites.length > 0 ? ` with ${sites.join(",")}` : ""}`);
		if (plan.config?.undo === "read") {
			list.refresh();
			log("read");
		}
		await gate(`open-${current.browser}`);
		if (current.browser !== "blood" && plan.chromium === "fails") throw new Error("spawn failed");
		if (current.browser !== "blood" && plan.chromium?.startsWith("stays"))
			throw new StillOpenError(new Error("the block proof failed"), async () => {
				log("chromium close again");
				if (plan.chromium === "stays") throw new Error("close failed");
			});
		return { ...opened, checkedAt: list.changes() };
	},
});
