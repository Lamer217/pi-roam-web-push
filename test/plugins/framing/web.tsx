// An app that shows the session its piece names in a session frame it places, with a button that hides the frame.
import { defineFacet, sessionOf, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { appView, ChatBubbleIcon, type RouteShape, type ViewRoute } from "@earendil-works/pi-roam/v1/web";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { useState } from "react";
import { FramingApp, framingPlugin } from "./plugin.ts";

const messages = framingPlugin.messages({ en: { title: "Framing" } });

const route: RouteShape<WorkspaceId | undefined> = {
	// The test's own address.
	parse: ([session, ...inner]) => ({ value: session as WorkspaceId | undefined, inner }),
	format: (session) => (session === undefined ? [] : [session]),
};

function Framing({ route }: { readonly route: ViewRoute<WorkspaceId | undefined> }) {
	const [hidden, setHidden] = useState(false);
	return (
		<>
			<button data-framing-hide="" onClick={() => setHidden(true)} type="button">
				Hide
			</button>
			<div style={{ display: hidden ? "none" : "block", height: 600 }}>
				{route.value === undefined ? null : <SessionFrame session={sessionOf(route.value)} />}
			</div>
		</>
	);
}

export default defineFacet((_host, self) => {
	appView(self, {
		id: FramingApp,
		title: messages.message("title"),
		icon: ChatBubbleIcon,
		route,
		component: Framing,
	});
	self.contribute(Translations, messages.translations);
});
