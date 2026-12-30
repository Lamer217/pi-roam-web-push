// The alerts of sudo requests, with a real session, its worker's own facet and the real store. The requests are stand-ins
// of the sudo plugin's old and new name and its rules (`plugins/sudo`, `plugins/lamer217-sudo`), their cards placed as the
// sessions plugin places them; `sudo-plugin.test.ts` has the real plugin. "Nothing was sent" is shown by what is sent
// next, or by the plugin having nobody left to tell.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	AllPeople,
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	epochNow,
	type PersonId,
	Question,
	Request,
	type RequestId,
	SessionRequestWrites,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf } from "@earendil-works/pi-roam/v1/server";
import {
	agentAsks,
	type PagePerson,
	person,
	ROOT_CONVERSATION,
	type TestHarness,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { Alerts, type Outgoing, outgoing } from "../own.server.ts";
import type { Read } from "../own.ts";
import { isSudoRequest } from "../sudo.ts";
import { alertsWorlds, type World } from "./alerts-world.ts";
import { DEVICE } from "./client.ts";
import { RenamedSudoStandIn } from "./plugins/lamer217-sudo/request.ts";
import { SudoStandIn } from "./plugins/sudo/request.ts";

// Words of a request that must stay in it.
const COMMAND = "zebra-command";
const REASON = "quokka-reason";
const SUDO = "Needs your approval to run a command as root";
const INPUT = "Needs your input";

/** The sudo plugin's request under its old name and its new one. */
const SUDO_TYPES = [SudoStandIn, RenamedSudoStandIn];
/** Which request the agent asks, the old name's by default, and `to` whom: by default all whom Pi would ask. */
type Asking = { readonly type?: typeof SudoStandIn; readonly to?: PersonId[] };

const PHONE = "5d2c4c0e-52a5-4b5e-8f39-1a2b3c4d5e6f";
const VIEW = "0c1d2e3f-0000-4000-8000-000000000001";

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

const bodies = () => world.sent.map(({ says }) => says.body);
const names = () => world.sent.map(({ endpoint }) => endpoint.slice(endpoint.lastIndexOf("/") + 1)).sort();
const until = async (done: () => boolean | Promise<boolean>) => {
	while (!(await done())) await delay(10);
};
const toTell = (request: RequestId) => world.rows("sudo-people").filter((row) => row.request === request);

/** Has the session's agent ask, without its card. */
const raise = ({ type = SudoStandIn, to }: Asking = {}): Promise<RequestId> => {
	const { host } = world.server;
	const { session } = h;
	const ask = { input: { command: COMMAND }, why: REASON };
	if (to === undefined) return agentAsks(host, session, type, ask, context);
	// `agentAsks` can't name whom to ask: this is its raise, with them.
	const origin = { conversation: ROOT_CONVERSATION, toolCall: "ask" };
	const invocation = String(randomInt(2 ** 40, 2 ** 48 - 1));
	return host.root(
		async (ctx) => {
			const writes = await ctx.get(SessionRequestWrites, { session });
			return (await writes.raise({ ...ask, type: type.name, to, origin, invocation }, ctx)).request;
		},
		context,
		{ principal: { kind: "worker", session } },
	);
};

/** Places the card of `request`, from which the plugin's worker learns of it. */
async function placeCard(request: RequestId): Promise<void> {
	const root = await (await h.harness(context)).durable.root(context);
	const card = await root.submit(
		{ type: "write", entry: { kind: "pi.things.request", data: { request, toolCall: "ask" } } },
		context,
	);
	await card.wait(context);
}

/** Has the session's agent ask; the request, once the server knows of it. */
async function asks(asking?: Asking): Promise<RequestId> {
	const request = await raise(asking);
	await placeCard(request);
	await until(() => world.rows("open-requests").some((row) => row.request === request));
	return request;
}

/** Has the session's agent ask an ordinary question; resolves once the server knows of it. */
async function question(): Promise<RequestId> {
	const request = await agentAsks(
		world.server.host,
		h.session,
		Question,
		{ input: { question: "Which?" }, why: "To go on" },
		context,
	);
	await placeCard(request);
	await until(() => world.rows("open-requests").some((row) => row.request === request));
	return request;
}

/** Does `act` with `request` as `who`, who may respond to it. */
const respond = async (request: RequestId, act: "answer" | "decline", who = world.boss) =>
	(await world.server.client(who, context)).root(async (ctx) => {
		const held = withTicks(await ctx.get(Request, { request }), "respond")!;
		await (act === "answer" ? held.answer({ answer: {} }, ctx) : held.decline({}, ctx));
	}, context);

/** Whether Pi itself lets `who` respond to `request`. */
const mayRespond = async (request: RequestId, who: PagePerson): Promise<boolean> =>
	(await world.server.client(who, context)).root(
		(ctx) =>
			ctx.get(Request, { request }).then(
				(held) => withTicks(held, "respond") !== undefined,
				() => false,
			),
		context,
	);

/** Resolves once nobody is left to be told of `request`, and answers whom that took nothing from. */
const nobodyLeft = (request: RequestId) => until(() => toTell(request).length === 0);

const finishes = async () => {
	h.respond([fauxAssistantMessage([fauxText("Done.")])]);
	await h.ask("Go", context);
};

/** `who` has the session in sight on one view; answers how to say it again, or that they no longer have. */
async function looking(who = world.boss, view = VIEW) {
	let beat = 0;
	const say = (visible: boolean) => world.as(who).viewing({ session: h.session, view, visible, beat: beat++ });
	const close = await world.openView(who, view);
	await say(true);
	return { say, close };
}

it("is known by the type the sudo plugin gives it, under its old name and its new one, and by no other", () => {
	assert.deepEqual(
		SUDO_TYPES.map(({ name }) => name),
		["roam.sudo.run", "lamer217.sudo.run"],
	);
	for (const { name } of SUDO_TYPES) assert.ok(isSudoRequest(name), name);
	for (const name of [Question.name, "sudo.run", "roam.sudo", "lamer217.sudo.runs"])
		assert.ok(!isSudoRequest(name), name);
});

/** What holds of a request of either name. */
const sudoRequest = (type: typeof SudoStandIn) => () => {
	it("alerts at once with the title, the fixed phrase and the session, for as long as it can be answered", async () => {
		await asks({ type });
		await world.sentInAll(1);
		const [{ says, ttl, payload }] = world.sent as [World["sent"][number]];
		assert.deepEqual(Object.keys(says).sort(), ["body", "session", "title"]);
		assert.deepEqual([says.body, says.session], [SUDO, h.session]);
		assert.ok(ttl > 840 && ttl < 900, `${ttl} s of the request's 15 minutes`);
		const tables = ["sudo-requests", "sudo-people", "sudo-claims", "open-requests", "sends"];
		const kept = JSON.stringify(tables.map((table) => world.rows(table)));
		for (const word of [COMMAND, REASON, type.name]) assert.ok(!`${payload}${kept}`.includes(word), word);
	});

	it("alerts each time, beside other requests, and never says that input is needed", async () => {
		await question();
		await world.sentInAll(1);
		await asks({ type });
		await world.sentInAll(2);
		await asks({ type });
		await world.sentInAll(3);
		assert.deepEqual(bodies(), [INPUT, SUDO, SUDO]);
	});

	it("is a request the session waits for, so an answer beside it is no finish", async () => {
		const request = await asks({ type });
		await world.sentInAll(1);
		await finishes();
		await respond(request, "decline");
		await until(() => world.rows("sudo-requests").length === 0);
		await finishes();
		await world.sentInAll(2);
		await question();
		await world.sentInAll(3);
		assert.deepEqual(bodies(), [SUDO, "Finished", INPUT]);
	});

	it("is the wait a question after it joins, as with any other request, and a failure is told beside it", async () => {
		await asks({ type });
		await world.sentInAll(1);
		await question();
		h.respond([fauxAssistantMessage([], { stopReason: "error", errorMessage: "walrus-error" })]);
		await h.ask("Go", context);
		await world.sentInAll(2);
		assert.deepEqual(bodies(), [SUDO, "Failed"]);
	});

	it("reported beside a question leaves the question its own alert", async () => {
		const both = [await raise({ type }), await agentAsks(world.server.host, h.session, Question, ASK, context)];
		const alerts = await world.server.host.get(Alerts, {}, context);
		const now = epochNow();
		const asked = { type: type.name, raisedAt: now, expiresAt: (now + 60_000) as EpochMs };
		const read: Read = {
			conversation: "77" as Read["conversation"],
			through: 5,
			persons: [],
			requests: [{ request: both[0]!, asked }, { request: both[1]! }],
			live: true,
		};
		await alerts.read({ session: h.session, read }, context);
		await world.sentInAll(2);
		assert.deepEqual(bodies().sort(), [SUDO, INPUT].sort());
	});

	it("reported twice at the same time, and again later, alerts once", async () => {
		const request = await raise({ type });
		const alerts = await world.server.host.get(Alerts, {}, context);
		const { raisedAt, expiresAt } = { raisedAt: epochNow(), expiresAt: (epochNow() + 60_000) as EpochMs };
		const read: Read = {
			conversation: "77" as Read["conversation"],
			through: 5,
			persons: [],
			requests: [{ request, asked: { type: type.name, raisedAt, expiresAt } }],
			live: true,
		};
		const report = () => alerts.read({ session: h.session, read }, context);
		await Promise.all([report(), report(), report()]);
		await world.sentInAll(1);
		await nobodyLeft(request);
		await report();
		// Settled, its rows are gone; a report of it from before still changes nothing.
		await respond(request, "decline");
		await until(() => world.rows("sudo-requests").length === 0 && world.rows("sudo-claims").length === 0);
		await report();
		assert.deepEqual(world.rows("sudo-requests"), []);
		await asks({ type });
		await world.sentInAll(2);
		assert.equal(world.sent.length, 2);
	});

	it("that an earlier version told of as any other request isn't told of again", async () => {
		const request = await raise({ type });
		const alerts = await world.server.host.get(Alerts, {}, context);
		const report = (asked?: Read["requests"][number]["asked"], live = true) => {
			const read = { conversation: "77" as Read["conversation"], through: 5, persons: [], live };
			return alerts.read({ session: h.session, read: { ...read, requests: [{ request, asked }] } }, context);
		};
		await report();
		await world.sentInAll(1);
		const raisedAt = epochNow();
		await report({ type: type.name, raisedAt, expiresAt: (raisedAt + 60_000) as EpochMs }, false);
		assert.deepEqual(world.rows("sudo-requests"), []);
		await asks({ type });
		await world.sentInAll(2);
		assert.deepEqual(bodies(), [INPUT, SUDO]);
	});

	it("goes to each device once that takes alerts of requests", async () => {
		const boss = world.as(world.boss);
		await world.subscribe(world.boss, "phone", PHONE);
		await world.subscribe(world.boss, "quiet", VIEW);
		await boss.configure({ finished: true, needsInput: false, failed: true }, VIEW);
		await nobodyLeft(await asks({ type }));
		assert.deepEqual(names(), ["boss", "phone"]);
	});
};
for (const type of SUDO_TYPES) describe(`a ${type.name} request`, sudoRequest(type));

it("of either name beside one of the other alerts by itself, once", async () => {
	const requests = [];
	for (const type of SUDO_TYPES) requests.push(await asks({ type }));
	for (const request of requests) await nobodyLeft(request);
	assert.deepEqual(bodies(), [SUDO, SUDO]);
});

const ASK = { input: { question: "Which?" }, why: "To go on" };

describe("someone who has the session in sight", () => {
	it("waits until they no longer do, and is told then", async () => {
		world.waits.sightMs = 60_000;
		const { say } = await looking();
		const request = await asks();
		await delay(300);
		await say(true);
		assert.equal(world.sent.length, 0);
		await say(false);
		await world.sentInAll(1);
		await nobodyLeft(request);
		assert.deepEqual(bodies(), [SUDO]);
	});

	it("is told once their page is gone, whatever it said last", async () => {
		world.waits.sightMs = 60_000;
		const { close } = await looking();
		await asks();
		await delay(200);
		assert.equal(world.sent.length, 0);
		await close();
		await world.sentInAll(1);
	});

	it("isn't told while their page only loads anew, and is once it stays away", async () => {
		world.waits.sightMs = 60_000;
		world.waits.reconnectMs = 1000;
		const { close } = await looking();
		await asks();
		await close();
		await delay(300);
		// A page that loads anew has a new view.
		const { say, close: leave } = await looking(world.boss, uuidv7());
		await say(true);
		await delay(1200);
		assert.equal(world.sent.length, 0);
		const from = epochNow();
		await leave();
		await world.sentInAll(1);
		assert.ok(epochNow() - from >= 900);
	});

	it("is told after the longest wait all the same, once", async () => {
		const { say } = await looking();
		const from = epochNow();
		const request = await asks();
		await world.sentInAll(1);
		const waited = epochNow() - from;
		assert.ok(waited >= world.waits.sightMs && waited < world.waits.sightMs + 1500, `${waited} ms`);
		await say(false);
		await nobodyLeft(request);
		assert.equal(world.sent.length, 1);
	});

	for (const act of ["answer", "decline"] as const)
		it(`is told nothing of a request settled meanwhile: ${act}`, async () => {
			world.waits.sightMs = 60_000;
			const { say } = await looking();
			const request = await asks();
			await respond(request, act);
			await until(() => world.rows("sudo-requests").length === 0);
			await say(false);
			await finishes();
			await world.sentInAll(1);
			assert.deepEqual(bodies(), ["Finished"]);
		});

	it("keeps nobody else waiting", async () => {
		world.waits.sightMs = 60_000;
		const ann = await person(world.server, { name: "Ann", in: [h.workspace], role: "admin" }, context);
		await world.subscribe(ann, "ann");
		await finishesFor(ann);
		await world.openView(ann, uuidv7());
		const { say } = await looking();
		await asks();
		await until(() => names().includes("ann"));
		assert.deepEqual(names(), ["ann"]);
		await say(false);
		await until(() => names().includes("boss"));
	});
});

describe("with the signing key at hand and nothing left but to send it", () => {
	const setRole = async (who: PagePerson, role: "admin" | "editor" | "none") =>
		(await thingsStore(world.server.host, context)).setRole(
			{
				workspace: h.workspace,
				party: { kind: "person", person: who.person },
				role,
				extras: [],
				source: { kind: "manual" },
				by: { kind: "person", person: world.boss.person },
			},
			context,
		);

	/**
	 * Has the agent ask, and does `change` once the alert's signing key is read, or right after its device is `claimed`:
	 * everything before that let it pass.
	 */
	const meanwhile = async (
		change: (request: RequestId) => Promise<unknown>,
		at: "signed" | "claimed" = "claimed",
	): Promise<RequestId> => {
		const reached = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		const wait = async () => {
			reached.resolve();
			await gate.promise;
		};
		world.between.signed = async () => {
			world.between.signed = async () => {};
			if (at === "signed") return wait();
			const [going] = outgoing.values() as Iterable<{ claim: Outgoing["claim"] }> as [{ claim: Outgoing["claim"] }];
			const { claim } = going;
			going.claim = async (device) => {
				const mine = await claim(device);
				await wait();
				return mine;
			};
		};
		const request = await asks();
		await reached.promise;
		assert.equal(world.rows("sudo-claims").length, at === "claimed" ? 1 : 0);
		await change(request);
		gate.resolve();
		return request;
	};

	for (const [act, at] of [
		["answer", "claimed"],
		["decline", "claimed"],
		["decline", "signed"],
	] as const)
		it(`it isn't sent of a request settled by then: ${act}, ${at}`, async () => {
			await meanwhile((request) => respond(request, act), at);
			await until(() => world.rows("sudo-requests").length === 0);
			assert.equal(world.sent.length, 0);
		});

	it("it isn't sent of a request that expired, also where Pi's store hasn't settled it yet", async () => {
		let expiresAt = 0;
		world.between.read = (read, go) => {
			expiresAt = epochNow() + 1500;
			const requests = read.requests.map(({ request, asked }) => ({
				request,
				asked: asked && { ...asked, expiresAt: expiresAt as EpochMs },
			}));
			return go({ ...read, requests });
		};
		const request = await meanwhile(() => until(() => epochNow() > expiresAt));
		await nobodyLeft(request);
		assert.equal(await outcomeOf(request), "open");
		assert.equal(world.sent.length, 0);
	});

	it("it isn't sent to someone who is no Admin any more, or may not read the session", async () => {
		const ann = await person(world.server, { name: "Ann", in: [h.workspace], role: "admin" }, context);
		await world.subscribe(ann, "ann");
		await world.as(world.boss).unsubscribe();
		await world.openView(ann, VIEW);
		await finishesFor(ann);
		for (const role of ["editor", "none"] as const) {
			await setRole(ann, "admin");
			const request = await meanwhile(() => setRole(ann, role));
			await until(() => toTell(request).every((row) => row.person !== ann.person));
			await respond(request, "decline");
			await until(() => world.rows("sudo-claims").length === 0);
		}
		assert.equal(world.sent.length, 0);
	});

	it("it waits on for someone who has the session in sight by then, and goes out once when they leave", async () => {
		world.waits.sightMs = 60_000;
		let say: (visible: boolean) => Promise<unknown> = async () => {};
		const request = await meanwhile(async () => {
			say = (await looking()).say;
		});
		await until(() => world.rows("sudo-claims").every((row) => row.out === 0));
		await delay(200);
		assert.equal(world.sent.length, 0);
		await say(false);
		await world.sentInAll(1);
		await nobodyLeft(request);
		assert.equal(world.sent.length, 1);
	});

	const quiet = { finished: true, needsInput: false, failed: true };
	const respondToAll = async () => {
		for (const { request } of world.rows("sudo-requests")) await respond(request as RequestId, "decline");
		await until(() => world.rows("sudo-claims").length === 0);
	};
	for (const at of ["claimed", "signed"] as const)
		it(`it isn't sent to a device switched off or disabled by then: ${at}`, async () => {
			await nobodyLeft(await meanwhile(() => world.as(world.boss).configure(quiet), at));
			await world.as(world.boss).unsubscribe();
			await world.subscribe(world.boss, "boss");
			await respondToAll();
			await nobodyLeft(await meanwhile(() => world.as(world.boss).unsubscribe(), at));
			assert.equal(world.sent.length, 0);
		});

	it("it goes to the subscription its device has by then, and never to the last one", async () => {
		await nobodyLeft(await meanwhile(() => world.subscribe(world.boss, "renewed")));
		assert.deepEqual(names(), ["renewed"]);
	});

	it("all of it holds beside each other: one device goes off as the request is settled", async () => {
		await meanwhile((request) =>
			Promise.all([
				world.as(world.boss).configure(quiet),
				respond(request, "decline"),
				setRole(world.boss, "editor"),
			]),
		);
		await until(() => world.rows("sudo-requests").length === 0);
		assert.equal(world.sent.length, 0);
	});
});

const outcomeOf = (request: RequestId) =>
	world.server.host.root(async (ctx) => (await ctx.get(RequestOutcomeOf, { request })).outcome.value.kind, context);

/** Has `who` write to the agent, whose answer everyone concerned is told of; what was sent for it is forgotten. */
async function finishesFor(who: PagePerson): Promise<void> {
	h.respond([fauxAssistantMessage([fauxText("Done.")])]);
	await world.write(h, who, "Go");
	await until(() => world.rows("told").length > 0);
	await delay(100);
	world.sent.length = 0;
}

describe("a push service", () => {
	const answers = (...codes: number[]) => {
		world.push.answer = async () => {
			const statusCode = codes.length > 1 ? codes.shift()! : codes[0]!;
			if (statusCode < 300) return { statusCode };
			throw Object.assign(new Error("refused"), { statusCode });
		};
	};

	it("that says it took nothing (429) is asked again, at most three times", async () => {
		answers(429, 201);
		await nobodyLeft(await asks());
		assert.equal(world.sent.length, 2);
		answers(429);
		await nobodyLeft(await asks());
		assert.equal(world.sent.length, 6);
	});

	for (const status of [500, 502, 503, 403])
		it(`that answers ${status} is asked once: it may have taken it`, async () => {
			answers(status, 201);
			await nobodyLeft(await asks());
			assert.equal(world.sent.length, 1);
			while ((await world.as(world.boss).status()).lastError === null);
		});

	it("that never answers, or breaks off, is asked once", async () => {
		world.push.answer = async () => {
			throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
		};
		await nobodyLeft(await asks());
		assert.equal(world.sent.length, 1);
	});

	it("that refuses one device keeps the others from no alert, and asks none of them twice", async () => {
		await world.subscribe(world.boss, "phone", PHONE);
		let refused = false;
		world.push.answer = async ({ endpoint }) => {
			if (!endpoint.endsWith("phone") || refused) return { statusCode: 201 };
			refused = true;
			throw Object.assign(new Error("refused"), { statusCode: 429 });
		};
		await nobodyLeft(await asks());
		assert.deepEqual(names(), ["boss", "phone", "phone"]);
	});

	it("isn't asked again for a request settled, or a device switched off, since it refused", async () => {
		let meanwhile: () => Promise<unknown> = async () => {};
		world.push.answer = async () => {
			await meanwhile();
			throw Object.assign(new Error("refused"), { statusCode: 429 });
		};
		meanwhile = () => respond(first, "decline");
		const first = await raise();
		await placeCard(first);
		await world.sentInAll(1);
		await until(() => world.rows("sudo-requests").length === 0);
		meanwhile = () => world.as(world.boss).configure({ finished: true, needsInput: false, failed: true });
		await nobodyLeft(await asks());
		assert.equal(world.sent.length, 2);
	});
});

describe("whom Pi asks", () => {
	const store = () => thingsStore(world.server.host, context);
	const setRole = async (who: PagePerson, role: "admin" | "editor") =>
		(await store()).setRole(
			{
				workspace: h.workspace,
				party: { kind: "person", person: who.person },
				role,
				extras: [],
				source: { kind: "manual" },
				by: { kind: "person", person: world.boss.person },
			},
			context,
		);

	/** Ann, Ben and Cy, with a device each, all of whom wrote in the session. */
	const three = async () => {
		const people = [];
		for (const name of ["ann", "ben", "cy"]) {
			const one = await person(world.server, { name, in: [h.workspace], role: "editor" }, context);
			await world.subscribe(one, name);
			await finishesFor(one);
			people.push(one);
		}
		return people as [PagePerson, PagePerson, PagePerson];
	};

	it("is told, and nobody else: Pi's own answer to each person's own page", async () => {
		const [ann, ben, cy] = await three();
		const store = await thingsStore(world.server.host, context);
		// An owner without a role of their own here is only a fallback, and nobody is one beside Ann.
		await store.setOwner({ person: ben.person, owner: true }, context);
		await setRole(ann, "admin");
		const everyone = [world.boss, ann, ben, cy];
		for (const who of everyone) await world.openView(who, uuidv7());
		const request = await raise();
		// An Admin like the others now, and never asked.
		await setRole(cy, "admin");
		const asked = [];
		for (const who of everyone) if (await mayRespond(request, who)) asked.push(who);
		assert.ok(asked.includes(ann) && !asked.includes(ben) && !asked.includes(cy));
		await placeCard(request);
		await world.sentInAll(asked.length);
		await until(() => toTell(request).length === everyone.length - asked.length);
		// The others stay unknown to the plugin, which waits for word of them and has none to send.
		await delay(300);
		assert.deepEqual(names(), asked.map((who) => (who === world.boss ? "boss" : "ann")).sort());
	});

	it("beside someone else is told only once a page of theirs is open, on any session", async () => {
		const [ann] = await three();
		await setRole(ann, "admin");
		const request = await asks();
		await delay(300);
		assert.equal(world.sent.length, 0);
		await world.openView(ann, VIEW);
		await world.sentInAll(1);
		assert.deepEqual(names(), ["ann"]);
		await until(() => toTell(request).every((row) => row.person !== ann.person));
	});

	it("isn't guessed from who is there when the report comes late", async () => {
		const setOwner = async (who: PagePerson, owner: boolean) =>
			(await store()).setOwner({ person: who.person, owner }, context);
		const ann = await person(world.server, { name: "Ann" }, context);
		for (let round = 0; round < 5; round++) {
			// Ann comes, the agent asks, and she is gone again before anyone reports it.
			await setRole(ann, "admin");
			const request = await raise();
			const things = await store();
			await things.unsetRole({ workspace: h.workspace, party: { kind: "person", person: ann.person } }, context);
			await placeCard(request);
			await until(() => toTell(request).length > 0);
			assert.deepEqual(
				toTell(request).map(({ addressed }) => addressed),
				[0],
			);
			// As an owner too, who needs no role of her own.
			await setOwner(ann, true);
			const second = await raise();
			await setOwner(ann, false);
			await placeCard(second);
			await until(() => toTell(second).length > 0);
			assert.deepEqual(
				toTell(second).map(({ addressed }) => addressed),
				[0],
			);
		}
		assert.equal(world.sent.length, 0);
		// Alone again since before it is asked, the boss is who Pi asks.
		await asks();
		await world.sentInAll(1);
	});

	it("doesn't follow from a machine's clock that was set back", async (test) => {
		const ann = await person(world.server, { name: "Ann", in: [h.workspace], role: "admin" }, context);
		const request = await raise();
		const plain = Date.now;
		const clock = test.mock.method(Date, "now", () => plain() - 60_000);
		await (await store()).unsetRole(
			{ workspace: h.workspace, party: { kind: "person", person: ann.person } },
			context,
		);
		await placeCard(request);
		await until(() => toTell(request).length > 0);
		clock.mock.restore();
		assert.deepEqual(
			toTell(request).map(({ addressed }) => addressed),
			[0],
		);
	});

	for (const type of SUDO_TYPES) {
		it(`is told of a ${type.name} request raised to them, and no other Admin, whatever pages are open`, async () => {
			const [ann, ben, cy] = await three();
			for (const who of [ann, ben]) await setRole(who, "admin");
			const everyone = [world.boss, ann, ben, cy];
			for (const who of everyone) await world.openView(who, uuidv7());
			const request = await raise({ type, to: [ann.person] });
			const may = [];
			for (const who of everyone) may.push(await mayRespond(request, who));
			assert.deepEqual(may, [false, true, false, false]);
			await placeCard(request);
			await world.sentInAll(1);
			await until(() => toTell(request).length === 3);
			// Nor by a page opened since.
			await world.openView(ben, uuidv7());
			await delay(300);
			assert.deepEqual([names(), bodies()], [["ann"], [SUDO]]);
			assert.ok(toTell(request).every(({ addressed }) => addressed === 0));
			await respond(request, "decline", ann);
			await until(() => world.rows("sudo-requests").length === 0);
			assert.deepEqual(names(), ["ann"]);
			// Ben's device and page are as good as Ann's: he is told of one that Pi asks him.
			await asks({ type });
			await until(() => names().includes("ben"));
		});

		it(`is told of a ${type.name} request raised to the owner alone, and no Admin beside them`, async () => {
			const [ann] = await three();
			await setRole(ann, "admin");
			for (const who of [world.boss, ann]) await world.openView(who, uuidv7());
			const request = await raise({ type, to: [world.boss.person] });
			assert.deepEqual([await mayRespond(request, world.boss), await mayRespond(request, ann)], [true, false]);
			await placeCard(request);
			await world.sentInAll(1);
			await until(() => toTell(request).length === 3);
			await delay(300);
			assert.deepEqual(names(), ["boss"]);
		});

		it(`is told of a ${type.name} request raised to the owner with no page open, where nobody else has a role`, async () => {
			await nobodyLeft(await asks({ type, to: [world.boss.person] }));
			assert.deepEqual([names(), bodies()], [["boss"], [SUDO]]);
		});
	}

	it("is told only if they started the session or wrote in it", async () => {
		const ann = await person(world.server, { name: "Ann", in: [h.workspace], role: "admin" }, context);
		await world.subscribe(ann, "ann");
		await world.openView(ann, uuidv7());
		await world.openView(world.boss, uuidv7());
		const request = await asks();
		assert.ok(await mayRespond(request, ann));
		assert.deepEqual(
			toTell(request).filter(({ person }) => person === ann.person),
			[],
		);
		assert.ok(!names().includes("ann"));
	});
});

describe("a restart", () => {
	it("of the server forgets no request that still waits, and repeats none that was told", async () => {
		const told = await asks();
		await world.sentInAll(1);
		await nobodyLeft(told);
		world.waits.sightMs = 60_000;
		await looking();
		const waiting = await asks();
		assert.equal(toTell(waiting).length, 1);
		await world.restart();
		// Nobody's page is there any more.
		await world.sentInAll(2);
		await nobodyLeft(waiting);
		await world.restart();
		h = await world.harness();
		await asks();
		await world.sentInAll(3);
		assert.deepEqual(bodies(), [SUDO, SUDO, SUDO]);
	});

	it("waits for the pages to come back before it takes a session for out of sight", async () => {
		world.waits.sightMs = 60_000;
		world.waits.reconnectMs = 1500;
		await looking();
		await asks();
		await world.restart();
		const { say } = await looking();
		await delay(2000);
		assert.equal(world.sent.length, 0);
		await say(false);
		await world.sentInAll(1);
	});

	it("tells nothing of a request settled by then", async () => {
		world.waits.sightMs = 60_000;
		await looking();
		const request = await asks();
		await respond(request, "decline");
		await world.restart();
		await until(() => world.rows("sudo-requests").length === 0);
		assert.equal(world.sent.length, 0);
	});

	it("while someone looks doesn't take the end of their page's connection for their leaving", async () => {
		world.waits.sightMs = 60_000;
		world.waits.reconnectMs = 1500;
		await looking();
		const request = await asks();
		await world.restart();
		assert.equal(world.sent.length, 0);
		assert.deepEqual(world.rows("sudo-claims"), []);
		await world.sentInAll(1);
		await nobodyLeft(request);
	});

	it("before the send, with the key read, loses nothing and sends it then", async () => {
		const reached = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		world.between.signed = () => {
			world.between.signed = async () => {};
			reached.resolve();
			return gate.promise;
		};
		const request = await asks();
		await reached.promise;
		assert.equal(world.sent.length, 0);
		await world.crash(() => gate.reject(new Error("the power is out")));
		await world.sentInAll(1);
		await nobodyLeft(request);
	});

	it("in the middle of a send never sends again", async () => {
		const reached = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<{ statusCode: number }>();
		// The push service took it, and this Pi stops before it hears so.
		world.push.answer = () => {
			reached.resolve();
			return answer.promise;
		};
		const request = await asks();
		await reached.promise;
		world.push.answer = async () => ({ statusCode: 201 });
		await world.crash(() => answer.resolve({ statusCode: 201 }));
		await nobodyLeft(request);
		assert.equal(world.sent.length, 1);
	});

	it("finds a request its worker placed and never reported", async () => {
		const { read } = world.between;
		world.between.read = async () => {
			throw new Error("the server is gone");
		};
		const request = await raise();
		await placeCard(request);
		await delay(100);
		assert.deepEqual(world.rows("sudo-requests"), []);
		const reported = h.restart(context);
		world.between.read = read;
		await reported;
		await world.sentInAll(1);
		await nobodyLeft(request);
		assert.deepEqual(bodies(), [SUDO]);
	});
});

describe("what is kept of it", () => {
	it("goes once it is settled, with its session, and with its person", async () => {
		const ann = await person(world.server, { name: "Ann", in: [h.workspace] }, context);
		await finishesFor(ann);
		const request = await asks();
		assert.equal(toTell(request).length, 2);
		const admin = await world.server.client(world.boss, context);
		await admin.root(
			async (ctx) => (await ctx.get(AllPeople, {})).removePerson({ person: ann.person }, ctx),
			context,
		);
		await until(() => toTell(request).length === 1);
		const { pi, removeWorkspace } = await thingsStore(world.server.host, context);
		await removeWorkspace({ workspace: h.workspace, parent: pi } as never, context);
		await until(() =>
			["sudo-requests", "sudo-people", "sudo-claims"].every((table) => world.rows(table).length === 0),
		);
	});
});

it("names its device in the claim, so a device is told once whatever its endpoint is by then", async () => {
	const request = await asks();
	await world.sentInAll(1);
	assert.deepEqual(
		world.rows("sudo-claims").map((row) => [row.request, row.person, row.device, row.out]),
		[[request, world.boss.person, DEVICE, 1]],
	);
});
