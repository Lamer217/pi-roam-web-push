// What the page and the server share: the plugin's routes and their bodies, its app, and the seeded thing its signing
// key's secret is bound to.

import {
	bool,
	EpochMs,
	int,
	lit,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	type SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { webPushPlugin } from "./plugin.ts";

/** The plugin's app: the page to enable, test and disable notifications on this device. */
export const WebPushApp = webPushPlugin.app("app");

/** The one thing the VAPID private key is bound to in Pi's Secrets; it has no page and grants nothing. */
export const SigningKeyKind = webPushPlugin.thing("signing-key", {
	version: 1,
	seed: { name: "Web Push", input: {} },
	input: obj({}),
	ticks: {},
});

/** The service worker's scope: its script's own folder, so it stands beside Pi's worker at `/`. */
export const WORKER_SCOPE = webPushPlugin.route("");
export const WORKER_PATH = webPushPlugin.route("sw.js");
export const STATUS_PATH = webPushPlugin.route("status");
export const SUBSCRIBE_PATH = webPushPlugin.route("subscribe");
export const UNSUBSCRIBE_PATH = webPushPlugin.route("unsubscribe");
export const TEST_PATH = webPushPlugin.route("test");
export const SETTINGS_PATH = webPushPlugin.route("settings");
export const VIEWING_PATH = webPushPlugin.route("viewing");

/** The longest push endpoint taken, in characters. */
export const ENDPOINT_MAX = 2048;

/** A UUID as Pi and browsers write it. */
export const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

/** A device: the random UUID its browser made and keeps. It names a row of the signed-in person's, and is no secret. */
export const Device = str({ pattern: UUID_PATTERN });

/** What an alert tells of a session. `sudo`: it asks for one command to run as root. */
export const AlertKind = oneOf("finished", "needs_input", "failed", "sudo");
export type AlertKind = Static<typeof AlertKind>;

/** Which alerts a device takes. */
export const DeviceSettings = obj({ finished: bool(), needsInput: bool(), failed: bool() });
export type DeviceSettings = Static<typeof DeviceSettings>;

/** The settings of a device nobody changed: every alert, for one enabled before there were alerts too. */
export const ALL_ON: DeviceSettings = { finished: true, needsInput: true, failed: true };

/** A push subscription as `PushSubscription.toJSON()` writes it. */
export const Subscription = obj({
	endpoint: str({ min: 1, max: ENDPOINT_MAX }),
	expirationTime: opt(union([num(), nul()])),
	keys: obj({
		// An uncompressed P-256 point: 65 bytes starting 0x04, whose base64url starts with "B".
		p256dh: str({ pattern: "^B[A-Za-z0-9_-]{86}$" }),
		// 16 bytes.
		auth: str({ pattern: "^[A-Za-z0-9_-]{22}$" }),
	}),
});
export type Subscription = Static<typeof Subscription>;

export const DeviceBody = obj({ device: Device });
export const SubscribeBody = obj({ device: Device, subscription: Subscription });
export const SettingsBody = obj({ device: Device, finished: bool(), needsInput: bool(), failed: bool() });

/**
 * What one view of a session on a page says: whether the person can see it now. `view` is the view's own UUID; `beat`
 * grows with each word of it, so one that arrives late never takes back a newer one.
 */
export const ViewingBody = obj({
	session: str<SessionId>({ pattern: UUID_PATTERN }),
	view: str({ pattern: UUID_PATTERN }),
	visible: bool(),
	beat: int({ min: 0 }),
});
export type ViewingBody = Static<typeof ViewingBody>;

/**
 * Held by each view of a session while its page shows it, visible or not: the page's link carries it, so it ends with the
 * page, whose last request can get lost.
 */
export const ViewOpen = webPushPlugin.remote("view-open", {
	version: 1,
	params: { view: str({ pattern: UUID_PATTERN }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
});

/** How often a page says again that a session is visible, in ms. */
export const BEAT_MS = 12_000;

/** A session's address in the coding app. Without an app named, Pi may open the session in another one, such as Home. */
export const sessionPath = (session: string): string => `/at/w/${session}?app=${CodingApp}`;

/** What the plugin's service worker posts to Pi's pages. */
export const OPEN_SESSION = "web-push:open-session";
export const SUBSCRIPTION_CHANGED = "web-push:subscription-changed";

/**
 * Where the service worker notes a click before it posts `OPEN_SESSION`, as a page still loading or about to reload
 * loses the message: an IndexedDB database, its one object store, and the key there of the newest click,
 * `{ session, at }` with `at` in ms since the epoch. A page takes it (`takeClick`).
 */
export const CLICKS_DB = "web-push.clicks";
export const CLICKS_STORE = "clicks";
export const CLICK_KEY = "newest";

/**
 * How long a noted click still leads to its session, in ms. Far longer than a phone takes to start Pi or Pi to connect
 * again (it tries every 5 s at most), and short enough that a click never moves a person away from what they opened Pi
 * for later.
 */
export const CLICK_TTL_MS = 60_000;

/** What the server says of one person's one device. */
export const PushStatus = obj({
	subscribed: bool(),
	/** The VAPID public key, base64url: what a browser subscribes with. */
	publicKey: str(),
	settings: DeviceSettings,
	lastSentAt: union([EpochMs, nul()]),
	lastError: union([str(), nul()]),
	serverTime: EpochMs,
});
export type PushStatus = Static<typeof PushStatus>;

/** A test's answer: `none` when the device has no subscription here, `expired` when the push service dropped it. */
export const TestAnswer = union([
	obj({ outcome: oneOf("sent", "expired", "failed"), status: PushStatus }),
	obj({ outcome: lit("none"), error: str(), status: PushStatus }),
]);
export type TestAnswer = Static<typeof TestAnswer>;
