// The server facet: the devices, the signing key and the sends (`push.ts`), the alerts (`alerts.ts`), and the routes
// (`routes.ts`).

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveAlerts } from "./alerts.ts";
import { servePush } from "./push.ts";
import { serveRoutes } from "./routes.ts";

export default defineFacet((host) => {
	servePush(host);
	serveAlerts(host);
	serveRoutes(host);
});
