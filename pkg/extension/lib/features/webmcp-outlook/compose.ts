import type { WebMcpTool } from "../webmcp-shim";
import { attachmentTools } from "./attachments";
import { draft, draftFields, fields, idSchema, update } from "./drafts";
import type { OwaService } from "./service";
import { distinguished, list, MAX_IDS, record, requireText, schema, text } from "./shared";
import { signatureTools } from "./signatures";

export function composeTools(service: OwaService, doc?: Document): WebMcpTool[] {
	const tools: WebMcpTool[] = [
		{
			name: "dg_outlook_draft",
			description: "Save a new draft without sending. At most 50 total recipients. The body defaults to plain text.",
			inputSchema: schema({ ...draftFields, to: { ...draftFields.to, minItems: 1 } }, ["to", "subject", "body"]),
			async execute(args, { signal } = {}) {
				const [response] = await service.call("CreateItem", {
					__type: "CreateItemRequest:#Exchange",
					MessageDisposition: "SaveOnly",
					SavedItemFolderId: { __type: "TargetFolderId:#Exchange", BaseFolderId: distinguished("drafts") },
					Items: [{ __type: "Message:#Exchange", ...fields(args, true) }],
				}, signal);
				const id = text(record(record(list(response.Items)[0]).ItemId).Id);
				if (!id) throw new Error("Draft id missing. Check Drafts before retrying.");
				return JSON.stringify({ id });
			},
		},
		{
			name: "dg_outlook_update_draft",
			description: "Replace only supplied draft fields without sending. Empty lists clear recipient groups. Replacing body also replaces signatures and inline markup.",
			inputSchema: schema({ id: idSchema, ...draftFields }, ["id"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const changes = fields(args, false);
				const account = service.account(signal);
				const parent = await draft(account, id, ["ToRecipients", "CcRecipients", "BccRecipients"]);
				const total = ["ToRecipients", "CcRecipients", "BccRecipients"].reduce(
					(sum, key) => sum + list(changes[key] ?? parent.item[key]).length, 0);
				if (total > MAX_IDS) throw new Error("Too many recipients across to, cc and bcc.");
				await update(account, parent, changes);
				return JSON.stringify({ id, updated: true });
			},
		},
		{
			name: "dg_outlook_inspect_draft",
			description: "Check a saved draft before sending. Returns recipient counts, attachment kinds and the changeKey for this version. Use dg_outlook_read for content.",
			inputSchema: schema({ id: idSchema }, ["id"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const { item, ref } = await draft(service.account(signal), id, ["ToRecipients", "CcRecipients", "BccRecipients", "Attachments"]);
				const attachments = list(item.Attachments).map(record);
				return JSON.stringify({
					id, changeKey: ref.ChangeKey,
					to: list(item.ToRecipients).length, cc: list(item.CcRecipients).length, bcc: list(item.BccRecipients).length,
					attachments: attachments.length, inline: attachments.filter((a) => a.IsInline === true).length,
					items: attachments.filter((a) => a.__type === "ItemAttachment:#Exchange").length,
				});
			},
		},
		...signatureTools(service, doc),
		...attachmentTools(service, doc),
		{
			name: "dg_outlook_send_draft",
			description: "Send this exact saved draft and save a sent copy. Requires confirm=true, changeKey from dg_outlook_inspect_draft and separate browser approval.",
			inputSchema: schema({ id: idSchema, changeKey: { type: "string", minLength: 1 }, confirm: { type: "boolean", const: true } },
				["id", "changeKey", "confirm"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const key = requireText(args, "changeKey", { nonEmpty: true });
				if (args.confirm !== true) throw new Error("Sending requires confirm=true.");
				const account = service.account(signal);
				const parent = await draft(account, id, ["Subject"]);
				if (parent.ref.ChangeKey !== key) throw new Error("Draft changed. Inspect the draft again before sending.");
				// Outlook submits an existing draft through UpdateItem. Retain its subject.
				if (typeof parent.item.Subject !== "string") throw new Error("Cannot verify the saved subject.");
				await update(account, parent, { Subject: parent.item.Subject }, "SendAndSaveCopy");
				return JSON.stringify({ id, sent: true });
			},
		},
	];
	// The shim passes raw arguments. Enforce the closed schemas even without native validation.
	return tools.map((tool) => ({
		...tool,
		async execute(args, options) {
			const { properties } = tool.inputSchema as { properties: object };
			if (Object.keys(args).some((key) => !Object.hasOwn(properties, key))) throw new Error("Unknown compose argument.");
			return tool.execute(args, options);
		},
	}));
}
