import { type OwaAccount, type OwaItem, owaSucceeded } from "./service";
import {
	ADDRESS, type Args, BODY_MAX, escapeHtml, field, HTML_MAX, htmlBody, itemIds, list, MAX_IDS, record, requireText, text,
} from "./shared";

export const idSchema = { type: "string", minLength: 1, description: "Saved Outlook draft item id." };
const recipients = { type: "array", items: { type: "string", format: "email" }, maxItems: MAX_IDS };
export const bodyFields = {
	body: { type: "string", maxLength: BODY_MAX },
	format: { type: "string", enum: ["text", "html"], default: "text", description: "Plain text or an Outlook HTML fragment." },
};
export const draftFields = { to: recipients, cc: recipients, bcc: recipients, subject: { type: "string" }, ...bodyFields };
const groups = { to: "ToRecipients", cc: "CcRecipients", bcc: "BccRecipients" };

export function content(args: Args) {
	const value = requireText(args, "body");
	if (value.length > BODY_MAX) throw new Error("Body too long.");
	if (args.format === "html") return { ...htmlBody(""), Value: value };
	if (args.format !== undefined && args.format !== "text") throw new Error("format must be text or html.");
	return htmlBody(value);
}

export function fields(args: Args, create: boolean) {
	const result: OwaItem = {};
	let count = 0;
	for (const [key, property] of Object.entries(groups)) {
		const value = args[key];
		const min = key === "to" && create ? 1 : 0;
		if (!min && value === undefined) continue;
		if (!Array.isArray(value) || value.length < min || value.length > MAX_IDS ||
			!value.every((address) => typeof address === "string" && ADDRESS.test(address)))
			throw new Error(`${key} must hold ${min} to ${MAX_IDS} addresses.`);
		count += value.length;
		result[property] = value.map((EmailAddress) => ({ __type: "EmailAddress:#Exchange", EmailAddress }));
	}
	if (count > MAX_IDS) throw new Error("Too many recipients across to, cc and bcc.");
	if (create || args.subject !== undefined) result.Subject = requireText(args, "subject");
	if (create || args.body !== undefined || args.format !== undefined) result.Body = content(args);
	if (!Object.keys(result).length) throw new Error("Supply at least one draft field.");
	return result;
}

export async function message(account: OwaAccount, id: string, extra: string[] = []) {
	const [response] = await account.call("GetItem", {
		__type: "GetItemRequest:#Exchange",
		ItemShape: {
			__type: "ItemResponseShape:#Exchange", BaseShape: "IdOnly", BodyType: "HTML",
			AdditionalProperties: ["IsDraft", "ItemClass", ...extra].map(field),
		},
		ItemIds: itemIds([id]),
	});
	const item = record(list(response.Items)[0]);
	if (!owaSucceeded(response) || record(item.ItemId).Id !== id || item.__type !== "Message:#Exchange" ||
		(item.ItemClass !== undefined && item.ItemClass !== "IPM.Note"))
		throw new Error("Outlook did not return the requested mail message.");
	return item;
}

export async function draft(account: OwaAccount, id: string, extra: string[] = []) {
	const item = await message(account, id, extra);
	const ChangeKey = text(record(item.ItemId).ChangeKey);
	if (item.IsDraft !== true || !ChangeKey) throw new Error("Expected a saved mail draft with a change key.");
	return { item, ref: { ...itemIds([id])[0], ChangeKey } };
}

export type Draft = Awaited<ReturnType<typeof draft>>;

export function appendBody({ item }: Draft, fragment: string) {
	const body = record(item.Body);
	if (typeof body.Value !== "string" || !["HTML", "Text"].includes(text(body.BodyType)) || body.IsTruncated)
		throw new Error("Outlook did not return the complete draft body.");
	const html = body.BodyType === "Text" ? escapeHtml(body.Value) : body.Value;
	if (html.length + fragment.length > HTML_MAX) throw new Error("Draft body too large to append.");
	const end = html.search(/<\/body\s*>\s*(?:<\/html\s*>)?\s*$/i);
	if (end < 0 && /<\/?(?:body|html)\b/i.test(html)) throw new Error("Cannot locate the end of the draft body.");
	return { ...htmlBody(""), Value: end < 0 ? html + fragment : html.slice(0, end) + fragment + html.slice(end) };
}

export async function update(account: OwaAccount, { ref }: Draft, changes: OwaItem, disposition: "SaveOnly" | "SendAndSaveCopy" = "SaveOnly") {
	const [response] = await account.call("UpdateItem", {
		__type: "UpdateItemRequest:#Exchange",
		ConflictResolution: "NeverOverwrite",
		MessageDisposition: disposition,
		SuppressReadReceipts: true,
		PromoteInlineAttachments: false,
		ItemChanges: [{
			__type: "ItemChange:#Exchange", ItemId: ref,
			Updates: Object.entries(changes).map(([key, value]) => ({
				__type: "SetItemField:#Exchange", Path: field(key), Item: { __type: "Message:#Exchange", [key]: value },
			})),
		}],
	});
	if (!owaSucceeded(response)) throw new Error("Outlook did not confirm the draft operation.");
}
