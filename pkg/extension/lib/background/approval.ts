import { describeError } from "@dg/common";
import { type AnswerScope, type GrantAnswer, parseGrantAnswer } from "./grant-store";
import { isOwnPageSender } from "./popup-sender";

/** sessionId ties the request to its agent session, so the request closes when that session ends; durations says Scope and Remember choices are offered at all; groupAvailable says this session for 30 days has a group key to keep it under; denyText is what the agent is told on a Deny, before any reason. */
export type ApprovalRequest = {
	title: string;
	origin: string;
	lines: string[];
	durations?: boolean;
	denyText?: string;
	groupAvailable?: boolean;
	sessionId?: string;
};
/** deny is a Deny click; closed is the approval window closed with no answer; unopened is a window that could not open. */
export type ApprovalAnswer = "allow" | "deny" | "closed" | "timeout" | "unopened";
/** remember (30 days) and scope hold only for an Allow on a request that offers durations; a deny may carry the person's reason. */
export type ApprovalChoice = { answer: ApprovalAnswer; remember: boolean; scope?: AnswerScope; reason?: string };

export const APPROVAL_TIMEOUT_MS = 60_000;
export const APPROVAL_PAGE = "/approve.html";
export const APPROVAL_MSG = {
	get: "dg-approval:get",
	answer: "dg-approval:answer",
} as const;

export type ApprovalWindows = {
	open(url: string): Promise<number | undefined>;
	close(windowId: number): Promise<void>;
	onRemoved(listener: (windowId: number) => void): void;
};

export type PopupWindowApi = {
	windows?: {
		create(props: { url: string; type: "popup"; width: number; height: number; focused: true }): Promise<{ id?: number }>;
		remove(windowId: number): Promise<unknown>;
		onRemoved?: { addListener(listener: (windowId: number) => void): void };
	};
};

export type PopupSize = { width: number; height: number };

const APPROVAL_POPUP: PopupSize = { width: 460, height: 560 };

/** Opens the extension's own prompt pages as focused popup windows. */
export function popupWindows(api: PopupWindowApi, { width, height }: PopupSize = APPROVAL_POPUP): ApprovalWindows {
	return {
		async open(url) {
			return (await api.windows?.create({ url, type: "popup", width, height, focused: true }))?.id;
		},
		async close(windowId) {
			await api.windows?.remove(windowId);
		},
		onRemoved: (listener) => api.windows?.onRemoved?.addListener(listener),
	};
}

type Pending = {
	request: ApprovalRequest;
	resolve(choice: ApprovalChoice): void;
	windowId?: number;
	timer: ReturnType<typeof setTimeout>;
};

/** Asks the person at the browser to allow one action; only a click in the extension's own window can allow it. */
export function createApprovals({
	windows,
	pageUrl,
	timeoutMs = APPROVAL_TIMEOUT_MS,
	newId = () => crypto.randomUUID(),
}: {
	windows: ApprovalWindows;
	pageUrl(path: string): string;
	timeoutMs?: number;
	newId?: () => string;
}) {
	const pending = new Map<string, Pending>();

	function settle(id: string, answer: ApprovalAnswer, given?: GrantAnswer): void {
		const entry = pending.get(id);
		if (!entry) return;
		pending.delete(id);
		clearTimeout(entry.timer);
		const durable = answer === "allow" && entry.request.durations === true && given !== undefined;
		entry.resolve({
			answer,
			remember: durable && given.remember === "30d",
			scope: durable ? given.scope : "session",
			...(answer === "deny" && given?.reason !== undefined ? { reason: given.reason } : {}),
		});
		if (entry.windowId !== undefined) void windows.close(entry.windowId).catch(() => undefined);
	}

	windows.onRemoved((windowId) => {
		for (const [id, entry] of pending) if (entry.windowId === windowId) settle(id, "closed");
	});

	function ask(request: ApprovalRequest): Promise<ApprovalChoice> {
		const id = newId();
		return new Promise<ApprovalChoice>((resolve) => {
			const entry: Pending = {
				request,
				resolve,
				timer: setTimeout(() => settle(id, "timeout"), timeoutMs),
			};
			pending.set(id, entry);
			windows
				.open(pageUrl(`${APPROVAL_PAGE}?id=${encodeURIComponent(id)}`))
				.then((windowId) => {
					if (windowId === undefined) settle(id, "unopened");
					else if (pending.get(id) === entry) entry.windowId = windowId;
					else void windows.close(windowId).catch(() => undefined);
				})
				.catch((error: unknown) => {
					console.warn("[dg-ai-extension] approval window failed", describeError(error));
					settle(id, "unopened");
				});
		});
	}

	return {
		ask,

		async request(request: ApprovalRequest): Promise<ApprovalAnswer> {
			return (await ask(request)).answer;
		},

		/** Closes the open requests of a session that ended. */
		closeSession(sessionId: string): void {
			for (const [id, entry] of [...pending]) if (entry.request.sessionId === sessionId) settle(id, "closed");
		},

		/** What the approval page shows; undefined once answered or expired. */
		show(id: string): ApprovalRequest | undefined {
			return pending.get(id)?.request;
		},

		answer(id: string, given: GrantAnswer): void {
			settle(id, given.choice === "allow" ? "allow" : "deny", given);
		},
	};
}

export type Approvals = ReturnType<typeof createApprovals>;

let shared: Approvals | undefined;

/** The one approval queue the background shares between pw --ext and the approval page. */
export function browserApprovals(): Approvals {
	shared ??= createApprovals({
		pageUrl: (path) => browser.runtime.getURL(path as never),
		windows: popupWindows(browser as unknown as PopupWindowApi),
	});
	return shared;
}

/** Closes the shared queue's open requests of an ended session; does nothing before the queue exists. */
export function closeApprovalSession(sessionId: string): void {
	shared?.closeSession(sessionId);
}

/** Answers the approval page: only the extension's own approval page may read or answer a request. */
export function registerApprovals(): void {
	const approvals = browserApprovals();
	const page = browser.runtime.getURL(APPROVAL_PAGE as never);
	browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
		const { type, id } = (message ?? {}) as { type?: unknown; id?: unknown };
		if (type !== APPROVAL_MSG.get && type !== APPROVAL_MSG.answer) return undefined;
		const fromPage = isOwnPageSender(sender, browser.runtime.id, page);
		if (!fromPage || typeof id !== "string") {
			sendResponse(undefined);
			return undefined;
		}
		if (type === APPROVAL_MSG.get) sendResponse(approvals.show(id));
		else {
			approvals.answer(id, parseGrantAnswer(message as Record<string, unknown>));
			sendResponse(true);
		}
		return undefined;
	});
}
