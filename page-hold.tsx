// What the plugin does on every page, drawing nothing: it says which session is in sight, so its person gets no alert of
// it; it goes to the session of a clicked notification; and it keeps this device's subscription known to the server.

import { type SessionId, sessionOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { SessionView } from "@earendil-works/pi-roam/v1/transcript";
import { navigate, useHeld, useMe, usePageView } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { isSessionId, takeClick } from "./clicks.ts";
import { BEAT_MS, OPEN_SESSION, SUBSCRIPTION_CHANGED, sessionPath, ViewOpen } from "./contract.ts";
import { sayViewing, syncDevice } from "./device.ts";

/** The page's one hold (`pageHold`). */
export function WebPushHold() {
	useViewing(sessionShown(usePageView()), ALWAYS);
	const me = useMe();
	const person = me?.kind === "person" ? me.person : undefined;
	const sync = useRef<() => void>(undefined);
	useEffect(() => {
		if (person === undefined) return;
		const ended = new AbortController();
		// A device out of reach now is tried again at the next page.
		const syncPerson = () => void syncDevice(person, ended.signal).catch(() => {});
		sync.current = syncPerson;
		syncPerson();
		return () => {
			sync.current = undefined;
			ended.abort();
		};
	}, [person]);
	// Whoever is signed in, and before that is known: a message nobody listens for is lost.
	useEffect(() => {
		// Absent where the page isn't secure: then there is no notification to click either.
		const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
		if (workers === undefined) return;
		let leftAt = -Infinity;
		const onLeave = () => {
			leftAt = performance.now();
		};
		// Takes a followed click's note away once its step is sure to last, so nothing follows it again. A reload on its
		// way loads the address from before the step: this page ends then, its timer too, and the next one finds the note.
		let settling: number | undefined;
		const settle = () => {
			if (performance.now() - leftAt < LEAVING_MS) settling = window.setTimeout(settle, LEAVING_MS);
			else takeClick().catch(() => {});
		};
		const onMessage = ({ data }: MessageEvent<unknown>) => {
			const { type, session } = (data ?? {}) as { readonly type?: unknown; readonly session?: unknown };
			if (type === SUBSCRIPTION_CHANGED) sync.current?.();
			if (type !== OPEN_SESSION || !isSessionId(session)) return;
			goTo(session);
			clearTimeout(settling);
			settling = window.setTimeout(settle, SETTLED_MS);
		};
		const onShown = () => {
			if (document.visibilityState === "visible") followClick();
		};
		workers.addEventListener("message", onMessage);
		window.addEventListener("beforeunload", onLeave);
		document.addEventListener("visibilitychange", onShown);
		window.addEventListener("pageshow", followClick);
		followClick();
		return () => {
			clearTimeout(settling);
			workers.removeEventListener("message", onMessage);
			window.removeEventListener("beforeunload", onLeave);
			document.removeEventListener("visibilitychange", onShown);
			window.removeEventListener("pageshow", followClick);
		};
	}, []);
	return null;
}

/** How long after a click's step the page would have been told of a reload asked for before it, in ms. */
const SETTLED_MS = 500;

/** How long a page told that it is left waits for the next one, in ms. A download tells it so too, and it stays. */
const LEAVING_MS = 10_000;

/** Goes to the session of a click whose message no page got, if there is one. Without storage there is none. */
function followClick(): void {
	takeClick().then(
		(session) => {
			if (session !== undefined) goTo(session);
		},
		() => {},
	);
}

/** Goes to `session`, unless the page is there: at the address asked for or at the full one Pi puts in its place. */
function goTo(session: string): void {
	const path = sessionPath(session);
	const { pathname, search } = location;
	if (pathname + search === path) return;
	if (pathname.startsWith("/w/") && pathname.endsWith(`/${session}`) && search === `?app=${CodingApp}`) return;
	navigate(path);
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
