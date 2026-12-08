const DAY_MS = 86_400_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/** Monday-Friday span; dates holds the five YYYY-MM-DD days in order. */
export interface WeekRange {
	weekStart: string;
	weekEnd: string;
	dates: string[];
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function parseDateMs(name: string, date: string): number {
	const match = DATE_PATTERN.exec(date);
	if (!match) throw new Error(`${name}: expected YYYY-MM-DD, got "${date}"`);
	const [year, month, day] = [
		Number(match[1]),
		Number(match[2]),
		Number(match[3]),
	];
	const ms = Date.UTC(year, month - 1, day);
	const parsed = new Date(ms);
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new Error(`${name}: "${date}" is not a real date`);
	}
	return ms;
}

function formatDateMs(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
	const cached = formatters.get(timeZone);
	if (cached) return cached;
	let formatter: Intl.DateTimeFormat;
	try {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
	} catch {
		throw new Error(`timeZone: unknown time zone "${timeZone}"`);
	}
	formatters.set(timeZone, formatter);
	return formatter;
}

function localFieldsMs(instantMs: number, timeZone: string): number {
	const parts: Record<string, number> = {};
	for (const part of formatterFor(timeZone).formatToParts(
		new Date(instantMs),
	)) {
		if (part.type !== "literal") parts[part.type] = Number(part.value);
	}
	return Date.UTC(
		parts.year,
		parts.month - 1,
		parts.day,
		parts.hour,
		parts.minute,
		parts.second,
	);
}

function offsetMs(instantMs: number, timeZone: string): number {
	const wholeSecond = Math.floor(instantMs / 1000) * 1000;
	return localFieldsMs(wholeSecond, timeZone) - wholeSecond;
}

/** Shifts a YYYY-MM-DD date by whole calendar days. */
export function addDays(date: string, days: number): string {
	return formatDateMs(parseDateMs("date", date) + days * DAY_MS);
}

/** Builds the Monday-Friday range that starts on the given Monday. */
export function weekForMonday(monday: string): WeekRange {
	const ms = parseDateMs("monday", monday);
	if (new Date(ms).getUTCDay() !== 1)
		throw new Error(`monday: "${monday}" is not a Monday`);
	const dates = [0, 1, 2, 3, 4].map((offset) =>
		formatDateMs(ms + offset * DAY_MS),
	);
	return { weekStart: dates[0], weekEnd: dates[4], dates };
}

/** Returns the most recent Monday-Friday week that has fully ended on or before today. */
export function lastCompletedWorkweek(today: string): WeekRange {
	const ms = parseDateMs("today", today);
	const weekday = new Date(ms).getUTCDay();
	const daysBack = weekday === 6 ? 5 : weekday === 0 ? 6 : weekday - 1 + 7;
	return weekForMonday(formatDateMs(ms - daysBack * DAY_MS));
}

/** Calendar date of an instant as seen in the given IANA time zone. */
export function dateInTimeZone(instant: Date, timeZone: string): string {
	return formatDateMs(localFieldsMs(instant.getTime(), timeZone));
}

/** Converts a local date and HH:MM[:SS] time in a time zone to a UTC instant. */
export function zonedDateTimeToUtc(
	date: string,
	time: string,
	timeZone: string,
): Date {
	const dayMs = parseDateMs("date", date);
	const match = TIME_PATTERN.exec(time);
	if (!match)
		throw new Error(`time: expected HH:MM or HH:MM:SS, got "${time}"`);
	formatterFor(timeZone);
	const localMs =
		dayMs +
		(Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0)) *
			1000;
	const before = localMs - offsetMs(localMs - DAY_MS, timeZone);
	const after = localMs - offsetMs(localMs + DAY_MS, timeZone);
	const valid = [before, after].filter(
		(candidate) => localFieldsMs(candidate, timeZone) === localMs,
	);
	return new Date(valid.length > 0 ? Math.min(...valid) : before);
}
