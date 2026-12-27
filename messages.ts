// The plugin's texts people read: its app, its Settings row, its states and its buttons.

import { formatTime } from "@earendil-works/pi-roam/v1";
import { webPushPlugin } from "./plugin.ts";

/** How the last test's time is shown. */
const SENT: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
	second: "2-digit",
};

export const messages = webPushPlugin.messages({
	en: {
		appTitle: "Web Push",
		appDescription:
			"Turn on notifications for this device, then send it a test. Nothing else sends notifications yet.",
		reading: "Checking this device…",
		stateUnsupported: "Unsupported",
		stateBlocked: "Blocked",
		stateOff: "Off",
		stateOn: "On",
		aboutUnsupported:
			"This browser can't receive notifications here. Open Pi over HTTPS; on an iPhone or iPad, add it to the Home Screen first and open it from there.",
		aboutBlocked:
			"Notifications from this address are blocked. Allow them in the browser's site settings, then reload this page.",
		aboutOff: "This device gets no notifications.",
		aboutOn: "This device can receive notifications.",
		leftover: "An earlier subscription is only half there. Enable to renew it, or Disable to clean it up.",
		enable: "Enable on this device",
		sendTest: "Send test notification to this device",
		disable: "Disable on this device",
		lastSent: (time: number) => `Last test sent ${formatTime(time, SENT)}.`,
		lastError: (why: string) => `Last send failed: ${why}`,
		permissionDenied: "The browser blocked notifications for this address.",
		permissionDismissed: "Notifications weren't allowed. Press Enable again and choose Allow.",
		workerFailed: "The browser couldn't start the notification worker.",
		serverRefused: (status: number) => `Pi refused the request (HTTP ${status}).`,
	},
});
