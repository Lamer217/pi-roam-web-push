// The alerts (`Alerts`, server only): what each session's worker saw (`AlertFeed`, `own.ts`), whom it concerns, and the one
// notification it makes. Sends go on by themselves, after the worker had its answer.
//
// An alert goes to the people who started the session or wrote in it, and at that moment may read it, but have it in no
// visible view. Who they are is kept by session; whether they may is asked of Pi before each try, also of one that
// failed. A try is given up once the session has something newer to say, or no longer waits for what it asked.
//
// One end of a run and one time of waiting for people alert once: what was told is kept before it is sent, so a restart
// can lose an alert but never repeat one. While a request is open the session waits for people: it hasn't finished, and
// more requests are the same wait. Only ids are kept: no title, no text.
//
// A sudo request is told of by itself (`sudo.ts`), never as "Needs your input". It is still a request the session waits
// for: beside it nothing is finished, and another request is the same wait.

import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	deny,
	epochNow,
	eq,
	type FacetHost,
	inArray,
	int,
	isChordError,
	PersonId,
	type PiRoamPrincipal,
	query,
	Request,
	type RequestId,
	reportError,
	SessionId,
	str,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { People, RequestOutcomeOf, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { alertPayload } from "./alert.ts";
import { type AlertKind, BEAT_MS, ViewOpen } from "./contract.ts";
import { Alerts } from "./own.server.ts";
import { AlertFeed, type Ended } from "./own.ts";
import { webPushPlugin } from "./plugin.ts";
import { Push } from "./push.ts";
import { RETRY_DELAYS_MS } from "./send.ts";
import { mayRead, nameOf, starterOf } from "./session-reads.ts";
import { isSudoRequest, SIGHT_MS, sudoAlerts, type Waits } from "./sudo.ts";
import { Viewing } from "./viewing.ts";

/** The people who started a session or wrote in it. */
const Participants = webPushPlugin.table("participants", {
	version: 1,
	columns: { session: SessionId, person: PersonId },
	key: ["session", "person"],
});

/** How far each conversation's transcript was read: up to entry `through`. (A column carries no bounds.) */
const Reads = webPushPlugin.table("reads", {
	version: 1,
	columns: { session: SessionId, conversation: str<ConversationKey>(), through: int() },
	key: ["session", "conversation"],
});

/** The requests of a session that were open when last looked at. */
const OpenRequests = webPushPlugin.table("open-requests", {
	version: 1,
	columns: { session: SessionId, request: str<RequestId>() },
	key: ["session", "request"],
});

/** The last end of each kind a session was told to have (`Ended.key`). */
const Told = webPushPlugin.table("told", {
	version: 1,
	columns: { session: SessionId, kind: str<Ended["kind"]>(), key: str() },
	key: ["session", "kind"],
});

/** The most rows of a session read at once: its people, its conversations, its open requests. */
const ROWS_MAX = 1000;

/** What `Waits` are in a Pi: its pages speak every `BEAT_MS`. */
const WAITS: Waits = { retryDelaysMs: RETRY_DELAYS_MS, sightMs: SIGHT_MS, reconnectMs: BEAT_MS + 3000 };

/** No sudo requests: one value, so an unchanged one is no change. */
const NONE: readonly RequestId[] = [];

/** Serves `Alerts` and the workers' `AlertFeed` on `host`. */
export function serveAlerts(host: FacetHost<PiRoamPrincipal>, waits: Waits = WAITS): void {
	host.serve(Alerts, (_params, self) => {
		const participants = self.table(Participants);
		const reads = self.table(Reads);
		const openRequests = self.table(OpenRequests);
		const told = self.table(Told);
		const push = self.get(Push, {});
		const runtime = self.registry(ServerRuntime);
		/** The views whose page is there now, each with its person. */
		const openViews = self.derive([host.references(ViewOpen)], ([references]) => {
			const views: Record<string, PersonId> = {};
			for (const { params, principal } of references)
				if (principal?.kind === "person") views[params.view] = principal.person;
			return views;
		});
		const viewing = new Viewing((view, person) => openViews.value[view] === person);
		self.on(openViews, () => {
			viewing.pagesChanged(epochNow());
			sudo.wake();
		});
		/** The alert each session is sending now: a newer one takes its place. */
		const sending = new Map<SessionId, symbol>();
		/** The sends under way end with this object. */
		const life = self.open(
			async () => withCancel(BACKGROUND_CONTEXT),
			({ cancel }) => cancel(),
		);
		/** Runs `work` as the server: a worker's call may not ask what only the server may. */
		const asServer = <T>(work: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>, context: Context) =>
			runtime.value.host.root(work, context);
		const sudo = sudoAlerts(self, { viewing, asServer, waits });
		self.onLive((ctx) => sudo.live(ctx));

		const forgetSession = (session: SessionId, ctx: Context) => {
			viewing.forgetSession(session);
			return self.tx((tx) => {
				tx.deleteWhere(participants, (row) => eq(row.session, session));
				tx.deleteWhere(reads, (row) => eq(row.session, session));
				tx.deleteWhere(openRequests, (row) => eq(row.session, session));
				tx.deleteWhere(told, (row) => eq(row.session, session));
				sudo.forgetSession(tx, session);
				return null;
			}, ctx);
		};

		/** A report under way as its session was removed must not bring rows back: looked at after each write. */
		const forgetIfRemoved = async (session: SessionId, ctx: Ctx<PiRoamPrincipal>) => {
			const things = await ctx.get(Things, {});
			if ((await things.archivedOf({ workspaces: [session] }, ctx)).length === 0) await forgetSession(session, ctx);
		};

		/** Those of `requests` still open. */
		const stillOpen = async (requests: readonly RequestId[], ctx: Ctx<PiRoamPrincipal>): Promise<RequestId[]> => {
			const open: RequestId[] = [];
			for (const request of requests) {
				const { outcome } = await ctx.get(RequestOutcomeOf, { request });
				if (outcome.value.kind === "open") open.push(request);
			}
			return open;
		};

		/** The requests of `session` kept as open that are open still; the others are forgotten. */
		const openNow = async (session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<RequestId[]> => {
			const mine = query(OpenRequests).where((row) => eq(row.session, session));
			const { items } = await self.tx((tx) => tx.page(openRequests, mine, ROWS_MAX), ctx);
			const kept = items.map(({ request }) => request);
			const open = await stillOpen(kept, ctx);
			if (open.length < kept.length)
				await self.tx((tx) => {
					for (const request of kept) if (!open.includes(request)) tx.delete(openRequests, { session, request });
				}, ctx);
			return open;
		};

		/** The payload of `session`'s alert for `person`; `undefined` where it doesn't concern them now. */
		const payloadFor = async (person: PersonId, session: SessionId, kind: AlertKind, ctx: Ctx<PiRoamPrincipal>) => {
			if (viewing.sees(person, session, epochNow()) || !(await mayRead(session, person, ctx))) return undefined;
			const name = await nameOf(session, ctx);
			return name === undefined ? undefined : alertPayload(kind, session, name);
		};

		/** Sends session `session`'s alert to `person` while `current`, again where a push service failed for now. */
		const sendTo = async (
			person: PersonId,
			session: SessionId,
			kind: AlertKind,
			current: (ctx: Ctx<PiRoamPrincipal>) => Promise<boolean>,
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<void> => {
			let devices: string[] | undefined;
			for (const wait of [0, ...waits.retryDelaysMs]) {
				if (wait > 0) await delay(wait, undefined, { signal: ctx.abortSignal });
				const payload = (await current(ctx)) ? await payloadFor(person, session, kind, ctx) : undefined;
				if (payload === undefined) return;
				devices = await push.alert({ person, kind, payload, devices }, ctx);
				if (devices.length === 0) return;
			}
		};

		/** Sends session `session`'s alert beside the caller, who never waits for a push service. */
		const alert = (session: SessionId, kind: AlertKind): void => {
			const { context } = life.value;
			const mine = Symbol(kind);
			sending.set(session, mine);
			// A request waits on beside a failure, which only some devices may take.
			const current = async (ctx: Ctx<PiRoamPrincipal>) =>
				kind === "needs_input" ? (await openNow(session, ctx)).length > 0 : sending.get(session) === mine;
			asServer(async (ctx) => {
				const concerned = query(Participants).where((row) => eq(row.session, session));
				const { items } = await self.tx((tx) => tx.page(participants, concerned, ROWS_MAX), ctx);
				await Promise.all(items.map(({ person }) => sendTo(person, session, kind, current, ctx)));
			}, context)
				.catch((error: unknown) => {
					if (context.abortSignal?.aborted) return;
					// Its text could name what the session holds.
					const why = new Error(isChordError(error) ? error.code : "failed");
					reportError("web-push: an alert could not be sent", why, context);
				})
				.finally(() => {
					if (sending.get(session) === mine) sending.delete(session);
				});
		};

		return {
			unaddressed: sudo.unaddressed,
			addressed: sudo.addressed,
			open: ({ session }, context) =>
				asServer(async (ctx) => {
					const mine = query(Reads).where((row) => eq(row.session, session));
					const { items } = await self.tx((tx) => tx.page(reads, mine, ROWS_MAX), ctx);
					// Asked before the session's first read only: a role someone gives later makes nobody its starter.
					const starter = items.length === 0 ? await starterOf(session, ctx) : undefined;
					if (starter !== undefined)
						await self.tx((tx) => tx.put(participants, { session, person: starter }), ctx);
					await forgetIfRemoved(session, ctx);
					return Object.fromEntries(items.map(({ conversation, through }) => [conversation, through]));
				}, context),
			read: ({ session, read: { conversation, through, persons, requests: cards, live } }, context) =>
				asServer(async (ctx) => {
					const requests = cards.map(({ request }) => request);
					// Only a request asks whether others still wait.
					const waiting = requests.length === 0 ? [] : await openNow(session, ctx);
					const added = await stillOpen(
						requests.filter((request) => !waiting.includes(request)),
						ctx,
					);
					// What was written before may name people removed since.
					const people = await ctx.get(People, {});
					const here: PersonId[] = [];
					for (const person of persons) if ((await people.named({ person }, ctx)) !== null) here.push(person);
					const posted = cards.flatMap(({ request, asked }) =>
						asked !== undefined && isSudoRequest(asked.type) && added.includes(request)
							? [{ request, ...asked }]
							: [],
					);
					// With how far was read, so a report that got lost comes again whole. A sudo request is told of also where
					// it was there before (`live`): the last worker stopped before it could report it.
					const kept = await self.tx(async (tx) => {
						const before = await tx.get(reads, { session, conversation });
						if (before === undefined || before.through < through)
							tx.put(reads, { session, conversation, through });
						for (const person of here) tx.put(participants, { session, person });
						for (const request of added) tx.put(openRequests, { session, request });
						if (posted.length === 0) return [];
						const mine = query(Participants).where((row) => eq(row.session, session));
						// A page is of what was committed before.
						const { items } = await tx.page(participants, mine, ROWS_MAX);
						return sudo.keep(tx, session, posted, new Set([...items.map(({ person }) => person), ...here]));
					}, ctx);
					await forgetIfRemoved(session, ctx);
					for (const request of kept) sudo.follow(request);
					if (live && added.length > posted.length && waiting.length === 0) alert(session, "needs_input");
					return null;
				}, context),
			ended: ({ session, ended: { kind, key } }, context) =>
				asServer(async (ctx) => {
					// A failure is told also beside an open request: nothing goes on until a person acts on it.
					if (kind === "finished" && (await openNow(session, ctx)).length > 0) return null;
					const isNew = await self.tx(async (tx) => {
						if ((await tx.get(told, { session, kind }))?.key === key) return false;
						tx.put(told, { session, kind, key });
						return true;
					}, ctx);
					await forgetIfRemoved(session, ctx);
					if (isNew) alert(session, kind);
					return null;
				}, context),
			viewing: async ({ person, viewing: said }) => {
				viewing.hear(person, said, epochNow());
				sudo.wake();
				return null;
			},
			forgetSession: ({ session }, ctx) => forgetSession(session, ctx),
			forgetPersons: ({ persons }, ctx) => {
				viewing.forgetPersons(persons);
				return self.tx((tx) => {
					tx.deleteWhere(participants, (row) => inArray(row.person, persons));
					sudo.forgetPersons(tx, persons);
					return null;
				}, ctx);
			},
		};
	});

	host.serve(
		ViewOpen,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") return {};
			const { person } = principal;
			const alerts = self.get(Alerts, {});
			// Pi says whom it asks to that person alone: this object is held by a page they are signed in on, and asks as
			// them. It learns only whether they may respond, and reads nothing of the request.
			const unaddressed = self.derive([alerts.unaddressed], ([requests]) => requests[person] ?? NONE);
			self.on(unaddressed, async ({ value: requests }, ctx) => {
				for (const request of requests)
					if (await mayRespond(request, ctx)) await alerts.addressed({ request, person }, ctx);
			});
			return {};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("web-push: only people look at sessions")),
		},
	);

	host.serve(
		AlertFeed,
		(_params, _principal, { session }, self) => {
			const alerts = self.get(Alerts, {});
			return {
				open: (_args, ctx) => alerts.open({ session }, ctx),
				read: (read, ctx) => alerts.read({ session, read }, ctx),
				ended: (ended, ctx) => alerts.ended({ session, ended }, ctx),
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("web-push: a session's worker only"),
				),
		},
	);
}

/** Whether Pi lets the person `ctx` acts as respond to `request`: it asks them, and they still may. */
async function mayRespond(request: RequestId, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	try {
		return withTicks(await ctx.get(Request, { request }), "respond") !== undefined;
	} catch (error) {
		if (isChordError(error, "forbidden")) return false;
		throw error;
	}
}
