// The server facet: the subscriptions, the signing key and the sends (`push.ts`), and the routes to them (`routes.ts`).

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { servePush } from "./push.ts";
import { serveRoutes } from "./routes.ts";

export default defineFacet((host) => {
	servePush(host);
	serveRoutes(host);
});
