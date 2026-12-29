// What the server reads of a session for its alerts: its name, who started it, and what a person may do in it now.

import {
	type Context,
	type Ctx,
	callerKeyOf,
	isChordError,
	type NativeWatchable,
	NO_THING,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	ShareList,
	until,
	type Watchable,
	Workspace,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { Gives, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";

/** Whether `person` may read `session` now: not once it is archived or removed, nor once their role is gone. */
export async function mayRead(session: SessionId, person: PersonId, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
	const answer = await firstOf(access, access.answer, ctx);
	return answer?.ticks.includes("read") === true;
}

/**
 * Whether `person` may read `session` and is an Admin of it, live: the answer reads both as they are when it is asked,
 * and waits for nothing. `undefined`: they aren't let in at all.
 */
export async function approverOf(
	session: SessionId,
	person: PersonId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<(() => boolean) | undefined> {
	const callerKey = callerKeyOf({ kind: "person", person });
	const access = await ctx.get(SessionAccess, { session, callerKey });
	if ((await firstOf(access, access.answer, ctx)) == null) return undefined;
	const gives = await ctx.get(Gives, { workspace: session, callerKey });
	return () =>
		access.answer.value?.ticks.includes("read") === true &&
		// An Admin's tick, which Pi's own answer to a request for Admins stands on.
		gives.answers.value[session]?.ticks.includes("share") === true;
}

/**
 * The person who made `session`: its maker's own row in Share. `undefined`: an agent made it, or it is gone. Of an owner
 * Share says only that they are one, whatever gave them a row of their own here: the maker, where nobody else is.
 */
export async function starterOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<PersonId | undefined> {
	const list = await unlessGone(async () => {
		const share = await ctx.get(ShareList, { workspace: session, thing: NO_THING });
		return firstOf(share, share.list, ctx);
	});
	const own = list?.rows.filter(({ rowHere, party }) => rowHere && party.kind === "person") ?? [];
	const maker = own.find(({ by }) => by.kind === "system" && by.as === "maker") ?? own.find(({ owner }) => owner);
	return maker?.party.kind === "person" ? maker.party.person : undefined;
}

/** The name of `session` now; `undefined` once it is archived or removed. */
export async function nameOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<string | undefined> {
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
