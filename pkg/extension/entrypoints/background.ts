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
import { pinSessionStorage, registerPhiAllowance } from "@/lib/background/phi-allowance";
import { registerPhiIndicator } from "@/lib/background/phi-indicator";
import { registerSiteAllow } from "@/lib/background/site-allow-prompt";
import { pruneStaleRecordings } from "@/utils/recording-db";

export default defineBackground(() => {
	void pinSessionStorage(browser.storage as never).catch(() => undefined);
	void pruneStaleRecordings();
	registerTabGrouping();
	registerTourState();
	registerApprovals();
	registerWebMcpScripts();
	const link = registerDaemonLink();
	registerProto({ gate: link.phiGate });
	registerRecording(link.phiGate);
	registerSiteAllow({ siteAllow: link.siteAllow, runtime: browser.runtime });
	registerPhiIndicator({ api: browser as never, allowances: link.allowances });
	registerPhiAllowance({
		runtime: browser.runtime,
		allowances: link.allowances,
		gate: link.phiGate,
		tabUrl: async (tabId) => (await browser.tabs.get(tabId).catch(() => undefined))?.url,
	});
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
