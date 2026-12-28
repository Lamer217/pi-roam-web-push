// A Pi whose session's worker loads the plugin's own worker facet, with the server's parts as `server.ts` puts them
// together and a push service of the test's own in the network's place. The agent's model is a faux one.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, defineFacet, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import type webPush from "web-push";
import { serveAlerts } from "../alerts.ts";
import { ViewOpen } from "../contract.ts";
import { AlertFeed } from "../own.ts";
import { servePush } from "../push.ts";
import { serveRoutes } from "../routes.ts";
import { asking, DEVICE } from "./client.ts";
import { workerCopy } from "./plugin-copy.ts";

type Send = typeof webPush.sendNotification;

/** One notification handed to the push service: to which endpoint, saying what. */
export type Sent = {
	readonly endpoint: string;
	readonly payload: string;
	readonly says: { readonly title: string; readonly body: string; readonly session: string };
	readonly ttl: number;
};

/** The endpoint of `name`'s device, which names them in what was sent. */
export const endpointFor = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;

export type World = Awaited<ReturnType<typeof alertsWorld>>;

/** Call it at a test file's top level once (`workerCopy` is removed at the file's end), then `world()` per case. */
export function alertsWorlds() {
	const worker = workerCopy();
	return () => alertsWorld(worker);
}

async function alertsWorld(worker: string) {
	const sent: Sent[] = [];
	let more = Promise.withResolvers<void>();
	const push: { answer: Send } = { answer: async () => ({ statusCode: 201 }) };
	const opening = { asked: Promise.withResolvers<void>(), held: Promise.resolve() };
	const retryDelaysMs = [1, 1, 1];
	const facet = defineFacet((host) => {
		servePush(host, {
			resolve: async () => [{ address: "142.250.74.74", family: 4 }],
			send: (subscription, payload, options) => {
				const says = JSON.parse(payload) as Sent["says"];
				sent.push({ endpoint: subscription.endpoint, payload, says, ttl: options.TTL });
				more.resolve();
				more = Promise.withResolvers();
				return push.answer(subscription, payload, options);
			},
		});
		// A worker's first question waits while `opening` is held.
		const serve = (Type: unknown, factory: (...args: unknown[]) => object, ...options: unknown[]) => {
			const held = (...args: unknown[]) => {
				const feed = factory(...args) as { readonly open: (args: object, ctx: object) => Promise<object> };
				return {
					...feed,
					open: async (args: object, ctx: object) => {
						opening.asked.resolve();
						await opening.held;
						return feed.open(args, ctx);
					},
				};
			};
			(host.serve as (...args: unknown[]) => void)(Type, Type === AlertFeed ? held : factory, ...options);
		};
		serveAlerts({ ...host, serve } as unknown as typeof host, retryDelaysMs);
		serveRoutes(host);
	});
	let server = await testServer(
		{ plugins: [worker, TEST_MODEL_PROVIDER], facets: [{ name: "web-push", facet }] },
		context,
	);
	const harnesses: TestHarness[] = [];
	const boss = await owner(server, context);
	const world = {
		sent,
		push,
		opening,
		retryDelaysMs,
		/** The machine's owner, who starts every session of `harness` and whose words `ask` says. */
		boss,
		get server() {
			return server;
		},
		as: (who: PagePerson) => asking(server, who),
		/** Subscribes a device of `who`, named `name` in what is sent to it. */
		subscribe: (who: PagePerson, name: string, device = DEVICE) =>
			asking(server, who).subscribe(endpointFor(name), device),
		/** A new session with its worker, whose plugin part may not follow it yet. */
		opened: async (): Promise<TestHarness> => {
			const made = await testHarness(server, { plugins: [worker] }, context);
			harnesses.push(made);
			return made;
		},
		/** A new session with its worker, once the plugin follows it. */
		harness: async (): Promise<TestHarness> => {
			const made = await world.opened();
			await world.followed(made.session);
			return made;
		},
		/** Resolves once the worker's follower asked the server where to start, which it does while already watching. */
		followed: async (session: SessionId) => {
			while (!world.rows("participants").some((row) => row.session === session)) await delay(10);
		},
		/** Resolves once `count` notifications were sent in all. */
		sentInAll: async (count: number) => {
			while (sent.length < count) await more.promise;
		},
		/** Opens a page of `who`'s with a view `view`, which says nothing yet; answers how to close the page. */
		openView: async (who: PagePerson, view: string) => {
			const page = await server.client(who, context);
			await page.get(ViewOpen, { view }, context);
			return () => page.close(context);
		},
		/** Has `who` write `text` to the session's agent; resolves once its run settled. */
		write: async (harness: TestHarness, who: PagePerson, text: string) => {
			const open = await harness.harness(context);
			const author = { kind: "person", person: who.person, name: who.name } as const;
			const id = await open.submit(undefined, { text, requestId: uuidv7(), author }, context);
			return (await open.durable.submission(id, context))!.wait(context);
		},
		/** The rows of the plugin's table `name` as they are on the disk. */
		rows: (name: string) => rowsOf(server.dataDir, name),
		restart: async () => {
			for (const harness of harnesses.splice(0)) await harness.close(context);
			server = await server.restart(context);
		},
		close: async () => {
			try {
				for (const harness of harnesses) await harness.close(context);
			} finally {
				await server.close(context);
			}
		},
	};
	return world;
}

/** The rows of the plugin's table `name` in the store under `dataDir`; none while there is no such table. */
export function rowsOf(dataDir: string, name: string): readonly Record<string, unknown>[] {
	const database = new DatabaseSync(join(dataDir, "server", "store.sqlite"), { readOnly: true });
	try {
		const table = database
			.prepare("select name from sqlite_master where type = 'table' and name like ?")
			.get(`%web-push.${name}`) as { name: string } | undefined;
		return table === undefined ? [] : (database.prepare(`select * from "${table.name}"`).all() as never);
	} finally {
		database.close();
	}
}
