# Adding Home to OpenCozy

The click-through uses the app's family, parent router, display and Today board.
Its Vite resolver supplies the missing places in TodayBoard and the parent's
Overview. The page keeps the views and the display's tabs in memory for one
visit. The local house resolves card IDs. No demo module belongs in the app build.

## One list of cards

Line numbers were right for main at 05a80f4. Change the source contract
first and run `make gen`.

- In `api/src/views.yaml` (25, 138, 180–258), extend `ViewCard` with two
  closed variants. A house card is just
  `{"kind":"house","houseCardId":"h3","size":"half"}`. A personal card has
  `kind: personal`, an owner ID, a `card` of `tasks`, `hours` or `training`, and
  a size. A personal view has the same owner. Keep the full-width `today`
  group, or use `today` with a child ID for each child placed separately.
  Individual cards can be half or full. Keep at least one card, increase the
  eight-card limit to fit a mixed view, and bound the IDs and request sizes.
  Keep the view name, version, expected version and idempotency checks.
- In `api/src/displays.yaml` (37, 179–192, 236–246) and the display choice
  request in `views.yaml` (231), replace the single view ID with an ordered,
  unique list of `viewIds`. The first opens at startup. Return only authorized
  views and cards in the display session. Migrate each existing selection to
  a one-item list. Keep the standard wall for unconfigured displays. A new
  connected family starts with Today and Home. Replace the old Home tile
  placeholder with local cards when the home is set up.
- In `cloud/crates/worker/src/household/views.rs` (23–38, 46–97, 103–142),
  migrate the view owner and ordered wall assignments. Check the caller,
  household, active child IDs, unique tab IDs and each card's fields on write.
  Check uniqueness by kind plus child, house ID or personal card as applicable.
  Reject mixing the children's group with its individual children. Validate
  only opaque house IDs here. Keep the existing Views change notification.
- In that same module and `displays.rs` (99, 179–186), check scopes on every
  read, including refreshes. TVs need `tv` and house cards need `home`.
  Require the same verified owner on the caller, display, view and personal
  card before returning personal data. Omit private views from family lists
  and editors altogether. Apply the same validation to `import.rs` (215) and
  limit `export.rs` (55) to what the caller may export.
- Keep editing with signed-in parents. Wall edits need a separate, approved
  way for the installed app to prove parental approval to the server, limited
  to that display and view. Expire it after two idle minutes and on exit.
  Never send a PIN to the page, agent or cloud. An unlock ticket cannot
  authorize editing. The practice pad only simulates this interaction.

## What stays at home

The agent needs a persistent private map from opaque IDs to rooms, doors,
camera groups, single cameras and rules. `demo/cottage.ts` shows the split.
Keep names, device IDs, membership and readings out of cloud views and logs.
Send the permitted local catalog with the initial `/house/changes` snapshot
and refresh it when inventory or access changes. Never recycle an ID.

Intersect the house's device list and rights with the current display's
permissions before sending anything, including group members. Recheck every
change, still and live stream, and stop subscriptions on revocation. A view
cannot grant access. Keep the agent's unconditional refusal to unlock,
open a garage door or set an alarm. Leave PIN cameras closed until the
agent can identify the screen and enforce a separate camera pass.

A confirmed removal hides the card and leaves a removable entry in the
editor. A lost connection keeps the permitted labels and space, drops
readings and pictures, and shows “Not known” until a fresh snapshot arrives.
Family cards can still use the saved day. Keep the service worker, saved day
and public Worker free of house state, camera pictures and PINs.

## Where to connect the screens

- In `web/src/routes/views.tsx` (19, 119), extend `missingCards` and the
  existing form to use card identities, the local catalog, widths, move,
  remove and undo. Offer the same form after wall approval. A parent can
  see which cards the display cannot show. On a restricted display, give
  unavailable cards a generic label and Remove.
- In `web/src/routes/displays.tsx` (144–180), replace ChooseView's single
  selection with ordered checkboxes. Keep device permissions separate.
- In `web/src/routes/wall-view.tsx` (12–54), extend `cardLabels` and dispatch
  the authorized list through the single layout in `house/src/Layout.tsx`.
  Resolve house IDs locally and reuse the same door, garage, alarm and camera
  components on every tab. The office has its own arrangement of that list.
  In `web/src/routes/today.tsx` (82, 164, 211), render the session's tabs,
  keep Rewards, and pass both the people board and keyed child cards directly.
  Keep the clock, notices, ticks and saved day with TodayBoard.
- Mount HouseProvider for a paired wall in `web/src/routes/display.tsx` (26)
  and a connected parent in `web/src/shell.tsx` (105). Key it by pairing,
  remove it on unpair and pass the installed DoorPad only when present.
  A plain browser can lock a closed door through the agent, including
  when the bolt has been unknown for three seconds.
  Unlock, Open, Turn on, Turn off and PIN camera access need the app. Use
  `loadPicture={loadStill}` from `house/src/Cameras.tsx`. The thumbnail and
  open view share a request. The agent takes a decimal timestamp on
  `/house/cameras/NAME/still.jpg?t=NUMBER`.
  The default client asks the page's own address. So mount it only where the
  agent serves the page. On the public address, orders with the names of
  devices would go to the cloud. How a parent's phone reaches the agent is open.
- Register adult Home in `web/src/router.tsx` (107, 377) and
  `web/src/shell.tsx` (64). In `web/src/routes/home.tsx` (142), show the
  parent's pinned cards after the children. “Show on Today” updates the
  existing Today view. Offer connection in `web/src/routes/household.tsx` (19).
  In `web/src/index.css` (3) leave out only `../house/demo` instead of the whole
  folder, and route `/house` through the development proxy in
  `web/vite.config.ts` only for local development.

The separate Arrange list, `extra` and `allowed` props are gone. Once wired,
drop the temporary types in `src/views.ts`, demo store, editor, mock grants,
ID table, pad and Vite substitutions. Use generated types, the real view
form, display session and agent catalog. Move the wall styles into the app.

## Doors and alarms

The local catalog gives each garage door and alarm its own card beside the
doors. In Tide Cottage these are `h13` and `h14`. The click-through shares
one cottage and five practice tries across the phone, wall and office in a
single visit. The three screens use the same cards. In Try more, choose
The alarm rings, then Fail the next change and try Turn off with the
practice PIN 271828. The reading goes from Ringing to Not known and
back to Ringing. Try again or wait 20 seconds for “Check the alarm.”
With Fail the next change, Open goes through Moving back to Closed,
and Unlock leaves the bolt unknown. After a missed Turn on the alarm
is unknown. Fail the next change again and try Turn off to see it ring.
The alarm can also start ringing while the practice pad is up.
To test a stalled door, choose Garage door gets stuck
before it opens. After one minute of Moving, the card says “Check the door.”
and offers Open again. Start again resets the pretend house.

In the installed app, implement the three methods in `house/src/client.ts`
with the screen's own rights at the house. The agent can only see these
devices. The app asks for a parent PIN for `openGarage` and `alarmOff`,
including while ringing. It sends `alarmOn` itself without a PIN. There
is no close order. Keep the real pad, key, ticket and PIN outside the page.
Only the changes stream supplies readings. Even a `ringing` reply to
`alarmOn` cannot tell the page whether the alarm is still ringing.

The `DoorPad` methods return only the final answer. Set `HouseProvider`'s
`padFor` to the device name while the app shows the pad and clear it on
dismissal, as in `demo/main.tsx`. The page uses this hint only for progress
and timing. It expires with the request. A missing or stale hint cannot
disable controls or make a ringing alarm wait for another device's pad.

The app cancels after two idle minutes and answers within 45 seconds of
PIN entry or an `alarmOn` call. Keep the same provider through a stream
reconnect. The page waits 45 seconds from Turn on or from pad dismissal.
Without a dismissal it waits up to 180 seconds from the tap.

Keep progress until the answer, the requested state or a newer order.
Moving does not confirm Open. Ringing does not confirm Off. Turn off
can interrupt Turn on as soon as the alarm rings. Offer another try
when Ringing appears or after three seconds of continued ringing.
If the app leaves the alarm's own pad visible and no order reaches the
house, Turn off returns with the answer or at the three-minute limit.
Failures clear on a fresh reading or after ten seconds.

An unlock clears the old bolt reading until the house confirms a new
one. A closed door with an unknown bolt gets Lock after three continuous
seconds and Unlock beside it with an installed pad. A missing, open or
unknown door sensor never permits either action. The same checks apply
when the page sends the order. Try Front door → Not known for this case.

## Check Home with the local programs

`joined/main.tsx` mounts just the local Home cards with the same-origin
client, browser pad and JPEG loader. It has its own build folder.

With the web toolchain and Rust, run `house-agent/cameras/install.sh` once and
then `web/house/joined.sh ../home-nextgen` from the repository root, with the
path of a checkout of home-nextgen. It builds into the ignored
`web/house/dist-joined` folder and runs the agent's `together.sh --check`.
The check starts a temporary house, agent and camera guard, reads the
stream and a still, tries orders and shuts down. For an interactive run, use `joined.sh --build-only` and pass the house
repository, built folder and camera directory to `together.sh`. Open its
printed address and stop it with Control-C.

The local transport is in `house/src/client.ts`. Pair a lock with a sensor
only when both are unique in the same named room. Other locks stay unknown.
More precise pairing needs an explicit association. Version 1 also lacks
the catalog, temperature and rule examples, display permissions, camera
passes and wall edit approval. No real sign-in, pad or ticket flow is here.
