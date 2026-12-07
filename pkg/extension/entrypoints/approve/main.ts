import { APPROVAL_MSG, type ApprovalRequest } from "@/lib/background/approval";
import { approvalView, buildPromptPage } from "@/lib/features/prompt-page";
import "@/lib/features/prompt.css";

const id = new URLSearchParams(location.search).get("id") ?? "";

async function show(): Promise<void> {
	const request = (await browser.runtime.sendMessage({ type: APPROVAL_MSG.get, id })) as
		| ApprovalRequest
		| undefined;
	const mount = document.getElementById("prompt");
	if (!request || !mount) {
		document.getElementById("gone")?.removeAttribute("hidden");
		return;
	}
	mount.append(
		buildPromptPage(document, approvalView(request), (answer) => {
			void browser.runtime.sendMessage({ type: APPROVAL_MSG.answer, id, ...answer }).then(() => window.close());
		}),
	);
}

void show();
