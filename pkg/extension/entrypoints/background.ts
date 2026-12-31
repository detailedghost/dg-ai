import { browser } from "wxt/browser";
import {
	createRemoteDevice,
	registerAgentTabs,
	registerApprovals,
	registerDaemonLink,
	registerProto,
	registerRecording,
	registerRemoteDevice,
	registerTabGrouping,
	registerTourState,
	registerWebMcpScripts,
} from "@/lib/background";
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
		onAdopted: (tabId) => link.tabAdopted(tabId),
	});
});
