import { DgCliError } from "@dg/common";
import { type DesktopNotice, type NoticeResult, runCapture, sendDesktopNotice } from "@dg/common/node";
import { programCommand } from "@dg/common/node/program";

export type AlertResult = { alert: "sent" | "failed" | "off"; notice: NoticeResult };
export type AlertDeps = {
	alertTo: string | undefined;
	runPhone: (command: string[], input: string, timeoutMs: number) => Promise<number>;
	notice: (notice: DesktopNotice) => Promise<NoticeResult>;
};

const PHONE_TIMEOUT_MS = 20_000;
const NAME = "[a-z0-9][a-z0-9-]{0,31}";
const PHONE_TARGET = new RegExp(`^(?:\\+${NAME}(?:/${NAME})?|#${NAME})$`);

export const defaultAlertDeps = {
	runPhone: async (command: string[], input: string, timeoutMs: number): Promise<number> => {
		const [program = "", ...args] = command;
		return (await runCapture(program, args, { stdin: input, timeoutMs })).status;
	},
	notice: (notice: DesktopNotice): Promise<NoticeResult> => sendDesktopNotice(notice),
};

/** Checks the `alert_to` setting; an unset value is `undefined`. */
export function parseAlertTo(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || !PHONE_TARGET.test(value)) throw new DgCliError("plugins.snipe.settings.alert_to must be a phone target such as +<handle>.");
	return value;
}

async function phone(text: string, deps: AlertDeps): Promise<AlertResult["alert"]> {
	if (deps.alertTo === undefined) return "off";
	try {
		const status = await deps.runPhone(programCommand("dg-agent", ["phone", "text", deps.alertTo, "-"]), text, PHONE_TIMEOUT_MS);
		return status === 0 ? "sent" : "failed";
	} catch {
		return "failed";
	}
}

async function desktop(text: string, deps: AlertDeps): Promise<NoticeResult> {
	try {
		return await deps.notice({ title: "dg snipe", body: text });
	} catch {
		return "failed";
	}
}

/** Sends one alert text on the phone and the desktop at the same time. Never throws; each channel reports its own result. */
export async function sendAlert(text: string, deps: AlertDeps): Promise<AlertResult> {
	const [alert, notice] = await Promise.all([phone(text, deps), desktop(text, deps)]);
	return { alert, notice };
}
