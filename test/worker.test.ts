// Requests and restarts with nothing of Pi a stand-in: a session's own worker process places a request's card and, once it
// is answered, has the agent go on. The plugin is whole but for the push service. (A test harness's worker takes no
// deliveries, so a request settled there would start a second worker for the same session.)
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	Question,
	Request,
	type RequestId,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import {
	agentAsks,
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { rowsOf } from "./alerts-world.ts";
import { asking } from "./client.ts";
import { spiedCopy } from "./plugin-copy.ts";
import { scriptedSession, toldOf, writeTo } from "./session.ts";

const { plugin, spied, service } = spiedCopy();
let server: TestServer;
let boss: PagePerson;
let session: SessionId;

beforeEach(async () => {
	spied.length = 0;
	service.answers = async () => 201;
	server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	boss = await owner(server, context);
	await asking(server, boss).subscribe();
	session = await scriptedSession(server, boss, "Tidy the README", ["Done."]);
	await writeTo(server, session, boss);
	await sentInAll(1);
});
afterEach(async () => {
	await server.close(context);
	assert.deepEqual(server.errors, []);
});

const says = () => spied.map(({ payload }) => (JSON.parse(payload) as { readonly body: string }).body);
const sentInAll = async (count: number) => {
	while (spied.length < count) await delay(10);
};
/** Has the session's agent ask a question; the request, once the server read its card. */
const asks = async (): Promise<RequestId> => {
	const question = { input: { question: "Which?" }, why: "To go on" };
	const request = await agentAsks(server.host, session, Question, question, context);
	while (!rowsOf(server.dataDir, "open-requests").some((row) => row.request === request)) await delay(10);
	return request;
};
const decline = async (request: RequestId) => {
	const client = await server.client(boss, context);
	await client.root(async (ctx) => (await ctx.get(Request, { request })).decline!({}, ctx), context);
};

it("says Needs your input once however many requests wait together, Finished once none does, and then asks anew", async () => {
	const first = await asks();
	const second = await asks();
	// Each of these starts the agent, whose answer is no finish while a request waits.
	await decline(first);
	const third = await asks();
	await decline(second);
	await decline(third);
	await sentInAll(3);
	await asks();
	await sentInAll(4);
	assert.deepEqual(says(), ["Finished", "Needs your input", "Finished", "Needs your input"]);
});

it("doesn't ask a push service again for a request settled meanwhile", async () => {
	const asked = Promise.withResolvers<RequestId>();
	service.answers = async () => {
		service.answers = async () => 201;
		await decline(await asked.promise);
		return 503;
	};
	asked.resolve(await asks());
	await sentInAll(3);
	// Longer than the first wait before a retry.
	await delay(1500);
	assert.deepEqual(says(), ["Finished", "Needs your input", "Finished"]);
});

it("goes on alerting after a restart, and repeats nothing from before", async () => {
	const waiting = await asks();
	await sentInAll(2);
	const before = toldOf(server, session);

	const stopped = server;
	server = await stopped.restart(context);
	assert.deepEqual(stopped.errors, []);
	// The request still waits: another is the same wait.
	const other = await asks();
	await decline(waiting);
	await decline(other);
	await sentInAll(3);
	assert.notEqual(toldOf(server, session), before);
	await asks();
	await sentInAll(4);
	assert.deepEqual(says(), ["Finished", "Needs your input", "Finished", "Needs your input"]);
});
