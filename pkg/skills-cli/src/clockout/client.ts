import { DgCliError } from "@dg/common";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ClockifyUser = { id: string; activeWorkspace: string };
export type ClockifyEntry = {
	id: string;
	description?: string | null;
	projectId?: string | null;
	taskId?: string | null;
	timeInterval: { start: string; end: string | null };
};
export type ClockifyProject = { id: string; name: string; billable?: boolean };
export type ClockifyTask = { id: string; name: string };
export type ApprovalDetail = {
	approvalRequest: { owner: { userId: string }; dateRange: { start: string }; status: { state: string } };
};
export type NewEntry = { start: string; end: string; projectId: string; billable: boolean; taskId?: string; description?: string };
export type SubmitBody = { period: "WEEKLY"; periodStart: string };

export class ClockifyError extends DgCliError {
	readonly status: number | undefined;

	constructor(message: string, status?: number) {
		super(message);
		this.name = "ClockifyError";
		this.status = status;
	}
}

export type ClientOptions = {
	baseUrl: string;
	apiKey: string;
	fetch?: FetchLike;
	timeoutMs?: number;
	retries?: number;
	retryDelayMs?: number;
};

const PAGE_SIZE = 200;
const MAX_PAGES = 100;

export function createClient(options: ClientOptions) {
	const { baseUrl, apiKey, timeoutMs = 15_000, retries = 2, retryDelayMs = 250 } = options;
	if (new URL(baseUrl).protocol !== "https:") throw new ClockifyError("Clockify base URL must use https");
	const send = options.fetch ?? ((url, init) => fetch(url, init));

	async function request(method: "GET" | "POST", template: string, path: string, query?: Record<string, string>, body?: unknown): Promise<unknown> {
		const url = `${baseUrl}${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
		const attempts = method === "GET" ? retries + 1 : 1;
		for (let attempt = 1; ; attempt++) {
			let response: Response | undefined;
			let text: string | undefined;
			try {
				response = await send(url, {
					method,
					redirect: "error",
					signal: AbortSignal.timeout(timeoutMs),
					headers: {
						"X-Api-Key": apiKey,
						Accept: "application/json",
						...(body === undefined ? {} : { "Content-Type": "application/json" }),
					},
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				});
				if (response.ok) text = await response.text();
			} catch {
				response = undefined;
			}
			if (response?.ok && text !== undefined) {
				if (text.trim() === "") return undefined;
				try {
					return JSON.parse(text);
				} catch {
					throw new ClockifyError(`Clockify ${method} ${template} returned a body that is not JSON`, response.status);
				}
			}
			const status = response?.status;
			const transient = status === undefined || status === 429 || status >= 500;
			if (method === "GET" && transient && attempt < attempts) {
				await Bun.sleep(retryDelayMs * attempt);
				continue;
			}
			throw new ClockifyError(`Clockify ${method} ${template} failed with ${status === undefined ? "a network error" : `status ${status}`}`, status);
		}
	}

	async function paged<T>(template: string, path: string, query: Record<string, string> = {}): Promise<T[]> {
		const items: T[] = [];
		for (let page = 1; page <= MAX_PAGES; page++) {
			const batch = await request("GET", template, path, { ...query, page: String(page), "page-size": String(PAGE_SIZE) });
			if (!Array.isArray(batch)) throw new ClockifyError(`Clockify GET ${template} returned an unexpected body`);
			items.push(...(batch as T[]));
			if (batch.length < PAGE_SIZE) return items;
		}
		throw new ClockifyError(`Clockify GET ${template} returned more than ${MAX_PAGES} pages`);
	}

	const id = encodeURIComponent;

	return {
		async getUser(): Promise<ClockifyUser> {
			const user = (await request("GET", "/user", "/user")) as Partial<ClockifyUser> | null;
			if (typeof user?.id !== "string" || typeof user.activeWorkspace !== "string")
				throw new ClockifyError("Clockify GET /user returned an unexpected body");
			return { id: user.id, activeWorkspace: user.activeWorkspace };
		},
		listTimeEntries: (workspace: string, user: string, range: { start: string; end: string }) =>
			paged<ClockifyEntry>("/workspaces/:id/user/:id/time-entries", `/workspaces/${id(workspace)}/user/${id(user)}/time-entries`, {
				...range,
				hydrated: "false",
			}),
		listRunningEntries: (workspace: string, user: string) =>
			paged<ClockifyEntry>("/workspaces/:id/user/:id/time-entries", `/workspaces/${id(workspace)}/user/${id(user)}/time-entries`, {
				"in-progress": "true",
			}),
		listProjects: (workspace: string) =>
			paged<ClockifyProject>("/workspaces/:id/projects", `/workspaces/${id(workspace)}/projects`, { archived: "false" }),
		listTasks: (workspace: string, project: string) =>
			paged<ClockifyTask>("/workspaces/:id/projects/:id/tasks", `/workspaces/${id(workspace)}/projects/${id(project)}/tasks`, {
				"is-active": "true",
			}),
		listApprovalRequests: (workspace: string, status: "PENDING" | "APPROVED") =>
			paged<ApprovalDetail>("/workspaces/:id/approval-requests", `/workspaces/${id(workspace)}/approval-requests`, { status }),
		createTimeEntry: (workspace: string, entry: NewEntry) =>
			request("POST", "/workspaces/:id/time-entries", `/workspaces/${id(workspace)}/time-entries`, undefined, entry),
		submitTimesheet: (workspace: string, body: SubmitBody) =>
			request("POST", "/workspaces/:id/approval-requests/TIMESHEET", `/workspaces/${id(workspace)}/approval-requests/TIMESHEET`, undefined, body),
	};
}

export type ClockifyClient = ReturnType<typeof createClient>;
