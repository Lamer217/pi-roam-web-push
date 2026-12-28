// When a session's agents came to rest, and how: the rule for "finished" and "failed". Pure: it keeps what the worker saw
// of each conversation's runs, and knows no clock and no Durable.
//
// Only the main conversation's runs end in an alert. An answer counts once nothing else of the session works or is going
// to: no other conversation has a run, no task can run, none sleeps. Until then it is owed, and the main conversation's
// next run, which a subagent's report starts, takes it back. A failure is final by itself. A Stop owes nothing.

import type { ConversationId, LiveState, TaskId } from "@earendil-works/pi-roam/v1/worker";

/** How the main conversation's last run ended, still to be told. */
export type Rest = { readonly kind: "finished" } | { readonly kind: "failed"; readonly task: TaskId };

/** The part of `pi.live` the rule reads. */
export type Live = {
	readonly run?: unknown;
	readonly runFailure?: Pick<NonNullable<LiveState["runFailure"]>, "taskId" | "reason">;
};

/** What of the session outside its conversations still works or will. */
export type Outside = {
	/** Whether some task runs or can run now (`OpenHarness.active`). */
	readonly active: boolean;
	/** Whether a sleep is due later (`OpenHarness.deadline`). */
	readonly sleeping: boolean;
	/** Whether the session put conversation `id` away, whose run counts no more. */
	readonly archived: (id: ConversationId) => boolean;
};

export class Runs {
	/** Each conversation seen: whether it has a run, and its last failure. */
	readonly #seen = new Map<ConversationId, { readonly busy: boolean; readonly failure: TaskId | undefined }>();
	#main: ConversationId;
	#owed: Rest | undefined;

	constructor(main: ConversationId) {
		this.#main = main;
	}

	/** Another conversation is the main one: how the last one ended is no news of it. */
	setMain(main: ConversationId): void {
		if (main === this.#main) return;
		this.#main = main;
		this.#owed = undefined;
	}

	/**
	 * Conversation `id` is as `live` says now; whether that is anything new. The first word on it says only how it was
	 * found: what ended before owes nothing.
	 */
	changed(id: ConversationId, live: Live): boolean {
		const before = this.#seen.get(id);
		const now = stateOf(live);
		if (before !== undefined && before.busy === now.busy && before.failure === now.failure) return false;
		this.#seen.set(id, now);
		if (id !== this.#main) return true;
		if (now.busy) this.#owed = undefined;
		else if (before !== undefined) this.#owed = endOf(live);
		return true;
	}

	/** What is to be told now that nothing works any more; `undefined`: nothing, or not yet. */
	due({ active, sleeping, archived }: Outside): Rest | undefined {
		if (this.#owed?.kind !== "finished") return this.#owed;
		if (active || sleeping) return undefined;
		for (const [id, { busy }] of this.#seen) if (busy && !archived(id)) return undefined;
		return this.#owed;
	}

	/** `rest` was told. */
	told(rest: Rest): void {
		if (this.#owed === rest) this.#owed = undefined;
	}
}

const stateOf = ({ run, runFailure }: Live) => ({ busy: run !== undefined, failure: runFailure?.taskId });

function endOf({ runFailure }: Live): Rest | undefined {
	if (runFailure === undefined) return { kind: "finished" };
	return runFailure.reason === "aborted" ? undefined : { kind: "failed", task: runFailure.taskId };
}
