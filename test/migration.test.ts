// The store 0.1.0 left, under this version and back: its devices, last sends and key pair stay as they are, every alert
// is on for them, and 0.1.0 runs on the store again afterwards, as this version only adds tables. 0.1.0's tables are
// written out here as it declared them, under its object's name.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { it } from "node:test";
import {
	arr,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	EpochMs,
	epochNow,
	method,
	obj,
	opt,
	PersonId,
	query,
	type SessionId,
	str,
	ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { OneThing, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { person, testServer } from "@earendil-works/pi-roam/v1/testing";
import webPush from "web-push";
import { ALL_ON, SigningKeyKind } from "../contract.ts";
import { webPushPlugin } from "../plugin.ts";
import { rowsOf } from "./alerts-world.ts";
import { asking, DEVICE, ENDPOINT, subscriptionAt } from "./client.ts";
import { pluginCopy } from "./plugin-copy.ts";

const Target = { person: PersonId, device: str() };
const OldSubscriptions = webPushPlugin.table("subscriptions", {
	version: 1,
	columns: { ...Target, endpoint: str(), p256dh: str(), auth: str() },
	key: ["person", "device"],
});
const OldSends = webPushPlugin.table("sends", {
	version: 1,
	columns: { ...Target, lastSentAt: opt(EpochMs), lastError: opt(str()) },
	key: ["person", "device"],
});
const OldSigningKeys = webPushPlugin.table("signing-keys", {
	version: 1,
	columns: { thing: ThingId, publicKey: str(), token: str() },
	key: ["thing"],
});

const Row = obj({ ...Target, endpoint: str(), p256dh: str(), auth: str() });
const OldPush = webPushPlugin.local("push", {
	version: 1,
	params: {},
	members: {
		subscribe: method(Row),
		devices: method(obj({}), arr(obj({ ...Target, endpoint: str() }))),
	},
});

const { publicKey, privateKey } = webPush.generateVAPIDKeys();

const oldFacet = defineFacet((host) => {
	thingServer(host, SigningKeyKind, { implement: () => ({}) });
	host.serve(OldPush, (_params, self) => {
		const subscriptions = self.table(OldSubscriptions);
		const sends = self.table(OldSends);
		const signingKeys = self.table(OldSigningKeys);
		const secrets = self.get(Secrets, {});
		const seeded = self.get(OneThing, { kind: SigningKeyKind.name });
		return {
			subscribe: async (row, ctx) => {
				const thing = await until(seeded.thing, (id) => id !== "", ctx);
				const token = await secrets.put({ thing, value: new TextEncoder().encode(privateKey) }, ctx);
				return self.tx((tx) => {
					tx.put(subscriptions, row);
					tx.put(sends, { person: row.person, device: row.device, lastSentAt: epochNow() });
					tx.put(signingKeys, { thing, publicKey, token });
					return null;
				}, ctx);
			},
			devices: async (_args, ctx) => {
				const { items } = await self.tx((tx) => tx.page(subscriptions, query(OldSubscriptions), 10), ctx);
				return items.map(({ person, device, endpoint }) => ({ person, device, endpoint }));
			},
		};
	});
});

const PLUGIN = pluginCopy();

it("keeps 0.1.0's devices, sends and key pair, with every alert on, and 0.1.0 runs on the store again", async () => {
	const old = await testServer({ facets: [{ name: "web-push", facet: oldFacet }] }, context);
	const { dataDir } = old;
	try {
		const ann = await person(old, { name: "Ann" }, context);
		const { endpoint, keys } = subscriptionAt(ENDPOINT);
		await (await old.host.get(OldPush, {}, context)).subscribe(
			{ person: ann.person, device: DEVICE, endpoint, ...keys },
			context,
		);
		const [sent] = rowsOf(dataDir, "sends");
		await old.stop(context);
		assert.deepEqual(old.errors, []);

		const now = await testServer({ plugins: [PLUGIN], dataDir }, context);
		const device = asking(now, ann);
		const status = await device.status();
		assert.deepEqual(status, {
			serverTime: status.serverTime,
			subscribed: true,
			publicKey,
			settings: ALL_ON,
			lastSentAt: sent!.lastSentAt,
			lastError: null,
		});
		const settings = { finished: false, needsInput: true, failed: true };
		assert.deepEqual((await device.configure(settings)).settings, settings);
		await device.viewing({ session: DEVICE as SessionId, view: DEVICE, visible: true, beat: 1 });
		await now.stop(context);
		assert.deepEqual(now.errors, []);

		const back = await testServer({ facets: [{ name: "web-push", facet: oldFacet }], dataDir }, context);
		assert.deepEqual(await (await back.host.get(OldPush, {}, context)).devices({}, context), [
			{ person: ann.person, device: DEVICE, endpoint },
		]);
		await back.stop(context);
		assert.deepEqual(back.errors, []);
	} finally {
		rmSync(dataDir, { recursive: true, force: true });
	}
});
