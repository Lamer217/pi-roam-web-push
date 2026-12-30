# Changelog

## [0.3.2]

### Added

- Requests of the *Sudo with approval* plugin are recognized under its new name too: `lamer217.sudo.run` alerts just as
  `roam.sudo.run` does, with "Needs your approval to run a command as root". Update before you change to the renamed
  sudo plugin, as 0.3.1 tells of its requests as "Needs your input".
- The plugin installs from npm as well: `pi-roam plugin install npm:@lamer217/pi-roam-web-push`.
- The README has pictures of the app, and says who gets no alert of a sudo request.

A sudo request can be raised to some of a session's Admins only, such as the Pi's owner. As before, only people Pi asks
are alerted; tests now hold that for requests that name their recipients, under both names.

With `lamer217.sudo` 0.4.0, someone taken off its allowed list while a request is open can still get that request's
alert (the session's title and the fixed phrase), but can't approve or decline it.

Devices need no reopening for the update from 0.3.1.

## [0.3.1]

### Added

- The plugin is published under `Lamer217`: `pi-roam plugin install git:github.com/Lamer217/pi-roam-web-push` (name the
  tag `@v0.3.1` to stay on this version).

### Fixed

- A tap on an alert opens the session in the coding app, also where Pi opens with another app, such as Home.
- A tap is kept while Pi is still loading or reloading: the service worker notes the tapped session before it tells the
  page, and the page goes there when it mounts, is shown again or is loaded again. A noted tap is forgotten after a
  minute and never leads there twice.

### Changed

- Open Pi once on each device after the update, so its service worker is the new one.

## [0.3.0]

### Added

- Each request of the *Sudo with approval* plugin alerts by itself: "Needs your approval to run a command as root". It
  comes once per device, and while you have the session in sight it waits until you leave, for 60 s at most. The
  **Needs your input** switch turns it off.
- In a Pi with more than one person it reaches you only while a page of yours has some session open, as only that page
  can learn whether Pi asks you. The README lists what else can keep it from coming.

### Changed

- A sudo request no longer alerts as "Needs your input". All other alerts are as before.

Devices needed no reopening for the update from 0.2.0 to 0.3.0: the service worker was the same then. 0.3.1 changes
it, so open Pi once on each device for it.

## [0.2.0]

### Added

- Alerts when a session you started or wrote in finishes, needs your input or fails, unless you have it in sight. They
  show the session's title and a fixed phrase, and a tap goes to the session.
- A switch per alert for each device. All are on, also on devices enabled with 0.1.0.
- A subscription the browser renews by itself is kept.

### Changed

- Open Pi once on each device after the update, so its service worker is the new one.

## [0.1.0]

### Added

- First version: enable, test and disable Web Push notifications on this device.
