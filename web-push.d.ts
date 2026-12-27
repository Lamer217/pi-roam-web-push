// The part of `web-push` 3.6.7 this plugin uses: the package ships no types. It is CommonJS whose
// named exports Node can't tell, so only the default one is declared.

declare module "web-push" {
	import type { Agent } from "node:https";

	function generateVAPIDKeys(): { readonly publicKey: string; readonly privateKey: string };

	/** Rejects with an error holding `statusCode` for any answer but 2xx; follows no redirect. */
	function sendNotification(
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

	const webPush: {
		readonly generateVAPIDKeys: typeof generateVAPIDKeys;
		readonly sendNotification: typeof sendNotification;
	};
	export default webPush;
}
