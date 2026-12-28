// The app in a real Chrome, as a person opens it. Full pages, as the rules are about the plugin's service worker beside
// Pi's own and about the browser's permission. No push service is reached: `PushManager` is a stand-in where a case needs
// a subscription, and DevTools hands the worker its push.
// roam-test: service worker (the plugin's worker stands beside Pi's)
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	BROWSER_SKIP,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	targetPath,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { SUBSCRIPTION_CHANGED, WebPushApp } from "../../contract.ts";
import { TEST_PAYLOAD } from "../../send.ts";
import { rowsOf } from "../alerts-world.ts";
import { asking, subscriptionAt } from "../client.ts";
import { pluginCopy, spiedCopy } from "../plugin-copy.ts";

const PLUGIN = pluginCopy();
const APP = `/?app=${WebPushApp}`;

/** The page's service workers: each scope with its active script, in the scopes' order. */
const WORKERS = `navigator.serviceWorker.getRegistrations().then((all) =>
	all.map(({ scope, active }) => [scope, active?.scriptURL]).sort())`;

/** The labels of the panel's buttons that show, in order. */
const BUTTONS = `[...document.querySelectorAll("[data-web-push-state] button")]
	.filter((button) => button.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
	.map((button) => button.textContent)`;

const ENABLE = "Enable on this device";
const SEND = "Send test notification to this device";
const DISABLE = "Disable on this device";

/**
 * A stand-in for the browser's push subscription that outlives the page, as a real one does: at the endpoint the page's
 * storage names under `test.endpoint`, `first` until then.
 */
const keptSubscription = (first: string) => `{
	const kept = async () => {
		const key = localStorage.getItem("test.key");
		if (key === null) return null;
		const endpoint = localStorage.getItem("test.endpoint") ?? ${JSON.stringify(first)};
		return {
			endpoint,
			options: { applicationServerKey: Uint8Array.from(JSON.parse(key)).buffer },
			toJSON: () => ({ ...${JSON.stringify(subscriptionAt(first))}, endpoint }),
			unsubscribe: async () => { localStorage.removeItem("test.key"); return true; },
		};
	};
	PushManager.prototype.getSubscription = kept;
	PushManager.prototype.subscribe = async ({ applicationServerKey }) => {
		localStorage.setItem("test.key", JSON.stringify([...applicationServerKey]));
		return kept();
	};
}`;

describe("the Web Push app", { skip: BROWSER_SKIP }, () => {
	let page: OpenedPage;
	afterEach(async () => {
		assert.deepEqual(page.browser.errors, []);
		assert.deepEqual(page.server.errors, []);
		await page.close(context);
	});

	/** Opens a page whose notification permission is `setting`, on the app once `prepare` ran. */
	const open = async (setting: "prompt" | "granted" | "denied", prepare?: string, plugin = PLUGIN) => {
		page = await openPage({ plugins: [plugin], as: owner, viewport: DESKTOP }, context);
		await page.browser.callBrowser("Browser.setPermission", {
			permission: { name: "notifications" },
			setting,
			origin: page.origin,
			browserContextId: page.browser.context,
		});
		if (prepare !== undefined) await page.browser.call("Page.addScriptToEvaluateOnNewDocument", { source: prepare });
		await page.open(APP);
	};
	const shows = (state: string) => page.browser.wait(`document.querySelector('[data-web-push-state="${state}"]')`);
	const base = () => [`${page.origin}/`, `${page.origin}/sw.js`];
	const own = () => [`${page.origin}/x/web-push/`, `${page.origin}/x/web-push/sw.js`];
	/** Waits until Pi's own worker, which the page registers by itself, is active. */
	const baseActive = () => page.browser.evaluate("navigator.serviceWorker.ready.then(() => true)");

	it("is off, offering only Enable, on a device nobody enabled", async () => {
		await open("prompt");
		await shows("off");
		assert.deepEqual(await page.browser.evaluate(BUTTONS), [ENABLE]);
	});

	it("is blocked, offering nothing, where the browser refuses notifications", async () => {
		await open("denied");
		await shows("blocked");
		assert.deepEqual(await page.browser.evaluate(BUTTONS), []);
	});

	it("is unsupported where the browser has no PushManager", async () => {
		await open("prompt", "delete window.PushManager");
		await shows("unsupported");
		assert.deepEqual(await page.browser.evaluate(BUTTONS), []);
	});

	it("shows its row in Settings with the device's state, opening the app", async () => {
		await open("prompt");
		await shows("off");
		const { pi } = await thingsStore(page.server.host, context);
		await page.open(targetPath([pi], { kind: "workspace", workspace: pi }, { kind: "settings" }));
		const row = "[data-web-push-settings-row]";
		await page.browser.wait(`document.querySelector('${row}')?.textContent.includes("Off")`);
		await page.browser.click(row);
		await shows("off");
	});

	it("keeps its worker beside Pi's, and takes only its own away", async () => {
		await open("prompt");
		await baseActive();
		assert.deepEqual(await page.browser.evaluate(WORKERS), [base()]);
		await page.browser.evaluate(`(async () => {
			const registration = await navigator.serviceWorker.register("/x/web-push/sw.js", { scope: "/x/web-push/" });
			window.own = registration;
		})()`);
		await page.browser.wait("window.own.active?.state === 'activated'");
		assert.deepEqual(await page.browser.evaluate(WORKERS), [base(), own()]);
		assert.equal(await page.browser.evaluate("window.own.unregister()"), true);
		assert.deepEqual(await page.browser.evaluate(WORKERS), [base()]);
	});

	it("enables, sends and disables from its buttons", async () => {
		// A push service whose name can't exist: the send fails at the lookup, on any network.
		const subscription = subscriptionAt("https://push.invalid/send/device");
		await open(
			"granted",
			`{
				let kept = null;
				PushManager.prototype.getSubscription = async () => kept;
				PushManager.prototype.subscribe = async (options) => {
					window.subscribedWith = [options.userVisibleOnly, options.applicationServerKey.length];
					return (kept = {
						options,
						toJSON: () => (${JSON.stringify(subscription)}),
						unsubscribe: async () => { kept = null; return true; },
					});
				};
			}`,
		);
		await shows("off");
		await baseActive();
		await page.browser.click("[data-web-push-enable]");
		await shows("on");
		assert.deepEqual(await page.browser.evaluate("window.subscribedWith"), [true, 65]);
		assert.deepEqual(await page.browser.evaluate(BUTTONS), [SEND, DISABLE]);
		assert.deepEqual(await page.browser.evaluate(WORKERS), [base(), own()]);

		await page.browser.click("[data-web-push-send]");
		await page.browser.wait("document.querySelector('[data-web-push-last-error]')");
		assert.match(
			await page.browser.text("[data-web-push-last-error]"),
			/^Last send failed: Couldn't send through the push service push\.invalid/,
		);
		await shows("on");

		await page.browser.click("[data-web-push-disable]");
		await shows("off");
		assert.deepEqual(await page.browser.evaluate(BUTTONS), [ENABLE]);
		assert.equal(await page.browser.evaluate("document.querySelector('[data-web-push-last-error]') === null"), true);
		assert.deepEqual(await page.browser.evaluate(WORKERS), [base()]);
	});

	it("shows a switch per alert, all on for a device just enabled, and keeps each turned", async () => {
		await open("granted", keptSubscription("https://push.invalid/send/device"));
		await shows("off");
		await page.browser.click("[data-web-push-enable]");
		await shows("on");
		const switches = `[...document.querySelectorAll("[data-web-push-alert]")].map((one) =>
			[one.dataset.webPushAlert, one.getAttribute("aria-checked")])`;
		assert.deepEqual(await page.browser.evaluate(switches), [
			["finished", "true"],
			["needsInput", "true"],
			["failed", "true"],
		]);
		await page.browser.click('[data-web-push-alert="needsInput"]');
		await page.browser.wait(
			`document.querySelector('[data-web-push-alert="needsInput"]')?.getAttribute("aria-checked") === "false"`,
		);
		await page.browser.reload();
		await shows("on");
		assert.deepEqual(await page.browser.evaluate(switches), [
			["finished", "true"],
			["needsInput", "false"],
			["failed", "true"],
		]);
	});

	it("tells the server of a subscription the browser changed, but only of a device its person enabled", async () => {
		await open("granted", keptSubscription("https://push.invalid/send/first"));
		await shows("off");
		await page.browser.click("[data-web-push-enable]");
		await shows("on");
		const endpoints = () => rowsOf(page.server.dataDir, "subscriptions").map(({ endpoint }) => endpoint);
		assert.deepEqual(endpoints(), ["https://push.invalid/send/first"]);

		// Changed while no page was open: the next one tells.
		await page.browser.evaluate(`localStorage.setItem("test.endpoint", "https://push.invalid/send/second")`);
		await page.browser.reload();
		const synced = `localStorage.getItem("web-push.synced.${page.as.person}")`;
		await page.browser.wait(`${synced} === "https://push.invalid/send/second"`);
		assert.deepEqual(endpoints(), ["https://push.invalid/send/second"]);

		// Changed under an open page: the worker's word is enough.
		await page.browser.evaluate(`(() => {
			localStorage.setItem("test.endpoint", "https://push.invalid/send/third");
			navigator.serviceWorker.dispatchEvent(
				new MessageEvent("message", { data: { type: ${JSON.stringify(SUBSCRIPTION_CHANGED)} } }),
			);
		})()`);
		await page.browser.wait(`${synced} === "https://push.invalid/send/third"`);
		assert.deepEqual(endpoints(), ["https://push.invalid/send/third"]);

		// The browser's subscription of a person who enabled nothing, as another person's in this browser is.
		const device = await page.browser.evaluate<string>(`localStorage.getItem("web-push.device")`);
		await asking(page.server, page.as).unsubscribe(device);
		await page.browser.evaluate(`localStorage.setItem("test.endpoint", "https://push.invalid/send/fourth")`);
		await page.browser.reload();
		await page.browser.wait(`${synced} === "https://push.invalid/send/fourth"`);
		assert.deepEqual(endpoints(), []);
	});

	it("does not restore an expired subscription on reload", async () => {
		const { plugin, service } = spiedCopy();
		service.answers = async () => 410;
		const endpoint = "https://push.invalid/send/expired";
		await open("granted", keptSubscription(endpoint), plugin);
		await shows("off");
		await page.browser.click("[data-web-push-enable]");
		await shows("on");
		const device = await page.browser.evaluate<string>(`localStorage.getItem("web-push.device")`);

		await page.browser.click("[data-web-push-send]");
		await page.browser.wait("document.querySelector('[data-web-push-last-error]')");
		const expired = await asking(page.server, page.as).status(device);
		assert.equal(expired.subscribed, false);
		assert.match(expired.lastError ?? "", /expired; removed/);

		// The reload asks the server again instead of trusting the endpoint remembered before the send.
		const synced = `localStorage.getItem("web-push.synced.${page.as.person}")`;
		await page.browser.evaluate(`localStorage.removeItem("web-push.synced.${page.as.person}")`);
		await page.browser.reload();
		await page.browser.wait(`${synced} === ${JSON.stringify(endpoint)}`);
		const after = await asking(page.server, page.as).status(device);
		assert.equal(after.subscribed, false);
		assert.equal(after.lastError, expired.lastError);
	});

	it("shows the test a push brings", async () => {
		await open("granted");
		await shows("off");
		await page.browser.evaluate(`(async () => {
			window.own = await navigator.serviceWorker.register("/x/web-push/sw.js", { scope: "/x/web-push/" });
		})()`);
		await page.browser.wait("window.own.active?.state === 'activated'");
		await page.browser.call("ServiceWorker.enable");
		// DevTools names a registration by its number, which it tells only in an event: every small one is tried, and Pi's
		// own worker, which takes no push, ignores its.
		for (let registrationId = 0; registrationId < 32; registrationId++)
			await page.browser
				.call("ServiceWorker.deliverPushMessage", {
					origin: page.origin,
					registrationId: String(registrationId),
					data: TEST_PAYLOAD,
				})
				.catch(() => {});
		assert.deepEqual(
			await page.browser.evaluate(`(async () => {
				for (;;) {
					const shown = await window.own.getNotifications();
					if (shown.length > 0) return shown.map(({ title, body }) => ({ title, body }));
					await new Promise(requestAnimationFrame);
				}
			})()`),
			[JSON.parse(TEST_PAYLOAD)],
		);
	});
});
