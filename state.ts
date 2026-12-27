// What the page says and offers, from what the browser and the server each say. Pure.

/** What the browser says of this device, and whether the server keeps a subscription for it. */
export type DeviceFacts = {
	/** Whether the browser has what Web Push needs here. */
	readonly supported: boolean;
	readonly permission: NotificationPermission;
	/** Whether the plugin's own service worker holds a push subscription. */
	readonly browserSubscribed: boolean;
	/** Whether the server keeps a subscription of this person's for this device. */
	readonly serverSubscribed: boolean;
};

export type PushState = "unsupported" | "blocked" | "off" | "on";

/** `on` needs both halves: a subscription only one side knows reaches nothing. */
export function pushStateOf(facts: DeviceFacts): PushState {
	if (!facts.supported) return "unsupported";
	if (facts.permission === "denied") return "blocked";
	return facts.permission === "granted" && facts.browserSubscribed && facts.serverSubscribed ? "on" : "off";
}

/** The buttons a state offers. Disable also stays while one half of a subscription is left to clean up. */
export function offersOf(facts: DeviceFacts): {
	readonly enable: boolean;
	readonly send: boolean;
	readonly disable: boolean;
} {
	const state = pushStateOf(facts);
	return {
		enable: state === "off",
		send: state === "on",
		disable: facts.supported && (facts.browserSubscribed || facts.serverSubscribed),
	};
}
