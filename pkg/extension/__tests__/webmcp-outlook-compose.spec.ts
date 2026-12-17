import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { pwExtPageAction } from "@/lib/features/pw-ext-page";
import { pwExtWebMcp } from "@/lib/features/pw-ext-main";
import { installModelContextShim } from "@/lib/features/webmcp-shim";
import { createOwaService } from "@/lib/features/webmcp-outlook/service";
import { createOutlookTools } from "@/lib/features/webmcp-outlook/tools";

let win: Window;
let locked = false;
const original = Object.getOwnPropertyDescriptor(globalThis, "document");
beforeEach(() => {
	win = new Window({ url: "https://outlook.office.com/mail/1/" });
	Object.defineProperty(globalThis, "document", { configurable: true, value: win.document });
	locked = false;
	Object.defineProperty(win.navigator, "locks", { value: {
		request: (_key: string, options: LockOptions, use: LockGrantedCallback<string>) => {
			expect(options.ifAvailable).toBe(true);
			return use(locked ? null : {} as Lock);
		},
	} });
});
afterEach(async () => {
	if (original) Object.defineProperty(globalThis, "document", original);
	else Reflect.deleteProperty(globalThis, "document");
	await win.happyDOM.close();
});

const id = "draft-1";
const item = {
	__type: "Message:#Exchange", ItemId: { Id: id, ChangeKey: "v1" }, IsDraft: true, Subject: "example",
	Body: { BodyType: "HTML", Value: "<html><body>existing</body></html>" },
};
const success = (fields: object) => ({ Body: { ResponseMessages: { Items: [{ ResponseClass: "Success", ...fields }] } } });
const get = (overrides = {}) => success({ Items: [{ ...item, ...overrides }] });
const attachment = (fields = {}) => success({ Attachments: [{
	AttachmentId: { Id: "a", RootItemChangeKey: "v2", RootItemId: id }, ...fields,
}] });
const catalog = (value: string) => [{ name: "roaming_signature_list", value }];

function setup(...replies: unknown[]) {
	const requests: { url: URL; init: RequestInit; data: ReturnType<typeof JSON.parse> }[] = [];
	const headers = { authorization: "fixture", "x-anchormailbox": "account" };
	const service = createOwaService({
		location: new URL(document.URL), headers: () => headers,
		fetch: async (url, init = {}) => {
			requests.push({ url: new URL(String(url)), init, data: JSON.parse(String(init.body ?? "null")) });
			const response = replies.shift();
			return Response.json(typeof response === "function" ? response() : response);
		},
	});
	const tools = createOutlookTools(service, document);
	for (const tool of tools) installModelContextShim(document).registerTool(tool);
	const run = async (name: string, args: Record<string, unknown> = {}) => {
		const reply = await pwExtWebMcp({ kind: "call", tool: "dg_outlook_" + name, args, timeoutMs: 2000 });
		if ("error" in reply) throw new Error(reply.error);
		if (!("output" in reply)) throw new Error("missing output");
		return JSON.parse(reply.output);
	};
	async function upload(fileName: string, fileType: string) {
		const { selector } = await run("prepare_upload", { id });
		const result = pwExtPageAction({ kind: "upload", target: selector, base64: "YWJj", fileName, fileType });
		expect(result).toHaveProperty("detail");
		return selector;
	}
	return { requests, headers, run, upload };
}

describe("Outlook compose through the pw bridge", () => {
	it("publishes closed schemas and creates formatted drafts without echoing their fields", async () => {
		const { run, requests } = setup(get());
		const found = await pwExtWebMcp({ kind: "tools" });
		if (!("tools" in found)) throw new Error("missing tools");
		for (const tool of found.tools) {
			expect(JSON.parse(tool.inputSchema ?? "{}").additionalProperties).toBe(false);
			expect(tool.inputSchema?.length).toBeLessThan(4000);
		}
		const address = "fixture@example.invalid";
		const args = { to: [address], cc: [address], bcc: [address], subject: "x", body: "<b>x</b>", format: "html" };
		expect(await run("draft", args)).toEqual({ id });
		const { MessageDisposition, Items } = requests[0].data.Body;
		expect(MessageDisposition).toBe("SaveOnly");
		expect(Items[0].Body.Value).toBe(args.body);
		expect(Items[0].CcRecipients).toEqual(Items[0].ToRecipients);
		expect(Items[0].BccRecipients).toEqual(Items[0].ToRecipients);
	});

	it("edits only supplied fields and clears lists with an empty array", async () => {
		const { run, requests } = setup(get(), success({}));
		expect(await run("update_draft", { id, cc: [], subject: "", body: "<b>" })).toEqual({ id, updated: true });
		const body = requests[1].data.Body;
		expect(body.MessageDisposition).toBe("SaveOnly");
		expect(body.ConflictResolution).toBe("NeverOverwrite");
		const change = body.ItemChanges[0];
		expect(change.ItemId.ChangeKey).toBe("v1");
		expect(change.Updates.map((entry: { Path: { FieldURI: string } }) => entry.Path.FieldURI)).toEqual(["CcRecipients", "Subject", "Body"]);
		expect(change.Updates[0].Item.CcRecipients).toEqual([]);
		expect(change.Updates[2].Item.Body.Value).toBe("&lt;b&gt;");
	});

	it.each([{ send: true, body: "x" }, { cc: ["bad"] }, { format: "html" }, { body: "", format: "bad" }, {},
		{ to: Array(50).fill("a@example.invalid"), bcc: ["b@example.invalid"] }])("refuses invalid patches before fetching", async (patch) => {
		const { run, requests } = setup();
		await expect(run("update_draft", { id, ...patch })).rejects.toThrow();
		expect(requests).toHaveLength(0);
	});

	it.each([{ IsDraft: false }, { IsDraft: null }, { ItemId: { Id: "other" } }, { __type: "CalendarItem:#Exchange" }])(
		"refuses a target that isn't the requested mail draft", async (override) => {
			const { run, requests } = setup(get(override));
			await expect(run("update_draft", { id, body: "" })).rejects.toThrow();
			expect(requests).toHaveLength(1);
		});

	it("stops after an account change", async () => {
		const { run, requests, headers } = setup(() => {
			headers["x-anchormailbox"] = "changed";
			return get();
		});
		await expect(run("update_draft", { id, subject: "x" })).rejects.toThrow("account");
		expect(requests).toHaveLength(1);
	});

	it("warns about an uncertain write after a mailbox change", async () => {
		const { run, headers } = setup(get(), () => {
			headers["x-anchormailbox"] = "other";
			return success({});
		});
		await expect(run("update_draft", { id, subject: "x" })).rejects.toThrow("original mailbox");
	});

	it("withholds the send key if the preview is shortened for transport", async () => {
		const { run } = setup(get({ Body: { BodyType: "Text", Value: "x".repeat(49_999) } }));
		const preview = await run("inspect_draft", { id, preview: true });
		expect(preview.truncated).toBe(true);
		expect(preview).not.toHaveProperty("changeKey");
	});

	it("gates sending on an explicit confirmation and the inspected version", async () => {
		const { run, requests } = setup(get(), get(), get(), get(), success({}));
		const summary = await run("inspect_draft", { id });
		expect(summary).not.toHaveProperty("body");
		expect(summary).not.toHaveProperty("changeKey");
		const { changeKey, subject, body } = await run("inspect_draft", { id, preview: true });
		expect(subject).toBe(item.Subject);
		expect(body).toBe("existing");
		await expect(run("send_draft", { id, changeKey })).rejects.toThrow("confirm");
		await expect(run("send_draft", { id, changeKey: "old", confirm: true })).rejects.toThrow("changed");
		expect(requests).toHaveLength(3);
		expect(await run("send_draft", { id, changeKey, confirm: true })).toEqual({ id, sent: true });
		expect(requests[4].data.Body.MessageDisposition).toBe("SendAndSaveCopy");
		expect(requests[4].data.Body.ItemChanges[0].ItemId.ChangeKey).toBe(changeKey);
	});
});

describe("Outlook attachments", () => {
	it("never lets a stale preparation consume another file for the same draft", async () => {
		const { run, requests, upload } = setup(get(), get(), get(), attachment());
		const old = await upload("first.txt", "text/plain");
		const selector = await upload("second.txt", "text/plain");
		await expect(run("attach_file", { id, selector: old })).rejects.toThrow("upload");
		expect(requests).toHaveLength(2);
		await run("attach_file", { id, selector });
		expect(requests[3].data.Body.Attachments[0].Name).toBe("second.txt");
	});

	it("checks inline markup headroom before creating an attachment", async () => {
		const { run, upload, requests } = setup(get(), get({ Body: { BodyType: "HTML", Value: "x".repeat(1_000_000) } }));
		const selector = await upload("test.png", "image/png");
		await expect(run("attach_file", { id, selector, inline: true })).rejects.toThrow("too large");
		expect(requests).toHaveLength(2);
	});

	it("consumes an uploaded .eml once as a file", async () => {
		const { run, requests, upload } = setup(get(), get(), attachment());
		const selector = await upload("test.eml", "application/octet-stream");
		expect(await run("attach_file", { id, selector })).toEqual({ id, attachmentId: "a" });
		expect(document.querySelector(selector)).toBeNull();
		expect(requests[2].url.pathname).toBe("/owa/1/service.svc/CreateAttachmentFromLocalFile");
		expect(requests[2].data.Body.Attachments[0]).toMatchObject({
			__type: "FileAttachment:#Exchange", ContentType: "message/rfc822", Content: "YWJj", IsInline: false,
		});
		await expect(run("attach_file", { id, selector })).rejects.toThrow("upload");
	});

	it("uses the returned content id and the post-upload version for inline placement", async () => {
		const { run, requests, upload } = setup(get(), get(), attachment({ ContentId: "image" }), success({}));
		const selector = await upload("test.png", "image/png");
		await run("attach_file", { id, selector, inline: true });
		expect(requests[2].data.Body.RequireImageType).toBe(true);
		const change = requests[3].data.Body.ItemChanges[0];
		expect(change.ItemId.ChangeKey).toBe("v2");
		expect(change.Updates[0].Item.Body.Value).toBe('<html><body>existing<img src="cid:image" alt=""></body></html>');
	});

	it("refuses reuse across accounts or drafts", async () => {
		const { run, upload, headers, requests } = setup(get());
		const selector = await upload("test.png", "image/png");
		await expect(run("attach_file", { id: "other", selector })).rejects.toThrow("upload");
		headers["x-anchormailbox"] = "changed";
		await expect(run("attach_file", { id, selector })).rejects.toThrow("account");
		expect(requests).toHaveLength(1);
	});

	it("reports partial success when the inline upload lacks a content id", async () => {
		const { run, upload } = setup(get(), get(), attachment());
		const selector = await upload("test.png", "image/png");
		await expect(run("attach_file", { id, selector, inline: true })).rejects.toThrow("File attached");
	});

	it("uses an item reference without retrieving or reconstructing MIME or body data", async () => {
		const { run, requests } = setup(get(), get({ IsDraft: false, ItemId: { Id: "source" } }),
			attachment({ __type: "ItemAttachment:#Exchange" }));
		expect(await run("attach_message", { id, messageId: "source" })).toEqual({ id, attachmentId: "a" });
		expect(requests[2].data.Body.Attachments).toEqual([{
			__type: "ItemIdAttachment:#Exchange", ItemId: { __type: "ItemId:#Exchange", Id: "source" },
			Name: "Message", IsInline: false, CreateAttachmentInlineType: 0,
		}]);
	});
});

describe("Outlook roaming signatures", () => {
	it("refuses to save when another tab holds the catalog lock", async () => {
		locked = true;
		const { run, requests } = setup();
		await expect(run("add_signature", { name: "one", body: "x" })).rejects.toThrow("already running");
		expect(requests).toHaveLength(0);
	});

	it("lists names and appends the exact selection without echoing content", async () => {
		const { run, requests } = setup(catalog("one,two"), catalog("one,two"),
			[{ name: "two", secondaryKey: "htm", value: "<b>x</b>" }], get(), success({}));
		expect(await run("list_signatures")).toEqual({ names: ["one", "two"] });
		expect(await run("apply_signature", { id, name: "two" })).toEqual({ id, applied: true });
		expect(requests[4].data.Body.ItemChanges[0].Updates[0].Item.Body.Value).toContain("existing<div><br></div><div><b>x</b></div>");
	});

	it("saves both representations and verifies the updated list without changing defaults", async () => {
		const { run, requests } = setup(catalog("one"), { SessionSettings: { LogonEmailAddress: "fixture" } },
			{}, catalog("one"), {}, catalog("one,two"), [{ name: "two", secondaryKey: "htm", value: "&amp;" }]);
		expect(await run("add_signature", { name: "two", body: "&" })).toEqual({ added: true });
		expect(requests[2].data.map((part: { value: string }) => part.value)).toEqual(["&amp;", "&"]);
		expect(requests[4].data).toEqual([{ name: "roaming_signature_list", secondaryKey: "roaming_signature_list",
			itemClass: "RoamingSetting", scope: "fixture", type: "BlobArray", value: "one,two" }]);
	});

	it("decodes HTML entities exactly once for the plain representation", async () => {
		const body = "<table><tr><td>&copy; &amp;copy; &#128;</td><td>x</td></tr></table>";
		const { run, requests } = setup([], { SessionSettings: { LogonEmailAddress: "fixture" } },
			{}, [], {}, catalog("one"), [{ name: "one", secondaryKey: "htm", value: body }]);
		await run("add_signature", { name: "one", body, format: "html" });
		expect(requests[2].data[1].value).toBe("© &copy; € x");
	});

	it("refuses duplicates and changed lists", async () => {
		const { run, requests } = setup(catalog("one"), catalog("one"), { SessionSettings: { LogonEmailAddress: "fixture" } },
			{}, catalog("one,other"));
		await expect(run("add_signature", { name: "ONE", body: "x" })).rejects.toThrow("already");
		await expect(run("add_signature", { name: "two", body: "x" })).rejects.toThrow("incomplete");
		expect(requests.filter((request) => request.init.method === "PATCH")).toHaveLength(1);
	});
});
