# House agent

One local HTTP server for a fixed build of the pages, the house, pictures and
a made-up OpenCozy wall. It starts with the house silent. The pages and the
example day work even then.

## Try it

From the repository root, this starts the binary with two pretend neighbors,
opens two screens, checks what crosses each connection and stops everything.

```sh
cd house-agent && cargo test --locked
```

For a longer run on a test machine, use `example.json` with a built `web/dist`.
Paths are relative to the settings file. Put the pretend house caller's key
in `house-agent/local/house.key`, outside the pages, owned by the account
running the agent with mode `0600`. Use a fresh test key. Never put it in a
command, settings, version control or a page. The house must give that caller
only `read`, `control` and `lock` and an explicit list of devices or `"all"`.
The agent cannot inspect the rights attached to a key.

```sh
cd house-agent && cargo run --locked -- example.json
```

Open [the wall](http://127.0.0.1:7220/display) or
[the event stream](http://127.0.0.1:7220/house/changes) on that machine.
Stop with Control-C. Restart to change settings, the key or the build.

## What the settings mean

| Setting | Example behavior |
| --- | --- |
| `listen` | Port 7220. The exact address and port are the only accepted Host. Changes also need its HTTP Origin and a JSON content type. |
| `pages` | Read the build once. Serve `index.html` at `/` and `/display`, and known web file types in the folder and its `assets/` directory. No links, directory listing or path lookup on requests. |
| `house` | Pretend house on port 7210. The only requests with the bearer key are `GET /changes` and `PATCH /devices/NAME`. |
| `go2rtc` | Guarded camera service on port 7240. Use `GET /api/frame.jpeg?src=NAME` and `GET /api/stream.mjpeg?src=NAME` only. |
| `cameras` | Up to 32 named sources. Both `/house/cameras/NAME/still.jpg` and `/house/cameras/NAME/live` refuse cameras marked `needs_pin`. No query strings or forwarded headers. |

All three sockets must use `127.0.0.1` and distinct ports. Names use 1 to 40
lowercase letters, digits or dashes. No redirects or system proxies. There is
no screen sign-in. Anyone able to use that loopback port can act with the
agent's rights. Keep it off the network and use made-up data only.

## What screens can ask for

- `GET /house/changes` starts with `all`. One connection to the house feeds
  every screen. A break, an invalid event or 40 seconds without a complete
  line clears all device states and warnings. Screens get `house` and `all`
  with unknown states. The agent tries again every two seconds and needs a
  full list before showing anything as current. A quiet open connection to a
  screen gets a comment every 12 seconds.
- `PATCH /house/devices/NAME` accepts a state with `on`, `speed` or
  `brightness`, or the word `locked`. Only a house confirmation returns 204.
  There is no way to request a ticket or send a PIN. Unlocking belongs to the
  installed app. The house still decides which device can do what.
- A live picture is a multipart JPEG stream for a same-origin image. Close
  it when hidden. Clear stale pictures on failure. No motion reports are
  available yet, so `moved_at` is null.
- `GET /api/display/session`, `GET /api/today`, `GET /api/meals` and
  `POST /api/today/chores/ID/complete` use `fixtures/family.json` through
  `wall::Source`. The example uses Eastern time. A tick needs an
  `Idempotency-Key` and stays pending for adult approval. The wall polls
  for changes. Ticks and the last good answer and time for each call stay
  in memory until restart. No Cloudflare connection or real family data.

## Limits

48 connections, including at most 16 event streams, 4 live pictures and 8
simultaneous still requests. Each stream has one waiting write. A missed event
or a slow writer closes that screen's stream. Camera reads get five seconds
at a time and stills can be at most 5 MiB. A build can have 1,024 files,
16 MiB each and 64 MiB total. House events can be up to 256 KiB with at most
256 devices, each up to 2 KiB.

Request headers and bodies each get five seconds. Device changes can be up to
1 KiB and chore ticks up to 256 bytes. All screens share a limit of six
changes in five seconds. A house order gets up to 38 seconds for a reply.
The agent never retries an order. It writes no request log.
