import notices from "../../../THIRD_PARTY_NOTICES.md" with { type: "text" };

export const NOTICES: string = notices;

const USAGE = "Usage: dg notices\n\nPrint the third-party license notices.\n";

export function main(argv: string[]): number {
	if (argv.includes("--help") || argv.includes("-h")) {
		process.stdout.write(USAGE);
		return 0;
	}
	if (argv.length > 0) {
		process.stderr.write(`notices: takes no arguments\n${USAGE}`);
		return 1;
	}
	process.stdout.write(notices);
	return 0;
}
