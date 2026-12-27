import { afterEach, describe, expect, test } from "bun:test";
import { portIsClear } from "./daemon-range";

let server: ReturnType<typeof Bun.serve> | undefined;

function serve(fetch: () => Response | Promise<Response>): number {
	server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
	return server.port as number;
}

afterEach(async () => {
	await server?.stop(true);
	server = undefined;
});

describe("portIsClear", () => {
	test("is true when the connection is refused", async () => {
		const port = serve(() => new Response("ok"));
		await server?.stop(true);
		expect(await portIsClear(port)).toBe(true);
	});

	test("is false when a daemon answers", async () => {
		expect(await portIsClear(serve(() => new Response("ok")))).toBe(false);
	});

	test("is false when the port answers with an error", async () => {
		const port = serve(() => new Response("no", { status: 500 }));
		expect(await portIsClear(port)).toBe(false);
	});

	test("is false when the port redirects to a closed port", async () => {
		const port = serve(() => Response.redirect("http://127.0.0.1:1/"));
		expect(await portIsClear(port)).toBe(false);
	});

	test("is false when the answer does not come in time", async () => {
		const port = serve(() => new Promise<Response>(() => {}));
		expect(await portIsClear(port)).toBe(false);
	});
});
