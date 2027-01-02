import { CHAT_PROTOCOL_VERSION } from "@dg/common";
import type { WslNetworkingMode } from "@dg/common/node";
import type { SessionRegistry } from "../session/registry";
import { describeKeySource, describeUserVersion } from "../utils/key-source";

export const DG_DAEMON_PACKAGE_VERSION = "10.17.1";

export type StatusReport = {
	daemon: "dg-daemon";
	version: string;
	instanceId: string;
	boundPort: number;
	keySource: string;
	lastError: string | null;
	wslNetworkingMode: WslNetworkingMode | "n/a";
	sessionCount: number;
	versions: {
		package: string;
		protocol: number;
		userVersion: number;
		extension: string | null;
	};
};

export type StatusDeps = {
	instanceId: string;
	boundPort: number;
	registry: SessionRegistry;
	wslNetworkingMode: WslNetworkingMode | "n/a";
	getLastError(): string | null;
	getExtensionVersion(): string | null;
};

export function renderStatus(deps: StatusDeps): StatusReport {
	return {
		daemon: "dg-daemon",
		version: DG_DAEMON_PACKAGE_VERSION,
		instanceId: deps.instanceId,
		boundPort: deps.boundPort,
		keySource: describeKeySource(),
		lastError: deps.getLastError(),
		wslNetworkingMode: deps.wslNetworkingMode,
		sessionCount: deps.registry.activeCount(),
		versions: {
			package: DG_DAEMON_PACKAGE_VERSION,
			protocol: CHAT_PROTOCOL_VERSION,
			userVersion: describeUserVersion(),
			extension: deps.getExtensionVersion(),
		},
	};
}
