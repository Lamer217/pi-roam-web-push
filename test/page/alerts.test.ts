// Alerts end to end: a real worker process runs a session's agent on a scripted model, the plugin is whole but for the
// push service, and a real Chrome shows the notification and is the page a person looks at. Full pages, as the rules are
// about the service worker, the page's visibility and its address.
// roam-test: service worker (the plugin's worker shows an alert and answers its click)
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, Question, type SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	agentAsks,
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { CLICK_KEY, CLICK_TTL_MS, CLICKS_DB, CLICKS_STORE, OPEN_SESSION, sessionPath } from "../../contract.ts";
import { VIEWING_TTL_MS } from "../../viewing.ts";
import { rowsOf } from "../alerts-world.ts";
import { asking } from "../client.ts";
import { spiedCopy } from "../plugin-copy.ts";
import { FramingApp } from "../plugins/framing/plugin.ts";
import { RenamedSudoStandIn } from "../plugins/lamer217-sudo/request.ts";
import { SudoStandIn } from "../plugins/sudo/request.ts";
import { scriptedSession, toldOf, writeTo } from "../session.ts";

const { plugin, spied } = spiedCopy("{ retryDelaysMs: [1000, 2000, 4000], sightMs: 60_000, reconnectMs: 1000 }");
const FRAMING = fileURLToPath(new URL("../plugins/framing", import.meta.url));
const SUDO_STAND_IN = fileURLToPath(new URL("../plugins/sudo", import.meta.url));
const RENAMED_SUDO_STAND_IN = fileURLToPath(new URL("../plugins/lamer217-sudo", import.meta.url));

describe("an alert", { skip: BROWSER_SKIP }, () => {
	let page: OpenedPage;
	beforeEach(async () => {
		spied.length = 0;
		page = await openPage(
			{
				plugins: [plugin, FRAMING, SUDO_STAND_IN, RENAMED_SUDO_STAND_IN, TEST_MODEL_PROVIDER],
				as: owner,
				viewport: DESKTOP,
				ownServer: "a session's worker of its own, and what the server remembers of who looks",
			},
			context,
		);
		// Every word on a session in sight, once the server took it, and how many listen for the worker's messages.
		await page.browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `{
				const plain = window.fetch;
				window.said = [];
				window.fetch = async (url, init) => {
					const answer = await plain(url, init);
					if (url === "/x/web-push/viewing") window.said.push(JSON.parse(init.body).visible);
					return answer;
				};
				const { addEventListener, removeEventListener } = EventTarget.prototype;
				window.listening = 0;
				// A page that isn't secure, as about:blank, has none.
				const workers = window.ServiceWorkerContainer?.prototype ?? {};
				workers.addEventListener = function (type, ...rest) {
					if (type === "message") window.listening += 1;
					addEventListener.call(this, type, ...rest);
				};
				workers.removeEventListener = function (type, ...rest) {
					if (type === "message") window.listening -= 1;
					removeEventListener.call(this, type, ...rest);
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

	/** Has the page's person allow notifications here. */
	const allowed = () =>
		page.browser.callBrowser("Browser.setPermission", {
			permission: { name: "notifications" },
			setting: "granted",
			origin: page.origin,
			browserContextId: page.browser.context,
		});

	/** Hands `payload` to the plugin's service worker, and answers the notifications it shows then. */
	const shownOf = async (payload: string) => {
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
		return page.browser.evaluate(`window.own.getNotifications().then((all) =>
			all.map(({ title, body, tag, renotify, data }) => ({ title, body, tag, renotify, data })))`);
	};

	/**
	 * Waits until the page has settled on an address of session `at`, and has the coding app show it. Until Pi has
	 * replaced an `/at/` address, the page before it is still drawn, with a composer of its own.
	 */
	const landed = async (at: SessionId) => {
		await page.browser.wait(`location.pathname.startsWith("/w/") && location.pathname.endsWith("/${at}")`);
		assert.equal(await page.browser.evaluate("location.search"), `?app=${CodingApp}`);
		await page.browser.wait(`document.querySelector("[data-coding-session] [data-composer]")`);
	};

	/** Clicks the notification shown: the worker's own click handler, run in the worker. */
	const tap = () =>
		inWorker(`(async () => {
			const [notification] = await self.registration.getNotifications();
			self.dispatchEvent(new NotificationEvent("notificationclick", { notification }));
		})()`);

	/** Clicks the notification shown, which goes to session `at` inside the page. */
	const clicked = async (at: SessionId) => {
		await page.browser.evaluate("window.sameDocument = true");
		await tap();
		await landed(at);
		assert.equal(await page.browser.evaluate("window.sameDocument"), true);
		assert.equal(await page.browser.evaluate("window.own.getNotifications().then((all) => all.length)"), 0);
	};

	it("of a run a real worker finished is shown with its tag, and a click goes there inside the page", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await allowed();
		await page.open("/");
		await write(at);
		await until(() => spied.length === 1);
		const { payload } = spied[0]!;
		assert.deepEqual(JSON.parse(payload), { title: "Tidy the README", body: "Finished", session: at });
		assert.deepEqual(await shownOf(payload), [
			{
				title: "Tidy the README",
				body: "Finished",
				tag: `web-push.session:${at}`,
				renotify: true,
				data: { session: at },
			},
		]);
		await clicked(at);
	});

	/** Has Pi open with Home, so a session's address that names no app shows Home. */
	const opensWithHome = async () => {
		const { pi, setOpensWith, setDefaultApp } = await thingsStore(page.server.host, context);
		await setOpensWith({ workspace: pi, opensWith: { kind: "app", app: HomeApp } }, context);
		await setDefaultApp({ app: CodingApp }, context);
	};

	it("clicked goes to the session where Pi opens with Home", async () => {
		await opensWithHome();
		const at = await session("Tidy the README", ["Done with it."]);
		await allowed();
		await page.open("/");
		await write(at);
		await until(() => spied.length === 1);
		await shownOf(spied[0]!.payload);
		await clicked(at);
	});

	it("opens the session in a new window where Pi opens with Home", async () => {
		await opensWithHome();
		const at = await session("Tidy the README", ["Done with it."]);
		await page.open(sessionPath(at));
		await landed(at);
	});

	/** A sudo request of `type` comes once the page is hidden, says so on the same notification, and a click goes there. */
	const sudoRequestComes = async (type: typeof SudoStandIn) => {
		// Someone else is an Admin too: whom Pi asks is known only from the page, which holds the request as its person.
		const { pi } = await thingsStore(page.server.host, context);
		await person(page.server, { name: "Ben", in: [pi], role: "admin" }, context);
		const at = await session("Tidy the README", ["Done with it."]);
		await allowed();
		await page.open(`/at/w/${at}`);
		await page.browser.wait("window.said.at(-1) === true");
		await write(at);
		await until(() => told(at) !== undefined);
		const asked = { input: { command: "zebra-command" }, why: "quokka-reason" };
		const request = await agentAsks(page.server.host, at, type, asked, context);
		const toTell = () => rowsOf(page.server.dataDir, "sudo-people").filter((row) => row.request === request);
		await until(() => toTell().some((row) => row.person === page.as.person && row.addressed === 1));
		assert.equal(spied.length, 0);
		await hide();
		await until(() => spied.length === 1);
		const { payload } = spied[0]!;
		const body = "Needs your approval to run a command as root";
		assert.deepEqual(JSON.parse(payload), { title: "Tidy the README", body, session: at });
		await page.open("/");
		assert.deepEqual(await shownOf(payload), [
			{ title: "Tidy the README", body, tag: `web-push.session:${at}`, renotify: true, data: { session: at } },
		]);
		await clicked(at);
		assert.deepEqual(says(), [body]);
	};
	for (const type of [SudoStandIn, RenamedSudoStandIn])
		it(`of a ${type.name} request comes once the page is hidden, and a click goes there`, () =>
			sudoRequestComes(type));

	/** The page's own word that it is hidden, as a locked phone's is. */
	const hide = async () => {
		await page.browser.evaluate(`(() => {
			Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
		})()`);
		await page.browser.wait("window.said.at(-1) === false");
	};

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
		// The alert after it is the first one.
		await hide();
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

	/** Opens Home and shows an alert of session `at` there. */
	const alerted = async (at: SessionId) => {
		await allowed();
		await page.open("/");
		await shownOf(JSON.stringify({ title: "Tidy the README", body: "Finished", session: at }));
	};

	/** What `request` on the store of noted clicks answers, once all asked of it before is done. */
	const inClicks = (request: string) =>
		page.browser.evaluate(`(async () => {
			const opened = Promise.withResolvers();
			const opening = indexedDB.open(${JSON.stringify(CLICKS_DB)}, 1);
			opening.onupgradeneeded = () => opening.result.createObjectStore(${JSON.stringify(CLICKS_STORE)});
			opening.onsuccess = opened.resolve;
			opening.onerror = () => opened.reject(opening.error);
			await opened.promise;
			const done = Promise.withResolvers();
			const asking = opening.result.transaction(${JSON.stringify(CLICKS_STORE)}, "readwrite");
			const asked = asking.objectStore(${JSON.stringify(CLICKS_STORE)}).${request};
			asking.oncomplete = done.resolve;
			asking.onabort = () => done.reject(asking.error);
			await done.promise;
			opening.result.close();
			return asked.result ?? null;
		})()`);
	const note = (click: unknown) => inClicks(`put(${JSON.stringify(click)}, ${JSON.stringify(CLICK_KEY)})`);

	const noted = () => inClicks(`get(${JSON.stringify(CLICK_KEY)})`);

	/** Waits until the plugin runs on the page, no click is noted any more, and the page went where one led. */
	const looked = async () => {
		await page.browser.wait("window.listening > 0 && location.search !== ''");
		while ((await noted()) !== null) await delay(20);
		await page.browser.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
	};

	/** The click that led to session `at` is over: it made one step, and no reload or later visit makes it again. */
	const over = async (at: SessionId) => {
		const steps = async () => (await page.browser.history()).urls.filter((url) => url.includes(at)).length;
		await looked();
		assert.equal(await steps(), 1);
		await page.browser.reload();
		await looked();
		await landed(at);
		assert.equal(await steps(), 1);
		await page.open("/");
		await looked();
		await page.browser.reload();
		await looked();
		assert.equal(await page.browser.evaluate("location.pathname"), "/");
		assert.equal(await steps(), 1);
	};

	/**
	 * Opens Pi and clicks the notification shown while it still loads. The page draws nothing before `window.draw()`, as
	 * React's own messages wait for it, so no plugin runs there and nothing of it hears the worker's message.
	 */
	const tappedLoading = async () => {
		const { identifier } = (await page.browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `{
				const { postMessage } = MessagePort.prototype;
				const { promise, resolve } = Promise.withResolvers();
				window.draw = resolve;
				MessagePort.prototype.postMessage = function (...message) {
					promise.then(() => postMessage.apply(this, message));
				};
				// How many of the page's own listened at each message.
				window.heard = [];
				EventTarget.prototype.addEventListener.call(navigator.serviceWorker, "message", () =>
					window.heard.push(window.listening));
			}`,
		})) as { readonly identifier: string };
		await page.open("/");
		await page.browser.call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
		await tap();
		await page.browser.wait("window.heard.length > 0");
		assert.deepEqual(await page.browser.evaluate("window.heard"), [0]);
	};

	it("clicked goes there once, and no reload or later visit goes there again", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await alerted(at);
		await clicked(at);
		await over(at);
	});

	it("clicked while Pi still loads goes to the session once it has", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await alerted(at);
		await tappedLoading();
		await page.browser.evaluate("window.draw()");
		await landed(at);
		await over(at);
	});

	it("clicked while Pi still loads goes to the session also if it is loaded again", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await alerted(at);
		await tappedLoading();
		await page.browser.reload();
		await landed(at);
		await over(at);
	});

	it("clicked right before a reload goes to the session", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await alerted(at);
		await tap();
		await page.browser.reload();
		await landed(at);
		await over(at);
	});

	it("clicked during a reload the server is slow to answer goes to the session", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await alerted(at);
		// What a reload tells the page at once. The page goes on until the answer, and then loads its old address.
		await page.browser.evaluate(`window.dispatchEvent(new Event("beforeunload"))`);
		await tap();
		await landed(at);
		await delay(1000);
		assert.notEqual(await noted(), null);
		await page.open("/");
		await landed(at);
		await looked();
	});

	it("goes to the session of a noted click once the page shows again", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		for (const shows of [
			`document.dispatchEvent(new Event("visibilitychange"))`,
			`window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`,
		]) {
			await page.open("/");
			await looked();
			await note({ session: at, at: Date.now() });
			await page.browser.evaluate(shows);
			await landed(at);
			await looked();
		}
	});

	it("takes a noted click away that is too old or none, and goes nowhere", async () => {
		const at = await session("Tidy the README", ["Done with it."]);
		await page.open("/");
		for (const click of [
			{ session: at, at: Date.now() - CLICK_TTL_MS - 1 },
			{ session: at },
			{ session: at, at: String(Date.now()) },
			{ session: "../../evil", at: Date.now() },
			{ session: 42, at: Date.now() },
			at,
		]) {
			await looked();
			await note(click);
			await page.browser.reload();
			await looked();
			assert.equal(await page.browser.evaluate("location.pathname"), "/", JSON.stringify(click));
		}
		// One that is neither does lead there.
		await note({ session: at, at: Date.now() - CLICK_TTL_MS / 2 });
		await page.browser.reload();
		await landed(at);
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
