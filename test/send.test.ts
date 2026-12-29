// How a send ends. The answers of a push service come from a plain HTTP server on loopback behind the real `web-push`, its
// connections led there by the test's own agent; the guard's own cases keep the plugin's agent, with a resolver of theirs.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import { Agent } from "node:https";
import { type AddressInfo, connect } from "node:net";
import { it, type TestContext } from "node:test";
import webPush from "web-push";
import type { Address } from "../endpoint.ts";
import { RETRY_DELAYS_MS, type Sending, sendMessage, sendTest, TEST_PAYLOAD } from "../send.ts";

const { generateVAPIDKeys, sendNotification } = webPush;
const KEYS = generateVAPIDKeys();
const SUBSCRIPTION = {
	endpoint: "https://push.example.com/send/secret-path?token=secret-query",
	keys: { p256dh: generateVAPIDKeys().publicKey, auth: Buffer.alloc(16, 7).toString("base64url") },
};
const resolve = async (): Promise<Address[]> => [{ address: "142.250.74.74", family: 4 }];

/** A push service answering as `answer`, and the way to it: the real client, over a plain connection to loopback. */
async function pushService(t: TestContext, answer: RequestListener) {
	const requests: IncomingMessage[] = [];
	const server = createServer((request, response) => {
		requests.push(request);
		answer(request, response);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	const { port } = server.address() as AddressInfo;
	class ToLoopback extends Agent {
		override createConnection() {
			return connect(port, "127.0.0.1");
		}
	}
	const sending: Sending = {
		resolve,
		send: (subscription, payload, options) =>
			sendNotification(subscription, payload, { ...options, agent: new ToLoopback() }),
	};
	return { requests, sending };
}

/** Asserts that `text` holds neither the private key nor the endpoint past its host. */
function safe(text: string): void {
	assert.ok(!text.includes(KEYS.privateKey), "no private key");
	assert.ok(!text.includes("secret"), "no endpoint path or query");
}

it("hands web-push the fixed payload, this pair and a short time to live", async () => {
	const calls: Parameters<typeof sendNotification>[] = [];
	const send: typeof sendNotification = async (...args) => {
		calls.push(args);
		return { statusCode: 201 };
	};
	assert.deepEqual(await sendTest({ send, resolve }, SUBSCRIPTION, KEYS), { kind: "sent" });
	assert.equal(calls.length, 1);
	const [subscription, payload, options] = calls[0]!;
	assert.deepEqual(subscription, SUBSCRIPTION);
	assert.equal(payload, TEST_PAYLOAD);
	assert.deepEqual(JSON.parse(payload), {
		title: "Pi Roam",
		body: "Test notification: Web Push works on this device.",
	});
	assert.equal(options.TTL, 60);
	assert.equal(options.vapidDetails.publicKey, KEYS.publicKey);
	assert.equal(options.vapidDetails.privateKey, KEYS.privateKey);
});

it("sends the message's own payload and time to live", async () => {
	const calls: Parameters<typeof sendNotification>[] = [];
	const send: typeof sendNotification = async (...args) => {
		calls.push(args);
		return { statusCode: 201 };
	};
	const message = { payload: JSON.stringify({ title: "Done", body: "It finished." }), ttl: 1234 };
	assert.deepEqual(await sendMessage({ send, resolve }, SUBSCRIPTION, message, KEYS), { kind: "sent" });
	assert.equal(calls.length, 1);
	const [, payload, options] = calls[0]!;
	assert.equal(payload, message.payload);
	assert.equal(options.TTL, message.ttl);
});

it("sends an encrypted, signed request the push service takes", async (t) => {
	const { requests, sending } = await pushService(t, (_request, response) => response.writeHead(201).end());
	assert.deepEqual(await sendTest(sending, SUBSCRIPTION, KEYS), { kind: "sent" });
	const [request] = requests;
	assert.equal(request?.method, "POST");
	assert.equal(request?.headers.ttl, "60");
	assert.equal(request?.headers["content-encoding"], "aes128gcm");
	assert.match(request?.headers.authorization ?? "", new RegExp(`^vapid t=[^,]+, k=${KEYS.publicKey}$`));
});

for (const status of [301, 302, 307, 308])
	it(`takes a ${status} as a failure and never follows it`, async (t) => {
		const { requests, sending } = await pushService(t, (_request, response) =>
			response.writeHead(status, { Location: "/followed" }).end(),
		);
		assert.deepEqual(await sendTest(sending, SUBSCRIPTION, KEYS), {
			kind: "failed",
			error: `The push service push.example.com refused the notification (HTTP ${status}).`,
		});
		assert.deepEqual(
			requests.map(({ url }) => url),
			["/send/secret-path?token=secret-query"],
		);
	});

for (const status of [404, 410])
	it(`takes a ${status} as an expired subscription`, async (t) => {
		const { sending } = await pushService(t, (_request, response) => response.writeHead(status).end());
		const outcome = await sendTest(sending, SUBSCRIPTION, KEYS);
		assert.equal(outcome.kind, "expired");
		assert.match(outcome.kind === "expired" ? outcome.error : "", /expired; removed/);
	});

it("says a refusal's status, never the service's own words", async (t) => {
	const { sending } = await pushService(t, (_request, response) => response.writeHead(403).end("secret words"));
	const outcome = await sendTest(sending, SUBSCRIPTION, KEYS);
	assert.equal(outcome.kind, "failed");
	const { error } = outcome as { readonly error: string };
	assert.match(error, /HTTP 403/);
	safe(error);
});

for (const status of [429, 500, 503])
	it(`gives a ${status} answer a send to try again`, async (t) => {
		const { sending } = await pushService(t, (_request, response) => response.writeHead(status).end("secret words"));
		const outcome = await sendTest(sending, SUBSCRIPTION, KEYS);
		assert.deepEqual(outcome, {
			kind: "failed",
			error: `The push service push.example.com refused the notification (HTTP ${status}).`,
			again: true,
			// Only of this one is it sure that nothing was taken.
			...(status === 429 ? { refused: true } : {}),
		});
		safe(JSON.stringify(outcome));
	});

for (const status of [400, 403, 413])
	it(`takes a ${status} answer as final`, async (t) => {
		const { sending } = await pushService(t, (_request, response) => response.writeHead(status).end("secret words"));
		const outcome = await sendTest(sending, SUBSCRIPTION, KEYS);
		assert.deepEqual(outcome, {
			kind: "failed",
			error: `The push service push.example.com refused the notification (HTTP ${status}).`,
		});
		safe(JSON.stringify(outcome));
	});

it("waits one, two and four seconds before retrying an alert", () => {
	assert.deepEqual(RETRY_DELAYS_MS, [1000, 2000, 4000]);
});

it("gives up on a service that never ends its answer", async (t) => {
	const { sending } = await pushService(t, (_request, response) => {
		response.writeHead(201);
		response.write("more to come");
	});
	assert.deepEqual(await sendTest(sending, SUBSCRIPTION, KEYS, 100), {
		kind: "failed",
		error: "The push service push.example.com did not answer in time.",
	});
});

it("keeps an unknown error's text, and any key in it, out of the outcome", async () => {
	const send = async () => {
		throw new Error(`bad key ${KEYS.privateKey} for ${SUBSCRIPTION.endpoint}`);
	};
	const outcome = await sendTest({ send, resolve }, SUBSCRIPTION, KEYS);
	assert.equal(outcome.kind, "failed");
	safe(JSON.stringify(outcome));
});

it("judges the endpoint again before a send: a private one is never handed to web-push", async () => {
	let sent = 0;
	const send = async () => {
		sent++;
		return { statusCode: 201 };
	};
	const outcome = await sendTest({ send, resolve }, { ...SUBSCRIPTION, endpoint: "https://127.0.0.1/push" }, KEYS);
	assert.deepEqual(outcome, { kind: "failed", error: "The push endpoint is not a public address." });
	assert.equal(sent, 0);
});

it("hands web-push the URL as it was judged, not the text it came as", async () => {
	const endpoints: string[] = [];
	const send: typeof sendNotification = async ({ endpoint }) => {
		endpoints.push(endpoint);
		return { statusCode: 201 };
	};
	const endpoint = "https:/push.example.com\\@127.0.0.1/x";
	assert.deepEqual(await sendTest({ send, resolve }, { ...SUBSCRIPTION, endpoint }, KEYS), { kind: "sent" });
	assert.deepEqual(endpoints, ["https://push.example.com/@127.0.0.1/x"]);
});

it("refuses, at the real connection, a public name that resolves to a private address", async () => {
	const asked: string[] = [];
	const sending: Sending = {
		send: sendNotification,
		resolve: async (hostname) => {
			asked.push(hostname);
			return [{ address: "127.0.0.1", family: 4 }];
		},
	};
	assert.deepEqual(await sendTest(sending, SUBSCRIPTION, KEYS), {
		kind: "failed",
		error: "The push endpoint resolves to an address that is not public.",
	});
	assert.deepEqual(asked, ["push.example.com"]);
});
