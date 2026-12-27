// The plugin's data and its sends (`Push`, server only): each person's subscriptions by device, how the last test to each
// ended, and the VAPID key pair. The pair is made once; its private half is kept only in Pi's Secrets, its public half and
// the secret's token here. `Push` checks no caller: the routes hand it the signed-in person.

import {
	arr,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type ColumnsOf,
	type Context,
	EpochMs,
	epochNow,
	type FacetHost,
	inArray,
	method,
	obj,
	opt,
	PersonId,
	type PiRoamPrincipal,
	type RowOf,
	reportError,
	str,
	ThingId,
	type Tx,
	until,
} from "@earendil-works/pi-roam/v1";
import { OneThing, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { Device, PushStatus, SigningKeyKind, Subscription, TestAnswer } from "./contract.ts";
import { systemResolve } from "./endpoint.ts";
import { webPushPlugin } from "./plugin.ts";
import { type Sending, type SendOutcome, sendTest } from "./send.ts";

/** One person's one device. */
const Target = { person: PersonId, device: Device };
type Target = { readonly person: PersonId; readonly device: string };

/** The key of a device's rows; columns carry no pattern, the arguments' schemas check it. */
const TargetColumns = { person: PersonId, device: str() };

export const Push = webPushPlugin.local("push", {
	version: 1,
	params: {},
	members: {
		status: method(obj(Target), PushStatus),
		/** Keeps `subscription` as the device's one, in place of an earlier one and what was said of it. */
		subscribe: method(obj({ ...Target, subscription: Subscription }), PushStatus),
		/** Forgets the device; safe to repeat. */
		unsubscribe: method(obj(Target), PushStatus),
		/** Sends the fixed test to the device and keeps how it ended. */
		test: method(obj(Target), TestAnswer),
		/** Forgets every device of `persons`; safe to repeat. */
		forget: method(obj({ persons: arr(PersonId) })),
	},
});

const Subscriptions = webPushPlugin.table("subscriptions", {
	version: 1,
	columns: { ...TargetColumns, endpoint: str(), p256dh: str(), auth: str() },
	key: ["person", "device"],
});

/** How the last test to a device ended. Apart from the subscription, as an expired one goes and its error stays. */
const Sends = webPushPlugin.table("sends", {
	version: 1,
	columns: { ...TargetColumns, lastSentAt: opt(EpochMs), lastError: opt(str()) },
	key: ["person", "device"],
});

/** The key pair, by the thing its secret is bound to: the public half, and the token of the private one in Secrets. */
const SigningKeys = webPushPlugin.table("signing-keys", {
	version: 1,
	columns: { thing: ThingId, publicKey: str(), token: str() },
	key: ["thing"],
});

/** Serves `Push` and the signing key's kind on `host`; tests hand in a `sending` of their own. */
export function servePush(
	host: FacetHost<PiRoamPrincipal>,
	sending: Sending = { send: sendNotification, resolve: systemResolve },
): void {
	thingServer(host, SigningKeyKind, { implement: () => ({}) });
	host.serve(Push, (_params, self) => {
		const subscriptions = self.table(Subscriptions);
		const sends = self.table(Sends);
		const signingKeys = self.table(SigningKeys);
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
			const { publicKey, privateKey } = generateVAPIDKeys();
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
					lastSentAt: last?.lastSentAt ?? null,
					lastError: last?.lastError ?? null,
					serverTime: epochNow(),
				};
			}, ctx);
		};

		/** Sends the test to `subscription`, signed with the private key read for this send only. */
		const send = async (subscription: RowOf<ColumnsOf<typeof Subscriptions>>, ctx: Context): Promise<SendOutcome> => {
			const { endpoint, p256dh, auth } = subscription;
			const { thing, token, publicKey } = await signingKey(ctx);
			try {
				return await withSecret(
					secrets,
					{ thing, token },
					(value) =>
						sendTest(
							sending,
							{ endpoint, keys: { p256dh, auth } },
							{ publicKey, privateKey: new TextDecoder().decode(value) },
						),
					ctx,
				);
			} catch (error) {
				// `sendTest` never rejects: Secrets did. The pair stays, as every subscription is bound to it.
				reportError("web-push: the signing key can't be read", error, ctx);
				return { kind: "failed", error: "Pi can't read its Web Push signing key." };
			}
		};

		return {
			status: (target, ctx) => statusAfter(target, () => {}, ctx),
			subscribe: ({ person, device, subscription: { endpoint, keys } }, ctx) =>
				statusAfter(
					{ person, device },
					(tx) => {
						tx.put(subscriptions, { person, device, endpoint, p256dh: keys.p256dh, auth: keys.auth });
						tx.delete(sends, { person, device });
					},
					ctx,
				),
			unsubscribe: ({ person, device }, ctx) =>
				statusAfter(
					{ person, device },
					(tx) => {
						tx.delete(subscriptions, { person, device });
						tx.delete(sends, { person, device });
					},
					ctx,
				),
			test: async ({ person, device }, ctx) => {
				const subscription = await self.tx((tx) => tx.get(subscriptions, { person, device }), ctx);
				if (subscription === undefined) {
					const status = await statusAfter({ person, device }, () => {}, ctx);
					return { outcome: "none", error: "This device has no subscription.", status };
				}
				const outcome = await send(subscription, ctx);
				const status = await statusAfter(
					{ person, device },
					async (tx) => {
						const now = await tx.get(subscriptions, { person, device });
						// Disabled or subscribed anew while the send was out: its end says nothing of the device now.
						if (now?.endpoint !== subscription.endpoint) return;
						if (outcome.kind === "sent") {
							tx.put(sends, { person, device, lastSentAt: epochNow() });
							return;
						}
						const last = await tx.get(sends, { person, device });
						tx.put(sends, { person, device, lastSentAt: last?.lastSentAt, lastError: outcome.error });
						if (outcome.kind === "expired") tx.delete(subscriptions, { person, device });
					},
					ctx,
				);
				return { outcome: outcome.kind, status };
			},
			forget: ({ persons }, ctx) =>
				self.tx((tx) => {
					tx.deleteWhere(subscriptions, (row) => inArray(row.person, persons));
					tx.deleteWhere(sends, (row) => inArray(row.person, persons));
					return null;
				}, ctx),
		};
	});
}
