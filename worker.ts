// The worker facet: what a session's agents do, watched on its own worker and told to the server (`AlertFeed`). It holds
// nothing up: an observer only records Durable's commits, and one loop beside the agents' work reads and reports them.
//
// What was there when it started never alerts. The transcripts are read once from where the last worker's reports ended,
// for the people who wrote and the requests asked; from then on every commit tells its own. A failure is told at once, a
// finish only once it lasted `SETTLE_MS`, as a subagent's report wakes the main agent a moment after the subagent's run
// ended.

import { setTimeout as delay } from "node:timers/promises";
import {
	awaitWithContext,
	type Context,
	contribute,
	defineFacet,
	isChordError,
	type NativeWatchable,
	type PersonId,
	type Reference,
	type RegistryValue,
	type RequestId,
	reportError,
	SessionRequests,
	until,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import {
	type CommitChange,
	type ConversationId,
	type ConversationRecord,
	type Cursor,
	type EntryId,
	type EntryRecord,
	LiveDoc,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	type KnownSettings,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { AlertFeed, type Asked, type Read } from "./own.ts";
import { webPushPlugin } from "./plugin.ts";
import { type Live, type Rest, Runs } from "./rest.ts";

export default defineFacet((host) => {
	contribute(host, webPushPlugin.id("alerts"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		// An idle worker stops itself: not between a rest and its report.
		const busy = self.writable(0);
		self.contribute(WorkerBusy, busy);
		self.onLive(async (ctx) => {
			// A value of an object that ended takes nothing more.
			const setBusy = (count: number) => {
				if (ctx.abortSignal?.aborted !== true) busy.set(count);
			};
			// Held here, not a dependency: the agents' worker is as well without the alerts.
			const { host, session } = runtime.value;
			const feed = host.hold(AlertFeed, {}, ctx);
			/** What Pi says of request `request` to the session that raised it; `undefined`: it raised no such request. */
			const askedOf = (request: RequestId, context: Context): Promise<Asked | undefined> =>
				host.root(async (ctx) => {
					try {
						const requests = await ctx.get(SessionRequests, { session });
						const { type, raisedAt, expiresAt } = await requests.read({ request }, ctx);
						return { type, raisedAt, expiresAt };
					} catch (error) {
						if (isChordError(error, "forbidden")) return undefined;
						throw error;
					}
				}, context);
			try {
				for (;;) {
					const open = (await until(harness, (value) => value !== undefined, ctx))!;
					const known = (await until(settings, isKnown, ctx)) as KnownSettings;
					// A reload's new harness starts over.
					const turn = withCancel(ctx);
					const replaced = until(harness, (value) => value !== open, turn.context).then(() =>
						turn.cancel(REPLACED),
					);
					replaced.catch(() => {});
					try {
						await new Follower(feed, askedOf, open, known, setBusy).run(settings, turn.context);
					} catch (error) {
						if (turn.context.abortSignal?.reason !== REPLACED) throw error;
					} finally {
						turn.cancel();
					}
				}
			} finally {
				feed.release();
			}
		});
	});
});

const REPLACED = new Error("web-push: the session's harness was replaced");

/** Not of a session whose work ended: its harness closes, and refuses reads. */
const isKnown = (settings: SessionSettings | undefined | null) => settings?.known === true && !settings.ended;

/** How long a finished session has to stay so before that is told, in ms. */
const SETTLE_MS = 1200;

/** The wait before a failed report is tried again, in ms: doubled up to the second number. */
const RETRY_MS = [1000, 30_000] as const;

/** How many entries one read of a transcript takes: Durable makes whole records of them, images too. */
const PAGE = 32;

/** What a stretch of a transcript holds (see `Read`), as it grows. */
type Found = { through: number; readonly persons: Set<PersonId>; readonly requests: Set<RequestId> };

const nothingFound = (through = 0): Found => ({ through, persons: new Set(), requests: new Set() });

/** Follows one open harness and reports what it saw. */
class Follower {
	readonly #feed: Reference<typeof AlertFeed>;
	readonly #askedOf: (request: RequestId, context: Context) => Promise<Asked | undefined>;
	readonly #open: OpenHarness;
	readonly #busy: (count: number) => void;
	readonly #runs: Runs;
	#settings: KnownSettings;
	/** What was written since the last report, by conversation. */
	readonly #written = new Map<ConversationId, Found>();
	/** Each conversation's first entry a commit brought: what is before it was there before. */
	readonly #first = new Map<ConversationId, number>();
	/** Each conversation's newest entry. */
	readonly #newest = new Map<ConversationId, number>();
	/** The conversations whose runs a commit told of: no read of them is newer. */
	readonly #told = new Set<ConversationId>();
	/** What is due: its key, kept while a report of it is tried again, and when it lasted long enough. */
	#due: { readonly rest: Rest; readonly key: string; readonly at: number } | undefined;
	#wake = Promise.withResolvers<void>();

	constructor(
		feed: Reference<typeof AlertFeed>,
		askedOf: (request: RequestId, context: Context) => Promise<Asked | undefined>,
		open: OpenHarness,
		settings: KnownSettings,
		busy: (count: number) => void,
	) {
		this.#feed = feed;
		this.#askedOf = askedOf;
		this.#open = open;
		this.#settings = settings;
		this.#busy = busy;
		this.#runs = new Runs(conversationId(settings.main));
	}

	/** Runs until `context` ends, following `settings` too. */
	async run(settings: RegistryValue<SessionSettings | undefined | null>, context: Context): Promise<void> {
		const { durable, active, deadline } = this.#open;
		// The main one's run before and after the observer comes: an end between the two reads is seen too.
		await this.#readRun(conversationId(this.#settings.main), context);
		const observation = durable.observeCommits({
			advance: ({ changes }) => this.#record(changes),
			end: () => {},
		});
		const stops: (() => unknown)[] = [() => observation.detach()];
		const follow = async <T>(source: NativeWatchable<T>, changed: (value: T) => void) => {
			const watch = await source.watch(context);
			stops.push(() => watch.stop());
			watch.start(async (call) => {
				if (call.kind !== "value") return;
				changed(call.value);
				this.#wake.resolve();
			});
		};
		try {
			const conversations = await this.#conversations(context);
			for (const { id } of conversations) await this.#readRun(id, context);
			await follow(active, () => {});
			await follow(deadline, () => {});
			await follow(settings, (value) => {
				if (value?.known !== true) return;
				this.#settings = value;
				this.#runs.setMain(conversationId(value.main));
			});
			await this.#untilDone(() => this.#readBefore(conversations, context), context);
			for (;;) {
				await this.#untilDone(() => this.#tell(context), context);
				await awaitWithContext(this.#wake.promise, context);
			}
		} finally {
			this.#busy(0);
			for (const stop of stops) await stop();
		}
	}

	/** Records a commit; the loop reads it later. Called inside Durable's commit: it never waits or throws. */
	#record(changes: readonly CommitChange[]): void {
		let told = false;
		// The entries first: an answer and the end of its run are one commit, in any order.
		for (const change of changes) {
			if (change.type !== "entry") continue;
			const { id, conversationId: conversation } = change.value;
			if (!this.#first.has(conversation)) this.#first.set(conversation, id);
			this.#newest.set(conversation, id);
			const found = this.#written.get(conversation) ?? nothingFound();
			this.#written.set(conversation, found);
			if (take(found, change.value)) told = true;
		}
		for (const change of changes) {
			if (change.type !== "document" || change.kind !== "change" || change.conversationId === undefined) continue;
			if (change.record.kind !== LiveDoc.definition.kind) continue;
			this.#told.add(change.conversationId);
			// `pi.live`'s value is Durable's `LiveState`.
			if (this.#runs.changed(change.conversationId, change.value as Live)) told = true;
		}
		if (told) this.#wake.resolve();
	}

	/** Runs `step` until it succeeds, while the server takes reports. */
	async #untilDone(step: () => Promise<void>, context: Context): Promise<void> {
		for (let wait: number = RETRY_MS[0]; ; wait = Math.min(wait * 2, RETRY_MS[1])) {
			await until(this.#feed.state, ({ kind }) => kind === "live", context);
			this.#busy(1);
			try {
				return await step();
			} catch (error) {
				if (context.abortSignal?.aborted) throw error;
				// Its text could name what the session holds.
				reportError("web-push: a report failed", new Error(isChordError(error) ? error.code : "failed"), context);
			} finally {
				this.#busy(0);
			}
			await delay(wait, undefined, { signal: context.abortSignal });
		}
	}

	/** Every conversation of the session. */
	async #conversations(context: Context): Promise<ConversationRecord[]> {
		const records: ConversationRecord[] = [];
		let next: Cursor | undefined;
		do {
			const page = await this.#open.durable.commit((tx) => tx.scanConversations({}, 200, next), context);
			records.push(...page.items);
			next = page.next;
		} while (next !== undefined);
		return records;
	}

	/** Reads conversation `id`'s run, unless a commit told of it: the first read says what was there before. */
	async #readRun(id: ConversationId, context: Context): Promise<void> {
		const live = await this.#open.durable.snapshot(LiveDoc, id, context);
		if (!this.#told.has(id)) this.#runs.changed(id, live ?? {});
	}

	/** Reports what the transcripts of `conversations` held before, past what a report covered. */
	async #readBefore(conversations: readonly ConversationRecord[], context: Context): Promise<void> {
		const read = await this.#feed.open({}, context);
		for (const { id, parent } of conversations) {
			const conversation = await this.#open.durable.conversation(id, context);
			const last = (await conversation?.entries({}, 1, undefined, context))?.items[0]?.id;
			if (conversation === undefined || last === undefined) continue;
			if (!this.#newest.has(id)) this.#newest.set(id, last);
			// What a commit brought is reported as such, never as from before.
			const until = Math.min(last, (this.#first.get(id) ?? last + 1) - 1);
			// A fork's inherited entries are its parent's to report.
			const from = Math.max(read[conversationKey(id)] ?? 0, parent?.at ?? 0);
			if (from >= until) continue;
			const found = nothingFound(until);
			let cursor: Cursor | undefined;
			do {
				// The next number is Durable's own way to leave an entry out (its spec §9.3).
				const range = {
					minEntryId: (from + 1) as EntryId,
					maxEntryId: until as EntryId,
					order: "ascending",
				} as const;
				const page = await conversation.entries(range, PAGE, cursor, context);
				for (const entry of page.items) take(found, entry);
				cursor = page.next;
			} while (cursor !== undefined);
			await this.#report(id, found, false, context);
		}
	}

	/** Reports what was written, then a failure, or a finish that lasts. */
	async #tell(context: Context): Promise<void> {
		for (;;) {
			this.#wake = Promise.withResolvers();
			for (const [id, found] of [...this.#written]) {
				this.#written.delete(id);
				try {
					await this.#report(id, found, true, context);
				} catch (error) {
					this.#restore(id, found);
					throw error;
				}
			}
			this.#look();
			if (this.#due === undefined) return;
			const { rest, key, at } = this.#due;
			const wait = at - performance.now();
			if (wait > 0) {
				const pause = withCancel(context);
				try {
					// Looked at again after either: what woke it may have ended the rest.
					await Promise.race([delay(wait, undefined, { signal: pause.context.abortSignal }), this.#wake.promise]);
				} finally {
					pause.cancel();
				}
				continue;
			}
			await this.#feed.ended({ kind: rest.kind, key }, context);
			this.#runs.told(rest);
		}
	}

	/** Reports what is `found` in conversation `id`. */
	async #report(
		id: ConversationId,
		{ through, persons, requests: found }: Found,
		live: boolean,
		context: Context,
	): Promise<void> {
		const requests: Read["requests"] = [];
		for (const request of found) requests.push({ request, asked: await this.#askedOf(request, context) });
		await this.#feed.read(
			{ conversation: conversationKey(id), through, persons: [...persons], requests, live },
			context,
		);
	}

	/** Looks what is due now; one that is due still keeps its time. */
	#look(): void {
		const { active, deadline } = this.#open;
		const { conversations } = this.#settings;
		const rest = this.#runs.due({
			active: active.value,
			sleeping: deadline.value.wakeAt !== undefined,
			archived: (id) => conversations.get(conversationKey(id))?.archived === true,
		});
		if (rest === undefined) this.#due = undefined;
		else if (this.#due?.rest !== rest) {
			const at = performance.now() + (rest.kind === "failed" ? 0 : SETTLE_MS);
			this.#due = { rest, key: this.#keyOf(rest), at };
		}
	}

	/** What names `rest`: the failed task, or the main conversation's newest entry, which every answer makes anew. */
	#keyOf(rest: Rest): string {
		if (rest.kind === "failed") return `task:${rest.task}`;
		return `entry:${this.#newest.get(conversationId(this.#settings.main)) ?? 0}`;
	}

	/** Puts back `found`, whose report failed, before what was written since. */
	#restore(id: ConversationId, found: Found): void {
		const since = this.#written.get(id);
		if (since !== undefined) {
			found.through = since.through;
			for (const person of since.persons) found.persons.add(person);
			for (const request of since.requests) found.requests.add(request);
		}
		this.#written.set(id, found);
	}
}

/** Adds what `entry` holds for alerts to `found`; whether it holds any. */
function take(found: Found, entry: EntryRecord): boolean {
	found.through = Math.max(found.through, entry.id);
	const author = entry.kind === ChatEntry.kind ? authorOf(entry.data) : inputAuthor(entry);
	if (author?.kind === "person") found.persons.add(author.person);
	// A request's card, as the sessions plugin places it for every request an agent raises.
	const request = entry.kind === "pi.things.request" ? (entry.data as { request?: RequestId }).request : undefined;
	if (request !== undefined) found.requests.add(request);
	return author?.kind === "person" || request !== undefined;
}

/** The author of a chat message, which only the sessions plugin writes (`ChatData`). */
const authorOf = (data: unknown) => (data as { author: { kind: "person"; person: PersonId } }).author;
