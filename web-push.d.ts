// The part of `web-push` 4.0.0 this plugin uses: the package ships no types.

declare module "web-push" {
	import type { Agent } from "node:https";

	export function generateVAPIDKeys(): { readonly publicKey: string; readonly privateKey: string };

	/** Rejects with an error holding `statusCode` for any answer but 2xx; follows no redirect. */
	export function sendNotification(
		subscription: {
			readonly endpoint: string;
			readonly keys: { readonly p256dh: string; readonly auth: string };
		},
		payload: string,
		options: {
			readonly TTL: number;
			readonly timeout: number;
			readonly agent: Agent;
			readonly vapidDetails: { readonly subject: string; readonly publicKey: string; readonly privateKey: string };
		},
	): Promise<{ readonly statusCode: number }>;
}
