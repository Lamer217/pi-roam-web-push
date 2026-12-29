// The plugin's routes, under `/x/web-push/`. Only the worker script is public: a browser fetches it without the page's
// sign-in. Chord answers 401 to the others without one and 403 to another site's; the person is always the request's own.

import {
	type Ctx,
	checkValue,
	contribute,
	type FacetHost,
	type JsonValue,
	type PersonId,
	type PiRoamPrincipal,
	type Schema,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { Http, type HttpRequest, type HttpResponse, PersonsRemoved } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import {
	Device,
	DeviceBody,
	SETTINGS_PATH,
	SettingsBody,
	STATUS_PATH,
	SUBSCRIBE_PATH,
	SubscribeBody,
	TEST_PATH,
	UNSUBSCRIBE_PATH,
	VIEWING_PATH,
	ViewingBody,
	WORKER_PATH,
} from "./contract.ts";
import { EndpointError, endpointOf } from "./endpoint.ts";
import { Alerts } from "./own.server.ts";
import { webPushPlugin } from "./plugin.ts";
import { Push } from "./push.ts";
import { serviceWorker } from "./service-worker.ts";

/** The largest body read, in bytes: a subscription with the longest endpoint fits twice. */
const BODY_MAX = 8 * 1024;

/** Serves the routes on `host`, and forgets removed persons and sessions. */
export function serveRoutes(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, webPushPlugin.id("routes"), (self) => {
		const push = self.get(Push, {});
		const alerts = self.get(Alerts, {});
		self.contribute(PersonsRemoved, async (persons, ctx) => {
			await push.forget({ persons: [...persons] }, ctx);
			await alerts.forgetPersons({ persons: [...persons] }, ctx);
		});
		self.contribute(SessionRemoved, async (session, ctx) => void (await alerts.forgetSession({ session }, ctx)));
		self.contribute(Http, {
			routes: {
				[`GET ${WORKER_PATH}`]: {
					public: true,
					handler: async (_request, ctx) => script(await push.publicKey({}, ctx)),
				},
				[`GET ${STATUS_PATH}`]: asPerson(async (person, request, ctx) => {
					const device = checked(Device, request.query.get("device"));
					return json(await push.status({ person, device }, ctx));
				}),
				[`POST ${SUBSCRIBE_PATH}`]: asPerson(async (person, request, ctx) => {
					const { device, subscription } = checked(SubscribeBody, await request.json(BODY_MAX));
					// Kept as the URL parser reads it: what is judged is what is sent to.
					const { href: endpoint } = endpointOf(subscription.endpoint);
					return json(await push.subscribe({ person, device, subscription: { ...subscription, endpoint } }, ctx));
				}),
				[`POST ${SETTINGS_PATH}`]: asPerson(async (person, request, ctx) => {
					const { device, ...settings } = checked(SettingsBody, await request.json(BODY_MAX));
					return json(await push.configure({ person, device, settings }, ctx));
				}),
				[`POST ${VIEWING_PATH}`]: asPerson(async (person, request, ctx) => {
					// Any session: what a person says they see only quiets their own alerts.
					const viewing = checked(ViewingBody, await request.json(BODY_MAX));
					return json(await alerts.viewing({ person, viewing }, ctx));
				}),
				[`POST ${UNSUBSCRIBE_PATH}`]: asPerson(async (person, request, ctx) => {
					const { device } = checked(DeviceBody, await request.json(BODY_MAX));
					return json(await push.unsubscribe({ person, device }, ctx));
				}),
				[`POST ${TEST_PATH}`]: asPerson(async (person, request, ctx) => {
					const { device } = checked(DeviceBody, await request.json(BODY_MAX));
					const answer = await push.test({ person, device }, ctx);
					return json(answer, answer.outcome === "none" ? 404 : 200);
				}),
			},
		});
	});
}

/**
 * The worker script with the server's public key. Said as `html` with its own type: a `bytes` answer would be an attachment, or carry a `sandbox` CSP
 * under which a worker has no origin.
 */
const script = (publicKey: string): HttpResponse => ({
	kind: "html",
	body: serviceWorker(publicKey),
	headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" },
});

/** A body or query the route doesn't take; answered 400. */
class BadRequest extends Error {}

/** `handle` for a signed-in person: 403 for any other caller, 400 with why for a request it can't take. */
function asPerson(
	handle: (person: PersonId, request: HttpRequest, ctx: Ctx) => Promise<HttpResponse>,
): (request: HttpRequest, ctx: Ctx) => Promise<HttpResponse> {
	return async (request, ctx) => {
		// Pi Roam's server signs requests in as its principals only.
		const principal = ctx.principal as PiRoamPrincipal | undefined;
		if (principal?.kind !== "person") return json({ error: "Only a signed-in person has devices." }, 403);
		try {
			return await handle(principal.person, request, ctx);
		} catch (error) {
			if (error instanceof BadRequest || error instanceof EndpointError) return json({ error: error.message }, 400);
			throw error;
		}
	};
}

/** `value` as `schema` describes it; throws `BadRequest` with where it differs. */
function checked<S extends Schema>(schema: S, value: unknown): Static<S> {
	const wrong = checkValue(schema, value);
	if (wrong !== undefined) throw new BadRequest(`The request is malformed at ${wrong}`);
	return value as Static<S>;
}

const json = (value: JsonValue, status = 200): HttpResponse => ({ kind: "json", value, status });
