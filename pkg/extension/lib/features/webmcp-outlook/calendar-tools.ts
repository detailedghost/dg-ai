import { windowsZoneId } from "@dg/common";
import type { WebMcpTool } from "../webmcp-shim";
import type { OwaItem, OwaService } from "./service";
import {
	ADDRESS,
	type Args,
	BODY_MAX,
	DEFAULT_LIMIT,
	distinguished,
	field,
	findNamedFolder,
	fitBody,
	type FolderRef,
	htmlBody,
	htmlToText,
	itemIds,
	limitOf,
	list,
	MAX_IDS,
	MAX_LIMIT,
	optionalFlag,
	record,
	requireText,
	schema,
	text,
} from "./shared";

const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const SEARCH_SCAN = 200;
const MAX_ATTENDEES = 100;
const RESPONSES = { accept: "AcceptItem", tentative: "TentativelyAcceptItem", decline: "DeclineItem" } as const;
const SHAPE_FIELDS = ["Subject", "Start", "End", "EnhancedLocation", "Organizer", "IsAllDayEvent", "MyResponseType"];
const ATTENDEE_FIELDS = ["RequiredAttendees", "OptionalAttendees"];
const LOCATION_TYPE = "EnhancedLocation:#Exchange";
const SEND_ALL = "SendToAllAndSaveCopy";

const dayParts = (value: string) => {
	const [year = 0, month = 0, day = 0] = value.slice(0, 10).split("-").map(Number);
	return { year, month, day };
};

const isRealDay = (value: string) => {
	const { year, month, day } = dayParts(value);
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

const localMidnight = (value: string) => {
	const { year, month, day } = dayParts(value);
	return new Date(year, month - 1, day).getTime();
};

function instant(args: Args, name: string, localDay = false): string {
	const value = args[name];
	const valid = typeof value === "string" && ISO.test(value) && isRealDay(value);
	const time = !valid ? Number.NaN : localDay && value.length === 10 ? localMidnight(value) : Date.parse(value);
	if (Number.isNaN(time)) throw new Error(`${name} must be an ISO date or date-time.`);
	return new Date(time).toISOString();
}

const isDate = (value: unknown): value is string => typeof value === "string" && value.length === 10;

const localZone = () => windowsZoneId(Intl.DateTimeFormat().resolvedOptions().timeZone);

type Update = [string, Record<string, unknown>];

function wallDay(args: Args, name: "start" | "end"): Update[] {
	instant(args, name);
	const key = name === "start" ? "Start" : "End";
	const zone = { __type: "TimeZoneDefinitionType:#Exchange", Id: localZone() };
	return [
		[key, { [key]: `${args[name]}T00:00:00.000` }],
		[`${key}TimeZone`, { [`${key}TimeZone`]: zone }],
	];
}

function intervalOf(args: Args, localDay = false): { start: string; end: string } {
	const start = instant(args, "start", localDay);
	const end = instant(args, "end", localDay);
	if (Date.parse(end) <= Date.parse(start)) throw new Error("end must be after start.");
	return { start, end };
}

function rangeOf(args: Args): { start: string; end: string } {
	const range = intervalOf(args, true);
	if ((Date.parse(range.end) - Date.parse(range.start)) / DAY_MS > MAX_RANGE_DAYS)
		throw new Error(`The range must not exceed ${MAX_RANGE_DAYS} days.`);
	return range;
}

function attendeesOf(args: Args): string[] | undefined {
	const value = args.attendees;
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length > MAX_IDS || !value.every((entry) => typeof entry === "string" && ADDRESS.test(entry)))
		throw new Error(`attendees must hold up to ${MAX_IDS} addresses.`);
	return value as string[];
}

const attendeeList = (addresses: string[]) =>
	addresses.map((EmailAddress) => ({
		__type: "AttendeeType:#Exchange",
		Mailbox: { __type: "EmailAddress:#Exchange", EmailAddress },
	}));

const locationOf = (DisplayName: string) => ({ __type: LOCATION_TYPE, DisplayName });
const placeOf = (location: unknown) => (typeof location === "string" ? location : text(record(location).DisplayName));
const emailOf = (attendee: unknown) => text(record(record(attendee).Mailbox).EmailAddress);
const people = (value: unknown) =>
	list(value).map((attendee) => ({ email: emailOf(attendee), response: text(record(attendee).ResponseType) }));

function summary(item: OwaItem) {
	return {
		id: text(record(item.ItemId).Id),
		subject: text(item.Subject),
		start: text(item.Start),
		end: text(item.End),
		location: placeOf(item.Location),
		organizer: emailOf(item.Organizer),
		isAllDay: item.IsAllDayEvent === true,
		myResponse: text(item.ResponseType),
	};
}

const byStart = (a: { start: string }, b: { start: string }) => (Date.parse(a.start) || 0) - (Date.parse(b.start) || 0);

/** The seven Outlook calendar tools; each returns one JSON string and never creates, changes or removes an event for anyone but the user unless the call says so. */
export function createOutlookCalendarTools(service: OwaService): WebMcpTool[] {
	async function calendarRef(args: Args, signal?: AbortSignal): Promise<FolderRef> {
		if (args.calendar === undefined) return distinguished("calendar");
		const name = requireText(args, "calendar", { nonEmpty: true });
		return name.toLowerCase() === "calendar"
			? distinguished("calendar")
			: findNamedFolder(service, name, "calendar", "rename one", signal, "IPF.Appointment");
	}

	async function view(args: Args, range: { start: string; end: string }, max: number, signal?: AbortSignal) {
		const folder = await calendarRef(args, signal);
		const [response] = await service.call(
			"FindItem",
			{
				__type: "FindItemRequest:#Exchange",
				ItemShape: { __type: "ItemResponseShape:#Exchange", BaseShape: "IdOnly", AdditionalProperties: SHAPE_FIELDS.map(field) },
				ParentFolderIds: [folder],
				Traversal: "Shallow",
				Paging: { __type: "CalendarPageView:#Exchange", StartDate: range.start, EndDate: range.end, MaxEntriesReturned: max },
			},
			signal,
		);
		return list(record(record(response).RootFolder).Items).map((item) => summary(record(item)));
	}

	const limitSchema = {
		type: "integer",
		minimum: 1,
		maximum: MAX_LIMIT,
		default: DEFAULT_LIMIT,
		description: `How many events to return, 1 to ${MAX_LIMIT}.`,
	};
	const dateSchema = (what: string) => ({ type: "string", description: `${what}, an ISO date (2026-12-07) or date-time (2026-12-07T15:00:00Z).` });
	const rangeDateSchema = (what: string) => ({ type: "string", description: `${what}, an ISO date (2026-12-07), which means local midnight, or date-time (2026-12-07T15:00:00Z).` });
	const calendarSchema = {
		type: "string",
		minLength: 1,
		description: "The exact name of a calendar other than the default one.",
	};
	const rangeSchema = { start: rangeDateSchema("Start of the range"), end: rangeDateSchema("End of the range, at most 366 days after the start"), calendar: calendarSchema };
	const idSchema = { type: "string", minLength: 1, description: "The OWA event id, from dg_outlook_calendar_list or dg_outlook_calendar_search." };
	const attendeesSchema = {
		type: "array",
		items: { type: "string" },
		maxItems: MAX_IDS,
		description: "Required attendee email addresses.",
	};
	const invitationsSchema = {
		type: "boolean",
		default: false,
		description: "Send the invitation or update to the attendees. Leave false to change the event without notifying anyone. True emails other people and asks for approval every time.",
	};

	return [
		{
			name: "dg_outlook_calendar_list",
			description:
				"List the events of a calendar between two dates, earliest first: id, subject, start, end, location, organizer, isAllDay and myResponse. Read one event with dg_outlook_calendar_read for its attendees and body.",
			inputSchema: schema({ ...rangeSchema, limit: limitSchema }, ["start", "end"]),
			async execute(args, { signal } = {}) {
				const range = rangeOf(args);
				const events = await view(args, range, limitOf(args), signal);
				return JSON.stringify({ events: events.sort(byStart) });
			},
		},
		{
			name: "dg_outlook_calendar_search",
			description: `Find the events between two dates whose subject or location holds the query text, ignoring case, with the fields of dg_outlook_calendar_list. It scans the first ${SEARCH_SCAN} events of the range, so keep the range narrow.`,
			inputSchema: schema(
				{
					...rangeSchema,
					query: { type: "string", minLength: 1, description: "Text to find in the subject or location, ignoring case." },
					limit: limitSchema,
				},
				["start", "end", "query"],
			),
			async execute(args, { signal } = {}) {
				const query = requireText(args, "query", { nonEmpty: true }).toLowerCase();
				const range = rangeOf(args);
				const limit = limitOf(args);
				const scanned = await view(args, range, SEARCH_SCAN, signal);
				const events = scanned
					.filter((event) => `${event.subject}\n${event.location}`.toLowerCase().includes(query))
					.sort(byStart)
					.slice(0, limit);
				return JSON.stringify({ events, ...(scanned.length >= SEARCH_SCAN ? { incomplete: true } : {}) });
			},
		},
		{
			name: "dg_outlook_calendar_read",
			description:
				`Read one event with its attendees and a plain-text body. Each attendee list keeps the first ${MAX_ATTENDEES}, with attendeesTruncated set to true when it drops any. The body is capped at 50,000 characters, and shortened further with truncated set to true when the whole answer would not fit the output limit.`,
			inputSchema: schema({ id: idSchema }, ["id"]),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const [response] = await service.call(
					"GetItem",
					{
						__type: "GetItemRequest:#Exchange",
						ItemShape: {
							__type: "ItemResponseShape:#Exchange",
							BaseShape: "IdOnly",
							BodyType: "HTML",
							AdditionalProperties: [...SHAPE_FIELDS, ...ATTENDEE_FIELDS, "Body"].map(field),
						},
						ItemIds: itemIds([id]),
					},
					signal,
				);
				const item = record(list(record(response).Items)[0]);
				const body = record(item.Body);
				const fields = summary(item);
				const required = people(item.RequiredAttendees);
				const optional = people(item.OptionalAttendees);
				const detail = {
					...fields,
					id: fields.id || id,
					required: required.slice(0, MAX_ATTENDEES),
					optional: optional.slice(0, MAX_ATTENDEES),
					...(Math.max(required.length, optional.length) > MAX_ATTENDEES ? { attendeesTruncated: true } : {}),
				};
				return fitBody(
					(kept, truncated) => JSON.stringify({ ...detail, body: kept, ...(truncated ? { truncated } : {}) }),
					body.BodyType === "Text" ? text(body.Value).slice(0, BODY_MAX) : htmlToText(text(body.Value)),
				);
			},
		},
		{
			name: "dg_outlook_calendar_create",
			description:
				"Create an event. Nothing is sent to attendees unless sendInvitations is true. The body is plain text. Teams meetings are not supported.",
			inputSchema: schema(
				{
					subject: { type: "string", minLength: 1 },
					start: dateSchema("Start"),
					end: dateSchema("End"),
					isAllDay: { type: "boolean", default: false, description: "An all-day event; give start and end as dates. Its days are days in your time zone." },
					location: { type: "string" },
					body: { type: "string", description: "Plain text; markup is sent as text." },
					attendees: attendeesSchema,
					sendInvitations: invitationsSchema,
					calendar: calendarSchema,
				},
				["subject", "start", "end"],
			),
			async execute(args, { signal } = {}) {
				const subject = requireText(args, "subject", { nonEmpty: true });
				const { start, end } = intervalOf(args);
				const isAllDay = optionalFlag(args, "isAllDay", false);
				const wallDays = isAllDay && isDate(args.start) && isDate(args.end);
				const bounds = wallDays
					? Object.fromEntries([...wallDay(args, "start"), ...wallDay(args, "end")].flatMap(([, item]) => Object.entries(item)))
					: { Start: start, End: end };
				const attendees = attendeesOf(args);
				const send = optionalFlag(args, "sendInvitations", false);
				const folder = await calendarRef(args, signal);
				const item: Record<string, unknown> = {
					__type: "CalendarItem:#Exchange",
					Subject: subject,
					...bounds,
					IsAllDayEvent: isAllDay,
					...(args.location === undefined ? {} : { Location: locationOf(requireText(args, "location")) }),
					...(args.body === undefined ? {} : { Body: htmlBody(requireText(args, "body")) }),
					...(attendees?.length ? { RequiredAttendees: attendeeList(attendees) } : {}),
				};
				const [response] = await service.call(
					"CreateItem",
					{
						__type: "CreateItemRequest:#Exchange",
						SendMeetingInvitations: send && attendees?.length ? SEND_ALL : "SendToNone",
						SavedItemFolderId: { __type: "TargetFolderId:#Exchange", BaseFolderId: folder },
						Items: [item],
					},
					signal,
					wallDays ? localZone() : undefined,
				);
				return JSON.stringify({ id: text(record(record(list(record(response).Items)[0]).ItemId).Id) });
			},
		},
		{
			name: "dg_outlook_calendar_update",
			description:
				"Change fields of one event; only the fields you give change. Nothing is sent to attendees unless sendInvitations is true. The body is plain text.",
			inputSchema: schema(
				{
					id: idSchema,
					subject: { type: "string", minLength: 1 },
					start: dateSchema("New start"),
					end: dateSchema("New end"),
					isAllDay: { type: "boolean", description: "Set true with date-only start and end, both required and both dates, to use days in your time zone." },
					location: { type: "string" },
					body: { type: "string", description: "Plain text; markup is sent as text." },
					attendees: { ...attendeesSchema, description: "The full required attendee list; it replaces the current one." },
					sendInvitations: invitationsSchema,
				},
				["id"],
			),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const send = optionalFlag(args, "sendInvitations", false);
				const attendees = attendeesOf(args);
				const set: Update[] = [];
				if (args.subject !== undefined) set.push(["Subject", { Subject: requireText(args, "subject", { nonEmpty: true }) }]);
				const wallDays = args.isAllDay === true;
				if (wallDays && (isDate(args.start) || isDate(args.end)) && !(isDate(args.start) && isDate(args.end)))
					throw new Error("An all-day update needs date-only start and end.");
				let zoned = false;
				for (const name of ["start", "end"] as const) {
					if (args[name] === undefined) continue;
					if (wallDays && isDate(args[name])) {
						set.push(...wallDay(args, name));
						zoned = true;
					} else set.push(name === "start" ? ["Start", { Start: instant(args, name) }] : ["End", { End: instant(args, name) }]);
				}
				if (args.location !== undefined) set.push(["EnhancedLocation", { Location: locationOf(requireText(args, "location")) }]);
				if (args.body !== undefined) set.push(["Body", { Body: htmlBody(requireText(args, "body")) }]);
				if (attendees) set.push(["RequiredAttendees", { RequiredAttendees: attendeeList(attendees) }]);
				if (args.isAllDay !== undefined) set.push(["IsAllDayEvent", { IsAllDayEvent: optionalFlag(args, "isAllDay", false) }]);
				if (set.length === 0) throw new Error("Give at least one field to change.");
				await service.call(
					"UpdateItem",
					{
						__type: "UpdateItemRequest:#Exchange",
						ConflictResolution: "AlwaysOverwrite",
						SendCalendarInvitationsOrCancellations: send ? SEND_ALL : "SendToNone",
						ItemChanges: [
							{
								__type: "ItemChange:#Exchange",
								ItemId: { __type: "ItemId:#Exchange", Id: id },
								Updates: set.map(([FieldURI, Item]) => ({
									__type: "SetItemField:#Exchange",
									Path: field(FieldURI),
									Item: { __type: "CalendarItem:#Exchange", ...Item },
								})),
							},
						],
					},
					signal,
					zoned ? localZone() : undefined,
				);
				return JSON.stringify({ updated: true, id });
			},
		},
		{
			name: "dg_outlook_calendar_respond",
			description:
				"Accept, tentatively accept or decline a meeting invitation, with an optional plain-text message. This sends a response to the organizer unless sendResponse is false.",
			inputSchema: schema(
				{
					id: idSchema,
					response: { type: "string", enum: Object.keys(RESPONSES) },
					message: { type: "string", description: "Plain text; markup is sent as text." },
					sendResponse: { type: "boolean", default: true },
				},
				["id", "response"],
			),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const response = args.response;
				if (typeof response !== "string" || !Object.hasOwn(RESPONSES, response))
					throw new Error("response must be accept, tentative or decline.");
				const sent = optionalFlag(args, "sendResponse", true);
				await service.call(
					"CreateItem",
					{
						__type: "CreateItemRequest:#Exchange",
						MessageDisposition: sent ? "SendAndSaveCopy" : "SaveOnly",
						Items: [
							{
								__type: `${RESPONSES[response as keyof typeof RESPONSES]}:#Exchange`,
								ReferenceItemId: { __type: "ItemId:#Exchange", Id: id },
								...(args.message === undefined ? {} : { NewBodyContent: htmlBody(requireText(args, "message")) }),
							},
						],
					},
					signal,
				);
				return JSON.stringify({ responded: response, id, sent });
			},
		},
		{
			name: "dg_outlook_calendar_delete",
			description:
				"Move one event to Deleted Items; this tool never deletes permanently. With cancel set to true and you as organizer, a cancellation goes to the attendees. An id from a recurring series removes that occurrence.",
			inputSchema: schema(
				{
					id: idSchema,
					cancel: { type: "boolean", default: false, description: "Send a cancellation to the attendees." },
				},
				["id"],
			),
			async execute(args, { signal } = {}) {
				const id = requireText(args, "id", { nonEmpty: true });
				const cancel = optionalFlag(args, "cancel", false);
				await service.call(
					"DeleteItem",
					{
						__type: "DeleteItemRequest:#Exchange",
						DeleteType: "MoveToDeletedItems",
						SendMeetingCancellations: cancel ? SEND_ALL : "SendToNone",
						ItemIds: itemIds([id]),
					},
					signal,
				);
				return JSON.stringify({ deleted: true, id, cancelled: cancel });
			},
		},
	];
}
