// The plugin's service worker, as the script `/x/web-push/sw.js` serves. Its scope holds no page, so it takes no fetch and
// leaves Pi's own worker at `/` alone: it only shows a push and answers its click.

export const SERVICE_WORKER = `self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => {
	let shown = {};
	try {
		shown = event.data.json();
	} catch {
		// A push without readable data still has to show something: browsers end a subscription that shows nothing.
	}
	const title = typeof shown?.title === "string" ? shown.title : "Pi Roam";
	const body = typeof shown?.body === "string" ? shown.body : "";
	event.waitUntil(self.registration.showNotification(title, { body, tag: "web-push.test" }));
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil(
		(async () => {
			// Only windows of this origin are listed. A frame inside one is not a window to focus.
			const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
			const pi = windows.find((client) => client.frameType === "top-level");
			await (pi === undefined ? self.clients.openWindow("/") : pi.focus());
		})(),
	);
});
`;
