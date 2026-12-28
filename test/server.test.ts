// The plugin as a Pi loads it, over its real routes: who may ask what, what a subscription must be, and what stays across
// a restart, a turn-off and a person's removal. Nothing here sends: `push.test.ts` does, with a transport of its own.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { AllPeople, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { ALL_ON, type PushStatus } from "../contract.ts";
import { serviceWorker } from "../service-worker.ts";
import { asking, DEVICE, ENDPOINT, subscriptionAt } from "./client.ts";
import { copyPluginTo, pluginCopy } from "./plugin-copy.ts";

const PLUGIN = pluginCopy();
const OTHER_DEVICE = "5d2c4c0e-52a5-4b5e-8f39-1a2b3c4d5e6f";
const SESSION = ids.session("3f4a7b2c-1d5e-4f6a-8b9c-0d1e2f3a4b5c");
const VIEW = "7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d";
const VIEWING = { session: SESSION, view: VIEW, visible: true, beat: 0 };

describe("the routes", () => {
	let server: TestServer;
	before(async () => {
		server = await testServer({ plugins: [PLUGIN] }, context);
	});
	after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	const signedIn = async (name: string) => asking(server, await person(server, { name }, context));

	it("serves the worker script to anyone, as a script no sandbox holds, beside Pi's own", async () => {
		const response = await fetch(`http://127.0.0.1:${server.port}/x/web-push/sw.js`);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
		assert.equal(response.headers.get("cache-control"), "no-cache");
		assert.equal(response.headers.get("content-disposition"), null);
		assert.doesNotMatch(response.headers.get("content-security-policy") ?? "", /sandbox/);
		const script = await response.text();
		assert.equal(script, serviceWorker((await (await signedIn("Ann")).status()).publicKey));
		assert.match(script, /addEventListener\("push"/);
		assert.match(script, /addEventListener\("notificationclick"/);

		const base = await fetch(`http://127.0.0.1:${server.port}/sw.js`);
		assert.equal(base.status, 200);
		assert.notEqual(await base.text(), script);
	});

	it("answers 401 to a caller who isn't signed in", async () => {
		const at = `http://127.0.0.1:${server.port}/x/web-push`;
		assert.equal((await fetch(`${at}/status?device=${DEVICE}`)).status, 401);
		for (const route of ["subscribe", "unsubscribe", "settings", "viewing", "test"]) {
			const response = await fetch(`${at}/${route}`, { method: "POST", body: JSON.stringify({ device: DEVICE }) });
			assert.equal(response.status, 401, route);
		}
	});

	it("refuses another site's request, whatever token it carries", async () => {
		const ann = await signedIn("Ann");
		await ann.subscribe();
		const bodies: Record<string, unknown> = {
			subscribe: { device: DEVICE, subscription: subscriptionAt(ENDPOINT) },
			unsubscribe: { device: DEVICE },
			settings: { device: DEVICE, ...ALL_ON },
			viewing: VIEWING,
			test: { device: DEVICE },
		};
		for (const headers of [
			{ Origin: "https://evil.example" },
			{ "Sec-Fetch-Site": "cross-site" },
			{ Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
		] as Record<string, string>[])
			for (const [route, body] of Object.entries(bodies))
				assert.equal((await ann.post(route, body, headers)).status, 403, `${route} ${JSON.stringify(headers)}`);
		assert.equal((await ann.status()).subscribed, true);
		// The page's own requests carry both, and pass.
		const own = { Origin: `http://127.0.0.1:${server.port}`, "Sec-Fetch-Site": "same-origin" };
		assert.equal((await ann.post("unsubscribe", { device: DEVICE }, own)).status, 200);
	});

	it("refuses a signed-in principal that is no person on settings and viewing", async () => {
		const at = `http://127.0.0.1:${server.port}/x/web-push`;
		for (const [who, principal] of [
			["worker", { kind: "worker", session: SESSION }],
			["server", { kind: "server" }],
		] as const)
			for (const [route, body] of [
				["settings", { device: DEVICE, ...ALL_ON }],
				["viewing", VIEWING],
			] as const) {
				const response = await fetch(`${at}/${route}`, {
					method: "POST",
					headers: { Authorization: `Bearer ${server.token(principal)}` },
					body: JSON.stringify(body),
				});
				assert.equal(response.status, 403, `${who} ${route}`);
			}
	});

	it("takes a person's word on what they see", async () => {
		const ann = await signedIn("Ann");
		assert.equal(await ann.viewing(VIEWING), null);
	});
	it("answers a device's status whole, with a public key a browser can subscribe with", async () => {
		const ann = await signedIn("Ann");
		const { publicKey, serverTime, ...rest } = await ann.status();
		assert.deepEqual(rest, { subscribed: false, settings: ALL_ON, lastSentAt: null, lastError: null });
		assert.ok(Number.isInteger(serverTime));
		const key = Buffer.from(publicKey, "base64url");
		assert.equal(key.length, 65);
		assert.equal(key[0], 0x04);
	});

	it("keeps one subscription per device, and forgets only the device asked", async () => {
		const ann = await signedIn("Ann");
		assert.equal((await ann.subscribe()).subscribed, true);
		assert.equal((await ann.subscribe("https://updates.push.services.mozilla.com/wpush/v2/x")).subscribed, true);
		await ann.subscribe(ENDPOINT, OTHER_DEVICE);
		assert.equal((await ann.unsubscribe()).subscribed, false);
		assert.equal((await ann.unsubscribe()).subscribed, false);
		assert.equal((await ann.status(OTHER_DEVICE)).subscribed, true);
	});

	it("refuses settings and viewing bodies it doesn't know", async () => {
		const ann = await signedIn("Ann");
		for (const [what, body] of Object.entries({
			"settings without failed": { device: DEVICE, finished: true, needsInput: true },
			"settings with a non-bool": { device: DEVICE, ...ALL_ON, failed: "yes" },
			"settings with a person of its own": { device: DEVICE, ...ALL_ON, person: "ann" },
			"settings for a device that is no UUID": { device: "../ann", ...ALL_ON },
		}))
			assert.equal((await ann.post("settings", body)).status, 400, what);
		for (const [what, body] of Object.entries({
			"viewing without beat": { session: SESSION, view: VIEW, visible: true },
			"viewing with a non-bool": { ...VIEWING, visible: "yes" },
			"viewing with a person of its own": { ...VIEWING, person: "ann" },
			"viewing for a session that is no UUID": { ...VIEWING, session: "../evil" },
			"viewing from a view that is no UUID": { ...VIEWING, view: "../evil" },
			"viewing with a negative beat": { ...VIEWING, beat: -1 },
		}))
			assert.equal((await ann.post("viewing", body)).status, 400, what);
		assert.equal((await ann.post("settings", "x".repeat(9 * 1024))).status, 413);
		assert.equal((await ann.post("viewing", "x".repeat(9 * 1024))).status, 413);
	});
	it("keeps a person's device from everyone else, also under the same device id", async () => {
		const ann = await signedIn("Ann");
		const ben = await signedIn("Ben");
		await ann.subscribe();
		assert.equal((await ben.status()).subscribed, false);
		const test = await ben.post("test", { device: DEVICE });
		assert.equal(test.status, 404);
		assert.equal(((await test.json()) as { outcome: string }).outcome, "none");
		await ben.unsubscribe();
		assert.equal((await ann.status()).subscribed, true);
		await ben.subscribe();
		await ann.unsubscribe();
		assert.equal((await ben.status()).subscribed, true);
	});

	it("refuses an endpoint that is not public https, and keeps nothing", async () => {
		const ann = await signedIn("Ann");
		for (const endpoint of [
			"http://fcm.googleapis.com/fcm/send/test",
			"https://user:secret@fcm.googleapis.com/fcm/send/test",
			"https://127.0.0.1/push",
			"https://[::1]/push",
			"https://10.0.0.1/push",
			"https://192.168.1.10/push",
			"https://100.101.102.103/push",
			"https://pi.tail1234.ts.net/push",
			"https://localhost/push",
			"not a url",
		]) {
			const body = { device: DEVICE, subscription: subscriptionAt(endpoint) };
			assert.equal((await ann.post("subscribe", body)).status, 400, endpoint);
		}
		assert.equal((await ann.status()).subscribed, false);
	});

	it("refuses a body it doesn't know", async () => {
		const ann = await signedIn("Ann");
		const good = subscriptionAt(ENDPOINT);
		for (const [what, body] of Object.entries({
			"no JSON": "{",
			"no object": [],
			"no device": { subscription: good },
			"a device that is no UUID": { device: "../ann", subscription: good },
			"no subscription": { device: DEVICE },
			"no keys": { device: DEVICE, subscription: { endpoint: ENDPOINT } },
			"a short p256dh": { device: DEVICE, subscription: { ...good, keys: { ...good.keys, p256dh: "BAAA" } } },
			"a short auth": { device: DEVICE, subscription: { ...good, keys: { ...good.keys, auth: "AAAA" } } },
			"an auth that is no base64url": {
				device: DEVICE,
				subscription: { ...good, keys: { ...good.keys, auth: "!".repeat(22) } },
			},
			"a long endpoint": { device: DEVICE, subscription: { ...good, endpoint: `${ENDPOINT}${"a".repeat(2048)}` } },
			"a person of its own": { device: DEVICE, subscription: good, person: "ann" },
		}))
			assert.equal((await ann.post("subscribe", body)).status, 400, what);
		assert.equal((await ann.post("subscribe", "x".repeat(9 * 1024))).status, 413);
		assert.equal((await ann.post("test", {})).status, 400);
		assert.equal((await ann.post("unsubscribe", { device: 1 })).status, 400);
		assert.equal((await ann.ask("status")).status, 400);
		assert.equal((await ann.status()).subscribed, false);
	});

	it("forgets a removed person's devices", async () => {
		const gone = await person(server, { name: "Gone" }, context);
		const them = asking(server, gone);
		const ann = await signedIn("Ann");
		await them.subscribe();
		await ann.subscribe();
		const admin = await server.client(await owner(server, context), context);
		await admin.root(
			async (ctx) => (await ctx.get(AllPeople, {})).removePerson({ person: gone.person }, ctx),
			context,
		);
		// The step runs after the removal's commit, as a job of the things store; the test's own token still asks as them.
		while ((await them.status()).subscribed);
		assert.equal((await ann.status()).subscribed, true);
	});

	it("gives a new subscription all alerts switched on", async () => {
		const ann = await signedIn("Ann");
		assert.deepEqual((await ann.subscribe()).settings, ALL_ON);
		assert.deepEqual((await ann.status()).settings, ALL_ON);
	});

	it("keeps a device's alert settings", async () => {
		const ann = await signedIn("Ann");
		await ann.subscribe();
		const settings = { finished: false, needsInput: true, failed: false };
		assert.deepEqual((await ann.configure(settings)).settings, settings);
		assert.deepEqual((await ann.status()).settings, settings);
	});

	it("keeps no settings for a device without a subscription", async () => {
		const ann = await signedIn("Ann");
		const settings = { finished: false, needsInput: false, failed: false };
		assert.deepEqual((await ann.configure(settings)).settings, ALL_ON);
		assert.deepEqual((await ann.subscribe()).settings, ALL_ON);
		assert.deepEqual((await ann.status()).settings, ALL_ON);
	});

	it("keeps settings when the same subscription is sent again", async () => {
		const ann = await signedIn("Ann");
		const subscription = subscriptionAt(ENDPOINT);
		const body = { device: DEVICE, subscription };
		assert.equal((await ann.post("subscribe", body)).status, 200);
		const settings = { finished: false, needsInput: true, failed: false };
		await ann.configure(settings);
		const again = await ann.post("subscribe", body);
		assert.equal(again.status, 200);
		assert.deepEqual(((await again.json()) as PushStatus).settings, settings);
		assert.deepEqual((await ann.status()).settings, settings);
	});

	it("starts every alert on again after an unsubscribe and a subscribe", async () => {
		const ann = await signedIn("Ann");
		await ann.subscribe();
		const off = { finished: false, needsInput: false, failed: false };
		assert.deepEqual((await ann.configure(off)).settings, off);
		assert.equal((await ann.unsubscribe()).subscribed, false);
		assert.deepEqual((await ann.subscribe()).settings, ALL_ON);
		assert.deepEqual((await ann.status()).settings, ALL_ON);
	});

	it("keeps two people's settings apart under the same device id", async () => {
		const ann = await signedIn("Ann");
		const ben = await signedIn("Ben");
		await ann.subscribe();
		await ben.subscribe();
		const annSettings = { finished: false, needsInput: true, failed: false };
		const benSettings = { finished: true, needsInput: false, failed: false };
		assert.deepEqual((await ann.configure(annSettings)).settings, annSettings);
		assert.deepEqual((await ben.configure(benSettings)).settings, benSettings);
		assert.deepEqual((await ann.status()).settings, annSettings);
		assert.deepEqual((await ben.status()).settings, benSettings);
	});

	it("keeps the status when the same subscription is subscribed again", async () => {
		const ann = await signedIn("Ann");
		const subscription = subscriptionAt(ENDPOINT);
		const body = { device: DEVICE, subscription };
		await ann.post("subscribe", body);
		await ann.configure({ finished: false, needsInput: true, failed: false });
		const before = await ann.status();
		const again = await ann.post("subscribe", body);
		assert.equal(again.status, 200);
		const after = (await again.json()) as PushStatus;
		assert.equal(after.subscribed, before.subscribed);
		assert.equal(after.publicKey, before.publicKey);
		assert.deepEqual(after.settings, before.settings);
		assert.equal(after.lastSentAt, before.lastSentAt);
		assert.equal(after.lastError, before.lastError);
		assert.ok(after.serverTime >= before.serverTime);
	});
});

it("keeps the key pair and the subscriptions across a restart", async () => {
	const first = await testServer({ plugins: [PLUGIN] }, context);
	const ann = await person(first, { name: "Ann" }, context);
	// Asked at once at the first use: one pair is made.
	const keys = await Promise.all(Array.from({ length: 8 }, async () => (await asking(first, ann).status()).publicKey));
	assert.equal(new Set(keys).size, 1);
	await asking(first, ann).subscribe();
	const second = await first.restart(context);
	try {
		const { publicKey, subscribed } = await asking(second, ann).status();
		assert.equal(publicKey, keys[0]);
		assert.equal(subscribed, true);
		assert.deepEqual([...first.errors, ...second.errors], []);
	} finally {
		await second.close(context);
	}
});

it("added to a running Pi, turned off and on: its routes come and go, Pi's worker and its data stay", async () => {
	const server = await testServer({}, context);
	try {
		const ann = asking(server, await person(server, { name: "Ann" }, context));
		// Pi answers its page at any address nobody serves, so the plugin's are gone once none answers as the plugin did.
		const gone = async () => {
			for (const path of ["sw.js", `status?device=${DEVICE}`])
				assert.match((await ann.ask(path)).headers.get("content-type") ?? "", /^text\/html/, path);
			for (const path of ["subscribe", "unsubscribe", "settings", "viewing", "test"])
				assert.equal((await ann.post(path, { device: DEVICE })).status, 404, path);
		};
		await gone();
		// In the Pi's own root, as a plugin people turn off: `testServer`'s `plugins` are required ones.
		copyPluginTo(join(server.userRoot, "web-push"));
		await server.apply(context);
		const { publicKey } = await ann.subscribe();

		const { plugins } = (await server.host.registry(ServerRuntime, context)).value;
		const turn = async (on: boolean) => {
			const answer = await plugins.change({ kind: "switch", request: { plugins: ["web-push"], on } }, context);
			assert.equal(answer.kind, "delivered", JSON.stringify(answer));
		};
		await turn(false);
		await gone();
		assert.equal((await fetch(`http://127.0.0.1:${server.port}/sw.js`)).status, 200);

		await turn(true);
		const back = await ann.status();
		assert.equal(back.publicKey, publicKey);
		assert.equal(back.subscribed, true);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
