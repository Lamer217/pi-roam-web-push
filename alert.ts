// What an alert says: the session's title, cut short, and one of four fixed phrases. Nothing else of a session, and no
// other text of anyone's, is ever in a payload.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { AlertKind } from "./contract.ts";

/** An alert's one line under the title. */
export const ALERT_TEXT: Readonly<Record<AlertKind, string>> = {
	finished: "Finished",
	needs_input: "Needs your input",
	failed: "Failed",
	sudo: "Needs your approval to run a command as root",
};

/** The most characters a title shows, the ellipsis of a cut one included, as a person counts them. */
export const TITLE_MAX = 40;

export const UNTITLED = "Untitled session";

/** The name Pi gives a session until its first message names it, in English; it says as little as none. */
const STAND_IN = "Session";

/** The title a session named `name` has in a notification. */
export function titleOf(name: string): string {
	const words = name.replace(/[\s\p{Cc}]+/gu, " ").trim();
	if (words === "" || words === STAND_IN) return UNTITLED;
	const shown = Array.from(new Intl.Segmenter().segment(words), ({ segment }) => segment);
	return shown.length <= TITLE_MAX
		? words
		: `${shown
				.slice(0, TITLE_MAX - 1)
				.join("")
				.trimEnd()}…`;
}

/** The payload of session `session`'s alert; the service worker makes the session's address from the id. */
export function alertPayload(kind: AlertKind, session: SessionId, name: string): string {
	return JSON.stringify({ title: titleOf(name), body: ALERT_TEXT[kind], session });
}
