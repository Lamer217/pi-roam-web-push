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
import {
	Device,
	DeviceBody,
	STATUS_PATH,
	SUBSCRIBE_PATH,
	SubscribeBody,
	TEST_PATH,
	UNSUBSCRIBE_PATH,
	WORKER_PATH,
} from "./contract.ts";
import { EndpointError, endpointOf } from "./endpoint.ts";
import { webPushPlugin } from "./plugin.ts";
import { Push } from "./push.ts";
import { SERVICE_WORKER } from "./service-worker.ts";

/** The largest body read, in bytes: a subscription with the longest endpoint fits twice. */
const BODY_MAX = 8 * 1024;

/** Serves the routes on `host`, and forgets removed persons. */
export function serveRoutes(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, webPushPlugin.id("routes"), (self) => {
		const push = self.get(Push, {});
		self.contribute(PersonsRemoved, async (persons, ctx) => void (await push.forget({ persons: [...persons] }, ctx)));
		self.contribute(Http, {
			routes: {
				[`GET ${WORKER_PATH}`]: { public: true, handler: async () => WORKER },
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
 * The worker script. Said as `html` with its own type: a `bytes` answer would be an attachment, or carry a `sandbox` CSP
 * under which a worker has no origin.
 */
const WORKER: HttpResponse = {
	kind: "html",
	body: SERVICE_WORKER,
	headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" },
};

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
