import { type DesktopNotice, type NoticeResult, sendDesktopNotice } from "@dg/common/node";
import { NOTICES_OFF_COMMAND, NOTICES_ON_COMMAND, noticesEnabled } from "@dg/common/node/notice-switch";

const USAGE = `Usage: dg notify --title <text> --body <text>

Show one desktop notice. Prints sent, failed or off.
Exits 0 when the notice was sent, or when you turned notices off.

Turn notices off: ${NOTICES_OFF_COMMAND}
Turn notices on:  ${NOTICES_ON_COMMAND}
`;

function parse(argv: string[]): DesktopNotice | undefined {
	if (argv.length !== 4) return undefined;
	const values = new Map<string, string>();
	for (let index = 0; index < argv.length; index += 2) {
		const flag = argv[index] as string;
		if ((flag !== "--title" && flag !== "--body") || values.has(flag))
			return undefined;
		values.set(flag, argv[index + 1] as string);
	}
	const title = values.get("--title");
	const body = values.get("--body");
	return title && body ? { title, body } : undefined;
}

export async function main(
	argv: string[],
	send: (notice: DesktopNotice) => Promise<NoticeResult> = sendDesktopNotice,
	enabled: () => boolean = noticesEnabled,
): Promise<number> {
	if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
		process.stdout.write(USAGE);
		return 0;
	}
	const notice = parse(argv);
	if (!notice) {
		process.stderr.write(
			`notify: needs --title and --body, each once and not empty\n${USAGE}`,
		);
		return 2;
	}
	if (!enabled()) {
		process.stdout.write("off\n");
		return 0;
	}
	const result = await send(notice);
	process.stdout.write(`${result}\n`);
	return result === "sent" ? 0 : 1;
}
