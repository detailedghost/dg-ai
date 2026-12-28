import { describe, expect, test } from "bun:test";
import { DgCliError } from "@dg/common";
import { type AlertDeps, parseAlertTo, sendAlert } from "../src/snipe/alert";

type PhoneCall = { command: string[]; input: string; timeoutMs: number };

function setup(options: { alertTo?: string | undefined; status?: number; reject?: boolean; notice?: "sent" | "failed" | "off" } = {}) {
	const phone: PhoneCall[] = [];
	const notices: Array<{ title: string; body: string }> = [];
	const deps: AlertDeps = {
		alertTo: "alertTo" in options ? options.alertTo : "+example-handle",
		runPhone: async (command, input, timeoutMs) => {
			phone.push({ command, input, timeoutMs });
			if (options.reject) throw new Error("spawn failed");
			return options.status ?? 0;
		},
		notice: async (notice) => {
			notices.push(notice);
			return options.notice ?? "sent";
		},
	};
	return { deps, phone, notices };
}

describe("sendAlert", () => {
	test("sends the same text on the phone and the desktop channel", async () => {
		const { deps, phone, notices } = setup();

		const result = await sendAlert("snipe fake-shop: at-review (stop-at-review)", deps);

		expect(result).toEqual({ alert: "sent", notice: "sent" });
		expect(phone).toHaveLength(1);
		expect(phone[0]?.command.slice(-4)).toEqual(["phone", "text", "+example-handle", "-"]);
		expect(phone[0]?.input).toBe("snipe fake-shop: at-review (stop-at-review)");
		expect(phone[0]?.timeoutMs).toBe(20_000);
		expect(notices).toEqual([{ title: "dg snipe", body: "snipe fake-shop: at-review (stop-at-review)" }]);
	});

	test("no alert target gives alert off and still sends the notice", async () => {
		const { deps, phone, notices } = setup({ alertTo: undefined });

		expect(await sendAlert("text", deps)).toEqual({ alert: "off", notice: "sent" });
		expect(phone).toHaveLength(0);
		expect(notices).toHaveLength(1);
	});

	test("a phone command that exits 1 gives failed, and one that rejects gives failed", async () => {
		expect((await sendAlert("text", setup({ status: 1 }).deps)).alert).toBe("failed");
		expect((await sendAlert("text", setup({ reject: true }).deps)).alert).toBe("failed");
	});

	test("a notice result of failed or off is passed through and never changes the phone result", async () => {
		expect(await sendAlert("text", setup({ notice: "failed" }).deps)).toEqual({ alert: "sent", notice: "failed" });
		expect(await sendAlert("text", setup({ notice: "off" }).deps)).toEqual({ alert: "sent", notice: "off" });
	});

	test("a notice sender that throws gives failed", async () => {
		const { deps } = setup();

		const result = await sendAlert("text", {
			...deps,
			notice: async () => {
				throw new Error("broken");
			},
		});

		expect(result).toEqual({ alert: "sent", notice: "failed" });
	});
});

describe("parseAlertTo", () => {
	test.each(["+example-handle", "+example-handle/work", "#example-group", "+a", "#9-group"])("accepts %s", (value) => {
		expect(parseAlertTo(value)).toBe(value);
	});

	test("an unset value is undefined", () => {
		expect(parseAlertTo(undefined)).toBeUndefined();
	});

	test.each(["bad value", "example", "+Example", "+", "#", "+a/", "+a/b/c", "+-a", `+${"a".repeat(33)}`, 7, ""])("refuses %p", (value) => {
		expect(() => parseAlertTo(value)).toThrow(DgCliError);
		expect(() => parseAlertTo(value)).toThrow("plugins.snipe.settings.alert_to must be a phone target such as +<handle>.");
	});
});
