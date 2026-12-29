// The devices and the sends to them (`Push`, server only): each person's subscriptions by device with the alerts each
// takes, how the last send to each ended, and the VAPID key pair. The pair is made once; its private half is kept only in Pi's Secrets, its public half and
// the secret's token here. `Push` checks no caller: the routes hand it the signed-in person.

import {
	arr,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	bool,
	type ColumnsOf,
	type Context,
	EpochMs,
	epochNow,
	eq,
	type FacetHost,
	inArray,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	type PiRoamPrincipal,
	query,
	type RequestId,
	type RowOf,
	reportError,
	str,
	ThingId,
	type Tx,
	until,
} from "@earendil-works/pi-roam/v1";
import { OneThing, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import webPush from "web-push";
import {
	ALL_ON,
	AlertKind,
	Device,
	DeviceSettings,
	PushStatus,
	SigningKeyKind,
	Subscription,
	TestAnswer,
} from "./contract.ts";
import { systemResolve } from "./endpoint.ts";
import { outgoing } from "./own.server.ts";
import { webPushPlugin } from "./plugin.ts";
import {
	ALERT_TTL_SECONDS,
	type Message,
	type Sending,
	type SendOutcome,
	sendMessage,
	sendTest,
	type VapidKeys,
} from "./send.ts";

/** One person's one device. */
const Target = { person: PersonId, device: Device };
type Target = { readonly person: PersonId; readonly device: string };

/** The key of a device's rows; columns carry no pattern, the arguments' schemas check it. */
const TargetColumns = { person: PersonId, device: str() };

export const Push = webPushPlugin.local("push", {
	// 2: `taking` and `alertOnce`.
	version: 2,
	params: {},
	members: {
		/** The VAPID public key, base64url: what a browser subscribes with. */
		publicKey: method(obj({}), str()),
		status: method(obj(Target), PushStatus),
		/**
		 * Keeps `subscription` as the device's one, in place of an earlier one and what was said of it; the same one again
		 * changes nothing.
		 */
		subscribe: method(obj({ ...Target, subscription: Subscription }), PushStatus),
		/** Sets which alerts the device takes; nothing for one without a subscription. */
		configure: method(obj({ ...Target, settings: DeviceSettings }), PushStatus),
		/** Forgets the device; safe to repeat. */
		unsubscribe: method(obj(Target), PushStatus),
		/** Sends the fixed test to the device and keeps how it ended. */
		test: method(obj(Target), TestAnswer),
		/**
		 * Sends an alert's `payload` once to each device of `person` that takes alerts of `kind` (only to those of
		 * `devices`, where given), and answers the devices whose push service failed for now.
		 */
		alert: method(obj({ person: PersonId, kind: AlertKind, payload: str(), devices: opt(arr(Device)) }), arr(Device)),
		/** The devices of `person` that take alerts of `kind`. */
		taking: method(obj({ person: PersonId, kind: AlertKind }), arr(Device)),
		/**
		 * Sends the device its person's alert of sudo request `request`: one try, if the device still takes it and its sender
		 * (`outgoing`) still says so once the signing key is at hand. `refused`: the push service took nothing, and may
		 * later. `later`: nothing was sent, and it isn't due now. `unsent`: nothing was sent, nor claimed for it. `done`: it
		 * was sent, or may have been, or never will be.
		 */
		alertOnce: method(obj({ ...Target, request: str<RequestId>() }), oneOf("done", "refused", "later", "unsent")),
		/** Forgets every device of `persons`; safe to repeat. */
		forget: method(obj({ persons: arr(PersonId) })),
	},
});

const Subscriptions = webPushPlugin.table("subscriptions", {
	version: 1,
	columns: { ...TargetColumns, endpoint: str(), p256dh: str(), auth: str() },
	key: ["person", "device"],
});

/** Which alerts a device takes, once someone changed it; without a row it takes all (`ALL_ON`). */
const Settings = webPushPlugin.table("device-settings", {
	version: 1,
	columns: { ...TargetColumns, finished: bool(), needsInput: bool(), failed: bool() },
	key: ["person", "device"],
});

/**
 * How the sends to a device ended: when the last test arrived, and why the last send of any kind failed (none once one
 * got through). Apart from the subscription, as an expired one goes and its error stays.
 */
const Sends = webPushPlugin.table("sends", {
	version: 1,
	columns: { ...TargetColumns, lastSentAt: opt(EpochMs), lastError: opt(str()) },
	key: ["person", "device"],
});

/** The most devices of one person an alert goes to. */
const DEVICES_MAX = 100;

/** The column that says whether a device takes alerts of a kind. */
const SETTING = { finished: "finished", needs_input: "needsInput", failed: "failed", sudo: "needsInput" } as const;

/** The key pair, by the thing its secret is bound to: the public half, and the token of the private one in Secrets. */
const SigningKeys = webPushPlugin.table("signing-keys", {
	version: 1,
	columns: { thing: ThingId, publicKey: str(), token: str() },
	key: ["thing"],
});

/** Serves `Push` and the signing key's kind on `host`; tests hand in a `sending` of their own. */
export function servePush(
	host: FacetHost<PiRoamPrincipal>,
	sending: Sending = { send: webPush.sendNotification, resolve: systemResolve },
): void {
	thingServer(host, SigningKeyKind, { implement: () => ({}) });
	host.serve(Push, (_params, self) => {
		const subscriptions = self.table(Subscriptions);
		const sends = self.table(Sends);
		const settings = self.table(Settings);
		const signingKeys = self.table(SigningKeys);
		/** Both tables as they were last committed, for what may wait for nothing any more. */
		const now = { subscriptions: self.cache(subscriptions, {}), settings: self.cache(settings, {}) };
		const secrets = self.get(Secrets, {});
		const seeded = self.get(OneThing, { kind: SigningKeyKind.name });

		/** The pair being made, joined by every caller meanwhile. */
		let making: Promise<RowOf<ColumnsOf<typeof SigningKeys>>> | undefined;

		/** The key pair's row, made at the first call. */
		const signingKey = async (ctx: Context) => {
			const thing = await until(seeded.thing, (id) => id !== "", ctx);
			const kept = await self.tx((tx) => tx.get(signingKeys, { thing }), ctx);
			if (kept !== undefined) return kept;
			making ??= makeSigningKey(thing).finally(() => {
				making = undefined;
			});
			return awaitWithContext(making, ctx);
		};

		/**
		 * Makes the pair, unless one was kept meanwhile (an apply's old and new code beside each other): that one stays, as
		 * browsers may have subscribed with it, and the secret of the pair nobody uses goes.
		 */
		const makeSigningKey = async (thing: ThingId) => {
			// No caller's work: one that goes away must not end it for the others.
			const ctx = BACKGROUND_CONTEXT;
			const { publicKey, privateKey } = webPush.generateVAPIDKeys();
			const value = new TextEncoder().encode(privateKey);
			let token: string;
			try {
				token = await secrets.put({ thing, value }, ctx);
			} finally {
				value.fill(0);
			}
			const row = await self.tx(async (tx) => {
				const kept = await tx.get(signingKeys, { thing });
				if (kept !== undefined) return kept;
				const made = { thing, publicKey, token };
				tx.put(signingKeys, made);
				return made;
			}, ctx);
			await secrets.keepOnly({ thing, tokens: [row.token] }, ctx);
			return row;
		};

		const settingsOf = async ({ person, device }: Target, tx: Tx): Promise<DeviceSettings> => {
			const row = await tx.get(settings, { person, device });
			if (row === undefined) return ALL_ON;
			return { finished: row.finished, needsInput: row.needsInput, failed: row.failed };
		};

		/** The device's status after `change`, both in one transaction. */
		const statusAfter = async (
			{ person, device }: Target,
			change: (tx: Tx) => void | Promise<void>,
			ctx: Context,
		): Promise<PushStatus> => {
			const { publicKey } = await signingKey(ctx);
			return self.tx(async (tx) => {
				await change(tx);
				const subscription = await tx.get(subscriptions, { person, device });
				const last = await tx.get(sends, { person, device });
				return {
					subscribed: subscription !== undefined,
					publicKey,
					settings: await settingsOf({ person, device }, tx),
					lastSentAt: last?.lastSentAt ?? null,
					lastError: last?.lastError ?? null,
					serverTime: epochNow(),
				};
			}, ctx);
		};

		/** Runs one `send` to `subscription`, signed with the private key read for this send only. */
		const signed = async <T = SendOutcome>(
			{ endpoint, p256dh, auth }: RowOf<ColumnsOf<typeof Subscriptions>>,
			send: (subscription: Pick<Subscription, "endpoint" | "keys">, keys: VapidKeys) => Promise<T>,
			ctx: Context,
		): Promise<T | SendOutcome> => {
			const { thing, token, publicKey } = await signingKey(ctx);
			try {
				return await withSecret(
					secrets,
					{ thing, token },
					(value) =>
						send(
							{ endpoint, keys: { p256dh, auth } },
							{ publicKey, privateKey: new TextDecoder().decode(value) },
						),
					ctx,
				);
			} catch (error) {
				// A send never rejects: Secrets did. The pair stays, as every subscription is bound to it.
				reportError("web-push: the signing key can't be read", error, ctx);
				return { kind: "failed", error: "Pi can't read its Web Push signing key." };
			}
		};

		/** Keeps how a send to `subscription` ended; `testedAt` is when a test that arrived was sent. */
		const record = async (
			{ person, device, endpoint }: RowOf<ColumnsOf<typeof Subscriptions>>,
			outcome: SendOutcome,
			testedAt: EpochMs | undefined,
			tx: Tx,
		): Promise<void> => {
			const now = await tx.get(subscriptions, { person, device });
			// Disabled or subscribed anew while the send was out: its end says nothing of the device now.
			if (now?.endpoint !== endpoint) return;
			const last = await tx.get(sends, { person, device });
			const lastError = outcome.kind === "sent" ? undefined : outcome.error;
			if (testedAt === undefined && last?.lastError === lastError && outcome.kind !== "expired") return;
			tx.put(sends, { person, device, lastSentAt: testedAt ?? last?.lastSentAt, lastError });
			if (outcome.kind === "expired") tx.delete(subscriptions, { person, device });
		};

		/** Sends `message` to `subscription`'s device if it takes alerts of `kind`; whether to try it again later. */
		const alertDevice = async (
			subscription: RowOf<ColumnsOf<typeof Subscriptions>>,
			kind: AlertKind,
			message: Message,
			ctx: Context,
		): Promise<boolean> => {
			const takes = await self.tx((tx) => settingsOf(subscription, tx), ctx);
			if (!takes[SETTING[kind]]) return false;
			const outcome = await signed(subscription, (to, keys) => sendMessage(sending, to, message, keys), ctx);
			await self.tx((tx) => record(subscription, outcome, undefined, tx), ctx);
			return outcome.kind === "failed" && outcome.again === true;
		};

		/** The device's subscription at this moment, if it takes alerts of `kind`. */
		const takingNow = ({ person, device }: Target, kind: AlertKind) =>
			(now.settings.get({ person, device }) ?? ALL_ON)[SETTING[kind]]
				? now.subscriptions.get({ person, device })
				: undefined;

		return {
			publicKey: async (_args, ctx) => (await signingKey(ctx)).publicKey,
			status: (target, ctx) => statusAfter(target, () => {}, ctx),
			subscribe: ({ person, device, subscription: { endpoint, keys } }, ctx) =>
				statusAfter(
					{ person, device },
					async (tx) => {
						const kept = await tx.get(subscriptions, { person, device });
						if (kept?.endpoint === endpoint && kept.p256dh === keys.p256dh && kept.auth === keys.auth) return;
						tx.put(subscriptions, { person, device, endpoint, p256dh: keys.p256dh, auth: keys.auth });
						tx.delete(sends, { person, device });
					},
					ctx,
				),
			configure: ({ person, device, settings: { finished, needsInput, failed } }, ctx) =>
				statusAfter(
					{ person, device },
					async (tx) => {
						if ((await tx.get(subscriptions, { person, device })) === undefined) return;
						tx.put(settings, { person, device, finished, needsInput, failed });
					},
					ctx,
				),
			unsubscribe: ({ person, device }, ctx) =>
				statusAfter(
					{ person, device },
					(tx) => {
						tx.delete(subscriptions, { person, device });
						tx.delete(sends, { person, device });
						tx.delete(settings, { person, device });
					},
					ctx,
				),
			test: async ({ person, device }, ctx) => {
				const subscription = await self.tx((tx) => tx.get(subscriptions, { person, device }), ctx);
				if (subscription === undefined) {
					const status = await statusAfter({ person, device }, () => {}, ctx);
					return { outcome: "none", error: "This device has no subscription.", status };
				}
				const outcome = await signed(subscription, (to, keys) => sendTest(sending, to, keys), ctx);
				const testedAt = outcome.kind === "sent" ? epochNow() : undefined;
				const status = await statusAfter(
					{ person, device },
					(tx) => record(subscription, outcome, testedAt, tx),
					ctx,
				);
				return { outcome: outcome.kind, status };
			},
			alert: async ({ person, kind, payload, devices }, ctx) => {
				const mine = query(Subscriptions).where((row) => eq(row.person, person));
				const { items } = await self.tx((tx) => tx.page(subscriptions, mine, DEVICES_MAX), ctx);
				const to = devices === undefined ? items : items.filter(({ device }) => devices.includes(device));
				const message = { payload, ttl: ALERT_TTL_SECONDS };
				const again = await Promise.all(to.map((subscription) => alertDevice(subscription, kind, message, ctx)));
				return to.filter((_, index) => again[index]).map(({ device }) => device);
			},
			taking: async ({ person, kind }, ctx) => {
				const mine = query(Subscriptions).where((row) => eq(row.person, person));
				const { items } = await self.tx((tx) => tx.page(subscriptions, mine, DEVICES_MAX), ctx);
				return items.filter((target) => takingNow(target, kind) !== undefined).map(({ device }) => device);
			},
			alertOnce: async ({ person, device, request }, ctx) => {
				const before = takingNow({ person, device }, "sudo");
				if (before === undefined) return "done";
				const alert = outgoing.get(`${request} ${person}`);
				if (alert === undefined) return "unsent";
				const tried = await signed(
					before,
					async (_to, keys) => {
						// With the key at hand, so that nothing that can fail is left between the claim and the send.
						if (!(await alert.claim(device))) return "done";
						// Nothing waits from here until the message is handed to the network: the device, whom it concerns and
						// whether it is still open are all as they are in this moment.
						const subscription = takingNow({ person, device }, "sudo");
						const look = alert.look();
						if (subscription === undefined || look.kind === "never") return "done";
						if (look.kind === "later") return "later";
						const { endpoint, p256dh, auth } = subscription;
						const outcome = await sendMessage(sending, { endpoint, keys: { p256dh, auth } }, look.message, keys);
						return { subscription, outcome };
					},
					ctx,
				);
				if (typeof tried === "string") return tried;
				const { subscription, outcome } = "outcome" in tried ? tried : { subscription: before, outcome: tried };
				await self.tx((tx) => record(subscription, outcome, undefined, tx), ctx);
				// No key, no send; the device says why.
				if (!("outcome" in tried)) return "unsent";
				return outcome.kind === "failed" && outcome.refused === true ? "refused" : "done";
			},
			forget: ({ persons }, ctx) =>
				self.tx((tx) => {
					tx.deleteWhere(subscriptions, (row) => inArray(row.person, persons));
					tx.deleteWhere(sends, (row) => inArray(row.person, persons));
					tx.deleteWhere(settings, (row) => inArray(row.person, persons));
					return null;
				}, ctx),
		};
	});
}
