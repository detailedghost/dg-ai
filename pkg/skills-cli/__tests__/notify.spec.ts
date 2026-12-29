import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import type { DesktopNotice, NoticeResult } from "@dg/common/node";
import { main } from "../src/notify";

function fakeSend(result: NoticeResult) {
	const sent: DesktopNotice[] = [];
	return {
		sent,
		send: async (notice: DesktopNotice) => {
			sent.push(notice);
			return result;
		},
	};
}

let stdout: Mock<typeof process.stdout.write>;
let stderr: Mock<typeof process.stderr.write>;
beforeEach(() => {
	stdout = spyOn(process.stdout, "write").mockImplementation(() => true);
	stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
	stdout.mockRestore();
	stderr.mockRestore();
});

const written = (spy: Mock<typeof process.stdout.write>) =>
	spy.mock.calls.map((call) => String(call[0])).join("");

describe("dg notify", () => {
	test("sends the title and body as one desktop notice and prints sent", async () => {
		const f = fakeSend("sent");
		const code = await main(
			["--title", "dg channel review", "--body", "AWS SSO is signed out."],
			f.send,
		);
		expect(code).toBe(0);
		expect(f.sent).toEqual([
			{ title: "dg channel review", body: "AWS SSO is signed out." },
		]);
		expect(written(stdout)).toBe("sent\n");
	});

	test.each([
		["failed", 1],
		["off", 1],
	] as const)(
		"exits %s with %d when the notice is not shown",
		async (result, expected) => {
			const f = fakeSend(result);
			expect(await main(["--title", "t", "--body", "b"], f.send)).toBe(
				expected,
			);
			expect(written(stdout)).toBe(`${result}\n`);
		},
	);

	test.each([
		[["--body", "b"]],
		[["--title", "t"]],
		[["--title", "", "--body", "b"]],
		[["--title", "t", "--body"]],
		[["--title", "t", "--body", "b", "extra"]],
	])("refuses %j with exit 2 and sends nothing", async (argv) => {
		const f = fakeSend("sent");
		expect(await main(argv, f.send)).toBe(2);
		expect(f.sent).toEqual([]);
		expect(written(stderr)).toContain("Usage: dg notify");
	});

	test.each([
		[["--title", "Usage", "--body", "-h"]],
		[["--title", "--help", "--body", "b"]],
	])("sends %j as literal text, not as a help request", async (argv) => {
		const f = fakeSend("sent");
		expect(await main(argv, f.send)).toBe(0);
		expect(f.sent).toHaveLength(1);
	});

	test("prints usage for --help and sends nothing", async () => {
		const f = fakeSend("sent");
		expect(await main(["--help"], f.send)).toBe(0);
		expect(f.sent).toEqual([]);
		expect(written(stdout)).toContain(
			"Usage: dg notify --title <text> --body <text>",
		);
	});
});
