// What a test's end does to a device, over the real routes, store and Secrets, with a transport of the test's own in the
// network's place: a facet of the plugin's parts, as `server.ts` puts them together.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import type webPush from "web-push";
import { serveAlerts } from "../alerts.ts";
import { servePush } from "../push.ts";
import { serveRoutes } from "../routes.ts";
import { TEST_PAYLOAD } from "../send.ts";
import { asking, ENDPOINT } from "./client.ts";

type Send = typeof webPush.sendNotification;
type Sent = Parameters<Send>;

/** What the push service does with the next sends. */
let service: Send;
let sent: Sent[];
let server: TestServer;
let ann: ReturnType<typeof asking>;

const answers =
	(statusCode: number): Send =>
	async () => {
		if (statusCode < 300) return { statusCode };
		throw Object.assign(new Error("Received unexpected response code"), { statusCode, endpoint: ENDPOINT });
	};

beforeEach(async () => {
	sent = [];
	service = answers(201);
	const facet = defineFacet((host) => {
		servePush(host, {
			resolve: async () => [{ address: "142.250.74.74", family: 4 }],
			send: (...args) => {
				sent.push(args);
				return service(...args);
			},
		});
		serveAlerts(host);
		serveRoutes(host);
	});
	server = await testServer({ facets: [{ name: "web-push", facet }] }, context);
	ann = asking(server, await person(server, { name: "Ann" }, context));
});
afterEach(async () => {
	await server.close(context);
	assert.deepEqual(server.errors, []);
});

it("sends the fixed payload to the device's endpoint and keeps when", async () => {
	const { publicKey } = await ann.subscribe();
	const { outcome, status } = await ann.test();
	assert.equal(outcome, "sent");
	assert.equal(status.subscribed, true);
	assert.equal(status.lastError, null);
	assert.ok(status.lastSentAt !== null && status.lastSentAt <= status.serverTime);
	assert.equal(sent.length, 1);
	const [subscription, payload, options] = sent[0]!;
	assert.equal(subscription.endpoint, ENDPOINT);
	assert.equal(payload, TEST_PAYLOAD);
	assert.equal(options.vapidDetails.publicKey, publicKey);
	assert.equal((await ann.status()).lastSentAt, status.lastSentAt);
});

for (const code of [404, 410])
	it(`removes the subscription a ${code} says is gone, and says so`, async () => {
		await ann.subscribe();
		service = answers(code);
		const { outcome, status } = await ann.test();
		assert.equal(outcome, "expired");
		assert.equal(status.subscribed, false);
		assert.match(status.lastError ?? "", /expired; removed/);
		assert.equal((await ann.post("test", { device: "0b7f9a52-6f0e-4c0e-9d5e-3f1f4f6f2a10" })).status, 404);
		assert.equal(sent.length, 1);
		// Subscribed anew, the old error is gone.
		assert.equal((await ann.subscribe()).lastError, null);
	});

it("keeps the subscription and the last success beside another failure, and clears the error at the next success", async () => {
	await ann.subscribe();
	const first = await ann.test();
	service = answers(302);
	const { outcome, status } = await ann.test();
	assert.equal(outcome, "failed");
	assert.equal(status.subscribed, true);
	assert.match(status.lastError ?? "", /HTTP 302/);
	assert.equal(status.lastSentAt, first.status.lastSentAt);
	service = answers(201);
	assert.equal((await ann.test()).status.lastError, null);
});

it("drops the end of a send whose device subscribed anew meanwhile", async () => {
	await ann.subscribe();
	const renewed = "https://fcm.googleapis.com/fcm/send/renewed";
	service = async (...args) => {
		await ann.subscribe(renewed);
		return answers(410)(...args);
	};
	const { status } = await ann.test();
	assert.equal(status.subscribed, true);
	assert.equal(status.lastError, null);
	service = answers(201);
	await ann.test();
	assert.equal(sent.at(-1)?.[0].endpoint, renewed);
});

it("signs with the same key pair for the same subscription after a restart", async () => {
	const ben = await person(server, { name: "Ben" }, context);
	const before = asking(server, ben);
	await before.subscribe();
	assert.equal((await before.test()).outcome, "sent");

	const first = server;
	server = await first.restart(context);
	assert.deepEqual(first.errors, []);
	assert.equal(server.dataDir, first.dataDir);

	const after = asking(server, ben);
	assert.equal((await after.status()).subscribed, true);
	const { outcome, status } = await after.test();
	assert.equal(outcome, "sent");
	assert.equal(status.subscribed, true);
	assert.equal(sent.length, 2);
	const [[toBefore, , { vapidDetails: kept }], [toAfter, , { vapidDetails: read }]] = sent as [Sent, Sent];
	assert.equal(Buffer.from(kept.privateKey, "base64url").length, 32);
	assert.equal(read.publicKey, kept.publicKey);
	// Compared as a boolean: a failure must not print the key.
	assert.ok(read.privateKey === kept.privateKey, "the private key is the one kept before the restart");
	assert.deepEqual(toAfter, toBefore);
});

it("keeps the private key out of every answer and of the data directory in the clear", async () => {
	const texts: string[] = [];
	const { publicKey } = await ann.subscribe();
	service = async (_subscription, _payload, { vapidDetails }) => {
		throw new Error(`bad key ${vapidDetails.privateKey}`);
	};
	texts.push(JSON.stringify(await ann.test()), JSON.stringify(await ann.status()));
	const { privateKey } = sent[0]![2].vapidDetails;
	assert.equal(Buffer.from(privateKey, "base64url").length, 32);
	for (const text of texts) assert.ok(!text.includes(privateKey));

	let sawPublic = false;
	for (const entry of await readdir(server.dataDir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const bytes = await readFile(join(entry.parentPath, entry.name));
		assert.ok(!bytes.includes(privateKey), `${entry.name} holds the private key`);
		assert.ok(!bytes.includes(Buffer.from(privateKey, "base64url")), `${entry.name} holds the private key's bytes`);
		sawPublic ||= bytes.includes(publicKey);
	}
	// The scan reads the store the key pair's row is in.
	assert.ok(sawPublic, "the public key is in the store");
});
