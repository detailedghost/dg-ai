import { stringFlag } from "../../core/args";
import { publishPrivate } from "../../core/files";
import { assertUnlisted } from "../../core/phi";
import { resolveOutput, timestampedName } from "../../core/response";
import type { DaemonHandler } from "../../core/spec";
import { locatorCode, resolveTarget } from "../../core/targets";

export const imageType = (filename: string): "png" | "jpeg" =>
	/\.jpe?g$/i.test(filename) ? "jpeg" : "png";

const screenshot: DaemonHandler = async (ctx, args) => {
	const file = resolveOutput(
		ctx.outputDir,
		stringFlag(args, "filename") ?? timestampedName("page", "png"),
	);
	const type = imageType(file);
	const page = ctx.page();
	const options = `path: ${JSON.stringify(file)}, type: "${type}"`;
	const target = args.positionals[0];
	if (target) {
		const locator = await resolveTarget(page, target);
		await publishPrivate(file, async (staging) => {
			await locator.screenshot({ path: staging, type });
			assertUnlisted(ctx);
		});
		return {
			result: `- [Screenshot of element](${file})`,
			code: `await ${locatorCode(locator)}.screenshot({ ${options} });`,
		};
	}
	const fullPage = args.flags["full-page"] === true;
	await publishPrivate(file, async (staging) => {
		await page.screenshot({ path: staging, type, fullPage });
		assertUnlisted(ctx);
	});
	return {
		result: `- [Screenshot of ${fullPage ? "full page" : "viewport"}](${file})`,
		code: `await page.screenshot({ ${options}${fullPage ? ", fullPage: true" : ""} });`,
	};
};

export default screenshot;
