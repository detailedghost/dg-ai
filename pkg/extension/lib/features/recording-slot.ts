import { getRecording, type RecordingEntry } from "@/utils/recording-db";

export const ACTIVE_KEY = "demo_active_recording";

export type ActiveRecording = {
	tabId: number;
	hideBody: boolean;
	takeId?: string;
};

/** In storage.local: the id of the take whose stored video a person may open, or an object while its release is not settled. */
export const letGoKey = (tabId: number): string => `demo_let_go:${tabId}`;

export async function getActive(): Promise<ActiveRecording | undefined> {
	const got = await chrome.storage.local.get(ACTIVE_KEY);
	return (got[ACTIVE_KEY] as ActiveRecording | null | undefined) ?? undefined;
}

/** Names the active take as not settled. No reader opens it, and it keeps the recording slot. */
export const beginRelease = ({ tabId, takeId }: ActiveRecording): Promise<void> => chrome.storage.local.set({ [letGoKey(tabId)]: { unsettled: takeId } });

/** Settles the release: lets a person open the video of the active take, and frees the recording slot, in one write. */
export const letGo = ({ tabId, takeId }: ActiveRecording): Promise<void> => chrome.storage.local.set({ [letGoKey(tabId)]: takeId, [ACTIVE_KEY]: null });

export const forgetLetGo = (tabId: number): Promise<void> => chrome.storage.local.remove(letGoKey(tabId));

/** The take of this tab whose release is settled in the storage. */
export async function letGoTake(tabId: number): Promise<string | undefined> {
	const key = letGoKey(tabId);
	const takeId = (await chrome.storage.local.get(key))[key];
	return typeof takeId === "string" ? takeId : undefined;
}

/** The stored recording of the tab for a person to see or save. openTake asks the background, which answers after its last PHI check. */
export async function openableRecording(tabId: number, openTake: (tabId: number) => Promise<string | undefined>): Promise<RecordingEntry | undefined> {
	const takeId = await openTake(tabId);
	const entry = takeId === undefined ? undefined : await getRecording(tabId);
	return entry?.takeId === takeId ? entry : undefined;
}
