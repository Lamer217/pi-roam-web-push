// What the plugin does on every page, drawing nothing: it says which session is in sight, so its person gets no alert of
// it; it goes to the session of a clicked notification; and it keeps this device's subscription known to the server.

import { type SessionId, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { SessionView } from "@earendil-works/pi-roam/v1/transcript";
import { navigate, useHeld, useMe, usePageView } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { BEAT_MS, OPEN_SESSION, SUBSCRIPTION_CHANGED, UUID_PATTERN, ViewOpen } from "./contract.ts";
import { sayViewing, syncDevice } from "./device.ts";

/** The page's one hold (`pageHold`). */
export function WebPushHold() {
	useViewing(sessionShown(usePageView()), ALWAYS);
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	useEffect(() => {
		if (person === undefined) return;
		const ended = new AbortController();
		// A device out of reach now is tried again at the next page.
		const sync = () => void syncDevice(person, ended.signal).catch(() => {});
		const onMessage = ({ data }: MessageEvent<unknown>) => {
			const { type, session } = (data ?? {}) as { readonly type?: unknown; readonly session?: unknown };
			if (type === SUBSCRIPTION_CHANGED) sync();
			if (type === OPEN_SESSION && typeof session === "string" && new RegExp(UUID_PATTERN).test(session))
				navigate(`/at/w/${session}`);
		};
		sync();
		// Absent where the page isn't secure: then there is no notification to click either.
		const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
		workers?.addEventListener("message", onMessage);
		return () => {
			ended.abort();
			workers?.removeEventListener("message", onMessage);
		};
	}, [person]);
	return null;
}

const ALWAYS = () => true;

/**
 * The session the page itself shows: at its address in the coding app or in the transcript's view of it. Another app or
 * its Settings over the same address show none of it.
 */
function sessionShown(page: ReturnType<typeof usePageView>): SessionId | undefined {
	if (page.kind !== "app" && page.kind !== "target") return undefined;
	const shows =
		page.kind === "app" ? page.app.id === CodingApp : page.face.kind === "view" && page.face.view === SessionView;
	const { target } = page;
	const place = page.path.at(-1);
	return shows && target?.kind === "workspace" && place?.kind === SessionWorkspace.name
		? sessionOf(target.workspace)
		: undefined;
}

/**
 * Marks a session shown inside another page (a session frame an app placed): an empty point in its header, in sight as
 * the header is. It takes no room there.
 */
export function ViewingMark({ session }: { readonly session: SessionId }) {
	const mark = useRef<HTMLSpanElement>(null);
	const inSight = useRef(false);
	const beat = useViewing(session, () => inSight.current);
	useEffect(() => {
		const observer = new IntersectionObserver((entries) => {
			inSight.current = entries.at(-1)!.isIntersecting;
			beat.current?.();
		});
		observer.observe(mark.current!);
		return () => observer.disconnect();
	}, [beat]);
	return <span aria-hidden="true" data-web-push-viewing="" ref={mark} style={POINT} />;
}

const POINT = { position: "absolute", width: 1, height: 1, pointerEvents: "none" } as const;

/**
 * Tells the server while `session` is in sight: the page is visible, and so is its part of it (`shown`). It says so at
 * once and every `BEAT_MS`, and says once when it no longer is. The view is also held (`ViewOpen`), as the last word of a
 * page that closes can get lost in Pi's own service worker. Answers what looks again at once, for a change of `shown`.
 */
function useViewing(session: SessionId | undefined, shown: () => boolean) {
	const [view] = useState(uuidv7);
	useHeld(ViewOpen, session === undefined ? undefined : { view }, NOTHING);
	const beats = useRef(0);
	const look = useRef<() => void>(undefined);
	const latest = useRef(shown);
	latest.current = shown;
	useEffect(() => {
		if (session === undefined) return;
		let told = false;
		const say = (visible: boolean) => {
			if (!visible && !told) return;
			told = visible;
			sayViewing({ session, view, visible, beat: beats.current++ });
		};
		const beat = () => say(document.visibilityState === "visible" && latest.current());
		const leave = () => say(false);
		const timer = setInterval(beat, BEAT_MS);
		document.addEventListener("visibilitychange", beat);
		window.addEventListener("pagehide", leave);
		window.addEventListener("pageshow", beat);
		look.current = beat;
		beat();
		return () => {
			look.current = undefined;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", beat);
			window.removeEventListener("pagehide", leave);
			window.removeEventListener("pageshow", beat);
			leave();
		};
	}, [session, view]);
	return look;
}

/** The members read of `ViewOpen`: holding it says all. */
const NOTHING = [] as const;
