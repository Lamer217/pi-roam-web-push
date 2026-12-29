// Sending one notification, the fixed test or an alert: `web-push` encrypts and signs it, `endpoint.ts` decides where it
// may go. Any answer but 2xx is a failure, a redirect too: `web-push` follows none.

import type webPush from "web-push";
import type { Subscription } from "./contract.ts";
import { EndpointError, endpointOf, publicAgent, type Resolve } from "./endpoint.ts";

/** What the test says: nothing of a session. */
export const TEST_PAYLOAD = JSON.stringify({
	title: "Pi Roam",
	body: "Test notification: Web Push works on this device.",
});

/** Who runs this server, for a push service's operators (RFC 8292's `sub`). */
const VAPID_SUBJECT = "https://pi.dev";

/** What is sent: its payload, and how long a push service keeps it for a device that is offline, in seconds. */
export type Message = { readonly payload: string; readonly ttl: number };

const TEST: Message = { payload: TEST_PAYLOAD, ttl: 60 };

/** How long a push service keeps an alert, in seconds: an hour later the session has moved on. */
export const ALERT_TTL_SECONDS = 3600;

/** The waits before an alert that failed for now is sent again, in ms; after the last one it is given up. */
export const RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];

/** How long one send may take, from the name's lookup to the answer's end. */
export const SEND_TIMEOUT_MS = 10_000;

/** What a send goes through: the network's own in Pi, a test's in tests. */
export type Sending = { readonly send: typeof webPush.sendNotification; readonly resolve: Resolve };

export type VapidKeys = { readonly publicKey: string; readonly privateKey: string };

/**
 * How a send ended; `error` is safe to keep and show: it holds no key and of the endpoint only its host. `again`: the
 * push service failed for now (429 or 5xx), so the same message may still get through. `refused`: it said it took
 * nothing (429); after a 5xx that isn't known, as something between may have answered for it.
 */
export type SendOutcome =
	| { readonly kind: "sent" }
	| { readonly kind: "expired"; readonly error: string }
	| { readonly kind: "failed"; readonly error: string; readonly again?: true; readonly refused?: true };

/** Sends the test to `subscription` (see `sendMessage`). */
export const sendTest = (
	sending: Sending,
	subscription: Pick<Subscription, "endpoint" | "keys">,
	keys: VapidKeys,
	timeoutMs?: number,
): Promise<SendOutcome> => sendMessage(sending, subscription, TEST, keys, timeoutMs);

/** Sends `message` to `subscription` once, its endpoint judged again first. Never rejects. */
export async function sendMessage(
	{ send, resolve }: Sending,
	subscription: Pick<Subscription, "endpoint" | "keys">,
	message: Message,
	keys: VapidKeys,
	timeoutMs: number = SEND_TIMEOUT_MS,
): Promise<SendOutcome> {
	const agent = publicAgent(resolve);
	// `web-push`'s own timeout counts a quiet socket only: a server that trickles its answer would hold it for good.
	const late = Promise.withResolvers<never>();
	const timer = setTimeout(() => late.reject(new SendTimeout()), timeoutMs);
	let host = "";
	try {
		const url = endpointOf(subscription.endpoint);
		host = url.hostname;
		// The URL as it was judged, not its text: `web-push`'s older parser can read another host in that.
		const sending = send({ endpoint: url.href, keys: subscription.keys }, message.payload, {
			TTL: message.ttl,
			timeout: timeoutMs,
			agent,
			vapidDetails: { subject: VAPID_SUBJECT, ...keys },
		});
		await Promise.race([sending, late.promise]);
		return { kind: "sent" };
	} catch (error) {
		return failureOf(error, host);
	} finally {
		clearTimeout(timer);
		agent.destroy();
	}
}

class SendTimeout extends Error {}

/** The outcome for `error`, in words of this file's own: an error's text or the service's answer is never passed on. */
function failureOf(error: unknown, host: string): SendOutcome {
	if (error instanceof EndpointError) return { kind: "failed", error: error.message };
	if (error instanceof SendTimeout)
		return { kind: "failed", error: `The push service ${host} did not answer in time.` };
	const { statusCode, code } = error as { readonly statusCode?: unknown; readonly code?: unknown };
	if (statusCode === 404 || statusCode === 410)
		return {
			kind: "expired",
			error: "The subscription expired; removed. Enable notifications on this device again.",
		};
	if (typeof statusCode === "number") {
		const error = `The push service ${host} refused the notification (HTTP ${statusCode}).`;
		if (statusCode === 429) return { kind: "failed", error, again: true, refused: true };
		return statusCode >= 500 ? { kind: "failed", error, again: true } : { kind: "failed", error };
	}
	if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code))
		return { kind: "failed", error: `Couldn't send through the push service ${host} (${code}).` };
	return { kind: "failed", error: `Couldn't send through the push service ${host}.` };
}
