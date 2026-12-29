import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveRequestTypes } from "@earendil-works/pi-roam/v1/server";
import { SudoStandIn } from "./request.ts";

export default defineFacet((_host, self) => serveRequestTypes(self, [SudoStandIn]));
