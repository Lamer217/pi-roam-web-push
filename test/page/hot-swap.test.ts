// Nothing of an applied-over version stays alive on the page, the server or a session's worker: no timer, listener or hold
// of the alerts keeps its old code. A full page of its own kind: Pi Roam's probe applies the plugin again and again.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, hotSwapProbe } from "@earendil-works/pi-roam/v1/testing";
import { pluginCopy } from "../plugin-copy.ts";

const PLUGIN = pluginCopy();

it("leaves nothing of the old code after an apply", { skip: BROWSER_SKIP }, async () => {
	const report = await hotSwapProbe({ lane: "idle", plugins: [PLUGIN] }, context);
	assert.deepEqual([...report.retained, ...report.applyFailures], [], report.text);
});
