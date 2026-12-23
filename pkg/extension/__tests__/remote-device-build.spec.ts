import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import config from "../wxt.config";

type Alias = Record<string, string>;

function aliases(): Alias {
	const vite = (config.vite as unknown as () => { resolve: { alias: Alias } })();
	return vite.resolve.alias;
}

describe("remote approval codec alias", () => {
	it("maps the codec import before the prefix match of @dg/common", () => {
		const keys = Object.keys(aliases());
		expect(keys.indexOf("@dg/common/remote-approval-format")).toBeGreaterThanOrEqual(0);
		expect(keys.indexOf("@dg/common/remote-approval-format")).toBeLessThan(keys.indexOf("@dg/common"));
	});

	it("points at the codec source file", async () => {
		const target = aliases()["@dg/common/remote-approval-format"] ?? "";
		expect(target).toBe(resolve(import.meta.dir, "../../common/src/remote-approval-format"));
		expect(await Bun.file(`${target}.ts`).exists()).toBe(true);
	});
});
