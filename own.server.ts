// What the server's own files share: the alerts (`alerts.ts`) as the routes, the pages' views and the sends ask them.

import { arr, int, map, method, obj, PersonId, type RequestId, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ViewingBody } from "./contract.ts";
import { Ended, Read } from "./own.ts";
import { webPushPlugin } from "./plugin.ts";
import type { Message } from "./send.ts";

const OfSession = { session: SessionId };

/** Whether a sudo request's alert goes out now: with this, not now, or never any more. */
export type Look =
	| { readonly kind: "send"; readonly message: Message }
	| { readonly kind: "later" }
	| { readonly kind: "never" };

/** What a sudo request's alert asks its sender (`sudo.ts`) while it goes out to a device. */
export type Outgoing = {
	/** Claims `device` on the disk for one try; `false`: a try of it is out already. */
	readonly claim: (device: string) => Promise<boolean>;
	/** A function that waits for nothing: what it says holds only in the turn it is asked, in which the send starts. */
	readonly look: () => Look;
};

/**
 * The sudo alerts being sent, by `<request> <person>`. In memory and no part of an object, as an object's answer is a
 * turn old. None there: the object that was sending it is gone, and nothing is sent.
 */
export const outgoing = new Map<string, Outgoing>();

export const Alerts = webPushPlugin.local("alerts", {
	// 2: `unaddressed`, `addressed`, and what a worker says of a request (`Read`).
	version: 2,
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
		/** The open sudo requests, by person, of which it isn't known yet whether Pi asks that person. */
		unaddressed: map(arr(str<RequestId>())),
		/** Takes that Pi asks `person` in sudo request `request`. */
		addressed: method(obj({ request: str<RequestId>(), person: PersonId })),
		/** Forgets a session removed for good; safe to repeat. */
		forgetSession: method(obj(OfSession)),
		/** Forgets `persons`; safe to repeat. */
		forgetPersons: method(obj({ persons: arr(PersonId) })),
	},
});
