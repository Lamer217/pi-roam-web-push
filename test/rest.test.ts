// The rule for when a session's work came to rest: which run ends owe an answer or failure, what holds the answer
// back, how a conversation's first word differs from a later one, and when a told one is cleared.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ConversationId, TaskId } from "@earendil-works/pi-roam/v1/worker";
import { type Live, type Outside, Runs } from "../rest.ts";

const conversation = (id: number): ConversationId => id as ConversationId;
const task = (id: number): TaskId => id as TaskId;

const MAIN = conversation(1);
const OTHER = conversation(2);
const THIRD = conversation(3);

const BUSY: Live = { run: {} };
const IDLE: Live = {};
const failed = (id: number): Live => ({ runFailure: { taskId: task(id), reason: "model_error" } });
const stopped = (id: number): Live => ({ runFailure: { taskId: task(id), reason: "aborted" } });

const outside = (overrides: Partial<Outside> = {}): Outside => ({
	active: false,
	sleeping: false,
	archived: () => false,
	...overrides,
});

/** A main conversation whose run ended as finished, with nothing else seen. */
function finishedMain(): Runs {
	const runs = new Runs(MAIN);
	runs.changed(MAIN, BUSY);
	assert.equal(runs.changed(MAIN, IDLE), true);
	return runs;
}

it("owes an answer when the main conversation's run ends and nothing else works", () => {
	const runs = new Runs(MAIN);
	assert.equal(runs.due(outside()), undefined);
	runs.changed(MAIN, BUSY);
	assert.equal(runs.changed(MAIN, IDLE), true);
	assert.deepEqual(runs.due(outside()), { kind: "finished" });
});

it("holds an answer back while a task is active", () => {
	const runs = finishedMain();
	assert.equal(runs.due(outside({ active: true })), undefined);
	assert.deepEqual(runs.due(outside({ active: false })), { kind: "finished" });
});

it("holds an answer back while a sleep is due", () => {
	const runs = finishedMain();
	assert.equal(runs.due(outside({ sleeping: true })), undefined);
	assert.deepEqual(runs.due(outside({ sleeping: false })), { kind: "finished" });
});

it("holds an answer back while another conversation is busy until that conversation ends", () => {
	const runs = new Runs(MAIN);
	runs.changed(MAIN, BUSY);
	runs.changed(OTHER, BUSY);
	assert.equal(runs.changed(MAIN, IDLE), true);
	assert.equal(runs.due(outside()), undefined);
	assert.equal(runs.changed(OTHER, IDLE), true);
	assert.deepEqual(runs.due(outside()), { kind: "finished" });
});

it("lets an answer come due while the only busy conversation is archived", () => {
	const runs = new Runs(MAIN);
	runs.changed(MAIN, BUSY);
	runs.changed(OTHER, BUSY);
	assert.equal(runs.changed(MAIN, IDLE), true);
	assert.equal(runs.due(outside()), undefined);
	assert.deepEqual(runs.due(outside({ archived: (id) => id === OTHER })), { kind: "finished" });
});

it("takes an owed answer back when the main conversation starts a new run", () => {
	const runs = finishedMain();
	assert.deepEqual(runs.due(outside()), { kind: "finished" });
	assert.equal(runs.changed(MAIN, BUSY), true);
	assert.equal(runs.due(outside()), undefined);
});

it("owes nothing for a Stop and takes back an owed answer", () => {
	const stoppedRun = new Runs(MAIN);
	stoppedRun.changed(MAIN, BUSY);
	assert.equal(stoppedRun.changed(MAIN, stopped(9)), true);
	assert.equal(stoppedRun.due(outside()), undefined);

	const stoppedAfterOwed = finishedMain();
	assert.equal(stoppedAfterOwed.changed(MAIN, stopped(10)), true);
	assert.equal(stoppedAfterOwed.due(outside()), undefined);
});

it("owes a failure at once with its task even while other work goes on", () => {
	const runs = new Runs(MAIN);
	runs.changed(MAIN, BUSY);
	runs.changed(OTHER, BUSY);
	assert.equal(runs.changed(MAIN, failed(7)), true);
	assert.deepEqual(runs.due(outside({ active: true, sleeping: true })), { kind: "failed", task: task(7) });
});

it("owes nothing when another conversation ends or fails", () => {
	const ended = new Runs(MAIN);
	ended.changed(MAIN, IDLE);
	ended.changed(OTHER, BUSY);
	assert.equal(ended.changed(OTHER, IDLE), true);
	assert.equal(ended.due(outside()), undefined);

	const failedOther = new Runs(MAIN);
	failedOther.changed(MAIN, IDLE);
	failedOther.changed(OTHER, BUSY);
	assert.equal(failedOther.changed(OTHER, failed(4)), true);
	assert.equal(failedOther.due(outside()), undefined);

	const withOwed = new Runs(MAIN);
	withOwed.changed(MAIN, BUSY);
	withOwed.changed(OTHER, BUSY);
	assert.equal(withOwed.changed(MAIN, IDLE), true);
	assert.equal(withOwed.due(outside()), undefined);
	assert.equal(withOwed.changed(OTHER, failed(5)), true);
	assert.deepEqual(withOwed.due(outside()), { kind: "finished" });
});

it("owes nothing for a conversation found idle or failed but owes an answer when a run found busy ends", () => {
	const foundIdle = new Runs(MAIN);
	foundIdle.changed(MAIN, IDLE);
	assert.equal(foundIdle.due(outside()), undefined);

	const foundFailed = new Runs(MAIN);
	foundFailed.changed(MAIN, failed(6));
	assert.equal(foundFailed.due(outside()), undefined);

	const foundBusy = new Runs(MAIN);
	foundBusy.changed(MAIN, BUSY);
	assert.equal(foundBusy.changed(MAIN, IDLE), true);
	assert.deepEqual(foundBusy.due(outside()), { kind: "finished" });
});

it("clears with told only the exact answer it names", () => {
	const runs = new Runs(MAIN);
	runs.changed(MAIN, BUSY);
	assert.equal(runs.changed(MAIN, failed(3)), true);
	const owed = runs.due(outside());
	assert.ok(owed);
	assert.deepEqual(owed, { kind: "failed", task: task(3) });

	runs.told({ kind: "finished" });
	assert.deepEqual(runs.due(outside()), { kind: "failed", task: task(3) });
	runs.told({ kind: "failed", task: task(3) });
	assert.deepEqual(runs.due(outside()), { kind: "failed", task: task(3) });
	runs.told(owed);
	assert.equal(runs.due(outside()), undefined);
});

it("keeps an owed answer for setMain to the same conversation but forgets it for another", () => {
	const runs = finishedMain();
	assert.deepEqual(runs.due(outside()), { kind: "finished" });
	runs.setMain(MAIN);
	assert.deepEqual(runs.due(outside()), { kind: "finished" });
	runs.setMain(OTHER);
	assert.equal(runs.due(outside()), undefined);
});

it("answers false from changed when nothing the rule reads changed", () => {
	const runs = new Runs(MAIN);
	runs.changed(MAIN, { run: { taskId: 1 } });
	assert.equal(runs.changed(MAIN, { run: { taskId: 2 } }), false);
	assert.equal(runs.changed(MAIN, IDLE), true);
	assert.equal(runs.changed(MAIN, IDLE), false);

	const unseen = new Runs(MAIN);
	assert.equal(unseen.changed(THIRD, IDLE), true);
	assert.equal(unseen.changed(THIRD, IDLE), false);
});
