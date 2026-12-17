import { PW_EXT_MAX_UPLOAD_BYTES } from "@dg/common";
import type { WebMcpTool } from "../webmcp-shim";
import { appendBody, type Draft, draft, idSchema, message, update } from "./drafts";
import { type OwaAccount, type OwaItem, type OwaService, owaSucceeded } from "./service";
import { escapeHtml, list, optionalFlag, record, requireText, schema, text } from "./shared";

async function attach(account: OwaAccount, parent: Draft, attachment: OwaItem, inline = false) {
	const [response] = await account.call("CreateAttachmentFromLocalFile", {
		__type: "CreateAttachmentRequest:#Exchange",
		ParentItemId: parent.ref,
		Attachments: [attachment],
		CancellationId: crypto.randomUUID(),
		RequireImageType: inline,
		IncludeContentIdInResponse: inline,
		ClientSupportsIrm: true,
	});
	const result = record(list(response.Attachments)[0]);
	const ref = record(result.AttachmentId);
	const attachmentId = text(ref.Id);
	if (!owaSucceeded(response) || response.IsCancelled || !attachmentId ||
		(ref.RootItemId !== undefined && ref.RootItemId !== parent.ref.Id))
		throw new Error("Attachment not confirmed. Inspect the draft before retrying.");
	return { attachmentId, result, changeKey: text(ref.RootItemChangeKey) };
}

const CID_MAX = 1024;
const inlineImage = (cid: string) => `<img src="cid:${escapeHtml(cid)}" alt="">`;

async function attachFile(account: OwaAccount, parent: Draft, file: File, inline: boolean) {
	const id = parent.ref.Id;
	if (!file.size || file.size > PW_EXT_MAX_UPLOAD_BYTES || !file.name || /[\\/\x00-\x1f]/.test(file.name))
		throw new Error("Expected one nonempty file up to 25 MiB.");
	const ContentType = /\.eml$/i.test(file.name) ? "message/rfc822" : file.type || "application/octet-stream";
	if (inline && !/^image\/(png|jpeg|gif|bmp|webp)$/.test(ContentType))
		throw new Error("Inline images must be PNG, JPEG, GIF, BMP or WebP.");
	if (inline) appendBody(parent, inlineImage("x".repeat(CID_MAX)));
	const bytes = new Uint8Array(await file.arrayBuffer());
	let binary = "";
	for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
	const { attachmentId, result, changeKey } = await attach(account, parent, {
		__type: "FileAttachment:#Exchange", Name: file.name, Size: file.size, ContentType,
		Content: btoa(binary), IsInline: inline,
	}, inline);
	if (!inline) return JSON.stringify({ id, attachmentId });
	// The upload already changed the draft. Never replace a newer body or retry the upload.
	const cid = text(result.ContentId);
	try {
		if (!changeKey || !cid || cid.length > CID_MAX || /[\s<>"'&]/.test(cid) || result.IsInline === false) throw new Error();
		const Body = appendBody(parent, inlineImage(cid));
		await update(account, { ...parent, ref: { ...parent.ref, ChangeKey: changeKey } }, { Body });
	} catch {
		throw new Error("File attached but inline placement unconfirmed. Inspect the draft before retrying.");
	}
	return JSON.stringify({ id, attachmentId, inline: true });
}

export function attachmentTools(service: OwaService, doc: Document | undefined): WebMcpTool[] {
	// Only accept the file on our own short-lived input, never a page selector from tool arguments.
	let pending: { id: string; selector: string; input: HTMLInputElement; account: OwaAccount; remove: () => void } | undefined;
	return [
		{
			name: "dg_outlook_prepare_upload",
			description: "Prepare one draft upload. Run dg pw --ext upload <returned selector> <file> on this tab within 2 minutes, then call dg_outlook_attach_file.",
			inputSchema: schema({ id: idSchema }, ["id"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				if (!doc?.body) throw new Error("Open Outlook in a browser tab.");
				const account = service.account(signal);
				await draft(account, id);
				pending?.remove();
				const input = doc.createElement("input");
				input.type = "file";
				input.hidden = true;
				input.id = "dg-upload-" + crypto.randomUUID();
				const remove = () => {
					clearTimeout(timer);
					input.remove();
					if (pending?.input === input) pending = undefined;
				};
				const timer = setTimeout(remove, 120_000);
				const selector = "#" + input.id;
				pending = { id, selector, input, account, remove };
				doc.body.append(input);
				return JSON.stringify({ selector });
			},
		},
		{
			name: "dg_outlook_attach_file",
			description: "Attach the file staged by dg_outlook_prepare_upload, including .eml. Set inline to append an image to the draft body.",
			inputSchema: schema({
				id: idSchema,
				selector: { type: "string", description: "Exact selector returned by dg_outlook_prepare_upload." },
				inline: { type: "boolean", default: false },
			}, ["id", "selector"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const inline = optionalFlag(args, "inline", false);
				const file = pending?.input.files?.[0];
				if (!pending || pending.id !== id || pending.selector !== args.selector || !pending.input.isConnected || !file)
					throw new Error("Prepare and upload one file for this draft on this tab first.");
				pending.account.check();
				pending.remove();
				const account = service.account(signal);
				const parent = await draft(account, id, inline ? ["Body"] : []);
				return attachFile(account, parent, file, inline);
			},
		},
		{
			name: "dg_outlook_attach_message",
			description: "Attach one existing message from this mailbox to a draft as an original Outlook item.",
			inputSchema: schema({ id: idSchema, messageId: { type: "string", minLength: 1 } }, ["id", "messageId"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const source = requireText(args, "messageId", { nonEmpty: true });
				if (source === id) throw new Error("A draft cannot attach itself.");
				const account = service.account(signal);
				const parent = await draft(account, id);
				const item = await message(account, source, ["Size"]);
				if (item.IsDraft !== false) throw new Error("Expected an existing non-draft message.");
				const { attachmentId, result } = await attach(account, parent, {
					__type: "ItemIdAttachment:#Exchange", Name: "Message", IsInline: false,
					ItemId: { __type: "ItemId:#Exchange", Id: source }, Size: item.Size, CreateAttachmentInlineType: 0,
				});
				if (result.__type !== "ItemAttachment:#Exchange")
					throw new Error("Original item attachment not confirmed. Inspect the draft before retrying.");
				return JSON.stringify({ id, attachmentId });
			},
		},
	];
}
