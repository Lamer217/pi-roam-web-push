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

import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	arr,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	callerKeyOf,
	constant,
	deny,
	epochNow,
	eq,
	type FacetHost,
	inArray,
	int,
	isChordError,
	map,
	method,
	type NativeWatchable,
	NO_THING,
	obj,
	PersonId,
	type PiRoamPrincipal,
	query,
	type RequestId,
	reportError,
	SessionId,
	ShareList,
	str,
	until,
	type Watchable,
	Workspace,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { People, RequestOutcomeOf, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { alertPayload } from "./alert.ts";
import { type AlertKind, ViewingBody, ViewOpen } from "./contract.ts";
import { AlertFeed, Ended, Read } from "./own.ts";
import { webPushPlugin } from "./plugin.ts";
import { Push } from "./push.ts";
import { RETRY_DELAYS_MS } from "./send.ts";
import { Viewing } from "./viewing.ts";

const OfSession = { session: SessionId };

export const Alerts = webPushPlugin.local("alerts", {
	version: 1,
	params: {},
	members: {
		/** A session's worker started following it: how far each of its conversations was read. */
		open: method(obj(OfSession), map(int())),
		/** Takes a stretch of a transcript a worker read. */
		read: method(obj({ ...OfSession, read: Read })),
		/** Takes how the session's agents came to rest. */
		ended: method(obj({ ...OfSession, ended: Ended })),
		/** Takes a view's word on whether `person` can see a session. */
		viewing: method(obj({ person: PersonId, viewing: ViewingBody })),
		/** Forgets a session removed for good; safe to repeat. */
		forgetSession: method(obj(OfSession)),
		/** Forgets `persons`; safe to repeat. */
		forgetPersons: method(obj({ persons: arr(PersonId) })),
	},
});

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

/** Serves `Alerts` and the workers' `AlertFeed` on `host`; tests hand in shorter waits before a retry. */
export function serveAlerts(
	host: FacetHost<PiRoamPrincipal>,
	retryDelaysMs: readonly number[] = RETRY_DELAYS_MS,
): void {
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

		const forgetSession = (session: SessionId, ctx: Context) => {
			viewing.forgetSession(session);
			return self.tx((tx) => {
				tx.deleteWhere(participants, (row) => eq(row.session, session));
				tx.deleteWhere(reads, (row) => eq(row.session, session));
				tx.deleteWhere(openRequests, (row) => eq(row.session, session));
				tx.deleteWhere(told, (row) => eq(row.session, session));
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
			for (const wait of [0, ...retryDelaysMs]) {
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
			read: ({ session, read: { conversation, through, persons, requests, live } }, context) =>
				asServer(async (ctx) => {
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
					await self.tx(async (tx) => {
						const before = await tx.get(reads, { session, conversation });
						if (before === undefined || before.through < through)
							tx.put(reads, { session, conversation, through });
						for (const person of here) tx.put(participants, { session, person });
						for (const request of added) tx.put(openRequests, { session, request });
					}, ctx);
					await forgetIfRemoved(session, ctx);
					if (live && added.length > 0 && waiting.length === 0) alert(session, "needs_input");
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
				return null;
			},
			forgetSession: ({ session }, ctx) => forgetSession(session, ctx),
			forgetPersons: ({ persons }, ctx) => {
				viewing.forgetPersons(persons);
				return self.tx((tx) => {
					tx.deleteWhere(participants, (row) => inArray(row.person, persons));
					return null;
				}, ctx);
			},
		};
	});

	host.serve(ViewOpen, () => ({}), {
		admit: (_params, principal) =>
			constant(principal.kind === "person" ? allow({}) : deny("web-push: only people look at sessions")),
	});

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

/** Whether `person` may read `session` now: not once it is archived or removed, nor once their role is gone. */
async function mayRead(session: SessionId, person: PersonId, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	const answer = await firstOf(access, access.answer, ctx);
	return answer?.ticks.includes("read") === true;
}

/**
 * The person who made `session`: its maker's own row in Share. `undefined`: an agent made it, or it is gone. Of an owner
 * Share says only that they are one, whatever gave them a row of their own here: the maker, where nobody else is.
 */
async function starterOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<PersonId | undefined> {
	const list = await unlessGone(async () => {
		const share = await ctx.get(ShareList, { workspace: session, thing: NO_THING });
		return firstOf(share, share.list, ctx);
	});
	const own = list?.rows.filter(({ rowHere, party }) => rowHere && party.kind === "person") ?? [];
	const maker = own.find(({ by }) => by.kind === "system" && by.as === "maker") ?? own.find(({ owner }) => owner);
	return maker?.party.kind === "person" ? maker.party.person : undefined;
}

/** The name of `session` now; `undefined` once it is archived or removed. */
async function nameOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<string | undefined> {
	const info = await unlessGone(async () => {
		const place = await ctx.get(Workspace, { workspace: session });
		return firstOf(place, place.info, ctx);
	});
	return info?.kind === SessionWorkspace.name ? info.name : undefined;
}

/** What `read` answers; `undefined` where the server is refused, as it is of a workspace archived or removed. */
async function unlessGone<T>(read: () => Promise<T>): Promise<T | undefined> {
	try {
		return await read();
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}

/** The first value of `ref`'s `member`; `undefined` if `ref` ends before it has one. */
async function firstOf<T>(
	ref: { readonly state: NativeWatchable<{ readonly kind: string }> },
	member: Watchable<T>,
	context: Context,
): Promise<T | undefined> {
	const scope = withCancel(context);
	try {
		return await Promise.race([
			until(member, () => true, scope.context),
			until(ref.state, ({ kind }) => kind !== "live", scope.context).then(() => undefined),
		]);
	} finally {
		scope.cancel();
	}
}
