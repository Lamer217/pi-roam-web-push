# Web Push

A minimal proof, for Pi Roam 1.12.0, that Web Push works from a plugin with no change to Pi Roam: a person turns
notifications on for one device and sends it a fixed test. No session event sends anything.

## Install

1. In this folder: `npm install --ignore-scripts --no-package-lock`.
2. `pi-roam plugin install <this folder>`, or **Add plugin** on the Plugins page, then **Apply**. It needs no
   restart: its dependencies are bundled into it. (`supports-color` is one only because `web-push`'s `debug` names it,
   and the bundler has to find it.)

## Use

Open **Web Push** from Switch app, or, as an owner, from Settings → This Pi. The page needs HTTPS or `localhost`; on an
iPhone or iPad, Pi opened from the Home Screen.

- **Enable on this device** asks for the browser's permission, registers the plugin's service worker and subscribes.
- **Send test notification to this device** sends the test; the page shows when it was sent or why it failed.
- **Disable on this device** removes the subscription in the browser and on the server, and the plugin's service worker.

The state is **On** only while the browser and the server both hold the subscription.

## Security

- The VAPID private key is made once and kept only in Pi's Secrets, bound to a seeded thing of the plugin's. A key that
  can't be read fails the send; it is never replaced silently, as every subscription is bound to it.
- An endpoint must be public `https` on port 443. The address it resolves to is checked again at each connection, and a
  redirect is a failure, never followed. The server connects directly, never through a proxy.
- Rows are kept by person and device; the person comes only from the sign-in. Removing a person removes theirs.
- The worker script `/x/web-push/sw.js` is the one public route. Its scope is `/x/web-push/`, beside Pi's own at `/`.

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

`npm run test:page` opens the app in a real Chrome. The tests load a copy of the plugin outside this folder: a
build bundles dependencies from the plugin's own `node_modules`, and the copy's holds only the runtime ones. Pi Roam,
here a dev dependency, stays out of it, as a build refuses its contract files (`/v1/server/secrets`) from there.
