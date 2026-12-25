# The live run

The real app, on an iPad simulator, against an old and a new server on the same machine. It isn't part of CI.

```sh
SIMULATOR=<id of a booted simulator> ios/live/run.sh        # two stand-ins
SIMULATOR=<id of a booted simulator> ios/live/run.sh --real # the real new server
```

`servers.mjs` serves both over https on localhost. In front of each is a door that answers with somebody else's
page when told to. `LiveTests.swift` goes through the app's own screens and reads the lock under Parent setup → Status.

It ran from start to finish on December 25, 2026, with `--real`, on an iPad (A16) with iOS 27.3, in six minutes.
`xcrun` has to find Xcode: select it, or set `DEVELOPER_DIR`.

## What it proves

- Pairing with both servers, by code, with a real signature on every request.
- What the app decides and stores: open while there is time, locked without. A 401, 403, 404, 502, 503, a
  redirect, a Wi-Fi sign-in page or a dropped connection changes nothing. The server's own refusal locks.
- Changing to the new server when it has started, and back.
- Time that a parent ends: locked first, then confirmed, once. What was left is in the bank.
- An iPad that a parent removes locks. Paired again, it opens for the time that is running.

## What only a real iPad proves

- Permission for a child's account. A simulator has none, so there the app asks as an individual
  (`AppModel.requestAuthorization`, compiled in for simulators only).
- That the chosen apps are really covered, and open again.
- That the lock comes back by itself with the app closed or the iPad restarted. Here only the app's own test of
  the extension ran, and passed.
- That the date and time can't be set by hand.
- Pushes, the camera, and an update over the installed app.

The child's page isn't checked either: the server of `cloud/` shows an empty page here in place of the web app.

## The real new server

`--real` starts the server of `cloud/` as its own tests do, with a made-up family. It needs `npm ci` in `cloud/`
and a built `cloud/crates/worker/build-local/` (`npm run build` there). The operator's switch takes up to a minute
to be heard, because the Worker remembers the last answer that long.
