import { decodeHTML } from "entities/decode";
import type { WebMcpTool } from "../webmcp-shim";
import { appendBody, bodyFields, content, draft, idSchema, update } from "./drafts";
import type { OwaAccount, OwaService } from "./service";
import { htmlToText, MAX_LIMIT, requireText, schema, text } from "./shared";

const LIST = "roaming_signature_list";
const nameSchema = { type: "string", minLength: 1, maxLength: 32 };

async function catalog(account: OwaAccount) {
	const entries = await account.signatures();
	if (!entries.length) return { names: [] };
	const [entry] = entries;
	if (entries.length !== 1 || text(entry.name).toLowerCase() !== LIST || typeof entry.value !== "string")
		throw new Error("Unrecognized Outlook signature list.");
	const names = entry.value ? entry.value.split(",") : [];
	if (names.length > MAX_LIMIT || names.some((name) => !name.trim() || name.length > 32) ||
		new Set(names.map((name) => name.toLowerCase())).size !== names.length)
		throw new Error("Outlook signature list is too large or ambiguous.");
	return { names };
}

async function signatureHtml(account: OwaAccount, name: string) {
	const parts = (await account.signatures(name)).filter((part) => part.name === name && part.secondaryKey === "htm");
	if (parts.length !== 1 || !text(parts[0].value).trim())
		throw new Error("Outlook did not return the selected HTML signature.");
	return text(parts[0].value);
}

// Outlook saves two large values and then updates the name list. Never write
// either default, or retry a partial write with a stale list.
async function add(account: OwaAccount, name: string, html: string, plain: string) {
	const { names } = await catalog(account);
	if (names.length >= MAX_LIMIT) throw new Error("Too many saved signatures.");
	if (names.some((existing) => existing.toLowerCase() === name.toLowerCase()))
		throw new Error("This signature name is already in use.");
	const scope = await account.signatureScope();
	const common = { scope, itemClass: "RoamingSetting" };
	const timestamp = 621355968000000000 + Date.now() * 10000;
	await account.signatures(name, ["htm", "txt"].map((secondaryKey, index) => ({
		...common, name, secondaryKey, timestamp, type: "Blob", parentSetting: LIST,
		metadata: "encoding:utf-8", "value@is.Large": true, value: index === 0 ? html : plain,
	})));
	try {
		const current = await catalog(account);
		if (current.names.join() !== names.join()) throw new Error();
		const value = [...names, name].join();
		await account.signatures(undefined, [{ ...common, name: LIST, secondaryKey: LIST, type: "BlobArray", value }]);
		if ((await catalog(account)).names.join() !== value || await signatureHtml(account, name) !== html) throw new Error();
	} catch {
		throw new Error("Signature save incomplete or unconfirmed. Check Outlook settings before retrying.");
	}
	return JSON.stringify({ added: true });
}

export function signatureTools(service: OwaService, doc?: Document): WebMcpTool[] {
	return [
		{
			name: "dg_outlook_list_signatures",
			description: "List saved Outlook roaming signature names only. Organization-managed compose defaults are separate.",
			inputSchema: schema({}),
			async execute(_args, { signal } = {}) {
				const { names } = await catalog(service.account(signal));
				return JSON.stringify({ names });
			},
		},
		{
			name: "dg_outlook_add_signature",
			description: "Add an Outlook roaming signature without changing defaults. Avoid concurrent signature changes in other clients.",
			inputSchema: schema({ name: nameSchema, ...bodyFields }, ["name", "body"]),
			async execute(args, { signal } = {}) {
				const name = requireText(args, "name", { nonEmpty: true });
				if (/^(?:roaming_|signaturehtml$|signaturetxt$)/i.test(name) || name.length > 32 || name.trim() !== name || /[\x00-\x1f@"/*<>?:,|\\]/.test(name) || !name.isWellFormed())
					throw new Error("Invalid Outlook signature name.");
				const html = content(args).Value;
				if (!html.trim()) throw new Error("Signature body must not be empty.");
				const account = service.account(signal);
				const locks = doc?.defaultView?.navigator.locks;
				if (!locks) throw new Error("Saving signatures requires browser Web Locks.");
				// The name list is a single setting shared by all Outlook tabs on this origin.
				return locks.request("dg-outlook-signature-catalog", { ifAvailable: true }, async (lock) => {
					if (!lock) throw new Error("A signature save is already running.");
					account.check();
					return add(account, name, html, args.format === "html" ? htmlToText(html.replace(/<\/t[dh]\s*>/gi, " "), decodeHTML) : text(args.body));
				});
			},
		},
		{
			name: "dg_outlook_apply_signature",
			description: "Append a saved signature by exact name to an existing draft. Preserves existing content, including managed signatures.",
			inputSchema: schema({ id: idSchema, name: nameSchema }, ["id", "name"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const name = requireText(args, "name", { nonEmpty: true });
				const account = service.account(signal);
				if (!(await catalog(account)).names.includes(name)) throw new Error("No saved signature has that name.");
				const html = await signatureHtml(account, name);
				const parent = await draft(account, id, ["Body"]);
				await update(account, parent, { Body: appendBody(parent, `<div><br></div><div>${html}</div>`) });
				return JSON.stringify({ id, applied: true });
			},
		},
	];
}
