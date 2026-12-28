// What the plugin's worker facet tells its server facet (`AlertFeed`): ids and a kind, never a word of the session.

import {
	arr,
	bool,
	int,
	map,
	method,
	obj,
	oneOf,
	PersonId,
	type RequestId,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { webPushPlugin } from "./plugin.ts";

/** An entry's id, by its number. */
const EntryNumber = int({ min: 0 });

/** What a stretch of one conversation's transcript, up to entry `through`, holds for alerts. */
export const Read = obj({
	conversation: ConversationKey,
	through: EntryNumber,
	/** The people who wrote in it. */
	persons: arr(PersonId),
	/** The requests whose cards are in it. */
	requests: arr(str<RequestId>()),
	/** Whether the worker saw it being written; what was there before never alerts. */
	live: bool(),
});
export type Read = Static<typeof Read>;

/** How the main agent's run ended once the session came to rest. `key` names that end: one end alerts once. */
export const Ended = obj({ kind: oneOf("finished", "failed"), key: str({ min: 1, max: 64 }) });
export type Ended = Static<typeof Ended>;

/** A session worker's way to the alerts. The session is the worker's own, never the report's. */
export const AlertFeed = webPushPlugin.remote("alert-feed", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		/** How far each conversation was read, by conversation. */
		open: method(obj({}), map(EntryNumber)),
		read: method(Read),
		ended: method(Ended),
	},
});
