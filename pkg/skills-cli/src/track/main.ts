const HELP = `Usage: dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m] [--json]
       dg track list [--json]
       dg track remove <id> [--to [IDENTITY]] [--json]
       dg track check [<id>] [--dry-run] [--force] [--items] [--json]

The native dg runs this command. A build started with the native front door off cannot fetch feeds.
`;

/** Fallback when the native front door is off. Help stays available; a fetch does not. */
export function main(argv: string[]): number {
	if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
		process.stdout.write(HELP);
		return 0;
	}
	process.stderr.write("dg track runs in the native dg. This build was started with the native front door off.\n");
	return 1;
}
