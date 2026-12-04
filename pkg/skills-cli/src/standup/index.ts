import { die } from "../utils/legacy-command";

export type StandupDates = { date: string; title: string; previous: string };

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const;

const pad = (value: number): string => String(value).padStart(2, "0");
const iso = (day: Date): string => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;

function parseDay(value: string): Date {
	const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	const [year, month, date] = (parts?.slice(1) ?? []).map(Number);
	const day = new Date(year ?? 0, (month ?? 1) - 1, date ?? 1);
	if (!parts || iso(day) !== value) die("--date must be a real date as YYYY-MM-DD", 2);
	return day;
}

function previousWorkday(day: Date): Date {
	const previous = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1);
	return previous.getDay() === 0 || previous.getDay() === 6 ? previousWorkday(previous) : previous;
}

/** Resolves the standup date and the previous workday from local calendar parts. */
export function standupDates(now: Date, dateOption?: string): StandupDates {
	const day = dateOption === undefined ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) : parseDay(dateOption);
	return {
		date: iso(day),
		title: `Standup - ${WEEKDAYS[day.getDay()]}, ${MONTHS[day.getMonth()]} ${day.getDate()}, ${day.getFullYear()}`,
		previous: iso(previousWorkday(day)),
	};
}
