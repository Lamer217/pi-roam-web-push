// What the page says and offers for what the browser and the server each say.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type DeviceFacts, offersOf, pushStateOf } from "../state.ts";

const ON: DeviceFacts = { supported: true, permission: "granted", browserSubscribed: true, serverSubscribed: true };
const OFF: DeviceFacts = { supported: true, permission: "default", browserSubscribed: false, serverSubscribed: false };

it("is on only with the permission and both halves of a subscription", () => {
	assert.equal(pushStateOf(ON), "on");
	assert.equal(pushStateOf({ ...ON, browserSubscribed: false }), "off");
	assert.equal(pushStateOf({ ...ON, serverSubscribed: false }), "off");
	assert.equal(pushStateOf({ ...ON, permission: "default" }), "off");
	assert.equal(pushStateOf(OFF), "off");
});

it("says unsupported before blocked, and blocked whatever is subscribed", () => {
	assert.equal(pushStateOf({ ...ON, permission: "denied" }), "blocked");
	assert.equal(pushStateOf({ ...ON, permission: "denied", supported: false }), "unsupported");
});

it("offers Enable when off, Send only when on, and Disable while either half is left", () => {
	assert.deepEqual(offersOf(OFF), { enable: true, send: false, disable: false });
	assert.deepEqual(offersOf(ON), { enable: false, send: true, disable: true });
	assert.deepEqual(offersOf({ ...ON, browserSubscribed: false }), { enable: true, send: false, disable: true });
	assert.deepEqual(offersOf({ ...ON, serverSubscribed: false }), { enable: true, send: false, disable: true });
	assert.deepEqual(offersOf({ ...ON, permission: "denied" }), { enable: false, send: false, disable: true });
	assert.deepEqual(offersOf({ ...OFF, permission: "denied" }), { enable: false, send: false, disable: false });
	assert.deepEqual(offersOf({ ...ON, supported: false }), { enable: false, send: false, disable: false });
});
