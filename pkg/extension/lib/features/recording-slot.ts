import { getRecording, type RecordingEntry } from "@/utils/recording-db";

export const ACTIVE_KEY = "demo_active_recording";

export type ActiveRecording = {
	tabId: number;
	hideBody: boolean;
	takeId?: string;
};

export async function getActive(): Promise<ActiveRecording | undefined> {
	const got = await chrome.storage.local.get(ACTIVE_KEY);
	return got[ACTIVE_KEY] as ActiveRecording | undefined;
}

/** The stored recording of the tab for a person to see or save. A take that still holds the recording slot is not decided, so nobody gets it. */
export async function openableRecording(tabId: number): Promise<RecordingEntry | undefined> {
	const entry = await getRecording(tabId);
	const active = await getActive();
	return active?.tabId === tabId && active.takeId === entry?.takeId ? undefined : entry;
}
