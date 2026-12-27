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
import { WebPushApp } from "../../contract.ts";
import { TEST_PAYLOAD } from "../../send.ts";
import { subscriptionAt } from "../client.ts";
import { pluginCopy } from "../plugin-copy.ts";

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

describe("the Web Push app", { skip: BROWSER_SKIP }, () => {
	let page: OpenedPage;
	afterEach(async () => {
		assert.deepEqual(page.browser.errors, []);
		assert.deepEqual(page.server.errors, []);
		await page.close(context);
	});

	/** Opens a page whose notification permission is `setting`, on the app once `prepare` ran. */
	const open = async (setting: "prompt" | "granted" | "denied", prepare?: string) => {
		page = await openPage({ plugins: [PLUGIN], as: owner, viewport: DESKTOP }, context);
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
