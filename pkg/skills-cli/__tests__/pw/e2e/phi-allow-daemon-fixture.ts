import { appendFileSync, readFileSync } from "node:fs";
import { dgSiteAnswer, type PwExtCliRequest } from "@dg/common";
import { chromium } from "playwright-core";
import { serveSession } from "../../../src/pw/daemon";
import type { LaunchSpec } from "../../../src/pw/core/browser";

const [specFile, answersFile, callsFile] = process.argv.slice(2) as [string, string, string];
const spec = JSON.parse(readFileSync(specFile, "utf8")) as LaunchSpec;

const answerOf = (key: string): string | undefined => (JSON.parse(readFileSync(answersFile, "utf8")) as Record<string, string>)[key];
const refuse = (text: string) => () => Promise.reject(new Error(text));
const start = chromium.launch.bind(chromium);
chromium.launch = async (...input) => {
	const browser = await start(...input);
	if (answerOf("start") === "fails") Object.assign(browser, { newContext: refuse("no context"), close: refuse("the browser did not close") });
	return browser;
};
const launch = chromium.launchPersistentContext.bind(chromium);
chromium.launchPersistentContext = async (...input) => {
	const context = await launch(...input);
	if (answerOf("start") === "fails") return Object.assign(context, { newPage: refuse("no page"), close: refuse("the browser did not close") });
	const close = context.close.bind(context);
	context.close = async (...options) => {
		if (answerOf("close") === "fails") throw new Error("the browser did not close");
		return close(...options);
	};
	return context;
};

await serveSession(spec, {
	ask: {
		async connect(agentSession) {
			return {
				async request(frame: PwExtCliRequest) {
					const { request } = frame;
					const answers = JSON.parse(readFileSync(answersFile, "utf8")) as Record<string, string>;
					const mode = request.mode as "ask" | "login" | "alive";
					appendFileSync(callsFile, `${JSON.stringify({ agentSession, verb: request.verb, mode, url: request.url, site: request.site, session: request.session, instance: request.instance, id: request.id })}\n`);
					const answer = answers[`${mode}:${agentSession}`] ?? answers[mode] ?? "deny";
					const delayMs = Number(answers[`delay:${request.url}`] ?? answers["delayMs"] ?? 0);
					if (delayMs > 0 && mode !== "alive") await new Promise((resolve) => setTimeout(resolve, delayMs));
					return answer === "yes" ? { ok: true, data: { text: dgSiteAnswer({ mode, id: request.id, url: request.url, session: request.session, site: request.site }) } } : { ok: false, error: "The person did not allow this site in the browser that dg opens." };
				},
				close() {},
			};
		},
	},
});
