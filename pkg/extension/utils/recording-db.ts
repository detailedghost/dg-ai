/**
 * IndexedDB store for pending demo recordings.
 *
 * Written by the offscreen document, read by the background service worker and
 * the review page — all three run under the extension origin and therefore share
 * this IndexedDB namespace. The video lives here as a `Blob`, so the bytes never
 * cross chrome.runtime.sendMessage; having to ship them as one base64 data URL is
 * what capped capture quality before.
 *
 * Entries are keyed by tabId and carry a `createdAt` timestamp so stale
 * recordings (older than 8 hours) can be pruned opportunistically.
 */

const DB_NAME = "dg-recordings";
const STORE = "recordings";
const DB_VERSION = 2;
const STALE_MS = 8 * 60 * 60 * 1000; // 8 hours

export type RecordingEntry = {
	tabId: number;
	takeId?: string;
	blob: Blob;
	slug: string;
	planMarkdown: string;
	createdAt: number;
	/** Set until the last PHI check let the take go. No reader gets such an entry. */
	unreleased?: true;
};

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, DB_VERSION);
		req.onupgradeneeded = (e) => {
			const db = (e.target as IDBOpenDBRequest).result;
			/**
			 * Recreate rather than migrate. v1 rows carried the video as a base64
			 * `dataUrl` string that no longer has a field to land in, and every row is
			 * an un-downloaded recording already discarded after 8 hours — so dropping
			 * them costs a user at most one pending review, not stored work.
			 */
			if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE);
			const store = db.createObjectStore(STORE, { keyPath: "tabId" });
			store.createIndex("createdAt", "createdAt");
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

function bindTxLifecycle(
	db: IDBDatabase,
	tx: IDBTransaction,
	reject: (err: unknown) => void,
	onComplete?: () => void,
): void {
	tx.oncomplete = () => {
		db.close();
		onComplete?.();
	};
	tx.onerror = () => {
		db.close();
		reject(tx.error);
	};
	tx.onabort = () => {
		db.close();
		reject(tx.error);
	};
}

export async function saveRecording(entry: RecordingEntry): Promise<void> {
	const db = await openDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, "readwrite");
		tx.objectStore(STORE).put(entry);
		bindTxLifecycle(db, tx, reject, resolve);
	});
}

export async function getRecording(
	tabId: number,
): Promise<RecordingEntry | undefined> {
	const db = await openDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, "readonly");
		const req = tx.objectStore(STORE).get(tabId);
		req.onsuccess = () => {
			const entry = req.result as RecordingEntry | undefined;
			resolve(entry?.unreleased ? undefined : entry);
		};
		req.onerror = () => reject(req.error);
		bindTxLifecycle(db, tx, reject);
	});
}

/**
 * Whether a recording is stored for `tabId`, without reading the video.
 *
 * `count()` on the key answers from the index alone, so a presence check never
 * materializes the Blob — which matters because callers ask this on paths that
 * only need to know whether the user still has something to act on.
 */
export async function hasRecording(tabId: number): Promise<boolean> {
	const db = await openDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, "readonly");
		const req = tx.objectStore(STORE).count(tabId);
		req.onsuccess = () => resolve(req.result > 0);
		req.onerror = () => reject(req.error);
		bindTxLifecycle(db, tx, reject);
	});
}

export async function removeRecording(tabId: number): Promise<void> {
	const db = await openDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, "readwrite");
		tx.objectStore(STORE).delete(tabId);
		bindTxLifecycle(db, tx, reject, resolve);
	});
}

/** Deletes the stored recording of the tab only when it belongs to this take. */
export async function removeTake(tabId: number, takeId: string | undefined): Promise<void> {
	const db = await openDb();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, "readwrite");
		const store = tx.objectStore(STORE);
		const req = store.get(tabId);
		req.onsuccess = () => {
			const entry = req.result as RecordingEntry | undefined;
			if (entry && entry.takeId === takeId) store.delete(tabId);
		};
		bindTxLifecycle(db, tx, reject, resolve);
	});
}

/** Rewrites the stored recording of the tab in one transaction. False when no video of this take is stored. */
async function rewriteTake(tabId: number, takeId: string | undefined, rewrite: (entry: RecordingEntry) => RecordingEntry): Promise<boolean> {
	const db = await openDb();
	return new Promise((resolve, reject) => {
		let found = false;
		const tx = db.transaction(STORE, "readwrite");
		const store = tx.objectStore(STORE);
		const req = store.get(tabId);
		req.onsuccess = () => {
			const entry = req.result as RecordingEntry | undefined;
			if (!entry || entry.takeId !== takeId) return;
			found = true;
			store.put(rewrite(entry));
		};
		bindTxLifecycle(db, tx, reject, () => resolve(found));
	});
}

/** Takes the hold off the stored recording of this take. The recording slot still keeps readers out until it is free. */
export const releaseTake = (tabId: number, takeId: string | undefined): Promise<boolean> => rewriteTake(tabId, takeId, ({ unreleased: _, ...readable }) => readable);

/** Puts the hold on the stored recording of this take. */
export const holdTake = (tabId: number, takeId: string | undefined): Promise<boolean> => rewriteTake(tabId, takeId, (entry) => ({ ...entry, unreleased: true }));

/** Delete all entries older than `maxAgeMs` (default 8 hours). */
export async function pruneStaleRecordings(maxAgeMs = STALE_MS): Promise<void> {
	const db = await openDb();
	const cutoff = Date.now() - maxAgeMs;
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE, "readwrite");
		const req = tx
			.objectStore(STORE)
			.index("createdAt")
			.openCursor(IDBKeyRange.upperBound(cutoff));
		req.onsuccess = (e) => {
			const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
			if (cursor) {
				cursor.delete();
				cursor.continue();
			}
		};
		bindTxLifecycle(db, tx, reject, resolve);
	});
}
