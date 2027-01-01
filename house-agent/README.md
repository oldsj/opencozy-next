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

## Run the programs together

Use Rust, Node 24 or newer, a checkout of home-nextgen and a built folder
of pages. For pictures, give the folder containing the drawn cameras'
`watch.mjs` after running its installer. Leave that last argument out to
run without cameras. From the repository root, for example,

```sh
house-agent/together.sh ../home-nextgen web/dist house-agent/cameras
```

The script builds both Rust programs and creates a temporary house with
fifteen pretend devices and a fresh key. Only the agent on 7220, the house on
7225 and the optional camera guard and drawings on 7240–7241 listen, all on
`127.0.0.1`. It prints the wall address once the pages, house stream and any
requested camera service answer. Control-C stops the programs and removes
the temporary settings and key.

Add `--check` before the folders for a run that ends by itself. It checks
the wall's offline files when present, changes a fan, orders the door locked,
checks that unlocking is refused and reads both states back. It also tries
`open`, `off` and `on` against both the garage door and the alarm. All six
must be refused and the door must stay closed and the alarm off. Two doors
share a room there: locking one must leave the other alone. The pretend
lock starts locked and can miss its first order. After a 504 `no_answer`,
the check issues one more lock order. Allow about 30 seconds after the build.

## Run just the agent

Use `example.json` with a built `web/dist`.
Paths are relative to the settings file. Put the pretend house caller's key
in `house-agent/local/house.key`, outside the pages, owned by the account
running the agent with mode `0600`. Use a fresh test key. Never put it in a
command, settings, version control or a page. The house must give that caller
only `read`, `control`, `lock`, `see_garage` and `see_alarm`, with an explicit
list of devices or `"all"`.
The agent cannot inspect the rights attached to a key.

```sh
cd house-agent
cargo run --locked -- new-catalog example.json   # once, for a new house
cargo run --locked -- example.json
```

Open [the wall](http://127.0.0.1:7220/display) or
[the event stream](http://127.0.0.1:7220/house/changes) on that machine.
Stop with Control-C. Restart to change settings, the key or the build.

## What the settings mean

| Setting | Example behavior |
| --- | --- |
| `listen` | Port 7220. The exact address and port are the only accepted Host. Changes also need its HTTP Origin and a JSON content type. |
| `pages` | Read the build once. Serve `index.html` at `/` and `/display`, and known web files including `.ttf` and `.txt`. An unsupported file in `assets/` stops startup with its name. No links, directory listing or path lookup on requests. |
| `house` | Pretend house on port 7210. The only requests with the bearer key are `GET /changes` and `PATCH /devices/NAME`. |
| `go2rtc` | Guarded camera service on port 7240. Use `GET /api/frame.jpeg?src=NAME` and `GET /api/stream.mjpeg?src=NAME` only. |
| `plans` | Optional. `{"port":7242,"owner":"60000000-0000-4000-8000-000000000001"}` connects one local plans reader to the ID of one parent. Leave it out to disable the path and both cards. |
| `catalog_file` | What the ID of each card stands for. See below. |
| `groups` | Optional. Up to 32 groups such as `{"label":"Porch and den lamps","devices":["jellyfish-lamp","lantern-fish"]}`, only of fans and lamps. |
| `cameras` | Up to 32 named sources. Both `/house/cameras/NAME/still.jpg` and `/house/cameras/NAME/live` refuse cameras marked `needs_pin`. Only stills accept an optional `?t=` followed by 1–16 digits for a fresh picture. No screen query or headers reach the camera service. |

All sockets must use `127.0.0.1` and distinct ports. Names use 1 to 40
lowercase letters, digits or dashes. No redirects or system proxies. There is
no screen sign-in. Anyone able to use that loopback port can act with the
agent's rights. Keep it off the network and use made-up data only.

## One parent's plans

**Only on this computer.** Before any screen on the network gets plans, it
must prove to the agent whose screen it is. That part isn't built. A browser
check can't protect this port from other programs on the computer.
The built-in family wall stays a shared display even with `plans` set.
Use Office in the click-through to see a made-up personal display.

The reader has its own package and lock file. From `house-agent/plans`,
copy `example.json` to `local/settings.json` and run
`cargo run --locked -- local/settings.json`. Set `token_file` relative to
the settings file, for example `todoist.key` beside it. Only the reader
needs this file. It must be a regular file owned by the running account
with mode `0600`. Keep both files outside the pages and version control.
Restart to change them. Match the reader's `port` in the agent's `plans`.

The reader asks Todoist for projects, completed tasks and open tasks every
two minutes. Only GET over TLS to `api.todoist.com`, with no redirects.
One poll gets 90 seconds and 100 requests, each at most 15 seconds and
2 MiB. It follows cursors in each 84-day window of completions. It counts
minutes, hours and eight-hour days in direct children of the uniquely
named `parent_project` that have a positive goal in hours in `goals`.
`start` is a date like `2026-01-05` or `week` for Monday at midnight in
`time_zone`. That clock also decides which tasks are due today.
Timed tasks come first within each date, then tasks without a time.

The reader logs the first failure and any change in the kind of failure.
After a successful poll, it resumes the two-minute schedule and logs
the next failure even if it's the same kind. It always honors a longer
wait requested by Todoist.

| Log line | What to check |
| --- | --- |
| `Todoist refused the token.` | Todoist returned 401 or 403. Check the token file and its account's access. The reader waits 32 minutes. |
| `The parent project is missing or has a duplicate name.` | Exactly one project visible to the account must match `parent_project`. Check the spelling and duplicate names. The reader waits 32 minutes. |
| `No usable answer from Todoist. The service may be busy.` | The request failed, timed out or returned unusable data. Check the connection if it persists. The reader tries again after 4 minutes, then 8, 16 and 32 minutes. |

Only a complete poll replaces the answer in memory. `GET /plans` says
`loading` before the first answer. A `ready` answer has `last_ok`,
`age_seconds`, `stale` and `data` with projects and up to 64 tasks,
overdue first, then today's, and a count of the rest. At one hour, or
after a failed first poll, it says `unknown` with no tasks or totals.

The agent serves `GET /house/plans` only when configured. It accepts up to
256 KiB, rebuilds the known fields and sends no caller headers upstream.
The house stream advertises only the source's parent ID. The app checks
that ID against the display session and requires the parent's own view.
The editor offers Tasks and Hours to that parent. Training is an example
in the click-through only. Plans never go to the cloud or into the saved day.

## What the ID of a card stands for

A wall page at OpenCozy says only where a card stands and its ID. What the
ID means is known only here, in `catalog_file`: a room, a device, a camera,
a group or all cameras. Something new gets an ID from the system's random
source when the agent first sees it. The ID is on the disk before a screen
hears it, and stays with that one thing. A lamp's ID never becomes a lock's,
and what goes away and comes back has its old one.

- **Back this file up.** Without it, or with a damaged one, the agent
  doesn't start, and never makes a new one by itself: every card would lose
  its meaning. Only this account may read it (mode `0600`), and it holds the
  names of things at home. Things that came after an old copy get new IDs.
- **After restoring a copy, repeat every `rename` made since then, in the same
  order and before the first start.** The old copy still has the old names. If
  `front-bolt` became `side-bolt` and there is a new `front-bolt` now, the card
  of the side door would show the front door. The agent can't notice this. So
  make a new copy after each `rename`.
- **A new name for the same thing:** stop the agent, change the name at the
  house or in the settings (also in a group), and run
  `house-agent rename device OLD NEW example.json` before the next start.
  The same for `room`, `camera` and `group`, where the name is the label. A
  name that is in the catalog already is refused. Without this, or after a
  start with the new name, it is a new thing: the old card says that it isn't
  available, and a parent places a new one.
- **A door seen only in half has no card,** neither its lock nor its sensor:
  a lock without `door`, with a sensor that isn't in the list, or with the
  same sensor as another lock. The whole house still shows such a lock, as
  "Not known" and without a button.
- **What the agent can't know:** a sensor that no lock names looks the same
  when there is no lock and when this key may not see it. It gets a card that
  says only open or closed. So give the agent both halves of a door, or none.
- **Groups:** the house says what each device is, so a new group with anything
  but fans and lamps ends the start with the house's first list, not before.
  Once a group has its ID, the agent only leaves such a device out and says
  so in its log: a lamp that became a plug must not take the doors off the
  wall. A group has no order of its own. The page sends one for each device,
  two at a time.
- It holds 4,096 things, gone ones included. After that, or when it can't be
  saved, something new has no card, and the agent says so.

## What screens can ask for

- `GET /house/changes` starts with `all`. One connection to the house feeds
  every screen. A break, an invalid event or 40 seconds without a complete
  line clears all device states and warnings. Screens get `house` and `all`
  with unknown states. The agent tries again every two seconds and needs a
  full list before showing anything as current. A quiet open connection to a
  screen gets a comment every 12 seconds. `catalog` in `all` is the list of
  cards. It stays when the house goes silent, and a change of it is a new
  `all`. An agent that starts while the house is silent has only the cameras
  in it. New device fields the agent doesn't recognize are left out. A garage
  door reports `closed`, `open` or `moving`. An alarm reports `off`, `on` or
  `ringing`. Any other state for either of these is `unknown`.
- `PATCH /house/devices/NAME` accepts a state with `on`, `speed` or
  `brightness`, or the word `locked`. Only a house confirmation returns 204.
  The agent refuses a state with `on` or a level for everything but a fan, a
  lamp and a plug by itself, before it asks the house.
  There is no way to request a ticket or send a PIN. Unlocking, opening a garage
  door and setting an alarm belong to the installed app. The agent refuses
  the word `unlocked` with 403 `door_needs_app` and the words `open`, `off`
  and `on` with 403 `needs_app` for every device, even when the house is silent.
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

Of 56 connections, reads and chore ticks can occupy at most 40, and changes
to lamps, fans and plugs eight. That leaves eight places for lock orders, even
when a lamp never answers. Request headers and bodies each get five
seconds. Once a fixed answer is ready, the connection gets three seconds
to write it. Each of eight still picture slots stays taken through delivery
or disconnect. There can also be four live pictures. Camera reads get five
seconds at a time and stills can be at most 5 MiB.

The newest four house streams from one address stay open. A fifth ends the
oldest. **All screens currently share the same loopback address**, so opening
another tab can disconnect an older screen. An automatic reconnect can in
turn displace another tab. Revisit this rule and the overall limit of 16
streams before allowing any other address.

The agent queues 512 events shared by the screens. Each stream has one
waiting write. A missed event or slow writer closes only that stream.
House events can be up to 256 KiB with at most 256 devices, each up to
2 KiB. A build can have 1,024 files, 16 MiB each and 64 MiB total.

Locking, other device changes and chore ticks each have a separate allowance
of six in five seconds, shared across screens. Device changes can be up to
1 KiB and chore ticks up to 256 bytes. A page that switches a group waits for
its turn. A house order gets up to 38 seconds for a reply. The agent uses the
house's status and error code, discards its message and never retries an
order. It writes no request log.

## Home in the app

Build the ordinary web app and open `/display` through this agent. The
example pairs Today and Meals on one page. Its `home` scope lets the wall
ask for `/house/changes`. Only an event stream loads the Home cards. A
network failure, a 429 or a 5xx retries, with longer and longer waits up
to 30 seconds. Any other first response rules out Home until reload. Once
a house has answered, the page keeps asking.

**Give the agent an address on another domain than the app's.** The page
trusts the address it came from. If one name led to the house at home and
to the cloud elsewhere, a page that moves could ask the cloud for a camera
by name once before it notices. It notices by the header `X-OpenCozy-House`,
which every answer of the agent has. A proxy in front of the agent has to
keep that header, and an error of its own ends the page's connection.

A broken stream clears readings and pictures. The saved day keeps only
family cards. The click-through in `web/demo` supplies drawings, a practice
pad for doors and the alarm, and one parent's example plans.

A card on a page is found only by its ID in the list. When it isn't there,
it says so in one calm text, the same for a thing that is gone and for one
that this screen may not see. Without an agent, or while the house is silent,
it says that it can't reach the house. Nothing from the list is kept on the
device or sent to OpenCozy, only the ID.

Only the house says which sensor is on a lock's door (`door`), never the
room. Without it, or when two locks name the same one, the door is "Not
known" and has no button.

Before connecting a house, the agent needs to identify each screen and
filter the list, every change and every picture by its rights. Until then
every screen sees the same.

The installed app must keep keys, tickets and PINs outside the page. Its
`DoorPad` asks for a PIN to unlock, open the garage or turn off the alarm.
Turning it on needs the app too. There is no close command. Report the
visible device through `padFor`, clear it on dismissal and answer within
45 seconds. Only the stream confirms state. Camera passes and parental
approval for editing on the wall need separate grants. A parent's phone
has no route to this agent today.
