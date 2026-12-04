import type { WebMcpTool } from "../webmcp-shim";
import { type OwaItem, type OwaService, owaErrorCode, owaSucceeded } from "./service";
import {
	ADDRESS,
	type Args,
	BODY_MAX,
	DEFAULT_LIMIT,
	distinguished,
	errorsOf,
	findNamedFolder,
	field,
	fitBody,
	type FolderRef,
	htmlBody,
	htmlToText,
	idsOf,
	itemIds,
	limitOf,
	list,
	MAX_IDS,
	MAX_LIMIT,
	optionalFlag,
	outcome,
	type Outcome,
	newId,
	record,
	requireText,
	schema,
	text,
} from "./shared";

export { htmlToText };

const DISTINGUISHED_FOLDERS = ["inbox", "archive", "deleteditems", "junkemail", "drafts", "sentitems"];

function addressesOf(args: Args): string[] {
	const value = args.to;
	if (
		!Array.isArray(value) ||
		value.length < 1 ||
		value.length > MAX_IDS ||
		!value.every((address) => typeof address === "string" && ADDRESS.test(address))
	)
		throw new Error(`to must hold 1 to ${MAX_IDS} addresses.`);
	return value as string[];
}


function message(item: OwaItem) {
	return {
		id: text(record(item.ItemId).Id),
		from: text(record(record(item.From).Mailbox).EmailAddress),
		date: text(item.DateTimeReceived),
		read: item.IsRead === true,
		flagged: record(item.Flag).FlagStatus === "Flagged",
	};
}

const page = (limit: number) => ({
	__type: "IndexedPageView:#Exchange",
	BasePoint: "Beginning",
	Offset: 0,
	MaxEntriesReturned: limit,
});
const subjectContains = (Value: string) => ({
	__type: "RestrictionType:#Exchange",
	Item: {
		__type: "Contains:#Exchange",
		Item: field("Subject"),
		Constant: { __type: "Constant:#Exchange", Value },
		ContainmentMode: "Substring",
		ContainmentComparison: "IgnoreCase",
	},
});
const newestFirst = (a: { date: string }, b: { date: string }) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0);

const findItemsShape = {
	__type: "ItemResponseShape:#Exchange",
	BaseShape: "IdOnly",
	AdditionalProperties: ["From", "DateTimeReceived", "IsRead", "Flag"].map(field),
};


/** The ten Outlook mail tools; each returns one JSON string and echoes no recipient, subject or body it was given. */
export function createOutlookTools(service: OwaService): WebMcpTool[] {
	async function findItems(body: Record<string, unknown>, signal?: AbortSignal) {
		return service.call("FindItem", {
			__type: "FindItemRequest:#Exchange",
			ItemShape: findItemsShape,
			SortOrder: [{ __type: "SortResults:#Exchange", Order: "Descending", Path: field("DateTimeReceived") }],
			...body,
		}, signal);
	}

	const messagesOf = (response: OwaItem | undefined) =>
		list(record(record(response).RootFolder).Items).map((item) => message(record(item)));

	async function folderRef(name: string, signal?: AbortSignal): Promise<FolderRef> {
		const id = name.toLowerCase();
		if (DISTINGUISHED_FOLDERS.includes(id)) return distinguished(id);
		return findNamedFolder(service, name, "mail folder", "move to a distinguished folder or rename one", signal);
	}

	async function moveItems(ids: string[], folder: FolderRef, signal?: AbortSignal): Promise<Outcome> {
		const items = await service.call("MoveItem", {
			__type: "MoveItemRequest:#Exchange",
			ToFolderId: { __type: "TargetFolderId:#Exchange", BaseFolderId: folder },
			ItemIds: itemIds(ids),
			ReturnNewItemIds: true,
		}, signal);
		return outcome(items, ids, newId);
	}

	async function updateItems(
		ids: string[],
		FieldURI: string,
		Item: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<string> {
		const items = await service.call("UpdateItem", {
			__type: "UpdateItemRequest:#Exchange",
			ConflictResolution: "AlwaysOverwrite",
			MessageDisposition: "SaveOnly",
			SuppressReadReceipts: true,
			ItemChanges: ids.map((Id) => ({
				__type: "ItemChange:#Exchange",
				ItemId: { __type: "ItemId:#Exchange", Id },
				Updates: [{ __type: "SetItemField:#Exchange", Path: field(FieldURI), Item: { __type: "Message:#Exchange", ...Item } }],
			})),
		}, signal);
		const result = outcome(items, ids);
		return JSON.stringify({ updated: result.ids.length, ids: result.ids, ...errorsOf(result) });
	}

	const idsSchema = {
		type: "array",
		items: { type: "string", minLength: 1 },
		minItems: 1,
		maxItems: MAX_IDS,
		description: `OWA item ids, at most ${MAX_IDS}.`,
	};
	const limitSchema = {
		type: "integer",
		minimum: 1,
		maximum: MAX_LIMIT,
		default: DEFAULT_LIMIT,
		description: `How many messages to return, 1 to ${MAX_LIMIT}.`,
	};

	return [
		{
			name: "dg_outlook_list",
			description:
				"List the newest messages in a mail folder: id, sender address, date, read and flagged. Subject and preview are masked; read one message with dg_outlook_read.",
			inputSchema: schema({
				folder: {
					type: "string",
					default: "inbox",
					description: `A distinguished folder (${DISTINGUISHED_FOLDERS.join(", ")}) or the exact name of a custom folder.`,
				},
				limit: limitSchema,
			}),
			async execute(args, { signal } = {}) {
				const limit = limitOf(args);
				const folder = await folderRef(
					args.folder === undefined ? "inbox" : requireText(args, "folder", { nonEmpty: true }),
					signal,
				);
				const [response] = await findItems({ ParentFolderIds: [folder], Traversal: "Shallow", Paging: page(limit) }, signal);
				return JSON.stringify({ messages: messagesOf(response) });
			},
		},
		{
			name: "dg_outlook_search",
			description: `Find the messages whose subject holds the query text, ignoring case, in the ${DISTINGUISHED_FOLDERS.join(", ")} folders, newest first, with the fields of dg_outlook_list. Subject and preview are masked.`,
			inputSchema: schema(
				{
					query: { type: "string", minLength: 1, description: "Text to find in the subject, ignoring case." },
					limit: limitSchema,
				},
				["query"],
			),
			async execute(args, { signal } = {}) {
				const query = requireText(args, "query", { nonEmpty: true });
				const limit = limitOf(args);
				const responses = await findItems({
					ParentFolderIds: DISTINGUISHED_FOLDERS.map(distinguished),
					Traversal: "Shallow",
					Restriction: subjectContains(query),
					Paging: page(limit),
				}, signal);
				const errors = DISTINGUISHED_FOLDERS.flatMap((folder, index) =>
					owaSucceeded(responses[index]) ? [] : [{ folder, error: owaErrorCode(responses[index]) }],
				);
				const messages = responses.filter(owaSucceeded).flatMap(messagesOf).sort(newestFirst).slice(0, limit);
				return JSON.stringify({ messages, ...(errors.length ? { errors } : {}) });
			},
		},
		{
			name: "dg_outlook_read",
			description:
				"Read one message as plain text without changing its read state. The body is capped at 50,000 characters, and shortened further with truncated set to true when the whole answer would not fit the output limit.",
			inputSchema: schema({ id: { type: "string", minLength: 1, description: "The OWA item id." } }, ["id"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const [response] = await service.call("GetItem", {
					__type: "GetItemRequest:#Exchange",
					ItemShape: {
						__type: "ItemResponseShape:#Exchange",
						BaseShape: "IdOnly",
						BodyType: "HTML",
						AdditionalProperties: ["Subject", "From", "ToRecipients", "DateTimeReceived", "Body"].map(field),
					},
					ItemIds: itemIds([id]),
				}, signal);
				const item = record(list(record(response).Items)[0]);
				const body = record(item.Body);
				const fields = {
					id: text(record(item.ItemId).Id) || id,
					subject: text(item.Subject),
					from: text(record(record(item.From).Mailbox).EmailAddress),
					to: list(item.ToRecipients).map((recipient) => text(record(recipient).EmailAddress)),
					date: text(item.DateTimeReceived),
				};
				return fitBody(
					(kept, truncated) => JSON.stringify({ ...fields, body: kept, ...(truncated ? { truncated } : {}) }),
					body.BodyType === "Text" ? text(body.Value).slice(0, BODY_MAX) : htmlToText(text(body.Value)),
				);
			},
		},
		{
			name: "dg_outlook_mark_read",
			description: "Mark messages read, or unread with read set to false.",
			inputSchema: schema({ ids: idsSchema, read: { type: "boolean", default: true } }, ["ids"]),
			async execute(args, { signal } = {}) {
				const ids = idsOf(args);
				return updateItems(ids, "IsRead", { IsRead: optionalFlag(args, "read", true) }, signal);
			},
		},
		{
			name: "dg_outlook_flag",
			description: "Flag messages, or clear the flag with flagged set to false.",
			inputSchema: schema({ ids: idsSchema, flagged: { type: "boolean", default: true } }, ["ids"]),
			async execute(args, { signal } = {}) {
				const ids = idsOf(args);
				const FlagStatus = optionalFlag(args, "flagged", true) ? "Flagged" : "NotFlagged";
				return updateItems(ids, "Flag", { Flag: { __type: "FlagType:#Exchange", FlagStatus } }, signal);
			},
		},
		{
			name: "dg_outlook_move",
			description: "Move messages to a distinguished folder or to a custom folder with that exact name; returns the new ids.",
			inputSchema: schema(
				{
					ids: idsSchema,
					folder: {
						type: "string",
						minLength: 1,
						description: `A distinguished folder (${DISTINGUISHED_FOLDERS.join(", ")}) or the exact name of a custom folder.`,
					},
				},
				["ids", "folder"],
			),
			async execute(args, { signal } = {}) {
				const ids = idsOf(args);
				const folder = requireText(args, "folder", { nonEmpty: true });
				const moved = await moveItems(ids, await folderRef(folder, signal), signal);
				return JSON.stringify({ moved: moved.ids.length, ids: moved.ids, folder, ...errorsOf(moved) });
			},
		},
		{
			name: "dg_outlook_archive",
			description: "Move messages to the Archive folder; returns the new ids.",
			inputSchema: schema({ ids: idsSchema }, ["ids"]),
			async execute(args, { signal } = {}) {
				const archived = await moveItems(idsOf(args), distinguished("archive"), signal);
				return JSON.stringify({ archived: archived.ids.length, ids: archived.ids, ...errorsOf(archived) });
			},
		},
		{
			name: "dg_outlook_delete",
			description: "Move messages to Deleted Items. This tool never deletes permanently.",
			inputSchema: schema({ ids: idsSchema }, ["ids"]),
			async execute(args, { signal } = {}) {
				const ids = idsOf(args);
				const items = await service.call("DeleteItem", {
					__type: "DeleteItemRequest:#Exchange",
					DeleteType: "MoveToDeletedItems",
					SendMeetingCancellations: "SendToNone",
					AffectedTaskOccurrences: "AllOccurrences",
					ItemIds: itemIds(ids),
				}, signal);
				const deleted = outcome(items, ids);
				return JSON.stringify({ deleted: deleted.ids.length, ids: deleted.ids, ...errorsOf(deleted) });
			},
		},
		{
			name: "dg_outlook_draft",
			description: "Save a new draft in Drafts without sending it. The body is plain text.",
			inputSchema: schema(
				{
					to: {
						type: "array",
						items: { type: "string" },
						minItems: 1,
						maxItems: MAX_IDS,
						description: "Recipient email addresses.",
					},
					subject: { type: "string" },
					body: { type: "string", description: "Plain text; markup is sent as text." },
				},
				["to", "subject", "body"],
			),
			async execute(args, { signal } = {}) {
				const to = addressesOf(args);
				const Subject = requireText(args, "subject");
				const body = requireText(args, "body");
				const [response] = await service.call("CreateItem", {
					__type: "CreateItemRequest:#Exchange",
					MessageDisposition: "SaveOnly",
					SavedItemFolderId: { __type: "TargetFolderId:#Exchange", BaseFolderId: distinguished("drafts") },
					Items: [
						{
							__type: "Message:#Exchange",
							Subject,
							Body: htmlBody(body),
							ToRecipients: to.map((EmailAddress) => ({ __type: "EmailAddress:#Exchange", EmailAddress })),
						},
					],
				}, signal);
				return JSON.stringify({ id: text(record(record(list(record(response).Items)[0]).ItemId).Id) });
			},
		},
		{
			name: "dg_outlook_reply",
			description: "Send a reply, or a reply to all with replyAll, to one message. This sends mail. The body is plain text.",
			inputSchema: schema(
				{
					id: { type: "string", minLength: 1, description: "The OWA item id of the message to answer." },
					body: { type: "string", description: "Plain text; markup is sent as text." },
					replyAll: { type: "boolean", default: false },
				},
				["id", "body"],
			),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const body = requireText(args, "body");
				const replyAll = optionalFlag(args, "replyAll", false);
				await service.call("CreateItem", {
					__type: "CreateItemRequest:#Exchange",
					MessageDisposition: "SendAndSaveCopy",
					Items: [
						{
							__type: replyAll ? "ReplyAllToItem:#Exchange" : "ReplyToItem:#Exchange",
							ReferenceItemId: { __type: "ItemId:#Exchange", Id: id },
							NewBodyContent: htmlBody(body),
						},
					],
				}, signal);
				return JSON.stringify({ sent: true, id });
			},
		},
	];
}
