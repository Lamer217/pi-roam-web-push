// What the service worker script `/x/web-push/sw.js` shows and does with a push, its click and a dropped subscription:
// the real script in a `node:vm` sandbox, with a browser's `self` in the test's place.
import assert from "node:assert/strict";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import webPush from "web-push";
import { CLICK_KEY, CLICKS_DB, CLICKS_STORE, OPEN_SESSION, SUBSCRIPTION_CHANGED } from "../contract.ts";
import { TEST_PAYLOAD } from "../send.ts";
import { serviceWorker } from "../service-worker.ts";

const KEYS = webPush.generateVAPIDKeys();
const SESSION = "0b7f9a52-6f0e-4c0e-9d5e-3f1f4f6f2a10";
const BAD_SESSIONS = ["../../evil", "https://evil.example", 42, `${SESSION.toUpperCase()}-suffix`];

type Waited = { waitUntil(promise: Promise<unknown>): void };
type Listener = (event: Waited & Record<string, unknown>) => void;

type FakeWindow = {
	readonly frameType: string;
	readonly focused: boolean;
	readonly posted: unknown[];
	readonly focuses: number;
	postMessage(message: unknown): void;
	focus(): Promise<void>;
};

/** A client of the page, to which the worker posts and which it focuses. */
function windowAt({
	focused = false,
	frameType = "top-level",
}: {
	readonly focused?: boolean;
	readonly frameType?: string;
} = {}): FakeWindow {
	const posted: unknown[] = [];
	let focuses = 0;
	return {
		frameType,
		focused,
		posted,
		get focuses() {
			return focuses;
		},
		postMessage(message: unknown) {
			posted.push(structuredClone(message));
		},
		async focus() {
			focuses += 1;
		},
	};
}

/** A request or a transaction of a `clickStore`: its handlers, which the script sets, run a turn later. */
type Asked = { result?: unknown; error?: unknown } & Partial<
	Record<"onupgradeneeded" | "onsuccess" | "onerror" | "oncomplete" | "onabort", () => void>
>;

/** An `indexedDB` of the browser with nothing in it: `kept` holds what a completed transaction wrote, by its place. */
function clickStore() {
	const kept = new Map<string, unknown>();
	const stores = new Set<string>();
	const indexedDB = {
		open(name: string) {
			const opening: Asked = {
				result: {
					createObjectStore: (store: string) => stores.add(store),
					transaction(store: string, mode: string) {
						assert.ok(stores.has(store));
						assert.equal(mode, "readwrite");
						const writing: Asked & { objectStore?: unknown } = {};
						writing.objectStore = () => ({
							put(value: unknown, key: string) {
								const written = structuredClone(value);
								setImmediate(() => {
									kept.set(`${name}/${store}/${key}`, written);
									writing.oncomplete?.();
								});
							},
						});
						return writing;
					},
					close() {},
				},
			};
			setImmediate(() => {
				opening.onupgradeneeded?.();
				opening.onsuccess?.();
			});
			return opening;
		},
	};
	return { kept, indexedDB };
}

/** The script with its browser's `self` and `indexedDB`, if any, and the ways to fire an event and read what it did. */
function worker(publicKey: string, indexedDB?: { open(name: string): unknown }) {
	const listeners = new Map<string, Listener>();
	const shown: { readonly title: unknown; readonly options: unknown }[] = [];
	const opened: string[] = [];
	const subscribeOptions: unknown[] = [];
	let windows: FakeWindow[] = [];
	let subscription: unknown = null;
	let closed = 0;

	const fire = async (type: string, event: Record<string, unknown>) => {
		const pending: Promise<unknown>[] = [];
		const listener = listeners.get(type);
		assert.ok(listener, `the script listens for ${type}`);
		listener({
			...event,
			waitUntil: (promise) => {
				pending.push(promise);
			},
		});
		await Promise.all(pending);
	};

	const self = {
		addEventListener(type: string, listener: Listener) {
			listeners.set(type, listener);
		},
		skipWaiting: async () => {},
		clients: {
			matchAll: async () => windows,
			openWindow: async (url: string) => {
				opened.push(url);
			},
		},
		registration: {
			showNotification: async (title: string, options: unknown) => {
				shown.push({ title, options: structuredClone(options) });
			},
			pushManager: {
				getSubscription: async () => subscription,
				subscribe: async (options: unknown) => {
					subscribeOptions.push(structuredClone(options));
					return {};
				},
			},
		},
	};

	runInNewContext(serviceWorker(publicKey), {
		self,
		atob,
		Uint8Array,
		RegExp,
		...(indexedDB === undefined ? {} : { indexedDB }),
	});

	return {
		shown,
		opened,
		subscribeOptions,
		openWindows(clients: FakeWindow[]) {
			windows = clients;
		},
		setSubscription(value: unknown) {
			subscription = value;
		},
		get closed() {
			return closed;
		},
		push(data: { json(): unknown }) {
			return fire("push", { data });
		},
		click(data?: unknown) {
			return fire("notificationclick", {
				notification: {
					data,
					close: () => {
						closed += 1;
					},
				},
			});
		},
		subscriptionChange() {
			return fire("pushsubscriptionchange", {});
		},
	};
}

it("shows a session alert with its tag, renotify and session", async () => {
	const sw = worker(KEYS.publicKey);
	await sw.push({ json: () => ({ title: "Fix login", body: "Finished", session: SESSION }) });
	assert.deepEqual(sw.shown, [
		{
			title: "Fix login",
			options: {
				body: "Finished",
				tag: `web-push.session:${SESSION}`,
				renotify: true,
				data: { session: SESSION },
			},
		},
	]);
});

it("shows no data and the test tag when the session is not a UUID", async () => {
	for (const session of BAD_SESSIONS) {
		const sw = worker(KEYS.publicKey);
		await sw.push({
			json: () => ({ title: "Pi Roam", body: "Finished", session, url: "https://evil.example/alert" }),
		});
		assert.deepEqual(
			sw.shown,
			[{ title: "Pi Roam", options: { body: "Finished", tag: "web-push.test" } }],
			String(session),
		);
	}
});

it("ignores a url in a push and still uses its session", async () => {
	const sw = worker(KEYS.publicKey);
	await sw.push({
		json: () => ({
			title: "Fix login",
			body: "Finished",
			session: SESSION,
			url: "https://evil.example/alert",
		}),
	});
	assert.deepEqual(sw.shown, [
		{
			title: "Fix login",
			options: {
				body: "Finished",
				tag: `web-push.session:${SESSION}`,
				renotify: true,
				data: { session: SESSION },
			},
		},
	]);
});

it("shows Pi Roam when the push data cannot be read", async () => {
	const sw = worker(KEYS.publicKey);
	await sw.push({
		json: () => {
			throw new SyntaxError("not JSON");
		},
	});
	assert.deepEqual(sw.shown, [{ title: "Pi Roam", options: { body: "", tag: "web-push.test" } }]);
});

it("shows the test payload as the test notification", async () => {
	const sw = worker(KEYS.publicKey);
	const payload: unknown = JSON.parse(TEST_PAYLOAD);
	await sw.push({ json: () => payload });
	assert.deepEqual(sw.shown, [
		{
			title: "Pi Roam",
			options: { body: "Test notification: Web Push works on this device.", tag: "web-push.test" },
		},
	]);
});

it("clicks a session alert into the focused top-level window", async () => {
	const sw = worker(KEYS.publicKey);
	const unfocused = windowAt();
	const focused = windowAt({ focused: true });
	const frame = windowAt({ focused: true, frameType: "nested" });
	sw.openWindows([unfocused, focused, frame]);
	await sw.click({ session: SESSION });
	assert.equal(sw.closed, 1);
	assert.deepEqual(focused.posted, [{ type: OPEN_SESSION, session: SESSION }]);
	assert.deepEqual(unfocused.posted, []);
	assert.deepEqual(frame.posted, []);
	assert.equal(focused.focuses, 1);
	assert.equal(unfocused.focuses, 0);
	assert.equal(frame.focuses, 0);
	assert.deepEqual(sw.opened, []);
});

it("notes a session's click before it posts it to a window", async () => {
	const { kept, indexedDB } = clickStore();
	const sw = worker(KEYS.publicKey, indexedDB);
	const pi = windowAt();
	const { postMessage } = pi;
	let atPost: unknown;
	pi.postMessage = (message) => {
		atPost = Object.fromEntries(kept);
		postMessage(message);
	};
	sw.openWindows([pi]);
	const before = Date.now();
	await sw.click({ session: SESSION });
	const place = `${CLICKS_DB}/${CLICKS_STORE}/${CLICK_KEY}`;
	const { at } = kept.get(place) as { readonly at: number };
	assert.ok(before <= at && at <= Date.now());
	assert.deepEqual(atPost, { [place]: { session: SESSION, at } });
	assert.deepEqual(pi.posted, [{ type: OPEN_SESSION, session: SESSION }]);
	assert.equal(pi.focuses, 1);
});

it("notes no click that opens a window, and none of a test notification", async () => {
	const { kept, indexedDB } = clickStore();
	const sw = worker(KEYS.publicKey, indexedDB);
	await sw.click({ session: SESSION });
	assert.deepEqual(sw.opened, [`/at/w/${SESSION}?app=pi.coding.app`]);
	const pi = windowAt();
	sw.openWindows([pi]);
	await sw.click(undefined);
	assert.equal(pi.focuses, 1);
	assert.deepEqual([...kept], []);
});

it("posts a click and focuses the window also where it can't be noted", async () => {
	const refusing: Asked = { error: new Error("no storage") };
	for (const open of [
		() => {
			throw new Error("no storage");
		},
		() => {
			setImmediate(() => refusing.onerror?.());
			return refusing;
		},
	]) {
		const sw = worker(KEYS.publicKey, { open });
		const pi = windowAt();
		sw.openWindows([pi]);
		await sw.click({ session: SESSION });
		assert.deepEqual(pi.posted, [{ type: OPEN_SESSION, session: SESSION }]);
		assert.equal(pi.focuses, 1);
	}
});

it("does not count a nested frame as a window", async () => {
	const sw = worker(KEYS.publicKey);
	const frame = windowAt({ focused: true, frameType: "nested" });
	sw.openWindows([frame]);
	await sw.click({ session: SESSION });
	assert.equal(sw.closed, 1);
	assert.deepEqual(sw.opened, [`/at/w/${SESSION}?app=pi.coding.app`]);
	assert.deepEqual(frame.posted, []);
	assert.equal(frame.focuses, 0);
});

it("opens the session's page when no window is open", async () => {
	const sw = worker(KEYS.publicKey);
	sw.openWindows([]);
	await sw.click({ session: SESSION });
	assert.equal(sw.closed, 1);
	assert.deepEqual(sw.opened, [`/at/w/${SESSION}?app=pi.coding.app`]);
});

it("focuses an open window on a test click without posting or opening", async () => {
	const sw = worker(KEYS.publicKey);
	const pi = windowAt();
	sw.openWindows([pi]);
	await sw.click(undefined);
	assert.equal(sw.closed, 1);
	assert.deepEqual(pi.posted, []);
	assert.equal(pi.focuses, 1);
	assert.deepEqual(sw.opened, []);
});

it("opens the root when a test click has no window", async () => {
	const sw = worker(KEYS.publicKey);
	sw.openWindows([]);
	await sw.click(undefined);
	assert.equal(sw.closed, 1);
	assert.deepEqual(sw.opened, ["/"]);
});

it("opens the root when a notification's session is not a UUID", async () => {
	for (const session of BAD_SESSIONS) {
		const sw = worker(KEYS.publicKey);
		sw.openWindows([]);
		await sw.click({ session });
		assert.equal(sw.closed, 1);
		assert.deepEqual(sw.opened, ["/"], String(session));
	}
});

it("subscribes with the server's key when the browser has no subscription", async () => {
	const sw = worker(KEYS.publicKey);
	sw.setSubscription(null);
	const pi = windowAt();
	const frame = windowAt({ frameType: "nested" });
	sw.openWindows([pi, frame]);
	await sw.subscriptionChange();
	const key = new Uint8Array(Buffer.from(KEYS.publicKey, "base64url"));
	assert.equal(key.length, 65);
	assert.equal(key[0], 0x04);
	assert.deepEqual(sw.subscribeOptions, [{ userVisibleOnly: true, applicationServerKey: key }]);
	assert.deepEqual(pi.posted, [{ type: SUBSCRIPTION_CHANGED }]);
	assert.deepEqual(frame.posted, []);
});

it("keeps a remaining subscription and tells the open windows it changed", async () => {
	const sw = worker(KEYS.publicKey);
	sw.setSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/kept" });
	const pi = windowAt();
	sw.openWindows([pi]);
	await sw.subscriptionChange();
	assert.deepEqual(sw.subscribeOptions, []);
	assert.deepEqual(pi.posted, [{ type: SUBSCRIPTION_CHANGED }]);
});
