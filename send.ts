// Sending the one fixed test notification: `web-push` encrypts and signs it, `endpoint.ts` decides where it may go. Any
// answer but 2xx is a failure, a redirect too: `web-push` follows none.

import type webPush from "web-push";
import type { Subscription } from "./contract.ts";
import { EndpointError, endpointOf, publicAgent, type Resolve } from "./endpoint.ts";

/** What the notification says. Nothing of a session is ever sent. */
export const TEST_PAYLOAD = JSON.stringify({
	title: "Pi Roam",
	body: "Test notification: Web Push works on this device.",
});

/** Who runs this server, for a push service's operators (RFC 8292's `sub`). */
const VAPID_SUBJECT = "https://pi.dev";

/** How long a push service keeps the test for a device that is offline, in seconds. */
const TTL_SECONDS = 60;

/** How long one send may take, from the name's lookup to the answer's end. */
export const SEND_TIMEOUT_MS = 10_000;

/** What a send goes through: the network's own in Pi, a test's in tests. */
export type Sending = { readonly send: typeof webPush.sendNotification; readonly resolve: Resolve };

export type VapidKeys = { readonly publicKey: string; readonly privateKey: string };

/** How a send ended; `error` is safe to keep and show: it holds no key and of the endpoint only its host. */
export type SendOutcome =
	| { readonly kind: "sent" }
	| { readonly kind: "expired"; readonly error: string }
	| { readonly kind: "failed"; readonly error: string };

/** Sends the test to `subscription`, its endpoint judged again first. Never rejects. */
export async function sendTest(
	{ send, resolve }: Sending,
	subscription: Pick<Subscription, "endpoint" | "keys">,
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
		const sending = send({ endpoint: url.href, keys: subscription.keys }, TEST_PAYLOAD, {
			TTL: TTL_SECONDS,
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
	if (typeof statusCode === "number")
		return { kind: "failed", error: `The push service ${host} refused the notification (HTTP ${statusCode}).` };
	if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code))
		return { kind: "failed", error: `Couldn't send through the push service ${host} (${code}).` };
	return { kind: "failed", error: `Couldn't send through the push service ${host}.` };
}
