import { parseArgs } from "node:util";
import { runSnipe } from "../pkg/skills-cli/src/snipe";
import { HOST, payOrigin } from "./snipe-fake-shop";

/** Runs the fake-shop recipe with the fake payment page in the place of Shop Pay. It takes no other shop and only a loopback item. */
export async function fakeRun(argv: string[]): Promise<number> {
	const { values } = parseArgs({
		args: argv,
		options: {
			item: { type: "string" },
			find: { type: "string" },
			at: { type: "string" },
			"max-total": { type: "string" },
			"stop-at-review": { type: "boolean" },
			"allow-repeat": { type: "boolean" },
		},
		strict: true,
	});
	const item = new URL(values.item ?? "");
	if (item.protocol !== "http:" || item.hostname !== HOST || item.port === "") throw new Error(`--item needs an address on http://${HOST} with a port.`);
	return runSnipe(
		"run",
		["fake-shop"],
		{
			ext: true,
			item: item.href,
			find: values.find,
			at: values.at,
			maxTotal: values["max-total"],
			stopAtReview: values["stop-at-review"],
			allowRepeat: values["allow-repeat"],
		},
		{ shopPay: payOrigin(Number(item.port)) },
	);
}

if (import.meta.main) process.exit(await fakeRun(process.argv.slice(2)));
