import type { CredentialsCliRequest } from "./credentials-format";
import type { RELAY_FEATURES } from "./relay-features";
import type { RelayCliFrame } from "./relay-format";
import type {
	ChatFrame,
	CommandEntry,
	OverwatchBoard,
	OverwatchLaneUpdate,
	OverwatchMerge,
} from "./chat-format";

export const CLI_SESSION_ID_HEADER = "X-Dg-Session-Id";
export const CLI_SESSION_TOKEN_HEADER = "X-Dg-Session-Token";
export const CLI_GRANT_PREFIX_HEADER = "X-Dg-Grant-Prefix";
export const CLI_GRANT_TOKEN_HEADER = "X-Dg-Grant-Token";
export const OWNER_TOKEN_HEADER = "X-Dg-Owner-Token";
export const ASSET_FILENAME_HEADER = "X-Dg-Filename";

export type CliRecvRequest = {
	type: "cli-recv";
	block: boolean;
	timeoutMs?: number;
};

export type CliRecvResult =
	| {
			type: "cli-recv-result";
			outcome: "delivered";
			message: Record<string, unknown>;
	  }
	| { type: "cli-recv-result"; outcome: "empty" | "timeout" | "closed" };

export type CliAckRequest = { type: "cli-ack"; claimId: string };

export type CliSendRequest = { type: "cli-send"; body: string; to?: string };

export type CliProgressRequest = {
	type: "cli-progress";
	state: "running" | "awaiting-input";
};

/** Asks the daemon whether the question that waits now still needs its one desktop notice. */
export type CliNoticeClaimRequest = { type: "cli-notice-claim" };

/** Keeps the claim. A claim ends with its connection when this frame did not arrive. */
export type CliNoticeShownRequest = { type: "cli-notice-shown" };

export type CliNoticeClaimResult = { type: "cli-notice-claim-result"; notify: boolean };

export type CliManifestPublishRequest = {
	type: "cli-manifest-publish";
	commands: CommandEntry[];
	subagents?: string[];
};

export type CliOverwatchSetRequest = {
	type: "cli-overwatch-set";
} & OverwatchLaneUpdate;

export type CliOverwatchRemoveRequest = {
	type: "cli-overwatch-remove";
	chat: string;
};

export type CliOverwatchMergedRequest = {
	type: "cli-overwatch-merged";
} & Omit<OverwatchMerge, "at">;

export type CliOverwatchLaunchRequest = {
	type: "cli-overwatch-launch";
	goLive: string;
	goNoGo?: string;
};

export type CliOverwatchMutationResult = {
	type: "cli-overwatch-mutation-result";
	operation: "set" | "remove" | "merged" | "launch";
	board: OverwatchBoard;
};

export type CliOverwatchOpenRequest = { type: "cli-overwatch-open" };

export type CliOverwatchOpenResult = {
	type: "cli-overwatch-open-result";
};

export type CliOverwatchSnapshotRequest = { type: "cli-overwatch-snapshot" };

export type CliOverwatchSnapshotResult = {
	type: "cli-overwatch-snapshot-result";
	board: OverwatchBoard;
};

export type CliFrame =
	| RelayCliFrame<(typeof RELAY_FEATURES)[number]>
	| CredentialsCliRequest
	| CliRecvRequest
	| CliAckRequest
	| CliSendRequest
	| CliProgressRequest
	| CliNoticeClaimRequest
	| CliNoticeShownRequest
	| CliManifestPublishRequest
	| CliOverwatchSetRequest
	| CliOverwatchRemoveRequest
	| CliOverwatchMergedRequest
	| CliOverwatchLaunchRequest
	| CliOverwatchOpenRequest
	| CliOverwatchSnapshotRequest;

export type CliRequest =
	| CliFrame
	| Extract<ChatFrame, { type: "session-create" | "session-close" }>;
