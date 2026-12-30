import { describe, expect, test } from "bun:test";
import { formatAmount, parseTotal } from "../src/snipe/total";

const dot = { currency: "$", decimal: "." } as const;

describe("parseTotal", () => {
	test.each([
		["$123.45", dot, 12345],
		["$1,234.50", dot, 123450],
		["1.234,50 €", { currency: "€", decimal: "," } as const, 123450],
		["¥12,000", { currency: "¥", decimal: "." } as const, 1200000],
		["Total: $9", dot, 900],
		["$0.5", dot, 50],
		["$1,234,567.89", dot, 123456789],
		["USD $123.45", dot, 12345],
		["Total $123.45 USD", dot, 12345],
		["US$90", { currency: "US$", decimal: "." } as const, 9000],
	])("reads %s as %d minor units", (label, format, minor) => {
		expect(parseTotal(label, format)).toBe(minor);
	});

	test.each([
		["Total", dot],
		["$12.00 $10.00", dot],
		["$123.456", dot],
		["Was $120, now $90", dot],
		["Total $90.00 (2 items)", dot],
		["$123.4…", dot],
		["123.45", dot],
		["$", dot],
		["Total: $1.5K", dot],
		["CA$100.00", dot],
		["$100.00 CAD", dot],
		["CAD $100.00", dot],
		["cad $100.00", dot],
		["$100.00 Cad", dot],
		["€ $100.00", dot],
		["£90 USD", { currency: "£", decimal: "." } as const],
		["$1.5 K", dot],
		["\u0661$5.00", dot],
		["\u0661 5.00 $", dot],
		["$2M", dot],
		["$1.5 MLN", dot],
		["$1 thousand", dot],
		["$1,5", dot],
		["$12,34.00", dot],
		["$1.234,50", dot],
		["-$5.00", dot],
		["($5.00)", dot],
		["from $90", { currency: "€", decimal: "." } as const],
		["", dot],
	])("gives undefined for %p", (label, format) => {
		expect(parseTotal(label, format)).toBeUndefined();
	});

	test("a label with the cut mark of the extension is unreadable even when the digits parse", () => {
		expect(parseTotal("$123.45…", dot)).toBeUndefined();
	});
});

describe("formatAmount", () => {
	test("prints minor units as an amount with two decimals", () => {
		expect(formatAmount(12345)).toBe("123.45");
		expect(formatAmount(5)).toBe("0.05");
		expect(formatAmount(1200000)).toBe("12000.00");
	});
});
