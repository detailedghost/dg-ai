import { startOutlookCalendarPlugin } from "@/lib/features/webmcp-outlook/plugin";

/** The Outlook calendar built-in Web MCP plugin; the background registers it with the built-in's matches only while it is enabled. */
export default defineContentScript({
	registration: "runtime",
	exclude: ["firefox"],
	runAt: "document_start",
	world: "MAIN",
	main() {
		startOutlookCalendarPlugin(window);
	},
});
