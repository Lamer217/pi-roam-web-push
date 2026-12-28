// Alerts end to end: a real worker process runs a session's agent on a scripted model, the plugin is whole but for the
// push service, and a real Chrome shows the notification and is the page a person looks at. Full pages, as the rules are
// about the service worker, the page's visibility and its address.
// roam-test: service worker (the plugin's worker shows an alert and answers its click)
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, Question, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	agentAsks,
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import { OPEN_SESSION } from "../../contract.ts";
import { VIEWING_TTL_MS } from "../../viewing.ts";
import { asking } from "../client.ts";
import { spiedCopy } from "../plugin-copy.ts";
import { FramingApp } from "../plugins/framing/plugin.ts";
import { scriptedSession, toldOf, writeTo } from "../session.ts";

const { plugin, spied } = spiedCopy();
const FRAMING = fileURLToPath(new URL("../plugins/framing", import.meta.url));

describe("an alert", { skip: BROWSER_SKIP }, () => {
	let page: OpenedPage;
	beforeEach(async () => {
		spied.length = 0;
		page = await openPage(
			{
				plugins: [plugin, FRAMING, TEST_MODEL_PROVIDER],
				as: owner,
				viewport: DESKTOP,
				ownServer: "a session's worker of its own, and what the server remembers of who looks",
			},
			context,
		);
		// Every word on a session in sight, once the server took it.
		await page.browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `{
				const plain = window.fetch;
				window.said = [];
				window.fetch = async (url, init) => {
					const answer = await plain(url, init);
					if (url === "/x/web-push/viewing") window.said.push(JSON.parse(init.body).visible);
					return answer;
				};
			}`,
		});
		await asking(page.server, page.as).subscribe();
	});
	afterEach(async () => {
		assert.deepEqual(page.browser.errors, []);
		assert.deepEqual(page.server.errors, []);
		await page.close(context);
	});

	const until = async (done: () => boolean) => {
		while (!done()) await delay(20);
	};
	const says = () => spied.map(({ payload }) => (JSON.parse(payload) as { readonly body: string }).body);

	const session = (name: string, script: readonly string[]) => scriptedSession(page.server, page.as, name, script);
	const write = (at: SessionId) => writeTo(page.server, at, page.as);
	const told = (at: SessionId) => toldOf(page.server, at);

	it("of a run a real worker finished is shown with its tag, and a click goes there inside the page", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await page.browser.callBrowser("Browser.setPermission", {
			permission: { name: "notifications" },
			setting: "granted",
			origin: page.origin,
			browserContextId: page.browser.context,
		});
		await page.open("/");
		await write(at);
		await until(() => spied.length === 1);
		const { payload } = spied[0]!;
		assert.deepEqual(JSON.parse(payload), { title: "Tidy the README", body: "Finished", session: at });

		await page.browser.evaluate(`(async () => {
			window.own = await navigator.serviceWorker.register("/x/web-push/sw.js", { scope: "/x/web-push/" });
		})()`);
		await page.browser.wait("window.own.active?.state === 'activated'");
		await page.browser.call("ServiceWorker.enable");
		// Every small registration number, as the app's test does; twice, as one alert takes the place of another.
		for (let round = 0; round < 2; round++)
			for (let registrationId = 0; registrationId < 32; registrationId++)
				await page.browser
					.call("ServiceWorker.deliverPushMessage", {
						origin: page.origin,
						registrationId: String(registrationId),
						data: payload,
					})
					.catch(() => {});
		await page.browser.evaluate(`(async () => {
			while ((await window.own.getNotifications()).length === 0) await new Promise(requestAnimationFrame);
		})()`);
		assert.deepEqual(
			await page.browser.evaluate(`window.own.getNotifications().then((all) =>
				all.map(({ title, body, tag, renotify, data }) => ({ title, body, tag, renotify, data })))`),
			[
				{
					title: "Tidy the README",
					body: "Finished",
					tag: `web-push.session:${at}`,
					renotify: true,
					data: { session: at },
				},
			],
		);

		// The worker's own click handler, run in the worker on the notification shown.
		await page.browser.evaluate("window.sameDocument = true");
		await inWorker(`(async () => {
			const [notification] = await self.registration.getNotifications();
			self.dispatchEvent(new NotificationEvent("notificationclick", { notification }));
		})()`);
		await page.browser.wait(`location.pathname.endsWith("/${at}") && document.querySelector("[data-composer]")`);
		assert.equal(await page.browser.evaluate("window.sameDocument"), true);
		assert.equal(await page.browser.evaluate("window.own.getNotifications().then((all) => all.length)"), 0);
	});

	/** Runs `expression` in the plugin's service worker. */
	const inWorker = async (expression: string) => {
		const { targetInfos } = (await page.browser.callBrowser("Target.getTargets")) as {
			readonly targetInfos: readonly { readonly targetId: string; readonly type: string; readonly url: string }[];
		};
		const worker = targetInfos.find(
			({ type, url }) => type === "service_worker" && url === `${page.origin}/x/web-push/sw.js`,
		)!;
		const { sessionId } = (await page.browser.callBrowser("Target.attachToTarget", {
			targetId: worker.targetId,
			flatten: false,
		})) as { readonly sessionId: string };
		const message = JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } });
		await page.browser.callBrowser("Target.sendMessageToTarget", { sessionId, message });
	};

	it("asks for input through a real card, and is not sent of a session in sight", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await page.open(`/at/w/${at}`);
		await page.browser.wait("window.said.at(-1) === true");
		await write(at);
		await until(() => told(at) !== undefined);
		const first = told(at);
		// The page's own word that it is hidden, as a locked phone's is; the alert after it is the first one.
		await page.browser.evaluate(`(() => {
			Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
		})()`);
		await page.browser.wait("window.said.at(-1) === false");
		assert.equal(spied.length, 0);
		await write(at);
		await until(() => spied.length === 1);
		assert.notEqual(told(at), first);
		await agentAsks(page.server.host, at, Question, { input: { question: "Which one?" }, why: "To go on" }, context);
		await until(() => spied.length === 2);
		assert.deepEqual(says(), ["Finished", "Needs your input"]);
	});

	it("is not sent of a session in sight in a frame another app placed, and is once that is hidden", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await page.open(`/-/${at}?app=${FramingApp}`);
		await page.browser.wait("window.said.at(-1) === true");
		await write(at);
		await until(() => told(at) !== undefined);
		await page.browser.click("[data-framing-hide]");
		await page.browser.wait("window.said.at(-1) === false");
		assert.equal(spied.length, 0);
		await write(at);
		await until(() => spied.length === 1);
		assert.deepEqual(says(), ["Finished"]);
	});

	it("is sent at once of a session whose page was left", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		// As every page after a browser's first: Pi's own worker is between the page and the server.
		await page.open("/");
		await page.browser.evaluate("navigator.serviceWorker.ready.then(() => true)");
		await page.open(`/at/w/${at}`);
		await page.browser.wait("navigator.serviceWorker.controller !== null && window.said.at(-1) === true");
		await page.open("/");
		const left = performance.now();
		await write(at);
		await until(() => told(at) !== undefined);
		// The page's own last word counts, not the end of its time.
		await until(() => spied.length === 1);
		assert.ok(performance.now() - left < VIEWING_TTL_MS / 2);
	});

	it("comes once, at the very end, when the main agent started a subagent", async () => {
		const spawn = 'return await tools.pi__subagents__tools__spawn({ name: "helper", task: "Help" });';
		// One script for both: the subagent's own spawn is refused it, and its next words are its answer.
		const at = await session("Tidy the README", [callAnswer("codemode", { code: spawn }), "Words", "The end"]);
		await page.open("/");
		await write(at);
		await until(() => spied.length === 1);
		const { answers, state } = await page.server.host.root(
			async (ctx) => (await ctx.get(SessionControl, { session: at })).answer({ entries: 50 }, ctx),
			context,
		);
		assert.equal(state, "idle");
		// The subagent's report started the main agent once more before the alert.
		assert.deepEqual(
			answers.map(({ text }) => text),
			["Words", "The end"],
		);
		await write(at);
		await until(() => spied.length === 2);
		assert.deepEqual(says(), ["Finished", "Finished"]);
	});

	it("clicked with a session's id that is none goes nowhere", async () => {
		await page.open("/");
		// Home's address names its app once it is decided.
		await page.browser.wait("location.search !== ''");
		const address = await page.browser.evaluate("location.href");
		await page.browser.evaluate(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
			data: { type: ${JSON.stringify(OPEN_SESSION)}, session: "../../evil" },
		}))`);
		assert.equal(await page.browser.evaluate("location.href"), address);
	});
});
