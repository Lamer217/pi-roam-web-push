# Web Push

Notifications on a person's devices when a Pi Roam session they started or wrote in finishes, needs their input or
fails while they aren't looking at it. For Pi Roam 1.12.0, with no change to Pi Roam.

## Install

You need Pi Roam 1.12 or newer. On the machine it runs on:

```sh
pi-roam plugin install git:github.com/Lamer217/pi-roam-web-push
```

That follows the repository. To stay on one version, name its tag:

```sh
pi-roam plugin install git:github.com/Lamer217/pi-roam-web-push@v0.3.1
```

Or use **Add plugin** on the Plugins page with the same `git:` source. If the Plugins page shows the plugin as pending,
press **Apply**. It needs no restart: its dependencies are bundled into it. (`supports-color` is one only because
`web-push`'s `debug` names it, and the bundler has to find it.)

In Pi Roam the plugin's name is `web-push`. The code is at
[github.com/Lamer217/pi-roam-web-push](https://github.com/Lamer217/pi-roam-web-push), under the MIT License. To run a
checkout instead, run `npm install --ignore-scripts --no-package-lock` in its folder and give that folder as the source.

## Use

Open **Web Push** from Switch app, or, as an owner, from Settings → This Pi. The page needs HTTPS or `localhost`; on an
iPhone or iPad, Pi opened from the Home Screen.

- **Enable on this device** asks for the browser's permission, registers the plugin's service worker and subscribes.
- **Finished**, **Needs your input** and **Failed** choose the alerts this device takes. All are on until turned off.
  **Needs your input** is also the switch for [sudo requests](#sudo-requests).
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
| Needs your approval to run a command as root | the [sudo plugin](#sudo-requests) asks for a command; each request by itself |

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

## Sudo requests

The *Sudo with approval* plugin (`roam.sudo`) asks a session's Admins before a command runs as root. Each of its requests
alerts by itself, whatever else the session waits for, and never as "Needs your input". This plugin works the same
without that one, and knows only the type of its requests, `roam.sudo.run`, as Pi reports it.

- **Once per request, person and device**, across retries, restarts and an Apply. A subagent's request that the main
  conversation shows too is one request.
- **Someone who has the session in sight** is told when they stop, or 60 s after the request if they still look. A page
  that freezes counts for 40 s after its last word, as above; one whose connection breaks for 15 s, as it may only be
  loading anew. For 15 s after Pi starts or the plugin is applied, everyone counts as looking.
- **Not once it is settled.** Right before each send the plugin looks again: the request is open and has not expired,
  the person may read the session and is still an Admin of it, and the device still takes the alert.
- **It is a request like any other for the other alerts:** beside it nothing is finished, and a question asked while it
  waits is the same wait and doesn't alert.

### Who is told, and who isn't

Pi decides whom it asks when the request is raised. Someone who becomes an Admin later can't approve it, nor an owner who
is only a fallback for the session's own Admins. Pi doesn't tell a server plugin whom it asked, so this one alerts a
person who started the session or wrote in it only once that is certain:

1. **They are the only person with a role anywhere in this Pi**, and were before the request was raised. Nothing else is
   needed: this is a Pi with one owner and nobody else.
2. **Otherwise a page of theirs says so.** While they are signed in on any device with any session open, also in a hidden
   tab, Pi tells that page whether they may answer. The page never gets the command from this plugin.

**So with a second person in the Pi, even one with a role in another project only, someone with no such page open gets
no alert.** The alert waits for one until the request is settled. The first rule also fails, and the second is needed,
if the others lost their last role only after the request was raised, or if Pi restarted or the plugin was applied in
the moment between the request and the plugin's learning of it.

### What can't be promised

- **A sent alert can't be taken back.** Once the send begins, an answer given in Pi no longer stops it. A device that is
  offline gets it when it is back, also if someone answered meanwhile, but not after the request's time is up.
- **Sending and noting it can't be one step.** The plugin notes the try first, so a crash between the two loses that
  alert and never doubles it. For the same reason only a plain "too many requests" (HTTP 429) is tried again, after 1, 2
  and 4 s. Any other failure, also a 5xx, may have been delivered and is final for that device.
- **"Sent" means the push service took it**, not that the device showed it.
- A session's worker reports its requests. If it stops before that, the alert comes once it is back, if the request is
  still open.
- The next alert of the same session takes the place of this one's notification, as with all of them.

## Privacy

A notification says the session's title, cut to 40 characters, and one of the four phrases above. No message, answer,
question, command, reason, folder or error text is sent, logged or stored, and the title is read only to send it. Of a
sudo request the plugin keeps ids and times, until it is settled.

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

## Update, and back

**From 0.3.0:**

1. Put the new files in the plugin's folder (or `pi-roam plugin update` the `git:` source) and press **Apply** on the
   Plugins page. Pi needs no restart.
2. **Open Pi once on each device after the update**, so its service worker is the new one: it opens the session in the
   coding app, and keeps a tap the page could not take yet. Devices stay enabled, with their switches as they were.
3. To check, have a session out of sight finish and tap its alert; it opens that session in the coding app.

**From 0.2.0 to 0.3.0:**

1. Put the new files in the plugin's folder and press **Apply** on the Plugins page. Pi needs no restart.
2. No device had to be opened or enabled again for that update: the service worker and what is sent to it were the same
   then. (0.3.1 changes the service worker: open Pi once on each device as above.)
3. To check, have an agent ask for a harmless command with the session out of sight. In a Pi with more than one person,
   first open any session on some device.

A request that 0.2.0 already told of as "Needs your input" isn't told of again.

**From 0.1.0:** devices stay enabled, with every alert on. **Open Pi once on each device after the update:** that brings
it the new service worker, without which a tap only opens Pi and one alert replaces the last whatever its session.

**Back:** put the earlier version's files back and Apply. Each version only adds tables, so the earlier ones run on the
same store. 0.2.0 then tells of a sudo request as "Needs your input" again, and 0.1.0 sends only the test.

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

`worker.ts` watches a session on its own worker, `rest.ts` holds the rule for when its work ended, `alerts.ts` decides on
the server who is told, and `sudo.ts` does so for sudo requests. `page-hold.tsx` is what runs on every page.

`ROAM_SUDO=<folder of the sudo plugin 0.3.0> npm test` also runs the cases beside the real one. They load a copy of it
whose only sudo is the stand-in of its own tests, and start no other.

`npm run test:page` opens a real Chrome; `test/page/alerts.test.ts` also runs a real session worker. No test reaches a
push service. The tests load a copy of the plugin outside this folder: a build bundles dependencies from the plugin's own
`node_modules`, and the copy's holds only the runtime ones. Pi Roam, here a dev dependency, stays out of it, as a build
refuses its contract files (`/v1/server/secrets`) from there.
