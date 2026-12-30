import { getRecording, type RecordingEntry } from "@/utils/recording-db";

export const ACTIVE_KEY = "demo_active_recording";

export type ActiveRecording = {
	tabId: number;
	hideBody: boolean;
	takeId?: string;
};

/** In storage.local: the id of the take whose stored video a person may open. */
export const letGoKey = (tabId: number): string => `demo_let_go:${tabId}`;

export async function getActive(): Promise<ActiveRecording | undefined> {
	const got = await chrome.storage.local.get(ACTIVE_KEY);
	return (got[ACTIVE_KEY] as ActiveRecording | null | undefined) ?? undefined;
}

/** Lets a person open the video of the active take, and frees the recording slot, in one write. */
export const letGo = ({ tabId, takeId }: ActiveRecording): Promise<void> => chrome.storage.local.set({ [letGoKey(tabId)]: takeId, [ACTIVE_KEY]: null });

export const forgetLetGo = (tabId: number): Promise<void> => chrome.storage.local.remove(letGoKey(tabId));

/** The stored recording of the tab for a person to see or save. Only the last PHI check of a take names it here, so a take that is refused, or not decided, never opens. */
export async function openableRecording(tabId: number): Promise<RecordingEntry | undefined> {
	const key = letGoKey(tabId);
	const takeId = (await chrome.storage.local.get(key))[key];
	const entry = await getRecording(tabId);
	return typeof takeId === "string" && entry?.takeId === takeId ? entry : undefined;
}
