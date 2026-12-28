import { rmSync } from "node:fs";
import path from "node:path";
import { publishStaged } from "../../core/files";
import { VIDEO_DISCARDED_ERROR } from "../../core/phi-guard";
import type { DaemonHandler } from "../../core/spec";

const videoStop: DaemonHandler = async (ctx) => {
	const video = ctx.state.video;
	if (!video)
		throw new Error("No video recording in progress. Run: pw video-start");
	if (video.discarded) throw new Error(VIDEO_DISCARDED_ERROR);
	await video.page.screencast.stop();
	ctx.state.video = undefined;
	if (video.discarded || ctx.listMoved?.()) {
		rmSync(path.dirname(video.recording), { recursive: true, force: true });
		throw new Error(VIDEO_DISCARDED_ERROR);
	}
	publishStaged(video.recording, video.file);
	return {
		result: `- [Video](${video.file})`,
		code: "await page.screencast.stop();",
	};
};

export default videoStop;
