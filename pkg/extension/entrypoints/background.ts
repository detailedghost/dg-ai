import { browser } from "wxt/browser";
import {
	createRemoteDevice,
	type DialogShimApi,
	registerAgentTabs,
	registerApprovals,
	registerDaemonLink,
	registerProto,
	registerRecording,
	registerRemoteDevice,
	registerTabGrouping,
	registerTourState,
	registerWebMcpScripts,
	syncDialogShim,
} from "@/lib/background";
import type { AgentTabsStorage } from "@/lib/background/agent-tabs";
import { registerSiteAllow } from "@/lib/background/site-allow-prompt";
import { pruneStaleRecordings } from "@/utils/recording-db";

export default defineBackground(() => {
	void pruneStaleRecordings();
	registerTabGrouping();
	registerTourState();
	registerProto();
	registerRecording();
	registerApprovals();
	registerWebMcpScripts();
	const link = registerDaemonLink();
	registerSiteAllow({ siteAllow: link.siteAllow, runtime: browser.runtime });
	registerRemoteDevice({
		device: createRemoteDevice({ session: browser.storage.session }),
		runtime: browser.runtime,
	});
	registerAgentTabs({
		busy: ({ sessionId }) => link.pending(sessionId).length > 0,
		onGroupGone: (sessionId) => link.lastTabClosed(sessionId),
		onAdopted: (tabId) =>
			void syncDialogShim({
				browserApi: browser as unknown as DialogShimApi,
				storage: browser.storage as unknown as AgentTabsStorage,
				tabId,
				regrouped: true,
			}).catch(() => undefined),
	});
});
