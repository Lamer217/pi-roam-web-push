// Who has a session in sight now: a visible view counts for a fixed time after its last beat, hidden and older
// beats stop counting what they follow, and each person keeps only their newest views. And how long a sudo request's alert
// waits for them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ViewingBody } from "../contract.ts";
import { SIGHT_MS, waitFor } from "../sudo.ts";
import { VIEWING_TTL_MS, Viewing } from "../viewing.ts";

const ANN = ids.person("ann");
const BEN = ids.person("ben");
const CLARE = ids.person("clare");
const ONE = ids.session("0195f0e0-0000-7000-8000-000000000001");
const TWO = ids.session("0195f0e0-0000-7000-8000-000000000002");

const VIEW_A = "0c1d2e3f-0000-4000-8000-000000000001";
const VIEW_B = "0c1d2e3f-0000-4000-8000-000000000002";
const VIEW_C = "0c1d2e3f-0000-4000-8000-000000000003";

const word = (session: SessionId, view: string, visible: boolean, beat: number): ViewingBody => ({
	session,
	view,
	visible,
	beat,
});

const viewId = (i: number): string => `0c1d2e3f-0000-4000-8000-${String(i).padStart(12, "0")}`;

it("counts a visible view up to, but not at, the time to live after its last word", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 1_000);
	assert.equal(viewing.sees(ANN, ONE, 1_000), true);
	assert.equal(viewing.sees(ANN, ONE, 1_000 + VIEWING_TTL_MS - 1), true);
	assert.equal(viewing.sees(ANN, ONE, 1_000 + VIEWING_TTL_MS), false);
});

it("extends a visible view when it beats again", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 0);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 2), 30_000);
	assert.equal(viewing.sees(ANN, ONE, VIEWING_TTL_MS), true);
	assert.equal(viewing.sees(ANN, ONE, 30_000 + VIEWING_TTL_MS - 1), true);
	assert.equal(viewing.sees(ANN, ONE, 30_000 + VIEWING_TTL_MS), false);
});

it("stops counting a view at once when it becomes hidden", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 0);
	assert.equal(viewing.sees(ANN, ONE, 0), true);
	viewing.hear(ANN, word(ONE, VIEW_A, false, 2), 1_000);
	assert.equal(viewing.sees(ANN, ONE, 1_000), false);
});

it("ignores a late older beat, also after the view is hidden", () => {
	const stale = new Viewing(() => true);
	stale.hear(ANN, word(ONE, VIEW_A, true, 5), 0);
	stale.hear(ANN, word(ONE, VIEW_A, true, 4), 30_000);
	assert.equal(stale.sees(ANN, ONE, 30_000), true);
	assert.equal(stale.sees(ANN, ONE, VIEWING_TTL_MS), false);

	const stayed = new Viewing(() => true);
	stayed.hear(ANN, word(ONE, VIEW_A, true, 5), 0);
	stayed.hear(ANN, word(ONE, VIEW_A, false, 4), 1_000);
	assert.equal(stayed.sees(ANN, ONE, 1_000), true);

	const hid = new Viewing(() => true);
	hid.hear(ANN, word(ONE, VIEW_A, true, 5), 0);
	hid.hear(ANN, word(ONE, VIEW_A, false, 6), 1_000);
	assert.equal(hid.sees(ANN, ONE, 1_000), false);
	hid.hear(ANN, word(ONE, VIEW_A, true, 5), 2_000);
	assert.equal(hid.sees(ANN, ONE, 2_000), false);
});

it("still counts a session while one of the person's views of it is visible", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 0);
	viewing.hear(ANN, word(ONE, VIEW_B, false, 1), 0);
	assert.equal(viewing.sees(ANN, ONE, 0), true);
	viewing.hear(ANN, word(ONE, VIEW_A, false, 2), 1_000);
	assert.equal(viewing.sees(ANN, ONE, 1_000), false);
});

it("counts only views of the same person and the same session", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 0);
	assert.equal(viewing.sees(ANN, ONE, 0), true);
	assert.equal(viewing.sees(BEN, ONE, 0), false);
	assert.equal(viewing.sees(ANN, TWO, 0), false);
});

it("forgets all of a person's views on forgetPersons", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 0);
	viewing.hear(ANN, word(TWO, VIEW_B, true, 1), 0);
	viewing.hear(BEN, word(ONE, VIEW_C, true, 1), 0);
	viewing.hear(CLARE, word(ONE, viewId(9), true, 1), 0);
	viewing.forgetPersons([ANN, BEN]);
	assert.equal(viewing.sees(ANN, ONE, 0), false);
	assert.equal(viewing.sees(ANN, TWO, 0), false);
	assert.equal(viewing.sees(BEN, ONE, 0), false);
	assert.equal(viewing.sees(CLARE, ONE, 0), true);
});

it("forgets every view of a session on forgetSession", () => {
	const viewing = new Viewing(() => true);
	viewing.hear(ANN, word(ONE, VIEW_A, true, 1), 0);
	viewing.hear(BEN, word(ONE, VIEW_B, true, 1), 0);
	viewing.hear(ANN, word(TWO, VIEW_C, true, 1), 0);
	viewing.forgetSession(ONE);
	assert.equal(viewing.sees(ANN, ONE, 0), false);
	assert.equal(viewing.sees(BEN, ONE, 0), false);
	assert.equal(viewing.sees(ANN, TWO, 0), true);
});

it("keeps at most 64 views per person, dropping the one heard longest ago first", () => {
	const viewing = new Viewing(() => true);
	const sessions = Array.from({ length: 65 }, (_, i) => ids.session(`session-${i}`));
	for (const [i, session] of sessions.slice(0, 64).entries()) viewing.hear(ANN, word(session, viewId(i), true, 1), 0);
	for (const [i, session] of sessions.slice(0, 64).entries())
		assert.equal(viewing.sees(ANN, session, 0), true, String(i));

	viewing.hear(ANN, word(sessions[0]!, viewId(0), true, 2), 1_000);
	viewing.hear(ANN, word(sessions[64]!, viewId(64), true, 1), 2_000);
	assert.equal(viewing.sees(ANN, sessions[0]!, 2_000), true);
	assert.equal(viewing.sees(ANN, sessions[1]!, 2_000), false);
	for (const [i, session] of sessions.slice(2, 64).entries())
		assert.equal(viewing.sees(ANN, session, 2_000), true, String(i + 2));
	assert.equal(viewing.sees(ANN, sessions[64]!, 2_000), true);
});

describe("a sudo request raised while its person looks", () => {
	const RAISED = 1_000_000;
	/** How long its alert still waits at `now`, where the page spoke last at `spoke`, as visible. */
	const waits = (spoke: number, now: number) => {
		const viewing = new Viewing(() => true);
		viewing.hear(ANN, word(ONE, VIEW_A, true, 1), spoke);
		const seenUntil = viewing.seenUntil(ANN, ONE, now);
		return waitFor({ raisedAt: RAISED, seenUntil, sightMs: SIGHT_MS }, now);
	};

	it("waits 60 s for them at most, however often their page speaks", () => {
		assert.equal(waits(RAISED + 59_999, RAISED + 59_999), 1);
		assert.equal(waits(RAISED + 60_000, RAISED + 60_000), 0);
	});

	it("waits until 40 s after a frozen page's last word, or the 60 s if they end first", () => {
		assert.equal(waits(RAISED, RAISED), 40_000);
		assert.equal(waits(RAISED, RAISED + 39_999), 1);
		assert.equal(waits(RAISED, RAISED + 40_000), 0);
		assert.equal(waits(RAISED - 12_000, RAISED), 28_000);
		assert.equal(waits(RAISED + 30_000, RAISED + 30_000), 30_000);
	});

	it("waits for nobody else's view, nor for a request found long after", () => {
		assert.equal(waitFor({ raisedAt: RAISED, seenUntil: 0, sightMs: SIGHT_MS }, RAISED), 0);
		assert.equal(waits(RAISED + 290_000, RAISED + 290_000), 0);
	});
});
