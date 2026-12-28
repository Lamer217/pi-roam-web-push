// This browser's half: its id, its permission, the plugin's own service worker and push subscription, and the requests to
// the plugin's routes. Browser only. Pi's own worker at `/` is never touched: every lookup checks the scope, as the
// browser answers the nearest registration, Pi's, where the plugin has none.

import { type Context, invalid, PAGE_SIGN_IN_STORAGE, type PersonId } from "@earendil-works/pi-roam/v1";
import {
	type DeviceSettings,
	type PushStatus,
	SETTINGS_PATH,
	STATUS_PATH,
	SUBSCRIBE_PATH,
	TEST_PATH,
	UNSUBSCRIBE_PATH,
	VIEWING_PATH,
	type ViewingBody,
	WORKER_PATH,
	WORKER_SCOPE,
} from "./contract.ts";
import { messages } from "./messages.ts";
import type { DeviceFacts } from "./state.ts";

/** Where this browser keeps its device id. */
const DEVICE_STORAGE = "web-push.device";

/** Where this browser keeps the endpoint it last told the server of, or looked at, for a person (`syncDevice`). */
const syncedStorage = (person: PersonId) => `web-push.synced.${person}`;

/** What the page shows: the facts its state is made of, and the server's status (none where push is unsupported). */
export type DeviceView = { readonly facts: DeviceFacts; readonly status: PushStatus | undefined };

/** Reads the browser's and the server's word on this device. */
export async function readDevice(ctx: Context): Promise<DeviceView> {
	const supported = isSupported();
	if (!supported) {
		const facts = { supported, permission: "default", browserSubscribed: false, serverSubscribed: false } as const;
		return { facts, status: undefined };
	}
	const [status, subscription] = await Promise.all([
		asked(`${STATUS_PATH}?device=${deviceId()}`, undefined, ctx.abortSignal),
		ownRegistration().then((registration) => registration?.pushManager.getSubscription()),
	]);
	return {
		facts: {
			supported,
			permission: Notification.permission,
			browserSubscribed: subscription != null,
			serverSubscribed: status.subscribed,
		},
		status,
	};
}

const isSupported = () =>
	window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/**
 * Tells the server of a subscription the browser changed by itself, also while no page was open, and takes this version's
 * service worker. Only for a device `person` enabled: one another person enabled in this browser stays theirs alone. A
 * subscription looked at once is asked about no more, so one the push service dropped is not brought back.
 */
export async function syncDevice(person: PersonId, signal: AbortSignal): Promise<void> {
	if (!isSupported() || Notification.permission !== "granted") return;
	const registration = await ownRegistration();
	const subscription = await registration?.pushManager.getSubscription();
	if (registration === undefined || subscription == null) return;
	await registration.update();
	const synced = syncedStorage(person);
	if (localStorage.getItem(synced) === subscription.endpoint) return;
	const status = await asked(`${STATUS_PATH}?device=${deviceId()}`, undefined, signal);
	const enabled = status.subscribed || status.lastError !== null;
	if (enabled && sameBytes(subscription.options.applicationServerKey, bytesOf(status.publicKey)))
		await asked(SUBSCRIBE_PATH, { device: deviceId(), subscription: subscription.toJSON() }, signal);
	localStorage.setItem(synced, subscription.endpoint);
}

/** Sets which alerts this device takes. */
export async function setAlerts(settings: DeviceSettings, ctx: Context): Promise<void> {
	await asked(SETTINGS_PATH, { device: deviceId(), ...settings }, ctx.abortSignal);
}

/** Says whether a view of a session is in sight, also as the page goes away. One that gets lost is followed by the next. */
export function sayViewing(viewing: ViewingBody): void {
	void fetch(VIEWING_PATH, { ...requestOf(viewing), keepalive: true }).catch(() => {});
}

/** Subscribes this browser and tells the server. Call it from the press itself: the permission prompt needs it. */
export async function enableDevice(person: PersonId, ctx: Context): Promise<void> {
	const permission = await Notification.requestPermission();
	if (permission !== "granted") {
		const message = messages.message(permission === "denied" ? "permissionDenied" : "permissionDismissed");
		throw invalid("args", `web-push: the notification permission is ${permission}`, { message });
	}
	const { publicKey } = await asked(`${STATUS_PATH}?device=${deviceId()}`, undefined, ctx.abortSignal);
	const registration = await navigator.serviceWorker.register(WORKER_PATH, { scope: WORKER_SCOPE });
	await activated(registration);
	const subscription = await subscribed(registration.pushManager, bytesOf(publicKey));
	await asked(SUBSCRIBE_PATH, { device: deviceId(), subscription: subscription.toJSON() }, ctx.abortSignal);
	localStorage.setItem(syncedStorage(person), subscription.endpoint);
}

/** Has the server send this device the test. A failed send is in the status, read again after it. */
export async function sendTestToDevice(ctx: Context): Promise<void> {
	await asked(TEST_PATH, { device: deviceId() }, ctx.abortSignal);
}

/** Ends the subscription in the browser, removes the plugin's worker, and has the server forget the device. */
export async function disableDevice(ctx: Context): Promise<void> {
	try {
		const registration = await ownRegistration();
		await (await registration?.pushManager.getSubscription())?.unsubscribe();
		await registration?.unregister();
	} finally {
		// Also where the browser failed: the server then no longer sends here.
		await asked(UNSUBSCRIBE_PATH, { device: deviceId() }, ctx.abortSignal);
	}
}

/** This browser's id among the person's devices, made at the first need. */
function deviceId(): string {
	const kept = localStorage.getItem(DEVICE_STORAGE);
	if (kept !== null) return kept;
	const made = crypto.randomUUID();
	localStorage.setItem(DEVICE_STORAGE, made);
	return made;
}

/** The plugin's own registration, never Pi's. */
async function ownRegistration(): Promise<ServiceWorkerRegistration | undefined> {
	const registration = await navigator.serviceWorker.getRegistration(WORKER_SCOPE);
	return registration?.scope === new URL(WORKER_SCOPE, location.origin).href ? registration : undefined;
}

/** Resolves once `registration` has an active worker, which a subscription needs. */
async function activated(registration: ServiceWorkerRegistration): Promise<void> {
	const worker = registration.installing ?? registration.waiting;
	if (registration.active !== null || worker === null) return;
	await new Promise<void>((resolve, reject) => {
		const look = () => {
			if (worker.state === "activated") resolve();
			else if (worker.state === "redundant")
				reject(
					invalid("args", "web-push: the service worker failed to install", {
						message: messages.message("workerFailed"),
					}),
				);
			else return;
			worker.removeEventListener("statechange", look);
		};
		worker.addEventListener("statechange", look);
		look();
	});
}

/** The browser's subscription for the server's `key`: the one it has, unless that was made for another key. */
async function subscribed(push: PushManager, key: Uint8Array<ArrayBuffer>): Promise<PushSubscription> {
	const kept = await push.getSubscription();
	if (kept !== null) {
		if (sameBytes(kept.options.applicationServerKey, key)) return kept;
		// Another Pi data directory answered at this address before: its key can't sign for this one.
		await kept.unsubscribe();
	}
	return push.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

function sameBytes(kept: ArrayBuffer | null, key: Uint8Array): boolean {
	if (kept === null || kept.byteLength !== key.length) return false;
	const bytes = new Uint8Array(kept);
	return key.every((byte, at) => byte === bytes[at]);
}

/** The bytes of base64url `text`. */
function bytesOf(text: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

/** A request to the plugin's routes as the page's person: a `POST` of `body`, else a `GET`. */
function requestOf(body: object | undefined): RequestInit {
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	return {
		method: body === undefined ? "GET" : "POST",
		headers: {
			...(token === null ? {} : { Authorization: `Bearer ${token}` }),
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	};
}

/** The status the route at `path` answers (see `requestOf`). Rejects with the server's own words where it gave some. */
async function asked(path: string, body: object | undefined, signal: AbortSignal | undefined): Promise<PushStatus> {
	const response = await fetch(path, { ...requestOf(body), signal });
	// Chord's own refusals (401, 403, 413) are plain text.
	const answer = (await response.json().catch(() => undefined)) as
		| (PushStatus & { readonly status?: PushStatus; readonly error?: string })
		| undefined;
	if (response.ok && answer !== undefined) return answer.status ?? answer;
	if (typeof answer?.error === "string") throw new Error(answer.error);
	throw invalid("args", `web-push: ${path} answered ${response.status}`, {
		message: messages.message("serverRefused", response.status),
	});
}
