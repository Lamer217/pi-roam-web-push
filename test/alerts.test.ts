// Which end of a session's work alerts whom, with a real session, its worker's own facet and the real store: only the
// model and the push service are the test's own. "Nothing was sent" is shown by the next thing that is: a session's
// reports come in order. A request's card is placed as the sessions plugin places it, whose worker facet a test harness
// leaves out; `worker.test.ts` has whole workers.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	AllPeople,
	BACKGROUND_CONTEXT as context,
	Question,
	type RequestId,
	type SessionId,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { agentAsks, person, type TestHarness, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { alertsWorlds, type World } from "./alerts-world.ts";

// Words that must stay in the session; none is in its title.
const ASKED = "zebra-question";
const ANSWER = "quokka-answer";
const BROKEN = "walrus-error";

const newWorld = alertsWorlds();
let world: World;
let h: TestHarness;

beforeEach(async () => {
	world = await newWorld();
	h = await world.harness();
	await world.subscribe(world.boss, "boss");
});
afterEach(async () => {
	const said = JSON.stringify([world.server.errors, h.errors]);
	await world.close();
	assert.equal(said, "[[],[]]");
});

const answers = (text = ANSWER) => fauxAssistantMessage([fauxText(text)]);
const fails = () => fauxAssistantMessage([], { stopReason: "error", errorMessage: BROKEN });

/** An answer that comes once `open` was called; a Stop ends the wait. */
function gated() {
	const asked = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const step = async (_context: unknown, options: { readonly signal?: AbortSignal } | undefined) => {
		asked.resolve();
		const stopped = new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve()));
		await Promise.race([gate.promise, stopped]);
		return answers();
	};
	return { step, asked: asked.promise, open: () => gate.resolve() };
}

const bodies = () => world.sent.map(({ says }) => says.body);
const names = () => world.sent.map(({ endpoint }) => endpoint.slice(endpoint.lastIndexOf("/") + 1)).sort();

/** Has the session's agent ask a question, its card in the main conversation. */
async function asks(harness = h): Promise<void> {
	const input = { question: ASKED };
	const request = await agentAsks(world.server.host, harness.session, Question, { input, why: ASKED }, context);
	await placeCard(request, harness);
}

/** Places the card of `request`. */
async function placeCard(request: RequestId, harness = h): Promise<void> {
	const root = await (await harness.harness(context)).durable.root(context);
	const data = { request, toolCall: "ask" };
	const card = await root.submit({ type: "write", entry: { kind: "pi.things.request", data } }, context);
	await card.wait(context);
}

const rename = (session: SessionId, name: string) =>
	world.server.host.root(
		async (ctx) => (await ctx.get(Workspace, { workspace: session })).setName!({ name }, ctx),
		context,
	);

describe("how a session's work ends", () => {
	it("says Finished once for an answer, with the title and nothing else of the session", async () => {
		await rename(h.session, "Fix the login form that breaks on Safari and Firefox");
		h.respond([answers(), answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		assert.deepEqual(world.sent[0]!.says, {
			title: "Fix the login form that breaks on Safar…",
			body: "Finished",
			session: h.session,
		});
		assert.equal(world.sent[0]!.ttl, 3600);
		await h.ask(ASKED, context);
		await world.sentInAll(2);
		assert.deepEqual(bodies(), ["Finished", "Finished"]);
		// Nor is any of it in what the plugin keeps.
		const kept = ["participants", "reads", "open-requests", "told", "sends"].map((table) => world.rows(table));
		assert.equal(world.rows("told").length, 1);
		for (const word of [ASKED, ANSWER, "Safari"]) assert.ok(!JSON.stringify([world.sent, kept]).includes(word), word);
	});

	it("says Failed once for an error, never its words", async () => {
		h.respond([fails(), answers()]);
		assert.equal((await h.ask(ASKED, context)).status, "unanswered");
		await world.sentInAll(1);
		assert.deepEqual(bodies(), ["Failed"]);
		await h.ask(ASKED, context);
		await world.sentInAll(2);
		assert.deepEqual(bodies(), ["Failed", "Finished"]);
		const kept = ["told", "sends"].map((table) => world.rows(table));
		assert.ok(!JSON.stringify([world.sent, kept]).includes(BROKEN));
	});

	it("says nothing of a run a person stopped", async () => {
		const slow = gated();
		h.respond([slow.step, fails()]);
		const asked = h.ask(ASKED, context);
		await slow.asked;
		await (await (await h.harness(context)).durable.root(context)).abort(context);
		assert.equal((await asked).status, "unanswered");
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		assert.deepEqual(bodies(), ["Failed"]);
	});

	it("waits for every other conversation, and says nothing of their ends", async () => {
		const open = await h.harness(context);
		const root = await open.durable.root(context);
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		const at = (await root.entries({}, 1, undefined, context)).items[0]!.id;
		const other = await root.fork(at, { ownership: { kind: "ownerless" } }, context);
		const slow = gated();
		h.respond([slow.step, answers(), fails()]);
		const author = { kind: "person", person: world.boss.person, name: "Boss" } as const;
		const send = { text: ASKED, requestId: "other-1", author };
		const working = await open.submit(conversationKey(other.id), send, context);
		await slow.asked;
		await h.ask(ASKED, context);
		// Longer than a rest has to last: the main one's answer alone is no rest.
		await delay(2000);
		assert.equal(world.sent.length, 1);
		slow.open();
		await (await open.durable.submission(working, context))!.wait(context);
		await world.sentInAll(2);
		assert.deepEqual(bodies(), ["Finished", "Finished"]);
		// Its own failure, with the main one long told, is no news.
		const failing = await open.submit(conversationKey(other.id), { ...send, requestId: "other-2" }, context);
		await (await open.durable.submission(failing, context))!.wait(context);
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		assert.deepEqual(bodies(), ["Finished", "Finished", "Finished"]);
	});
});

describe("a request", () => {
	it("a run ends with says Needs your input alone", async () => {
		const slow = gated();
		h.respond([slow.step, fails()]);
		const asked = h.ask(ASKED, context);
		await slow.asked;
		await asks();
		await asks();
		await world.sentInAll(1);
		slow.open();
		await asked;
		await h.ask(ASKED, context);
		await world.sentInAll(2);
		// The first run's answer was no finish; a failure is told beside a request.
		assert.deepEqual(bodies(), ["Needs your input", "Failed"]);
		assert.ok(!JSON.stringify([world.sent, world.rows("open-requests")]).includes(ASKED));
	});

	it("that isn't open once its card is read says nothing", async () => {
		await placeCard("none" as RequestId);
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		assert.deepEqual(bodies(), ["Finished"]);
	});
});

describe("who gets it", () => {
	it("the one who started the session and those who wrote in it, while they may read it", async () => {
		const [ann, ben, eve] = await Promise.all(
			["Ann", "Ben", "Eve"].map((name) => person(world.server, { name, in: [h.workspace] }, context)),
		);
		await world.subscribe(ann!, "ann");
		await world.subscribe(ben!, "ben");
		await world.subscribe(eve!, "eve");
		h.respond([answers()]);
		await world.write(h, ann!, ASKED);
		await world.sentInAll(2);
		// Eve may read it, and never wrote.
		assert.deepEqual(names(), ["ann", "boss"]);

		h.respond([answers()]);
		await world.write(h, ben!, ASKED);
		await world.sentInAll(5);
		assert.deepEqual(names(), ["ann", "ann", "ben", "boss", "boss"]);

		const store = await thingsStore(world.server.host, context);
		await world.server.host.root(
			(ctx) =>
				store.unsetRole({ workspace: h.workspace, party: { kind: "person", person: ann!.person } } as never, ctx),
			context,
		);
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(7);
		assert.deepEqual(names(), ["ann", "ann", "ben", "ben", "boss", "boss", "boss"]);
	});

	it("each of their devices that takes the kind; one never set up takes all", async () => {
		const boss = world.as(world.boss);
		const phone = "5d2c4c0e-52a5-4b5e-8f39-1a2b3c4d5e6f";
		await world.subscribe(world.boss, "phone", phone);
		await boss.configure({ finished: false, needsInput: true, failed: true }, phone);
		h.respond([answers(), fails()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		assert.deepEqual(names(), ["boss", "boss", "phone"]);
		// The test asks for no switch.
		await boss.configure({ finished: false, needsInput: false, failed: false });
		assert.equal((await boss.test()).outcome, "sent");
	});

	it("not while they have the session in sight, and again once they don't", async () => {
		const boss = world.as(world.boss);
		const ann = await person(world.server, { name: "Ann", in: [h.workspace] }, context);
		await world.subscribe(ann, "ann");
		const view = "0c1d2e3f-0000-4000-8000-000000000001";
		await world.openView(world.boss, view);
		await boss.viewing({ session: h.session, view, visible: true, beat: 1 });
		h.respond([answers()]);
		await world.write(h, ann, ASKED);
		await world.sentInAll(1);
		await boss.viewing({ session: h.session, view, visible: false, beat: 2 });
		// Another session in sight quiets nothing of this one.
		await boss.viewing({ session: view as SessionId, view, visible: true, beat: 3 });
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		assert.deepEqual(names(), ["ann", "ann", "boss"]);
	});

	it("again at once when the page they had it in sight on is gone, whatever it said last", async () => {
		const view = "0c1d2e3f-0000-4000-8000-000000000002";
		const closePage = await world.openView(world.boss, view);
		const ann = await person(world.server, { name: "Ann", in: [h.workspace] }, context);
		await world.subscribe(ann, "ann");
		await world.as(world.boss).viewing({ session: h.session, view, visible: true, beat: 1 });
		h.respond([answers(), answers()]);
		await world.write(h, ann, ASKED);
		await world.sentInAll(1);
		await closePage();
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		assert.deepEqual(names(), ["ann", "ann", "boss"]);
	});
});

describe("a worker's start", () => {
	it("misses nothing that comes while it still reads what was there before", async () => {
		const held = Promise.withResolvers<void>();
		world.opening.asked = Promise.withResolvers();
		world.opening.held = held.promise;
		const fresh = await world.opened();
		await world.opening.asked.promise;
		await asks(fresh);
		fresh.respond([fails()]);
		await fresh.ask(ASKED, context);
		held.resolve();
		await world.sentInAll(2);
		assert.deepEqual(bodies().sort(), ["Failed", "Needs your input"]);
	});
});

describe("a restart", () => {
	it("of the worker or the server repeats nothing, and what comes after it alerts", async () => {
		h.respond([fails()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		await asks();
		await world.sentInAll(2);
		await h.restart(context);
		h.respond([answers()]);
		// The request from before still waits, so the answer is no finish.
		await h.ask(ASKED, context);
		await asks();
		h.respond([fails()]);
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		assert.deepEqual(bodies(), ["Failed", "Needs your input", "Failed"]);

		const told = world.rows("told");
		await world.restart();
		assert.deepEqual(world.rows("told"), told);
		h = await world.harness();
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(4);
		assert.deepEqual(bodies(), ["Failed", "Needs your input", "Failed", "Finished"]);
	});

	it("reload of the worker's facet repeats nothing", async () => {
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		await h.reload(context);
		h.respond([fails()]);
		await h.ask(ASKED, context);
		await world.sentInAll(2);
		assert.deepEqual(bodies(), ["Finished", "Failed"]);
	});
});

describe("a push service", () => {
	const answersWith = (...codes: number[]) => {
		world.push.answer = async () => {
			const statusCode = codes.length > 1 ? codes.shift()! : codes[0]!;
			if (statusCode < 300) return { statusCode };
			throw Object.assign(new Error(BROKEN), { statusCode });
		};
	};

	it("that fails for now is asked again three times, then given up; the error is kept until one gets through", async () => {
		answersWith(500, 429, 201);
		h.respond([answers(), answers(), answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		answersWith(503);
		await h.ask(ASKED, context);
		await world.sentInAll(7);
		const boss = world.as(world.boss);
		while ((await boss.status()).lastError === null);
		const { lastError, lastSentAt, subscribed } = await boss.status();
		assert.match(lastError!, /HTTP 503/);
		assert.deepEqual([lastSentAt, subscribed], [null, true]);
		answersWith(201);
		await h.ask(ASKED, context);
		while ((await boss.status()).lastError !== null);
		assert.equal(world.sent.length, 8);
	});

	/** Answers 503 to the first send, once `meanwhile` ran; then 201. */
	const failsOnce = (meanwhile: () => Promise<unknown>) => {
		world.push.answer = async () => {
			world.push.answer = async () => ({ statusCode: 201 });
			await meanwhile();
			throw Object.assign(new Error(BROKEN), { statusCode: 503 });
		};
	};

	it("is not asked again for someone who may no longer read the session, or has it in sight by now", async () => {
		const ann = await person(world.server, { name: "Ann", in: [h.workspace] }, context);
		await world.subscribe(ann, "ann");
		await world.as(world.boss).unsubscribe();
		const store = await thingsStore(world.server.host, context);
		failsOnce(() =>
			store.unsetRole({ workspace: h.workspace, party: { kind: "person", person: ann.person } }, context),
		);
		h.respond([answers(), answers(), answers()]);
		await world.write(h, ann, ASKED);
		while ((await world.as(ann).status()).lastError === null);

		await world.subscribe(world.boss, "boss");
		const view = "0c1d2e3f-0000-4000-8000-000000000001";
		const boss = world.as(world.boss);
		await world.openView(world.boss, view);
		failsOnce(() => boss.viewing({ session: h.session, view, visible: true, beat: 0 }));
		await h.ask(ASKED, context);
		while ((await boss.status()).lastError === null);
		await boss.viewing({ session: h.session, view, visible: false, beat: 1 });
		await h.ask(ASKED, context);
		await world.sentInAll(3);
		assert.deepEqual(names(), ["ann", "boss", "boss"]);
	});

	it("that refuses is asked once; one that dropped the subscription ends it", async () => {
		answersWith(403);
		h.respond([answers(), answers()]);
		await h.ask(ASKED, context);
		const boss = world.as(world.boss);
		while ((await boss.status()).lastError === null);
		assert.equal((await boss.status()).subscribed, true);
		answersWith(410);
		await h.ask(ASKED, context);
		while ((await boss.status()).subscribed);
		assert.match((await boss.status()).lastError!, /expired; removed/);
		assert.equal(world.sent.length, 2);
	});
});

describe("what is kept", () => {
	const TABLES = ["participants", "reads", "told"] as const;

	it("of a session stays while it is archived and goes with its removal", async () => {
		h.respond([answers()]);
		await h.ask(ASKED, context);
		await world.sentInAll(1);
		const store = await thingsStore(world.server.host, context);
		const at = { parent: store.pi, workspace: h.workspace };
		await store.setArchived({ ...at, archived: true } as never, context);
		for (const table of TABLES) assert.equal(world.rows(table).length > 0, true, table);
		await store.removeWorkspace(at as never, context);
		while (TABLES.some((table) => world.rows(table).length > 0)) await delay(10);
	});

	it("of a person goes with their removal", async () => {
		const ann = await person(world.server, { name: "Ann", in: [h.workspace] }, context);
		await world.subscribe(ann, "ann");
		await world.as(ann).configure({ finished: true, needsInput: false, failed: true });
		h.respond([answers()]);
		await world.write(h, ann, ASKED);
		await world.sentInAll(2);
		assert.equal(world.rows("participants").length, 2);
		assert.equal(world.rows("device-settings").length, 1);
		const boss = await world.server.client(world.boss, context);
		await boss.root(async (ctx) => (await ctx.get(AllPeople, {})).removePerson({ person: ann.person }, ctx), context);
		while (world.rows("participants").length > 1 || world.rows("device-settings").length > 0) await delay(10);
		assert.deepEqual(
			world.rows("participants").map((row) => row.person),
			[world.boss.person],
		);
	});
});
