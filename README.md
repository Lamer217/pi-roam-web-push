# Web Push

Notifications on a person's devices when a Pi Roam session they started or wrote in finishes, needs their input or
fails while they aren't looking at it. For Pi Roam 1.12.0, with no change to Pi Roam.

## Install

1. In this folder: `npm install --ignore-scripts --no-package-lock`.
2. `pi-roam plugin install <this folder>`, or **Add plugin** on the Plugins page, then **Apply**. It needs no
   restart: its dependencies are bundled into it. (`supports-color` is one only because `web-push`'s `debug` names it,
   and the bundler has to find it.)

## Use

Open **Web Push** from Switch app, or, as an owner, from Settings → This Pi. The page needs HTTPS or `localhost`; on an
iPhone or iPad, Pi opened from the Home Screen.

- **Enable on this device** asks for the browser's permission, registers the plugin's service worker and subscribes.
- **Finished**, **Needs your input** and **Failed** choose the alerts this device takes. All are on until turned off.
- **Send test notification to this device** sends the test, whatever the switches say; the page shows when it was sent
  or why it failed.
- **Disable on this device** removes the subscription in the browser and on the server, and the plugin's service worker.

The state is **On** only while the browser and the server both hold the subscription.

## Alerts

| Alert | When |
| --- | --- |
| Finished | the main agent answered, and for 1.2 s nothing in the session works or is due: no subagent, no task, no scheduled wake, no open request |
| Needs your input | an agent of the session, a subagent too, asks a question or for an approval; once while any request is open, however many there are |
| Failed | the main agent's run ended with an error; told at once, also beside an open request |

- **Never:** a run someone stopped, a subagent's own end, and anything from before the plugin or the session's worker
  started. An end is told once, also across a restart or an Apply. One that falls into the restart itself can be lost.
- **To whom:** everyone who started the session or wrote in it (chat messages too), if they may read it at that moment.
  An archived session alerts nobody. Pi hides who made a session when an owner did, so an owner with a role of their own
  in a session counts as its starter if nobody else is.
- **Not while they look:** a person with the session in a visible page gets nothing on any device. A hidden or closed tab
  stops counting at once; a page that can't say so, on a frozen phone say, 40 s after its last word (it speaks every
  12 s). It covers the coding app, the transcript's own view and session frames placed in other apps.
- **A tap** goes to the session inside the open Pi, or opens Pi there. A session has one notification at a time: the
  newest takes the last one's place.
- **A push service that fails for now** (HTTP 429 or 5xx) is asked again after 1, 2 and 4 s, unless the alert no longer
  holds or concerns the person. One that says the subscription is gone (404 or 410) ends it. An offline device gets an
  alert within the hour or not at all.

A request that server code raises by itself (`raiseAsServer`) has no card in a session and alerts nobody.

## Privacy

A notification says the session's title, cut to 40 characters, and one of the three phrases above. No message, answer,
question, command or error text is sent, logged or stored, and the title is read only to send it.

**A title is itself often a person's words:** Pi names a session after its first message, up to 100 characters. Rename a
session whose title should not show on a lock screen. A session with no name of its own — a title that is empty or only
whitespace or control characters, or the English stand-in "Session" — shows as "Untitled session".

The push service sees which device gets a message and when; what it says is encrypted to the browser.

## Security

- The VAPID private key is made once and kept only in Pi's Secrets, bound to a seeded thing of the plugin's. A key that
  can't be read fails the send; it is never replaced silently, as every subscription is bound to it.
- An endpoint must be public `https` on port 443. The address it resolves to is checked again at each connection, and a
  redirect is a failure, never followed. The server connects directly, never through a proxy.
- Rows are kept by person and device; the person comes only from the sign-in. Removing a person removes theirs, removing
  a session its own.
- The worker script `/x/web-push/sw.js` is the one public route; it holds the public key. Its scope is `/x/web-push/`,
  beside Pi's own at `/`. It makes a session's address from a checked id, never from a payload's address.
- A subscription the browser renews by itself reaches the server when a page of its person is open next, and only for a
  device that person enabled.

## Update from 0.1.0, and back

Devices enabled with 0.1.0 stay enabled, with every alert on. **Open Pi once on each device after the update:** that
brings it the new service worker, without which a tap only opens Pi and one alert replaces the last whatever its session.

0.2.0 only adds tables, so 0.1.0 runs on the same store again: put its files back and Apply. It then sends only the test.

## Turn off or uninstall

Press **Disable** on each device first, then turn the plugin off or remove its source: only a device's own browser can
remove its subscription and service worker. Turned off, the plugin serves and sends nothing, and Pi's own service worker
stays as it is. The plugin's rows and key stay in Pi's store, so turned on again it finds every device as it was. It has
no step that clears them at an uninstall.

## Develop

```sh
npm install --ignore-scripts --no-package-lock
npm run format
npm run check
npm test
CHROMIUM_BIN=/usr/bin/google-chrome npm run test:page
```

`worker.ts` watches a session on its own worker, `rest.ts` holds the rule for when its work ended, and `alerts.ts` decides
on the server who is told. `page-hold.tsx` is what runs on every page.

`npm run test:page` opens a real Chrome; `test/page/alerts.test.ts` also runs a real session worker. No test reaches a
push service. The tests load a copy of the plugin outside this folder: a build bundles dependencies from the plugin's own
`node_modules`, and the copy's holds only the runtime ones. Pi Roam, here a dev dependency, stays out of it, as a build
refuses its contract files (`/v1/server/secrets`) from there.
