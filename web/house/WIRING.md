# Adding Home to OpenCozy

The click-through imports the real family, parent router, display and Today board.
Only its Vite resolver supplies two missing slots in TodayBoard. It imports
`demo/wall.tsx` there for the extended TabBar and WallView. No demo module belongs
in the app build.

## Check Home with the local programs

`joined/main.tsx` mounts just the wall's Home cards. HouseProvider uses its
default same-origin client, the browser pad and the JPEG loader. The agent
serves the files and sets the page policy. The demo uses a separate entry
and build folder.

With the web toolchain, Rust and the drawn cameras installed, run
`web/house/joined.sh` from the repository root. It builds into the ignored
`web/house/dist-joined` folder and runs the agent's `together.sh --check`.
The check starts a temporary house, agent and camera guard, reads the
stream and a still, tries orders and shuts down. To supply other checkouts,
pass the agent directory, the house repository and the camera directory,
in that order. For an interactive run, use `joined.sh --build-only` and
pass the house repository, built folder and camera directory to
`together.sh`. Open its printed address and stop it with Control-C.

## Where the app needs a change

Line numbers refer to the branch before the Home tab.

- In `web/src/routes/display.tsx` at Display (line 26), mount HouseProvider for a
  paired wall with a home. In `web/src/shell.tsx` at AdultShell (105), do the same
  for a connected parent. Key the provider by pairing and remove it when that
  pairing ends. Pass `loadPicture={loadStill}` from `house/src/Cameras.tsx` or
  another LoadPicture that returns one frame and honors cancellation. The grid
  and the open view share one request per camera. The agent must accept
  `/house/cameras/NAME/still.jpg?t=NUMBER` with one decimal timestamp.
  Pass the installed DoorPad if present. The default browser pad
  cannot unlock or grant camera access. Never supply the demo pad here.
- In `web/src/routes/today.tsx` (82, 171, 211), add Home to the wall's tab choices
  when enabled, pass the choice into WallView, and keep the device notices,
  people board, TV requests and clock mounted on both Today and Home. Leave the
  child's own page alone.
- In `web/src/routes/wall-view.tsx` (40–43), give Home its own scrolling region
  below the people and TVs. Render HomeLine on Today and Home in that region on
  its tab. Use the layout in `house/demo/wall.tsx` as an example, keeping the
  real display's scopes and chosen view. Don't also show the old Home tiles.
  Move the wall layout rules from `house/demo/demo.css` into the display styles.
- In `web/src/router.tsx` (107, 377) register an adult route for Home beside
  Overview, gated by the same signed-in parent check. Add it to
  `web/src/shell.tsx` (64) and add HomeLine to `web/src/routes/home.tsx` (142).
  The demo adds its own phone tabs. Where the shell lives can change without
  changing the cards in `house/src`.
- In `web/src/routes/household.tsx` (19), offer connection when no home is
  configured. Wall choices need a parent-only settings contract. The demo keeps
  them only for this visit. Card order and display choices confer no rights.
- In `web/src/index.css` (2), add a Tailwind source for `../house/src` when
  integrating. In `web/vite.config.ts` (server proxy), route `/house` to the
  local agent only for the approved development setup. The installed app uses
  one origin. Leave the public Worker, sign-in, service worker and saved day
  free of camera pictures, house state and PINs.

## Contract questions

Only the agent supplies readings and confirms changes. Its stream and PATCH
transport are in `house/src/client.ts`. The demo answers those same calls
in memory. The screen pairs a lock with a door only when both are unique in
the same named room. In other rooms it lists sensors separately and marks
the locks unknown. More precise pairing would need an explicit association.

The temperature readings are demo extensions. The rule list and its pause
switch are examples in the demo only. Version 1 has no endpoints for these,
wall preferences or camera passes. Even after the app pad succeeds the
agent must enforce camera access. Keep real PIN cameras closed until it can.
No sign-in, real pad or ticket flow is implemented here.
