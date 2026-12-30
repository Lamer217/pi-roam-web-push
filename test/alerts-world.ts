// A Pi whose session's worker loads the plugin's own worker facet, with the server's parts as `server.ts` puts them
// together and a push service of the test's own in the network's place. The agent's model is a faux one.
import { cpSync, lstatSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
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
import { AlertFeed, type Read } from "../own.ts";
import { Push, servePush } from "../push.ts";
import { serveRoutes } from "../routes.ts";
import type { Waits } from "../sudo.ts";
import { asking, DEVICE } from "./client.ts";
import { workerCopy } from "./plugin-copy.ts";

type Send = typeof webPush.sendNotification;
type Factory = (...args: unknown[]) => object;
type Call<A = object> = (args: A, ctx: object) => Promise<unknown>;

/** The stand-ins of the sudo plugin, under its old name and its new one. */
const SUDO_STAND_INS = ["sudo", "lamer217-sudo"].map((folder) =>
	fileURLToPath(new URL(`plugins/${folder}`, import.meta.url)),
);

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
	/** What comes between a worker's report and the server, and between a signing key read and the send it is for. */
	const between = {
		read: (read: Read, go: (read: Read) => Promise<unknown>): Promise<unknown> => go(read),
		signed: async (): Promise<void> => {},
	};
	// No page comes back after a test's start, and the longest wait for someone who looks is a short one.
	const waits = { retryDelaysMs: [1, 1, 1], sightMs: 3000, reconnectMs: 0 } satisfies Waits;
	const facet = defineFacet((host) => {
		/** `host`, each of whose objects of `Type` is made by `wrap` of its factory. */
		const wrapping = (Type: unknown, wrap: (factory: Factory) => Factory) => {
			const serve = (Served: unknown, factory: Factory, ...options: unknown[]) =>
				(host.serve as (...args: unknown[]) => void)(Served, Served === Type ? wrap(factory) : factory, ...options);
			return { ...host, serve } as unknown as typeof host;
		};
		const readsKeys = wrapping(Push, (factory) => (params, self, ...rest) => {
			const secrets = (held: Record<"get" | "put" | "keepOnly", Call>) => ({
				put: (args: object, ctx: object) => held.put(args, ctx),
				keepOnly: (args: object, ctx: object) => held.keepOnly(args, ctx),
				get: async (args: object, ctx: object) => {
					const key = await held.get(args, ctx);
					await between.signed();
					return key;
				},
			});
			const own = new Proxy(self as Record<string, (...args: unknown[]) => unknown>, {
				get: (of, name: string) =>
					name === "get"
						? (Type: unknown, ...args: unknown[]) => {
								const held = of.get!(Type, ...args);
								return Type === Secrets ? secrets(held as never) : held;
							}
						: typeof of[name] === "function"
							? of[name].bind(of)
							: of[name],
			});
			return factory(params, own, ...rest);
		});
		servePush(readsKeys, {
			resolve: async () => [{ address: "142.250.74.74", family: 4 }],
			send: (subscription, payload, options) => {
				const says = JSON.parse(payload) as Sent["says"];
				sent.push({ endpoint: subscription.endpoint, payload, says, ttl: options.TTL });
				more.resolve();
				more = Promise.withResolvers();
				return push.answer(subscription, payload, options);
			},
		});
		const reports = wrapping(AlertFeed, (factory) => (...args) => {
			const feed = factory(...args) as { readonly open: Call; readonly read: Call<Read> };
			return {
				...feed,
				// A worker's first question waits while `opening` is held.
				open: async (args: object, ctx: object) => {
					opening.asked.resolve();
					await opening.held;
					return feed.open(args, ctx);
				},
				read: (read: Read, ctx: object) => between.read(read, (read) => feed.read(read, ctx)),
			};
		});
		serveAlerts(reports, waits);
		serveRoutes(host);
	});
	const options = {
		plugins: [worker, ...SUDO_STAND_INS, TEST_MODEL_PROVIDER],
		facets: [{ name: "web-push", facet }],
	};
	let server = await testServer(options, context);
	const harnesses: TestHarness[] = [];
	const boss = await owner(server, context);
	const world = {
		sent,
		push,
		opening,
		between,
		waits,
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
		/**
		 * Starts the server anew on its files as they are now, as after a power cut: what the last one does once they are
		 * `copied` is lost.
		 */
		crash: async (copied: () => void) => {
			const files = mkdtempSync(join(tmpdir(), "web-push-crash-"));
			const { dataDir } = server;
			cpSync(dataDir, files, { recursive: true, filter: (path) => !lstatSync(path).isSocket() });
			copied();
			for (const harness of harnesses.splice(0)) await harness.close(context);
			await server.stop(context);
			// In the same place, by which Pi's vault finds its key.
			rmSync(dataDir, { recursive: true });
			renameSync(files, dataDir);
			server = await testServer({ ...options, dataDir }, context);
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
