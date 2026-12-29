// Who has which session in sight now, in the server's memory: each view on a page says so again and again while it is
// visible, and counts only for `VIEWING_TTL_MS` after its last word, and only while its page is still there. So a hidden
// tab, a closed one, a locked phone, a frozen page and a lost connection all stop counting, whether or not they could
// still say so.

import type { PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import type { ViewingBody } from "./contract.ts";

/** How long a view counts after its last word, in ms: three of a page's beats, and some for a slow network. */
export const VIEWING_TTL_MS = 40_000;

/** The most views kept of one person; the one heard longest ago goes first. */
const VIEWS_MAX = 64;

type View = {
	readonly session: SessionId;
	readonly visible: boolean;
	readonly beat: number;
	readonly until: number;
	/** Since when its page is known to be gone, if it is. */
	readonly goneAt?: number;
};

export class Viewing {
	/** Each person's views by their id, the one heard longest ago first. */
	readonly #views = new Map<PersonId, Map<string, View>>();
	readonly #isOpen: (view: string, person: PersonId) => boolean;

	/** `isOpen` says whether the page showing a person's view is still there. */
	constructor(isOpen: (view: string, person: PersonId) => boolean) {
		this.#isOpen = isOpen;
	}

	/** Takes a view's word at `now`. A hidden view is kept too, so an older word still on its way changes nothing. */
	hear(person: PersonId, { session, view, visible, beat }: ViewingBody, now: number): void {
		this.#expire(now);
		const views = this.#views.get(person) ?? new Map<string, View>();
		if ((views.get(view)?.beat ?? -1) >= beat) return;
		views.delete(view);
		views.set(view, { session, visible, beat, until: now + VIEWING_TTL_MS });
		if (views.size > VIEWS_MAX) views.delete(views.keys().next().value!);
		this.#views.set(person, views);
	}

	/** Whether `person` has `session` in sight at `now`. */
	sees(person: PersonId, session: SessionId, now: number): boolean {
		return this.seenUntil(person, session, now) > now;
	}

	/**
	 * Until when `person` has `session` in sight unless a view says more; 0 where they don't at `now`. A page that went
	 * without a last word counts for `backMs` more: it may only be loading anew, or this server is stopping.
	 */
	seenUntil(person: PersonId, session: SessionId, now: number, backMs = 0): number {
		let last = 0;
		for (const [id, view] of this.#views.get(person) ?? []) {
			if (!view.visible || view.session !== session) continue;
			const until = this.#isOpen(id, person) ? view.until : Math.min(view.until, (view.goneAt ?? now) + backMs);
			if (until > now) last = Math.max(last, until);
		}
		return last;
	}

	/** Some page came or went by `now`. */
	pagesChanged(now: number): void {
		for (const [person, views] of this.#views)
			for (const [id, view] of views) {
				const goneAt = this.#isOpen(id, person) ? undefined : (view.goneAt ?? now);
				if (goneAt !== view.goneAt) views.set(id, { ...view, goneAt });
			}
	}

	forgetPersons(persons: readonly PersonId[]): void {
		for (const person of persons) this.#views.delete(person);
	}

	forgetSession(session: SessionId): void {
		this.#drop((view) => view.session === session);
	}

	#expire(now: number): void {
		this.#drop((view) => view.until <= now);
	}

	#drop(gone: (view: View) => boolean): void {
		for (const [person, views] of this.#views) {
			for (const [id, view] of views) if (gone(view)) views.delete(id);
			if (views.size === 0) this.#views.delete(person);
		}
	}
}
