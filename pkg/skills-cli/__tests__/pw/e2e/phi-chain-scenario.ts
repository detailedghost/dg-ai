import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import { registerSession, spawnServe, waitForHealth } from "../../../../dg-daemon/__tests__/utils/daemon-harness";

const [scenario, chrome, extension, hostPort] = process.argv.slice(2) as [string, string, string, string];
const PORT = 47_831;
const say = (name: string, value: unknown): void => void process.stdout.write(`RESULT ${JSON.stringify({ name, value })}\n`);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reaches = (port: string | number) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);

const plain = await chromium.launch({ executablePath: chrome, headless: true });
const probe = await plain.newPage();
const chromiumReaches = await probe.goto(`http://127.0.0.1:${hostPort}/`).then(() => true, () => false);
await plain.close();
const isolated = !chromiumReaches && !(await reaches(hostPort)) && !(await reaches(47_823));
say("isolated", isolated);
if (!isolated) process.exit(3);

const root = mkdtempSync(path.join(process.env["TMPDIR"] ?? "/tmp", "c-"));
const hits: { host: string; path: string; cookie: string }[] = [];
const site = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch(request) {
		const url = new URL(request.url);
		hits.push({ host: url.hostname.split(".")[0] as string, path: url.pathname, cookie: request.headers.get("cookie") ?? "" });
		const text = url.hostname.startsWith("ehr") ? "EHR-SECRET" : url.hostname.startsWith("lab") ? "LAB-SECRET" : "open";
		return new Response(`<!doctype html><title>t</title><p>${text}</p>`, {
			headers: { "content-type": "text/html", ...(url.pathname === "/sso" ? { "set-cookie": "sso=SHARED-TOKEN; Domain=.clinic.localhost; Path=/; HttpOnly" } : {}) },
		});
	},
});
const at = (host: string) => `http://${host}.localhost:${site.port}`;
const EHR = at("ehr.clinic");
const LAB = at("lab.other");
const lastCookie = (host: string): string | undefined => hits.filter((hit) => hit.host === host).at(-1)?.cookie;

const dgHome = path.join(root, "dg");
mkdirSync(dgHome);
process.env["DG_HOME"] = dgHome;
process.env["DG_PORT"] = String(PORT);
const toml = resolveDgPaths().configTomlPath;
mkdirSync(path.dirname(toml), { recursive: true });
writeFileSync(toml, `[pw]\nphi_sites = ["${EHR}", "${LAB}"]\n`);
spawnServe(dgHome, PORT);
await waitForHealth(PORT, 15_000);

const context = await chromium.launchPersistentContext(path.join(root, "profile"), {
	headless: true,
	executablePath: chrome,
	args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--headless=new"],
	ignoreDefaultArgs: ["--disable-extensions", "--headless"],
});
const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 15_000 }));
const extensionId = new URL(worker.url()).host;

async function agent(name: string): Promise<string> {
	const { sessionId } = await registerSession(PORT, { cwd: root, agentIdentity: name });
	for (let tries = 0; tries < 40; tries += 1) {
		const paired = await worker.evaluate(async (key) => key in (await (globalThis as unknown as { chrome: { storage: { local: { get(key: null): Promise<object> } } } }).chrome.storage.local.get(null)), `pairing:${sessionId}`);
		if (paired) return sessionId;
		await wait(500);
	}
	throw new Error("the extension did not pair");
}

async function pw(session: string, ...argv: string[]): Promise<string> {
	const child = Bun.spawn(["bun", path.resolve(import.meta.dir, "../../../src/index.ts"), "pw", ...argv], {
		cwd: root,
		env: { ...process.env, DG_SESSION_ID: session, DG_BROWSER: chrome, DG_PW_MODE: "local" },
		stdout: "pipe",
		stderr: "pipe",
	});
	const text = (await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])).join("");
	const snapshot = /\[Snapshot\]\(([^)]+)\)/.exec(text)?.[1];
	const file = snapshot && path.resolve(root, snapshot);
	return file && existsSync(file) ? `${text}\n${readFileSync(file, "utf8")}` : text;
}

const isQuestion = (page: Page) => page.url().includes("/site-allow.html");
async function question(timeout = 20_000): Promise<Page> {
	for (const until = Date.now() + timeout; Date.now() < until; await wait(100)) {
		const page = context.pages().find(isQuestion);
		if (page) {
			await page.waitForSelector("#prompt", { timeout: 10_000 });
			return page;
		}
	}
	throw new Error("no question opened");
}
async function yes(command: Promise<string>): Promise<string> {
	const page = await question();
	await page.locator("label.optcard:not(.deny)").first().click();
	await page.getByRole("button", { name: "Confirm" }).click().catch((error) => {
		if (!page.isClosed()) throw error;
	});
	return command;
}
async function popup(): Promise<Page> {
	const page = await context.newPage();
	await page.goto(`chrome-extension://${extensionId}/popup.html`);
	await page.waitForTimeout(1_500);
	return page;
}

const scenarios: Record<string, () => Promise<void>> = {
	async stop() {
		const a = await agent("agent-a");
		await pw(a, "open", "--headless", "--browser=chromium");
		say("read", (await yes(pw(a, "goto", `${EHR}/`))).includes("EHR-SECRET"));
		await wait(12_000);
		say("read later", (await pw(a, "eval", "() => document.body.innerText")).includes("EHR-SECRET"));
		const view = await popup();
		const file = path.join(root, "page.txt");
		const running = pw(a, "eval", "() => new Promise((resolve) => setTimeout(() => resolve(document.body.innerText), 20000))", `--filename=${file}`);
		await wait(1_500);
		const clicked = Date.now();
		await view.getByRole("button", { name: /^Stop/ }).first().click();
		const reply = await running;
		say("ended in ms", Date.now() - clicked);
		say("running reply", reply);
		say("file left", existsSync(file));
		say("next goto", await pw(a, "goto", `${EHR}/`));
	},
	async revoke() {
		const a = await agent("agent-a");
		await pw(a, "open", "--headless", "--browser=chromium");
		say("read", (await yes(pw(a, "goto", `${EHR}/`))).includes("EHR-SECRET"));
		const view = await popup();
		const waiting = pw(a, "goto", `${LAB}/`);
		const open = await question();
		await view.getByRole("button", { name: "Revoke all" }).first().click();
		await wait(500);
		say("question closed", open.isClosed());
		say("lab", await waiting);
		say("ask at once", await pw(a, "goto", `${EHR}/`));
		say("questions after", context.pages().filter(isQuestion).length);
		await wait(21_000);
		say("read after a new Allow", (await yes(pw(a, "goto", `${EHR}/again`))).includes("EHR-SECRET"));
		say("lab hits", hits.filter((hit) => hit.host === "lab").length);
	},
	async two() {
		const a = await agent("agent-a");
		const b = await agent("agent-b");
		await pw(a, "open", "--headless", "--browser=chromium");
		await pw(a, "goto", `${at("portal.clinic")}/sso`);
		await wait(1_500);
		await yes(pw(a, "goto", `${at("portal.clinic")}/a`));
		say("a cookie", lastCookie("portal"));
		await yes(pw(b, "goto", `${at("third.clinic")}/a`));
		say("b cookie", lastCookie("third"));
		const view = await popup();
		await view.getByRole("button", { name: `(${a.slice(0, 8)})` }).click();
		await wait(8_000);
		await pw(b, "goto", `${at("portal.clinic")}/b`).catch(() => undefined);
		say("portal after the Stop of a", hits.filter((hit) => hit.host === "portal" && hit.path === "/b").map((hit) => hit.cookie));
		await pw(b, "goto", `${at("third.clinic")}/b`);
		say("b cookie after the Stop of a", lastCookie("third"));
		await view.getByRole("button", { name: `(${b.slice(0, 8)})` }).click();
		await wait(8_000);
		say("last goto", await pw(b, "goto", `${at("third.clinic")}/c`));
		say("third after both", hits.filter((hit) => hit.host === "third" && hit.path === "/c").map((hit) => hit.cookie));
	},
	async kill() {
		const a = await agent("agent-a");
		await pw(a, "open", "--headless", "--browser=chromium");
		await pw(a, "goto", `${at("portal.clinic")}/sso`);
		await wait(1_500);
		await yes(pw(a, "goto", `${at("portal.clinic")}/a`));
		say("cookie", lastCookie("portal"));
		await wait(33_000);
		const pids = Bun.spawnSync(["pgrep", "-f", "--", "pw daemon|user-data-dir=.*playwright-cli/profiles"]).stdout.toString().split("\n").filter(Boolean);
		for (const pid of pids) Bun.spawnSync(["kill", "-9", pid]);
		say("killed", pids.length);
		await wait(1_500);
		await pw(a, "open", "--headless", "--browser=chromium");
		say("cookie-list", await pw(a, "cookie-list"));
		await pw(a, "goto", `${at("portal.clinic")}/again`);
		say("cookie after", hits.filter((hit) => hit.path === "/again").map((hit) => hit.cookie));
		say("questions after", context.pages().filter(isQuestion).length);
	},
};

try {
	await scenarios[scenario]?.();
	say("done", true);
} catch (error) {
	say("error", String(error).slice(0, 600));
}
process.exit(0);
