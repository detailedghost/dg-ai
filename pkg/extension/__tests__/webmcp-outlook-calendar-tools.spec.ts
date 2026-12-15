import { describe, expect, it } from "bun:test";
import { isDgToolName, redactText, WEBMCP_TOOL_CLASSES } from "@dg/common";
import { createOwaService } from "@/lib/features/webmcp-outlook/service";
import { createOutlookCalendarTools } from "@/lib/features/webmcp-outlook/calendar-tools";

type Sent = { action: string; body: Record<string, unknown>; header: Record<string, unknown> };
type Update = { Item: Record<string, unknown> };

const success = { ResponseClass: "Success", ResponseCode: "NoError" };
const messages = (Items: unknown[]) => ({ Body: { ResponseMessages: { Items } } });
const view = (items: unknown[]) => messages([{ ...success, RootFolder: { Items: items } }]);

const standup = {
	ItemId: { Id: "AAMkEvent1=" },
	Subject: "Team standup",
	Start: "2026-12-07T15:00:00Z",
	End: "2026-12-07T15:15:00Z",
	Location: { DisplayName: "Room 4" },
	Organizer: { Mailbox: { EmailAddress: "boss@example.com" } },
	RequiredAttendees: [{ Mailbox: { EmailAddress: "a@example.com" }, ResponseType: "Accept" }],
	OptionalAttendees: [{ Mailbox: { EmailAddress: "b@example.com" }, ResponseType: "Unknown" }],
	IsAllDayEvent: false,
	ResponseType: "Accept",
};
const holiday = {
	ItemId: { Id: "AAMkEvent2=" },
	Subject: "Company holiday",
	Start: "2026-12-07T00:00:00Z",
	End: "2026-12-08T00:00:00Z",
	Location: "Everywhere",
	Organizer: { Mailbox: { EmailAddress: "hr@example.com" } },
	IsAllDayEvent: true,
	ResponseType: "NoResponseReceived",
};

function setup(replies: Record<string, unknown> = {}) {
	const sent: Sent[] = [];
	const service = createOwaService({
		location: new URL("https://outlook.cloud.microsoft.mcas.ms/calendar/0/view/week"),
		headers: () => ({ "x-owa-canary": "fixture-canary" }),
		fetch: async (input, init) => {
			const action = new URL(String(input)).searchParams.get("action") as string;
			const request = JSON.parse(String(init?.body)) as { Body: Record<string, unknown>; Header: Record<string, unknown> };
			const body = request.Body;
			for (const change of (body.ItemChanges as { Updates: Update[] }[] | undefined) ?? [])
				for (const update of change.Updates)
					if (Object.keys(update.Item).filter((key) => key !== "__type").length !== 1)
						throw new Error("ErrorIncorrectUpdatePropertyCount");
			sent.push({ action, body, header: request.Header });
			return Response.json(replies[action] ?? messages([success]));
		},
	});
	const tools = createOutlookCalendarTools(service);
	const run = async (name: string, args: Record<string, unknown> = {}) => {
		const tool = tools.find((entry) => entry.name === name);
		if (!tool) throw new Error(`missing ${name}`);
		return JSON.parse(await tool.execute(args)) as Record<string, unknown>;
	};
	const fail = (name: string, args: Record<string, unknown> = {}) => run(name, args).then(() => "", (error: Error) => error.message);
	return { tools, sent, run, fail };
}

async function inZone<T>(zone: string, action: () => Promise<T>): Promise<T> {
	const previous = process.env.TZ;
	process.env.TZ = zone;
	try {
		return await action();
	} finally {
		if (previous === undefined) delete process.env.TZ;
		else process.env.TZ = previous;
	}
}

const RANGE = { start: "2026-12-07", end: "2026-12-14" };
const localMidnight = (year: number, month: number, day: number) => new Date(year, month - 1, day).toISOString();

describe("the Outlook calendar tools", () => {
	it("are the seven classified calendar tools, each with a dg_ name, a description and an object schema", () => {
		const { tools } = setup();
		const expected = Object.keys(WEBMCP_TOOL_CLASSES).filter((name) => name.startsWith("dg_outlook_calendar_"));
		expect(tools.map((tool) => tool.name).sort()).toEqual(expected.sort());
		expect(tools).toHaveLength(7);
		for (const tool of tools) {
			expect(isDgToolName(tool.name)).toBe(true);
			expect(tool.description.length).toBeGreaterThan(10);
			expect(tool.inputSchema).toEqual(expect.objectContaining({ type: "object", additionalProperties: false }));
		}
	});

	describe("dg_outlook_calendar_list", () => {
		it("asks for the calendar view of the default calendar from local midnight and returns the event fields, earliest first", async () => {
			const { run, sent } = setup({ FindItem: view([standup, holiday]) });

			const result = await run("dg_outlook_calendar_list", RANGE);

			expect(sent).toHaveLength(1);
			expect(sent[0]?.action).toBe("FindItem");
			expect(sent[0]?.body).toMatchObject({
				ParentFolderIds: [{ __type: "DistinguishedFolderId:#Exchange", Id: "calendar" }],
				Paging: { __type: "CalendarPageView:#Exchange", StartDate: localMidnight(2026, 12, 7), EndDate: localMidnight(2026, 12, 14), MaxEntriesReturned: 25 },
			});
			expect(sent[0]?.body).not.toHaveProperty("CalendarView");
			expect(JSON.stringify(sent[0]?.body)).toContain('"FieldURI":"MyResponseType"');
			expect(JSON.stringify(sent[0]?.body)).not.toContain("Attendees");
			expect(result.events).toEqual([
				{
					id: "AAMkEvent2=",
					subject: "Company holiday",
					start: "2026-12-07T00:00:00Z",
					end: "2026-12-08T00:00:00Z",
					location: "Everywhere",
					organizer: "hr@example.com",
					isAllDay: true,
					myResponse: "NoResponseReceived",
				},
				{
					id: "AAMkEvent1=",
					subject: "Team standup",
					start: "2026-12-07T15:00:00Z",
					end: "2026-12-07T15:15:00Z",
					location: "Room 4",
					organizer: "boss@example.com",
					isAllDay: false,
					myResponse: "Accept",
				},
			]);
		});

		it("finds a calendar other than the default by its exact name", async () => {
			const { run, sent } = setup({
				FindFolder: messages([{ ...success, RootFolder: { Folders: [{ DisplayName: "Team", FolderClass: "IPF.Appointment", FolderId: { Id: "AAMkCal=" } }] } }]),
				FindItem: view([]),
			});

			await run("dg_outlook_calendar_list", { ...RANGE, calendar: "Team" });

			expect(sent.map((call) => call.action)).toEqual(["FindFolder", "FindItem"]);
			expect(sent[0]?.body).toMatchObject({ Paging: { __type: "IndexedPageView:#Exchange" } });
			expect(sent[1]?.body).toMatchObject({ ParentFolderIds: [{ __type: "FolderId:#Exchange", Id: "AAMkCal=" }] });
		});

		it("refuses a name lookup when the folder page does not hold the last folder", async () => {
			const { run, sent } = setup({
				FindFolder: messages([
					{
						...success,
						RootFolder: {
							IncludesLastItemInRange: false,
							Folders: [{ DisplayName: "Team", FolderClass: "IPF.Appointment", FolderId: { Id: "AAMkCal=" } }],
						},
					},
				]),
			});

			await expect(run("dg_outlook_calendar_list", { ...RANGE, calendar: "Team" })).rejects.toThrow(
				"The mailbox has more than 1000 folders, so the calendar name cannot be checked.",
			);
			expect(sent.map((call) => call.action)).toEqual(["FindFolder"]);
		});

		it("ignores a mail folder that has the name of the calendar", async () => {
			const { run } = setup({
				FindFolder: messages([
					{ ...success, RootFolder: { Folders: [{ DisplayName: "Team", FolderClass: "IPF.Note", FolderId: { Id: "AAMkMail=" } }] } },
				]),
			});

			await expect(run("dg_outlook_calendar_list", { ...RANGE, calendar: "Team" })).rejects.toThrow("No calendar has that name.");
		});

		it.each([
			["a missing start", { end: "2026-12-14" }, "start must be an ISO date or date-time."],
			["a start that is no date", { start: "tomorrow", end: "2026-12-14" }, "start must be an ISO date or date-time."],
			["a day that does not exist", { start: "2026-02-30", end: "2026-03-05" }, "start must be an ISO date or date-time."],
			["an end that is no date", { start: "2026-12-07", end: "2026-13-45" }, "end must be an ISO date or date-time."],
			["an end before the start", { start: "2026-12-14", end: "2026-12-07" }, "end must be after start."],
			["a range over a year", { start: "2026-01-01", end: "2027-06-01" }, "The range must not exceed 366 days."],
			["a limit of zero", { ...RANGE, limit: 0 }, "limit must be an integer from 1 to 50."],
		])("refuses %s before it calls OWA", async (_label, args, message) => {
			const { fail, sent } = setup();

			expect(await fail("dg_outlook_calendar_list", args)).toBe(message);
			expect(sent).toEqual([]);
		});

		it("names the failure code, not the message text, when OWA refuses", async () => {
			const { fail } = setup({
				FindItem: messages([{ ResponseClass: "Error", ResponseCode: "ErrorAccessDenied", MessageText: "boss@example.com" }]),
			});

			expect(await fail("dg_outlook_calendar_list", RANGE)).toBe("Outlook could not run FindItem (ErrorAccessDenied).");
		});
	});

	describe("dg_outlook_calendar_search", () => {
		it("keeps the events whose subject or location holds the text, ignoring case", async () => {
			const { run } = setup({ FindItem: view([standup, holiday]) });

			const bySubject = await run("dg_outlook_calendar_search", { ...RANGE, query: "STANDUP" });
			const byLocation = await run("dg_outlook_calendar_search", { ...RANGE, query: "everywhere" });
			const none = await run("dg_outlook_calendar_search", { ...RANGE, query: "dentist" });

			expect((bySubject.events as { id: string }[]).map((event) => event.id)).toEqual(["AAMkEvent1="]);
			expect((byLocation.events as { id: string }[]).map((event) => event.id)).toEqual(["AAMkEvent2="]);
			expect(none.events).toEqual([]);
		});

		it("scans up to 200 events and cuts the answer to the limit", async () => {
			const { run, sent } = setup({ FindItem: view([standup, { ...standup, ItemId: { Id: "AAMkEvent3=" } }]) });

			const result = await run("dg_outlook_calendar_search", { ...RANGE, query: "team", limit: 1 });

			expect(sent[0]?.body).toMatchObject({ Paging: { __type: "CalendarPageView:#Exchange", MaxEntriesReturned: 200 } });
			expect(result.events).toHaveLength(1);
		});

		it("requires a non-empty query", async () => {
			const { fail } = setup();

			expect(await fail("dg_outlook_calendar_search", { ...RANGE, query: " " })).toBe("query must be a non-empty string.");
		});
	});

	describe("dg_outlook_calendar_read", () => {
		const detail = {
			...standup,
			Body: { BodyType: "HTML", Value: "<p>Agenda &amp; notes</p><p>call me at test.person@example.com</p>" },
		};

		it("returns the event with its attendees and a plain-text body", async () => {
			const { run, sent } = setup({ GetItem: messages([{ ...success, Items: [detail] }]) });

			const result = await run("dg_outlook_calendar_read", { id: "AAMkEvent1=" });

			expect(sent[0]?.action).toBe("GetItem");
			expect(JSON.stringify(sent[0]?.body)).toContain('"FieldURI":"RequiredAttendees"');
			expect(result).toMatchObject({
				id: "AAMkEvent1=",
				subject: "Team standup",
				organizer: "boss@example.com",
				required: [{ email: "a@example.com", response: "Accept" }],
				optional: [{ email: "b@example.com", response: "Unknown" }],
			});
			expect(String(result.body)).toContain("Agenda & notes");
		});

		it("returns a body whose addresses the output mask can hide", async () => {
			const { tools } = setup({ GetItem: messages([{ ...success, Items: [detail] }]) });
			const read = tools.find((tool) => tool.name === "dg_outlook_calendar_read");

			const output = (await read?.execute({ id: "AAMkEvent1=" })) as string;

			expect(redactText(output)).not.toContain("test.person@example.com");
		});

		it("caps each attendee list at 100 so a large meeting fits the output cap", async () => {
			const crowd = Array.from({ length: 1_000 }, (_, index) => ({
				Mailbox: { EmailAddress: `person${index}@example.com` },
				ResponseType: "NoResponseReceived",
			}));
			const large = { ...detail, RequiredAttendees: crowd, OptionalAttendees: crowd };
			const { tools } = setup({ GetItem: messages([{ ...success, Items: [large] }]) });
			const read = tools.find((tool) => tool.name === "dg_outlook_calendar_read");

			const output = (await read?.execute({ id: "AAMkEvent1=" })) as string;
			const result = JSON.parse(output);

			expect(result.required).toHaveLength(100);
			expect(result.optional).toHaveLength(100);
			expect(result.attendeesTruncated).toBe(true);
			expect(redactText(output).length).toBeLessThanOrEqual(45_000);
		});

		it("leaves attendeesTruncated unset when every attendee fits", async () => {
			const { run } = setup({ GetItem: messages([{ ...success, Items: [detail] }]) });

			expect(await run("dg_outlook_calendar_read", { id: "AAMkEvent1=" })).not.toHaveProperty("attendeesTruncated");
		});

		it("keeps the answer under the output cap with truncated set", async () => {
			const long = { ...detail, Body: { BodyType: "Text", Value: "x".repeat(60_000) } };
			const { tools } = setup({ GetItem: messages([{ ...success, Items: [long] }]) });
			const read = tools.find((tool) => tool.name === "dg_outlook_calendar_read");

			const output = (await read?.execute({ id: "AAMkEvent1=" })) as string;

			expect(redactText(output).length).toBeLessThanOrEqual(45_000);
			expect(JSON.parse(output).truncated).toBe(true);
		});
	});

	describe("dg_outlook_calendar_create", () => {
		const created = messages([{ ...success, Items: [{ ItemId: { Id: "AAMkNew=" } }] }]);
		const base = { subject: "Review", start: "2026-12-08T16:00:00Z", end: "2026-12-08T16:30:00Z" };

		it("saves an event on the default calendar without notifying anyone", async () => {
			const { run, sent } = setup({ CreateItem: created });

			const result = await run("dg_outlook_calendar_create", { ...base, location: "Room 2", body: "Bring <b>notes</b>" });

			expect(result).toEqual({ id: "AAMkNew=" });
			expect(sent[0]?.action).toBe("CreateItem");
			expect(sent[0]?.body).toMatchObject({
				SendMeetingInvitations: "SendToNone",
				SavedItemFolderId: { BaseFolderId: { Id: "calendar" } },
				Items: [
					{
						__type: "CalendarItem:#Exchange",
						Subject: "Review",
						Start: "2026-12-08T16:00:00.000Z",
						End: "2026-12-08T16:30:00.000Z",
						IsAllDayEvent: false,
						Location: { __type: "EnhancedLocation:#Exchange", DisplayName: "Room 2" },
						Body: { BodyType: "HTML", Value: "Bring &lt;b&gt;notes&lt;/b&gt;" },
					},
				],
			});
		});

		it("adds attendees and sends invitations only when sendInvitations is true", async () => {
			const { run, sent } = setup({ CreateItem: created });

			await run("dg_outlook_calendar_create", { ...base, attendees: ["a@example.com"] });
			await run("dg_outlook_calendar_create", { ...base, attendees: ["a@example.com"], sendInvitations: true });

			expect(sent.map((call) => call.body.SendMeetingInvitations)).toEqual(["SendToNone", "SendToAllAndSaveCopy"]);
			expect((sent[1]?.body.Items as Record<string, unknown>[])[0]?.RequiredAttendees).toEqual([
				{ __type: "AttendeeType:#Exchange", Mailbox: { __type: "EmailAddress:#Exchange", EmailAddress: "a@example.com" } },
			]);
		});

		it("creates an all-day event on local days carrying the user's Windows time zone", async () => {
			const { run, sent } = setup({ CreateItem: created });

			await inZone("America/New_York", () => run("dg_outlook_calendar_create", { subject: "Off", start: "2026-12-24", end: "2026-12-25", isAllDay: true }));

			expect((sent[0]?.body.Items as Record<string, unknown>[])[0]).toMatchObject({
				IsAllDayEvent: true,
				Start: "2026-12-24T00:00:00.000",
				End: "2026-12-25T00:00:00.000",
				StartTimeZone: { __type: "TimeZoneDefinitionType:#Exchange", Id: "Eastern Standard Time" },
				EndTimeZone: { __type: "TimeZoneDefinitionType:#Exchange", Id: "Eastern Standard Time" },
			});
			expect(sent[0]?.header.TimeZoneContext).toEqual({
				__type: "TimeZoneContext:#Exchange",
				TimeZoneDefinition: { __type: "TimeZoneDefinitionType:#Exchange", Id: "Eastern Standard Time" },
			});
		});

		it("sends a timed event as an instant with no time zone", async () => {
			const { run, sent } = setup({ CreateItem: created });

			await inZone("America/New_York", () => run("dg_outlook_calendar_create", base));

			const item = (sent[0]?.body.Items as Record<string, unknown>[])[0] ?? {};
			expect(item.Start).toBe("2026-12-08T16:00:00.000Z");
			expect(item).not.toHaveProperty("StartTimeZone");
			expect(item).not.toHaveProperty("EndTimeZone");
			expect(sent[0]?.header).not.toHaveProperty("TimeZoneContext");
		});

		it("falls back to UTC for an IANA zone with no Windows entry", async () => {
			const { run, sent } = setup({ CreateItem: created });

			await inZone("Antarctica/Troll", () => run("dg_outlook_calendar_create", { subject: "Off", start: "2026-12-24", end: "2026-12-25", isAllDay: true }));

			expect((sent[0]?.body.Items as Record<string, unknown>[])[0]).toMatchObject({
				StartTimeZone: { Id: "UTC" },
				EndTimeZone: { Id: "UTC" },
			});
		});

		it.each([
			["no subject", { ...base, subject: "" }, "subject must be a non-empty string."],
			["an end before the start", { ...base, end: "2026-12-08T15:00:00Z" }, "end must be after start."],
			["a bad address", { ...base, attendees: ["not-an-address"] }, "attendees must hold up to 50 addresses."],
			["a non-boolean flag", { ...base, sendInvitations: "yes" }, "sendInvitations must be true or false."],
		])("refuses %s before it calls OWA", async (_label, args, message) => {
			const { fail, sent } = setup();

			expect(await fail("dg_outlook_calendar_create", args)).toBe(message);
			expect(sent).toEqual([]);
		});
	});

	describe("dg_outlook_calendar_update", () => {
		it("sets only the given fields and notifies no one by default", async () => {
			const { run, sent } = setup();

			const result = await run("dg_outlook_calendar_update", { id: "AAMkEvent1=", subject: "Moved", location: "Room 9" });

			expect(result).toEqual({ updated: true, id: "AAMkEvent1=" });
			expect(sent[0]?.action).toBe("UpdateItem");
			expect(sent[0]?.body).toMatchObject({
				ConflictResolution: "AlwaysOverwrite",
				SendCalendarInvitationsOrCancellations: "SendToNone",
			});
			const change = (sent[0]?.body.ItemChanges as { ItemId: { Id: string }; Updates: Record<string, unknown>[] }[])[0];
			expect(change?.ItemId.Id).toBe("AAMkEvent1=");
			expect(change?.Updates).toEqual([
				{ __type: "SetItemField:#Exchange", Path: { __type: "PropertyUri:#Exchange", FieldURI: "Subject" }, Item: { __type: "CalendarItem:#Exchange", Subject: "Moved" } },
				{ __type: "SetItemField:#Exchange", Path: { __type: "PropertyUri:#Exchange", FieldURI: "EnhancedLocation" }, Item: { __type: "CalendarItem:#Exchange", Location: { __type: "EnhancedLocation:#Exchange", DisplayName: "Room 9" } } },
			]);
		});

		it("changes the times, body, attendees and all-day flag and sends updates on request", async () => {
			const { run, sent } = setup();

			await run("dg_outlook_calendar_update", {
				id: "AAMkEvent1=",
				start: "2026-12-09T10:00:00Z",
				end: "2026-12-09T11:00:00Z",
				body: "New agenda",
				attendees: ["a@example.com"],
				isAllDay: false,
				sendInvitations: true,
			});

			expect(sent[0]?.body.SendCalendarInvitationsOrCancellations).toBe("SendToAllAndSaveCopy");
			const updates = (sent[0]?.body.ItemChanges as { Updates: { Path: { FieldURI: string } }[] }[])[0]?.Updates ?? [];
			expect(updates.map((update) => update.Path.FieldURI)).toEqual([
				"Start",
				"End",
				"Body",
				"RequiredAttendees",
				"IsAllDayEvent",
			]);
		});

		it("moves an all-day event with one SetItemField per bound and per zone", async () => {
			const { run, sent } = setup();

			await inZone("Asia/Tokyo", () => run("dg_outlook_calendar_update", { id: "AAMkEvent2=", start: "2026-12-28", end: "2026-12-29", isAllDay: true }));

			const updates = (sent[0]?.body.ItemChanges as { Updates: Update[] }[])[0]?.Updates ?? [];
			const zone = { __type: "TimeZoneDefinitionType:#Exchange", Id: "Tokyo Standard Time" };
			expect(updates.map((update) => update.Item)).toEqual([
				{ __type: "CalendarItem:#Exchange", Start: "2026-12-28T00:00:00.000" },
				{ __type: "CalendarItem:#Exchange", StartTimeZone: zone },
				{ __type: "CalendarItem:#Exchange", End: "2026-12-29T00:00:00.000" },
				{ __type: "CalendarItem:#Exchange", EndTimeZone: zone },
				{ __type: "CalendarItem:#Exchange", IsAllDayEvent: true },
			]);
		});

		it("sends the user's Windows zone as the request TimeZoneContext for all-day bounds", async () => {
			const { run, sent } = setup();

			await inZone("Asia/Tokyo", () => run("dg_outlook_calendar_update", { id: "AAMkEvent2=", start: "2026-12-28", end: "2026-12-29", isAllDay: true }));

			expect(sent[0]?.header.TimeZoneContext).toEqual({
				__type: "TimeZoneContext:#Exchange",
				TimeZoneDefinition: { __type: "TimeZoneDefinitionType:#Exchange", Id: "Tokyo Standard Time" },
			});
		});

		it("keeps an all-day event one day when updated from another zone", async () => {
			const { run, sent } = setup();
			const dates = { id: "AAMkEvent2=", start: "2026-12-28", end: "2026-12-29", isAllDay: true };

			await inZone("America/Los_Angeles", () => run("dg_outlook_calendar_update", dates));
			await inZone("Pacific/Auckland", () => run("dg_outlook_calendar_update", dates));

			for (const call of sent) {
				const items = (call.body.ItemChanges as { Updates: Update[] }[])[0]?.Updates.map((update) => update.Item) ?? [];
				expect(items[0]?.Start).toBe("2026-12-28T00:00:00.000");
				expect(items[2]?.End).toBe("2026-12-29T00:00:00.000");
				expect((items[1]?.StartTimeZone as { Id: string }).Id).toBe((items[3]?.EndTimeZone as { Id: string }).Id);
			}
			expect(sent.map((call) => (call.header.TimeZoneContext as { TimeZoneDefinition: { Id: string } }).TimeZoneDefinition.Id)).toEqual([
				"Pacific Standard Time",
				"New Zealand Standard Time",
			]);
		});

		it("keeps date-only bounds as UTC instants with no zone when isAllDay is omitted", async () => {
			const { run, sent } = setup();

			await inZone("Asia/Tokyo", () => run("dg_outlook_calendar_update", { id: "AAMkEvent2=", start: "2026-12-28", end: "2026-12-29" }));

			const updates = (sent[0]?.body.ItemChanges as { Updates: Update[] }[])[0]?.Updates ?? [];
			expect(updates.map((update) => update.Item)).toEqual([
				{ __type: "CalendarItem:#Exchange", Start: "2026-12-28T00:00:00.000Z" },
				{ __type: "CalendarItem:#Exchange", End: "2026-12-29T00:00:00.000Z" },
			]);
			expect(sent[0]?.header).not.toHaveProperty("TimeZoneContext");
		});

		it("keeps date-only bounds as UTC instants with no zone when isAllDay is false", async () => {
			const { run, sent } = setup();

			await run("dg_outlook_calendar_update", { id: "AAMkEvent1=", start: "2026-12-28", end: "2026-12-29", isAllDay: false });

			expect(sent[0]?.header).not.toHaveProperty("TimeZoneContext");
		});

		it.each([
			["only start", { start: "2026-12-28" }],
			["only end", { end: "2026-12-29" }],
			["a date and a date-time", { start: "2026-12-28", end: "2026-12-29T00:00:00Z" }],
			["a date-time and a date", { start: "2026-12-28T00:00:00Z", end: "2026-12-29" }],
		])("refuses an all-day update with %s before it calls OWA", async (_label, bounds) => {
			const { fail, sent } = setup();

			expect(await fail("dg_outlook_calendar_update", { id: "AAMkEvent2=", isAllDay: true, ...bounds })).toBe("An all-day update needs date-only start and end.");
			expect(sent).toEqual([]);
		});

		it("sends a timed update as an instant with no time zone", async () => {
			const { run, sent } = setup();

			await inZone("America/New_York", () => run("dg_outlook_calendar_update", { id: "AAMkEvent1=", start: "2026-12-08T15:00:00Z", end: "2026-12-08T16:00:00Z" }));

			const updates = (sent[0]?.body.ItemChanges as { Updates: { Item: Record<string, unknown> }[] }[])[0]?.Updates ?? [];
			expect(updates.map((update) => update.Item)).toEqual([
				{ __type: "CalendarItem:#Exchange", Start: "2026-12-08T15:00:00.000Z" },
				{ __type: "CalendarItem:#Exchange", End: "2026-12-08T16:00:00.000Z" },
			]);
		});

		it("refuses an update that changes nothing", async () => {
			const { fail, sent } = setup();

			expect(await fail("dg_outlook_calendar_update", { id: "AAMkEvent1=" })).toBe("Give at least one field to change.");
			expect(sent).toEqual([]);
		});
	});

	describe("dg_outlook_calendar_respond", () => {
		it.each([
			["accept", "AcceptItem:#Exchange"],
			["tentative", "TentativelyAcceptItem:#Exchange"],
			["decline", "DeclineItem:#Exchange"],
		])("answers %s with the matching response object and sends it", async (response, type) => {
			const { run, sent } = setup();

			const result = await run("dg_outlook_calendar_respond", { id: "AAMkEvent1=", response, message: "See you" });

			expect(result).toEqual({ responded: response, id: "AAMkEvent1=", sent: true });
			expect(sent[0]?.action).toBe("CreateItem");
			expect(sent[0]?.body).toMatchObject({
				MessageDisposition: "SendAndSaveCopy",
				Items: [
					{
						__type: type,
						ReferenceItemId: { __type: "ItemId:#Exchange", Id: "AAMkEvent1=" },
						NewBodyContent: { BodyType: "HTML", Value: "See you" },
					},
				],
			});
		});

		it("answers without notifying the organizer when sendResponse is false", async () => {
			const { run, sent } = setup();

			const result = await run("dg_outlook_calendar_respond", { id: "AAMkEvent1=", response: "decline", sendResponse: false });

			expect(result.sent).toBe(false);
			expect(sent[0]?.body.MessageDisposition).toBe("SaveOnly");
			expect((sent[0]?.body.Items as Record<string, unknown>[])[0]).not.toHaveProperty("NewBodyContent");
		});

		it("refuses an unknown response", async () => {
			const { fail, sent } = setup();

			expect(await fail("dg_outlook_calendar_respond", { id: "x", response: "maybe" })).toBe(
				"response must be accept, tentative or decline.",
			);
			expect(sent).toEqual([]);
		});
	});

	describe("dg_outlook_calendar_delete", () => {
		it("moves the event to Deleted Items and cancels nothing by default", async () => {
			const { run, sent } = setup();

			const result = await run("dg_outlook_calendar_delete", { id: "AAMkEvent1=" });

			expect(result).toEqual({ deleted: true, id: "AAMkEvent1=", cancelled: false });
			expect(sent[0]?.action).toBe("DeleteItem");
			expect(sent[0]?.body).toMatchObject({
				DeleteType: "MoveToDeletedItems",
				SendMeetingCancellations: "SendToNone",
				ItemIds: [{ __type: "ItemId:#Exchange", Id: "AAMkEvent1=" }],
			});
		});

		it("sends the cancellation to the attendees when cancel is true", async () => {
			const { run, sent } = setup();

			const result = await run("dg_outlook_calendar_delete", { id: "AAMkEvent1=", cancel: true });

			expect(result.cancelled).toBe(true);
			expect(sent[0]?.body.SendMeetingCancellations).toBe("SendToAllAndSaveCopy");
		});

		it("never deletes permanently", async () => {
			const { tools } = setup();

			expect(tools.find((tool) => tool.name === "dg_outlook_calendar_delete")?.description).toContain("never deletes permanently");
		});
	});
});
