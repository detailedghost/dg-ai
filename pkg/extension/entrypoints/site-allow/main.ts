import { SITE_ALLOW_MSG, type SiteAllowRequest } from "@/lib/background/site-allow-prompt";
import { buildPromptPage, siteAllowView } from "@/lib/features/prompt-page";
import "@/lib/features/prompt.css";

const id = new URLSearchParams(location.search).get("id") ?? "";

async function show(): Promise<void> {
	const request = (await browser.runtime.sendMessage({ type: SITE_ALLOW_MSG.get, id })) as
		| SiteAllowRequest
		| undefined;
	const mount = document.getElementById("prompt");
	if (!request || !mount) {
		document.getElementById("gone")?.removeAttribute("hidden");
		return;
	}
	mount.append(
		buildPromptPage(document, siteAllowView(request), (answer) => {
			void browser.runtime.sendMessage({ type: SITE_ALLOW_MSG.answer, id, ...answer }).then(() => window.close());
		}),
	);
}

void show();
