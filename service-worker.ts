// The plugin's service worker, as the script `/x/web-push/sw.js` serves. Its scope holds no page, so it takes no fetch and
// leaves Pi's own worker at `/` alone: it shows a push, answers its click and keeps the subscription alive.
//
// Of a push it takes a title, a line and a session's id; an address it makes itself, naming the coding app (as
// `sessionPath` does), so no payload leads anywhere else. A click on an open Pi goes there inside the page, which keeps
// its drafts: the page's plugin moves it (`page-hold.tsx`). The click is noted first (`CLICKS_DB`), as a page still
// loading loses the message.

import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { CLICK_KEY, CLICKS_DB, CLICKS_STORE, OPEN_SESSION, SUBSCRIPTION_CHANGED, UUID_PATTERN } from "./contract.ts";

/** The script, subscribing with the server's VAPID `publicKey` (base64url) where the browser dropped a subscription. */
export const serviceWorker = (publicKey: string): string => `const PUBLIC_KEY = ${JSON.stringify(publicKey)};
const SESSION = new RegExp(${JSON.stringify(UUID_PATTERN)});
const CODING_APP = ${JSON.stringify(CodingApp)};

const sessionOf = (data) =>
	typeof data?.session === "string" && SESSION.test(data.session) ? data.session : undefined;

// Only windows of this origin are listed. A frame inside one is no window of its own.
const windows = async () =>
	(await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
		(client) => client.frameType === "top-level",
	);

// Resolves once the note is there for every page, or can't be made: the page may still get the message then.
const noteClick = async (session) => {
	if (typeof indexedDB === "undefined") return;
	try {
		const opened = Promise.withResolvers();
		const opening = indexedDB.open(${JSON.stringify(CLICKS_DB)}, 1);
		opening.onupgradeneeded = () => opening.result.createObjectStore(${JSON.stringify(CLICKS_STORE)});
		opening.onsuccess = opened.resolve;
		opening.onerror = () => opened.reject(opening.error);
		await opened.promise;
		const db = opening.result;
		try {
			const noted = Promise.withResolvers();
			const noting = db.transaction(${JSON.stringify(CLICKS_STORE)}, "readwrite");
			noting.oncomplete = noted.resolve;
			noting.onabort = () => noted.reject(noting.error);
			noting.objectStore(${JSON.stringify(CLICKS_STORE)}).put({ session, at: Date.now() }, ${JSON.stringify(CLICK_KEY)});
			await noted.promise;
		} finally {
			db.close();
		}
	} catch {}
};

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
	let shown = {};
	try {
		shown = event.data.json();
	} catch {
		// A push without readable data still has to show something: browsers end a subscription that shows nothing.
	}
	const title = typeof shown?.title === "string" ? shown.title : "Pi Roam";
	const body = typeof shown?.body === "string" ? shown.body : "";
	const session = sessionOf(shown);
	event.waitUntil(
		self.registration.showNotification(
			title,
			session === undefined
				? { body, tag: "web-push.test" }
				: { body, tag: "web-push.session:" + session, renotify: true, data: { session } },
		),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const session = sessionOf(event.notification.data);
	event.waitUntil(
		(async () => {
			const open = await windows();
			const pi = open.find((client) => client.focused) ?? open[0];
			if (pi === undefined) {
				await self.clients.openWindow(session === undefined ? "/" : "/at/w/" + session + "?app=" + CODING_APP);
				return;
			}
			if (session !== undefined) {
				await noteClick(session);
				pi.postMessage({ type: ${JSON.stringify(OPEN_SESSION)}, session });
			}
			await pi.focus();
		})(),
	);
});

self.addEventListener("pushsubscriptionchange", (event) => {
	event.waitUntil(
		(async () => {
			const push = self.registration.pushManager;
			if ((await push.getSubscription()) === null) {
				const text = atob(PUBLIC_KEY.replaceAll("-", "+").replaceAll("_", "/"));
				const applicationServerKey = Uint8Array.from(text, (char) => char.charCodeAt(0));
				await push.subscribe({ userVisibleOnly: true, applicationServerKey });
			}
			// Only a page is signed in: it tells the server, now or when Pi is opened next.
			for (const client of await windows()) client.postMessage({ type: ${JSON.stringify(SUBSCRIPTION_CHANGED)} });
		})(),
	);
});
`;
