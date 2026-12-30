// The click of a notification as the service worker noted it (`service-worker.ts`), for a page that lost its message: one
// that was still loading, or was loaded again. Browser only.

import { CLICK_KEY, CLICK_TTL_MS, CLICKS_DB, CLICKS_STORE, UUID_PATTERN } from "./contract.ts";

/** Whether `session` is a session's id as Pi writes it. */
export const isSessionId = (session: unknown): session is string =>
	typeof session === "string" && new RegExp(UUID_PATTERN).test(session);

/**
 * Takes the noted click away and answers its session; `undefined` where there is none, or none to follow any more. It is
 * read and deleted in one transaction, so of all pages and calls only one ever gets it.
 */
export async function takeClick(): Promise<string | undefined> {
	const opened = Promise.withResolvers<unknown>();
	const opening = indexedDB.open(CLICKS_DB, 1);
	opening.onupgradeneeded = () => opening.result.createObjectStore(CLICKS_STORE);
	opening.onsuccess = opened.resolve;
	opening.onerror = () => opened.reject(opening.error);
	await opened.promise;
	const db = opening.result;
	try {
		const taken = Promise.withResolvers<unknown>();
		const taking = db.transaction(CLICKS_STORE, "readwrite");
		taking.oncomplete = taken.resolve;
		taking.onabort = () => taken.reject(taking.error);
		const clicks = taking.objectStore(CLICKS_STORE);
		const click: IDBRequest<{ readonly session?: unknown; readonly at?: unknown } | undefined> =
			clicks.get(CLICK_KEY);
		clicks.delete(CLICK_KEY);
		await taken.promise;
		const { session, at } = click.result ?? {};
		return isSessionId(session) && typeof at === "number" && Date.now() - at <= CLICK_TTL_MS ? session : undefined;
	} finally {
		db.close();
	}
}
