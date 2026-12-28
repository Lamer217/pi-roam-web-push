// Asking the plugin's routes as a page does: over HTTP, with a person's bearer token.
import assert from "node:assert/strict";
import type { PagePerson, TestServer } from "@earendil-works/pi-roam/v1/testing";
import webPush from "web-push";
import type { DeviceSettings, PushStatus, TestAnswer, ViewingBody } from "../contract.ts";

export const DEVICE = "0b7f9a52-6f0e-4c0e-9d5e-3f1f4f6f2a10";

/** A subscription as a browser makes one, at `endpoint`. */
export const subscriptionAt = (endpoint: string) => ({
	endpoint,
	expirationTime: null,
	// A real P-256 point, so web-push can encrypt to it.
	keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: Buffer.alloc(16, 7).toString("base64url") },
});

export const ENDPOINT = "https://fcm.googleapis.com/fcm/send/test";

/** The routes as `person` asks them. */
export function asking(server: TestServer, person: PagePerson) {
	const token = server.token(person);
	const ask = (path: string, init: RequestInit = {}) =>
		fetch(`http://127.0.0.1:${server.port}/x/web-push/${path}`, {
			...init,
			headers: { Authorization: `Bearer ${token}`, ...init.headers },
		});
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		ask(path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers });
	const answered = async <T>(response: Response): Promise<T> => {
		assert.equal(response.status, 200);
		return (await response.json()) as T;
	};
	return {
		ask,
		post,
		status: async (device = DEVICE) => answered<PushStatus>(await ask(`status?device=${device}`)),
		subscribe: async (endpoint = ENDPOINT, device = DEVICE) =>
			answered<PushStatus>(await post("subscribe", { device, subscription: subscriptionAt(endpoint) })),
		unsubscribe: async (device = DEVICE) => answered<PushStatus>(await post("unsubscribe", { device })),
		configure: async (settings: DeviceSettings, device = DEVICE) =>
			answered<PushStatus>(await post("settings", { device, ...settings })),
		viewing: async (viewing: ViewingBody) => answered<null>(await post("viewing", viewing)),
		test: async (device = DEVICE) => answered<TestAnswer>(await post("test", { device })),
	};
}
