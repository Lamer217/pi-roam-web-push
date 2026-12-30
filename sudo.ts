// The alerts of sudo requests (server only): each request of the sudo plugin (`isSudoRequest`) alerts by itself, once on
// each device, beside whatever else the session waits for.
//
// Whom Pi asks is fixed as the request is raised: someone who becomes an Admin later can't approve it, nor an owner who
// was only a fallback. Pi tells server code nothing of that, so nobody is alerted until it is known, in one of two ways:
// - They were alone. While one person has a role anywhere in this Pi, only they can be whom Pi asks (`alone`).
// - Their own page says so. A page they are signed in on holds the request as them (`ViewOpen`), and Pi's own answer to
//   that hold is whether they may respond.
//
// An alert waits while its person has the session in sight, up to `sightMs` after the request was raised. Then each
// device gets one try, claimed on the disk right before it: a claim whose try may have reached the push service is never
// given up, so a crash between the two can lose an alert and never repeat one. Only a push service's plain "not now, too
// many" (429), which took nothing, and an alert held back after its claim open it again.
//
// Only ids and times are kept, until the request is settled. A settled request is never open again, so nothing that
// reports it once more can bring it back.

import { setTimeout as delay } from "node:timers/promises";
import {
	and,
	BACKGROUND_CONTEXT,
	bool,
	type Context,
	type Ctx,
	EpochMs,
	epochNow,
	eq,
	inArray,
	int,
	isChordError,
	PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	query,
	type RequestId,
	reportError,
	SessionId,
	type StoreSelf,
	str,
	type Tx,
	until,
	untilAborted,
	uuidv7,
	type Watchable,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf, RolePersons } from "@earendil-works/pi-roam/v1/server";
import { alertPayload } from "./alert.ts";
import { type Look, outgoing } from "./own.server.ts";
import { webPushPlugin } from "./plugin.ts";
import { Push } from "./push.ts";
import { ALERT_TTL_SECONDS } from "./send.ts";
import { approverOf, nameOf } from "./session-reads.ts";
import type { Viewing } from "./viewing.ts";

/** The types of the sudo plugin's requests, which was `roam.sudo` and is `lamer217.sudo` now. */
const SUDO_REQUESTS: readonly string[] = ["lamer217.sudo.run", "roam.sudo.run"];

/** Whether requests of `type` are the sudo plugin's. Its name is all this plugin knows of that one, which may be missing. */
export const isSudoRequest = (type: string): boolean => SUDO_REQUESTS.includes(type);

/** The longest an alert waits for someone who has the session in sight, in ms after the request was raised. */
export const SIGHT_MS = 60_000;

/** The waits of the alerts, in ms; tests hand in shorter ones. */
export type Waits = {
	/** Before an alert that failed for now is sent again. */
	readonly retryDelaysMs: readonly number[];
	/** The longest a sudo request's alert waits for someone who has the session in sight, from when it was raised. */
	readonly sightMs: number;
	/** How long a page may take to come back after a start, or after its connection broke, and say what is in sight. */
	readonly reconnectMs: number;
};

/** The longest any wait goes on without looking again, in ms. */
const LOOK_AGAIN_MS = 60_000;

/** The wait after an alert that couldn't be sent at all, in ms, as without the signing key. */
const UNSENT_MS = 30_000;

/** The wait before what failed is tried again, in ms: doubled up to the second number. */
const RETRY_MS = [1000, 30_000] as const;

const OfRequest = { session: SessionId, request: str<RequestId>() };

/** The open sudo requests this plugin was told of. */
const SudoRequests = webPushPlugin.table("sudo-requests", {
	version: 1,
	columns: { ...OfRequest, raisedAt: EpochMs, expiresAt: EpochMs },
	key: ["session", "request"],
});

/** Who is still to be told of a request, and whether it is known that Pi asks them (`addressed`). */
const SudoPeople = webPushPlugin.table("sudo-people", {
	version: 1,
	columns: { ...OfRequest, person: PersonId, addressed: bool() },
	key: ["session", "request", "person"],
});

/** The devices claimed: `out` from before a try on, unless it surely reached nobody; `refusals`: how many ended so. */
const SudoClaims = webPushPlugin.table("sudo-claims", {
	version: 1,
	columns: { ...OfRequest, person: PersonId, device: str(), refusals: int(), out: bool() },
	key: ["session", "request", "person", "device"],
});

/** A sudo request as its session's worker reported it. */
export type Posted = { readonly request: RequestId; readonly raisedAt: EpochMs; readonly expiresAt: EpochMs };

/** A request followed: who is still to be told, each with whether it is known that Pi asks them. */
type Followed = Posted & {
	readonly session: SessionId;
	readonly people: Map<PersonId, boolean>;
	outcome?: Watchable<{ readonly kind: string }>;
};

/** How long an alert still waits at `now`, in ms, for someone who has the session in sight until `seenUntil`. */
export function waitFor(
	{ raisedAt, seenUntil, sightMs }: { raisedAt: number; seenUntil: number; sightMs: number },
	now: number,
): number {
	return Math.max(0, Math.min(raisedAt + sightMs, seenUntil) - now);
}

/** The sudo alerts as a part of the alerts' object `self`, whose transactions they share. Call it in the factory. */
export function sudoAlerts(
	self: StoreSelf<PiRoamPrincipal>,
	{
		viewing,
		asServer,
		waits,
	}: {
		readonly viewing: Viewing;
		readonly asServer: <T>(work: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>, context: Context) => Promise<T>;
		readonly waits: Waits;
	},
) {
	const requests = self.table(SudoRequests);
	const people = self.table(SudoPeople);
	const claims = self.table(SudoClaims);
	const push = self.get(Push, {});
	const holders = self.get(RolePersons, { workspace: PI_WORKSPACE });
	/**
	 * The one person with a role anywhere in this Pi, and since when; `null` while there are more. Pi shows every commit of
	 * its roles, so a second person who came and went starts it anew, and computing it late only makes it later. `after` is
	 * an id of the generator that makes the requests' too: its order holds also where the machine's clock is set back.
	 * (An elevation makes an Admin without a role, but Pi gives one to agents only.)
	 */
	const alone = self.derive([holders.persons], ([persons]) =>
		persons.length === 1 ? { person: persons[0]!, since: epochNow(), after: uuidv7() } : null,
	);
	// Followed, so that it is computed as Pi's roles change and not only once someone asks.
	self.on(alone, () => {});
	const unaddressed = self.writable<Record<string, RequestId[]>>({});
	const followed = new Map<RequestId, Followed>();
	const running = new Set<Promise<void>>();
	/** Set while this object is live. */
	let life: Context | undefined;
	/** Until then the pages may still be coming back: nobody is known to look elsewhere. */
	let sightKnownAt = 0;
	/** Resolves at the next change of who looks, or of whom Pi asks. */
	let changed = Promise.withResolvers<void>();
	const wake = () => {
		changed.resolve();
		changed = Promise.withResolvers();
	};

	const showUnaddressed = () => {
		const open: Record<string, RequestId[]> = {};
		for (const { request, people } of followed.values())
			for (const [person, addressed] of people) if (!addressed) open[person] = [...(open[person] ?? []), request];
		unaddressed.set(open);
	};

	/** The whole seconds `one` can still be answered; 0 once it is settled, also where the store hasn't expired it yet. */
	const secondsLeft = ({ outcome, expiresAt }: Followed, now: number): number =>
		outcome?.value.kind === "open" ? Math.max(0, Math.floor((expiresAt - now) / 1000)) : 0;

	/** How long `person` isn't told of `one` yet, in ms, unless something changes; 0: they are told now. */
	const holdOff = ({ session, people, raisedAt }: Followed, person: PersonId, now: number): number => {
		if (people.get(person) !== true) return LOOK_AGAIN_MS;
		const seenUntil = Math.max(viewing.seenUntil(person, session, now, waits.reconnectMs), sightKnownAt);
		return waitFor({ raisedAt, seenUntil, sightMs: waits.sightMs }, now);
	};

	/** Resolves once `person` is to be told of `one`; `false`: they no longer are. */
	const due = async (one: Followed, person: PersonId, context: Context): Promise<boolean> => {
		for (;;) {
			const now = epochNow();
			const { promise } = changed;
			if (secondsLeft(one, now) === 0 || !one.people.has(person)) return false;
			const wait = Math.min(holdOff(one, person, now), one.expiresAt - now, LOOK_AGAIN_MS);
			if (wait === 0) return true;
			const pause = withCancel(context);
			try {
				await Promise.race([delay(wait, undefined, { signal: pause.context.abortSignal }), promise]);
			} finally {
				pause.cancel();
			}
		}
	};

	/** What `Outgoing.look` answers for `person`: all of it live, so it is as things are whenever it is asked. */
	const lookOf = async (
		one: Followed,
		person: PersonId,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<(() => Look) | undefined> => {
		const mayApprove = await approverOf(one.session, person, ctx);
		const name = await nameOf(one.session, ctx);
		if (mayApprove === undefined || name === undefined) return undefined;
		const payload = alertPayload("sudo", one.session, name);
		return () => {
			const now = epochNow();
			const left = secondsLeft(one, now);
			if (left === 0 || !mayApprove() || !one.people.has(person)) return { kind: "never" };
			if (holdOff(one, person, now) > 0) return { kind: "later" };
			// A device that is offline gets it while it can still be answered, or not at all.
			return { kind: "send", message: { payload, ttl: Math.min(ALERT_TTL_SECONDS, left) } };
		};
	};

	/** Tries `device` once, unless a try of it is out; how long until it is worth another, in ms. `undefined`: never. */
	const tryDevice = async (
		{ session, request }: Followed,
		person: PersonId,
		device: string,
		ctx: Context,
	): Promise<number | undefined> => {
		let ended: "done" | "refused" | "later" | "unsent";
		try {
			ended = await push.alertOnce({ request, person, device }, ctx);
		} catch (error) {
			// Whether it went out isn't known: if it was claimed it stays so.
			report("web-push: a sudo alert could not be sent", error, ctx);
			return UNSENT_MS;
		}
		if (ended === "done") return undefined;
		if (ended === "unsent") return UNSENT_MS;
		const claim = { session, request, person, device };
		return self.tx(async (tx) => {
			const refusals = (await tx.get(claims, claim))?.refusals ?? 0;
			const wait = ended === "later" ? 0 : waits.retryDelaysMs[refusals];
			if (wait === undefined) return undefined;
			tx.put(claims, { ...claim, refusals: ended === "later" ? refusals : refusals + 1, out: false });
			return wait;
		}, ctx);
	};

	/** Tells `person` of `one` once it is due, on each device they take alerts of requests on. */
	const tell = async (one: Followed, person: PersonId, context: Context): Promise<void> => {
		while (await due(one, person, context)) {
			// Not ended with `context`: what is claimed is sent, and what is refused is opened again.
			const again = await asServer(async (ctx) => {
				const look = await lookOf(one, person, ctx);
				if (look === undefined) return undefined;
				const { session, request } = one;
				const claim = (device: string) =>
					self.tx(async (tx) => {
						const kept = await tx.get(claims, { session, request, person, device });
						if (kept?.out === true) return false;
						tx.put(claims, { session, request, person, device, refusals: kept?.refusals ?? 0, out: true });
						return true;
					}, ctx);
				const key = `${request} ${person}`;
				outgoing.set(key, { claim, look });
				try {
					const devices = await push.taking({ person, kind: "sudo" }, ctx);
					const tries = await Promise.all(devices.map((device) => tryDevice(one, person, device, ctx)));
					const left = tries.filter((wait) => wait !== undefined);
					return left.length === 0 ? undefined : Math.max(...left);
				} finally {
					outgoing.delete(key);
				}
			}, BACKGROUND_CONTEXT);
			if (again === undefined) {
				const { session, request } = one;
				await self.tx((tx) => tx.delete(people, { session, request, person }), BACKGROUND_CONTEXT);
				one.people.delete(person);
				return;
			}
			await delay(again, undefined, { signal: context.abortSignal });
		}
	};

	/** Follows `one` until it is settled, then forgets it. */
	const untilSettled = async (one: Followed, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
		const { session, request } = one;
		const { outcome } = await ctx.get(RequestOutcomeOf, { request });
		one.outcome = outcome;
		const open = withCancel(ctx);
		const telling = Promise.all(
			Array.from(one.people.keys(), (person) =>
				retrying(() => tell(one, person, open.context), open.context).catch(() => {}),
			),
		);
		try {
			await until(outcome, ({ kind }) => kind !== "open", ctx);
		} finally {
			open.cancel();
			await telling;
		}
		await self.tx((tx) => {
			tx.delete(requests, { session, request });
			tx.deleteWhere(people, (row) => and(eq(row.session, session), eq(row.request, request)));
			tx.deleteWhere(claims, (row) => and(eq(row.session, session), eq(row.request, request)));
		}, BACKGROUND_CONTEXT);
	};

	const follow = (one: Followed): void => {
		// Not live yet: its row is found then.
		const context = life;
		if (context === undefined || followed.has(one.request)) return;
		followed.set(one.request, one);
		showUnaddressed();
		const run = retrying(() => asServer((ctx) => untilSettled(one, ctx), context), context)
			// The end of this object: the rows stay for the next one.
			.catch(() => {})
			.finally(() => {
				running.delete(run);
				followed.delete(one.request);
				showUnaddressed();
			});
		running.add(run);
	};

	return {
		/** See `Alerts.unaddressed`. */
		unaddressed: self.derive([unaddressed], ([requests]) => requests),
		wake,
		follow,
		/** Follows what is open for as long as the object is live. */
		live: async (ctx: Context): Promise<void> => {
			life = ctx;
			sightKnownAt = epochNow() + waits.reconnectMs;
			const kept = await self.tx(async (tx) => {
				const kept = new Map<RequestId, Followed>();
				for await (const row of tx.rows(requests, query(SudoRequests)))
					kept.set(row.request, { ...row, people: new Map() });
				for await (const { request, person, addressed } of tx.rows(people, query(SudoPeople)))
					kept.get(request)?.people.set(person, addressed);
				return [...kept.values()];
			}, ctx);
			for (const one of kept) follow(one);
			await untilAborted(ctx);
			await Promise.all(running);
		},
		/**
		 * Keeps `posted` of `session` in `tx`, for `persons` to be told; answers those not kept before, to `follow` once `tx`
		 * committed.
		 */
		keep: async (
			tx: Tx,
			session: SessionId,
			posted: readonly Posted[],
			persons: ReadonlySet<PersonId>,
		): Promise<Followed[]> => {
			const added: Followed[] = [];
			for (const { request, raisedAt, expiresAt } of posted) {
				if ((await tx.get(requests, { session, request })) !== undefined) continue;
				const row = { session, request, raisedAt, expiresAt };
				const sole = alone.value;
				const asksThem = sole !== null && sole.since < raisedAt && sole.after < request ? sole.person : undefined;
				const told = new Map<PersonId, boolean>();
				for (const person of persons) told.set(person, person === asksThem);
				tx.put(requests, row);
				for (const [person, addressed] of told) tx.put(people, { session, request, person, addressed });
				added.push({ ...row, people: told });
			}
			return added;
		},
		/** See `Alerts.addressed`. */
		addressed: async ({ request, person }: { request: RequestId; person: PersonId }): Promise<null> => {
			const one = followed.get(request);
			if (one?.people.get(person) !== false) return null;
			const { session } = one;
			// Their page may go in the middle of it, and what it said holds all the same.
			const key = { session, request, person };
			await self.tx((tx) => tx.update(people, key, { addressed: true }), BACKGROUND_CONTEXT);
			if (one.people.has(person)) one.people.set(person, true);
			showUnaddressed();
			wake();
			return null;
		},
		forgetSession: (tx: Tx, session: SessionId): void => {
			tx.deleteWhere(requests, (row) => eq(row.session, session));
			tx.deleteWhere(people, (row) => eq(row.session, session));
			tx.deleteWhere(claims, (row) => eq(row.session, session));
		},
		forgetPersons: (tx: Tx, persons: readonly PersonId[]): void => {
			tx.deleteWhere(people, (row) => inArray(row.person, persons));
			tx.deleteWhere(claims, (row) => inArray(row.person, persons));
			for (const { people } of followed.values()) for (const person of persons) people.delete(person);
		},
	};
}

/** Runs `work` until it succeeds or `context` ends, which it then rejects with. */
async function retrying(work: () => Promise<void>, context: Context): Promise<void> {
	for (let wait: number = RETRY_MS[0]; ; wait = Math.min(wait * 2, RETRY_MS[1])) {
		try {
			return await work();
		} catch (error) {
			if (context.abortSignal?.aborted) throw error;
			report("web-push: following a sudo request failed", error, context);
		}
		await delay(wait, undefined, { signal: context.abortSignal });
	}
}

/** Reports that `what` failed with `error`'s code alone: its text could name what the session holds. */
function report(what: string, error: unknown, context: Context): void {
	reportError(what, new Error(isChordError(error) ? error.code : "failed"), context);
}
