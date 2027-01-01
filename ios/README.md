# OpenCozy for iOS

A thin native shell around the OpenCozy web app, with two roles chosen on first run. Almost all UI ships from the server, so it changes without an app update. The app keeps native only what Apple requires to be native.

- **A child's device.** The web app's kid pages (today's chores and routines, points, rewards and screen-time rewards) in a web view, signed in as this device's child only. Natively, the app keeps chosen apps locked until the child spends points on screen time, and they lock again when the time runs out. A PIN-protected **Parent** button opens on-device setup: opening the locked apps for 30 minutes, pairing, the app picker and unpairing.
- **A parent's device.** The whole web app (inbox, manage, everything) in a web view, signed in as the adult. Natively, push notifications. They say who wants what, and have buttons to answer with: approve a chore or send it back, more iPad time, who is watching a TV. The buttons work from the notification and from an Apple Watch, without unlocking the iPhone. What Apple passes on has no names in it; the phone asks the server for the rest ([how](#notifications-a-parents-phone)). Set Show Previews to When Unlocked to hide them on a locked iPhone. This role never touches Family Controls.

The OpenCozy server is the source of truth for the unlock window, the device's child and the inbox. Screen time uses Apple's **Family Controls** (authorization and the app picker), **ManagedSettings** (shields) and **DeviceActivity** (re-locking on schedule).

> **Status.** The child's device runs entirely on this server's API: pairing and signed
> requests (`api/src/devices.yaml`), and its iPad time (`api/src/screentime.yaml`): it reads
> `GET /api/children/{childId}/screen-time`, sends "One more minute" to
> `POST /api/device/screen-time-events` and "Ask for more time" to
> `POST /api/children/{childId}/time-requests` (its queued request ID is the `Idempotency-Key`).
> It locks at the end the server last confirmed, with or without a connection, and when a parent
> ends time early it locks and then says so (`POST /api/device/screen-time/locked`). Blocked
> websites come with the screen-time answer once slice 8b is served. It registers its APNs
> token at `PUT /api/device/push` and syncs on every push (slice 11).
> The parent's device signs in through `/signin` in the system's sheet, swaps the code for an `ocp_`
> phone session (`POST /api/phone/sessions`), signs its web view in with that
> (`POST /api/phone/web-session`), and
> registers its APNs token (`PUT /api/phone/session/push`). The app's notification actions approve, reject
> (`/api/inbox/{id}/approve|reject`), answer a request for more time
> (`/api/inbox/{id}/answer`) and a TV that asks who is watching (`/api/tv-prompts/{id}/answer`), with
> an `Idempotency-Key` of `<phone session id>:<item id>:approve|reject|answer:<hash>`. The hash is of the answer and
> of when the notification came, because a child can ask again about the same item.
> What somebody else has settled is shown as Already handled.

## Layout

| Path | What it is |
| --- | --- |
| `project.yml` | XcodeGen spec, the source of truth. The generated `OpenCozy.xcodeproj` is gitignored. |
| `Config/OpenCozy.xcconfig` | Placeholder bundle ID, App Group and web host. Includes `Config/Local.xcconfig` if it exists. |
| `App/` | Role choice, kid home (web view plus the Parent button), parent PIN and setup, API client. |
| `App/Web/` | The web view shell: navigation policy, the `opencozy` bridge, the offline state, the web view's own session. |
| `App/Pairing/` | Secure Enclave device key, request signing, QR scanner, pairing UI. |
| `App/Parent/` | Parent role: server address, sign-in, the web view, push payloads and notification actions. |
| `Shared/` | Unlock state in the App Group, shield logic, schedule planning. Compiled into the app and all four extensions. |
| `Phone/` | A parent's phone: the sign-in that the app shares with `NotificationService/`, and a notification's real words and buttons. Compiled into those two. |
| `NotificationService/` | Notification service extension. Runs before a notification is shown. On a parent's phone it asks the server what the notification says. On a child's device it is [one of the ways to lock](#the-ways-it-locks-again-childs-device). |
| `Monitor/` | DeviceActivityMonitor extension. Re-applies the shield when a window ends. |
| `ShieldConfiguration/` | Custom shield: "*App* is locked", the household's lock message (Manage → Devices), when screen time starts, and the banked time or where an ask for more time stands, from the last sync (`Shared/ShieldText.swift`; the words match the kid view). |
| `ShieldAction/` | Shield buttons. **One more minute** (once per lock after a window) lifts the shield for 60 seconds offline and queues the event for the next sync; otherwise **OK** closes the app. **Ask for more time** queues a request in the App Group (this extension can't sign requests); on iOS 26.5 and later it also opens this app, which sends it at once, and earlier the next sync sends it. Shares the App Group and `Shared/`. |
| `Tests/` | Swift Testing unit tests and their fictional fixtures. |
| `Design/AppIcon.svg` | Source of the app icon (logo A). The command to re-render the PNG is in the file. |

## Build

Requires Xcode 26 or later (CI uses the `macos-26` runner's default Xcode; also checked with Xcode 27.2) and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
ios/scripts/ci.sh   # generate, build for the simulator, run the unit tests, shut the simulator down
```

That is what CI runs (`.github/workflows/ios.yml`). By hand:

```sh
cd ios
xcodegen generate
xcodebuild -project OpenCozy.xcodeproj -scheme OpenCozy \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project OpenCozy.xcodeproj -scheme OpenCozy \
  -destination 'platform=iOS Simulator,name=<an installed iPhone simulator>' \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= test
```

Against a local development server (never a real installation), `LocalServerTests` pairs with
the app's own client, signs requests and opens the kid view. Make a pairing in Manage → Devices
(or `POST /api/devices/pairings`) and pass its QR payload; without it the suite is skipped:

```sh
TEST_RUNNER_OPENCOZY_E2E_PAIRING='opencozy-pair:v1?origin=http%3A%2F%2F127.0.0.1%3A8080&token=…' ios/scripts/ci.sh
```

The tests use ad-hoc simulator signing rather than `CODE_SIGNING_ALLOWED=NO`, because an unsigned test host can't use the Keychain, which the PIN, pairing and parent-session tests need.

### Signing

Never commit a team ID or a real host. Copy `Config/Local.xcconfig.example` to `Config/Local.xcconfig` (gitignored) and set:

```
DEVELOPMENT_TEAM = YOURTEAMID
OPENCOZY_BUNDLE_ID = com.yourdomain.opencozy
OPENCOZY_APP_GROUP = group.com.yourdomain.opencozy
OPENCOZY_WEB_HOST = opencozy.yourdomain.example
```

Set `OPENCOZY_WEB_HOST` to the old server's host. It's only for passkeys in the old server's web app, and goes with it.

Then regenerate the project. The extensions use `$(OPENCOZY_BUNDLE_ID).monitor`, `.shield-configuration`, `.shield-action` and `.notifications`.

Capabilities:
- **Family Controls** on the app and its four extensions.
- **App Groups** on the app and its four extensions, with the same group.
- **Push Notifications** on the app. There's no setting for the push environment. At runtime the app reads `aps-environment` from its embedded provisioning profile and sends that with its push token: `development` for Xcode installs (the server uses APNs' sandbox host), `production` for ad-hoc. TestFlight and App Store installs have no embedded profile and always report `production`.
- **Keychain Sharing** on the app and `.notifications`, with the group `$(OPENCOZY_BUNDLE_ID).phone`, which holds a parent's sign-in and nothing else. The app's own group must stay the first in its list: everything else it keeps, such as the PIN and a child's device key, goes there by itself. Nothing has to be set up at Apple for this.
- **Associated Domains** on the app: `webcredentials:$(OPENCOZY_WEB_HOST)?mode=developer`, for passkeys in the old server's web app. See [Passkeys on the old server](#passkeys-on-the-old-server).

With automatic signing, Xcode registers the IDs, a new one such as `.notifications` with the next build too.

- **Development** builds can use the Family Controls (Development) entitlement once the team is a paid Apple Developer Program member.
- **TestFlight and App Store** builds need Apple to approve the Family Controls *distribution* entitlement, [requested per bundle ID](https://developer.apple.com/contact/request/family-controls-distribution) including each extension. Ad-hoc or development installs are enough for one household.

### TestFlight

What to run to sign a build and upload it, on a Mac with Xcode signed in to the team's Apple
account (Xcode → Settings → Accounts). Nothing here goes into the repository.

Once per Mac and team:

1. `Config/Local.xcconfig` with the real values (see [Signing](#signing)).
2. In App Store Connect, an app record for `OPENCOZY_BUNDLE_ID` (My Apps → + → New App).
3. Apple's approval of the **Family Controls (Distribution)** entitlement for the app and its
   four extensions (`.monitor`, `.shield-configuration`, `.shield-action`, `.notifications`). Without it
   the upload is refused, or the build can't lock apps.

Each build (from the repository root). The build number must be higher than any already
uploaded, so it is the time, given on the command line:

```sh
cd ios
xcodegen generate
xcodebuild -project OpenCozy.xcodeproj -scheme OpenCozy -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/OpenCozy.xcarchive \
  -allowProvisioningUpdates CURRENT_PROJECT_VERSION="$(date +%Y%m%d%H%M)" archive
xcodebuild -exportArchive -archivePath build/OpenCozy.xcarchive \
  -exportOptionsPlist Config/ExportOptions-TestFlight.plist -exportPath build/export \
  -allowProvisioningUpdates
```

The export uploads the build to App Store Connect (`destination: upload`). After processing it
appears under TestFlight, where it is added to the internal testing group. The same works by
hand: Product → Archive, then Distribute App → TestFlight & App Store. The app declares
`ITSAppUsesNonExemptEncryption = NO` (HTTPS and request signing only), so no compliance
question is asked.

Installed over the old app's build, with the same bundle ID and App Group, the app keeps the old
app's pairing, app choices and PIN, and a parent phone's session. See [Moving from the old server](#moving-from-the-old-server).

### Passkeys on the old server

The new server has none: adults sign in with Google. This is for a phone that still uses the old one.

Normally Apple's CDN fetches `/.well-known/apple-app-site-association` from the internet and hands it to the device. The old server only answers on the home network, so the CDN can never reach it. Instead, `?mode=developer` makes a **development-signed** install fetch the file straight from the server, over the home network or VPN. Nothing needs to be exposed publicly.

On each parent phone that will use a passkey:
1. Turn on **Settings → Privacy & Security → Developer Mode**, and restart when asked. The switch appears after Xcode has installed an app on the phone once.
2. Turn on **Settings → Developer → Associated Domains Development**.
3. Install the app from Xcode. The phone then fetches the association file from the server; its HTTPS certificate must be one the phone trusts.

The server must serve the file listing `<team ID>.<bundle ID>` under `webcredentials`. `mode=developer` is ignored in TestFlight and App Store builds, which still need a publicly reachable association file. Email and password sign-in works without any of this.

## Setting up a child's device

Prerequisites: the device is signed in with a **child Apple Account** that belongs to the parent's Family Sharing group. Screen Time on the device is managed by the family.

1. **Install** the app from Xcode and choose **A child's device**.
2. **Authorize Screen Time.** Tap **Ask a parent to approve**. The app calls `AuthorizationCenter.shared.requestAuthorization(for: .child)`. A parent or guardian in the family approves with their Apple Account on the device. With `.child`, [Apple says](https://developer.apple.com/documentation/familycontrols) that the child can't delete the app or sign out of iCloud without a parent. Confirm on a device.
3. **Create a parent PIN.** Tap **Parent** (top right). The first time, you set a 4–8 digit PIN. It is stored as a salted hash in the Keychain and gates the setup screen. After five wrong attempts, entry locks for 30 seconds, doubling with each further miss up to an hour. The count lives in the Keychain, so closing the sheet or relaunching doesn't reset it. Behind the PIN, **Parent setup** has: **Open for 30 minutes** (see [Opened by a parent](#opened-by-a-parent-childs-device)), pairing, which server is in use, the locked and the always allowed apps, the status, and changing the PIN. The page locks with **Done**, when the app goes to the background, and by itself after five minutes, also next to another app. It waits while Apple's app picker, the scanner or the code entry is open.
4. **Pair.** In OpenCozy on another screen, open **Manage → Devices → Pair a device** and choose the child. On the device, in **Parent setup**, tap **Scan pairing code** and point the camera at the QR code. You can also tap **Enter the code instead** and type the address and the 8-character code. The code works once, for 10 minutes.
   - The app creates a P-256 key in the Secure Enclave and sends only its public key, with a signature over the pairing code and that key to prove it holds the private half. The server returns the device and its child.
   - Every API request is then signed with that key. No password, API key or bearer token is ever stored on the device.
   - The server address must be `https`. Plain `http` is refused, except for `localhost` when testing on the simulator.
   - A bearer API key left over from the Phase 1 app is deleted from the Keychain on first launch, and again on pairing. Revoke it on the server too, in OpenCozy under **Manage → Integrations**.
5. **Choose apps to lock.** Tap **Choose apps to lock…** and pick apps and categories in Apple's picker. **Don't include OpenCozy**, or a category that contains it, or the child can't open it to spend points. Add Safari and Chrome under **Always allowed**. The selection is shielded right away. An empty selection is refused. Websites are never shielded, so browsers stay open (school sites, Wikipedia): picking a category doesn't block its websites, and websites picked here are ignored. To stop locking altogether, remove OpenCozy's Screen Time access in Settings.
6. **Test the lock extension.** In **Status**, tap **Test the lock extension**. The app arms a throwaway schedule, and the monitor extension answers through the App Group. A pass proves the extension runs and that both share the same App Group. A failure usually means the App Group differs between the app and the monitor. **What the lock did**, below it, lists the last 60 times something looked at the lock.
7. **Add screen-time rewards** in OpenCozy under **Manage → Rewards**, with *screen-time minutes* and target **personal** (the child's own devices). The kid pages offer them.

Adults can rename the device, reassign it to another child or revoke it in **Manage → Devices**. A reassignment takes effect at the next sync. The app drops the previous child's state, locks, and then applies the new child's screen time. A revoked or unassigned device fails closed.

### Moving from the old server

This app replaces the one that spoke to the previous server, and is installed over it. On a child's device it can hold both pairings:

- **The old pairing** stays under the names the old app used, and the app speaks the old server's API with it (`App/API/OldServer.swift`): same paths, same signatures, same lock. It locks when the old server itself refuses the device (401 or 403 with its `{ "error": "…" }`), not for an error page.
- **The new pairing** is added in **Parent setup** with **Pair again** and a code from the new server. The app tells by the server's answer which of the two it is.
- **Which one it uses** (`App/API/ServerInCharge.swift`). While it knows both, every sync also asks the new server `GET /api/started`, without waiting for the answer. It changes over when it hears `true`, and back when it hears `false`. An error, a time-out or any other page changes nothing. Time that is running runs on through the change, until the other server has answered.
- **By hand:** **Parent setup → Old and new OpenCozy**, behind the PIN. That choice holds until the new server says something else than it did last.

**Forget pairing** forgets both.

A parent's phone does the same with its two sessions:

- **The old session** stays, and the web view keeps the old web app's sign-in, also through a change of server.
- **The new one** is added in the **…** menu with **Connect the new OpenCozy…**.
- **By hand:** **… → Use the new OpenCozy…**.
- A notification from the server that isn't in use can't be decided. The phone says so.

When the old server is retired, `OldServer.swift` and everything named `old` can go.

### When the app ends

An installed app stops opening one day: one from Xcode when its provisioning profile ends, after a year at most, and one from TestFlight 90 days after its upload. The app sends that date when it registers for notifications (`App/API/AppEnd.swift`), only to the new server. It takes the earliest `ExpirationDate` of its own profile and its extensions'. TestFlight builds have none, so for them it counts 90 days from the build, whose time a build phase writes into `BuildDate.txt`.

Parents get a notification a week before and on the last day, and see the date in **Manage → Devices** from 30 days before. Installing it again and opening it once ends the warnings. A parent's phone hears the same about its own app.

## Setting up a parent's device

1. **Install** the app and choose **A parent's device**.
2. **Connect.** Enter the OpenCozy address (https). The app asks it `GET /api/started` without a credential: the new server answers its own 401, the old one a 404.
3. **Sign in** with Google, in the system's sheet (`App/Parent/PhoneSignIn.swift`), then allow notifications.
   - The app makes up a text and opens `/signin?for=app&challenge=<its SHA-256>`. The sheet ends at `opencozy://signin?code=…`, and `POST /api/phone/sessions` swaps the code and the text for this phone's `ocp_` session. The token is in the Keychain only, where the notification extension can read it too, and lasts 90 days. It goes to that server only: the app's requests follow no redirects.
   - Google signs nobody in inside a web view, so the web view never opens `/signin`. The app gets it a session of its own (`POST /api/phone/web-session`) and puts the `__Host-session` cookie in its store. The page's JavaScript sees neither the cookie nor the token.
   - When the page goes to `/signin?next=…`, for a sensitive change, the app stops that, shows the sheet, and opens `next` with the new session. The phone's session before is signed out. When the page goes to `/login`, because the web session ended, the app makes a new one, at most three in two minutes.
   - A week before the 90 days are over, and again on the last day, the phone gets a notification. **Sign in again**, under the bell, starts a new session at any time.
   - **Sign out** is under the bell, or in the web app; either ends both. An adult can also sign the phone out in the web app, under **Devices**. The next request then gets OpenCozy's own 401, and the app asks to sign in.
   - The session is named after the phone. Without Apple's user-assigned-device-name entitlement, iOS only says "iPhone", so the app suggests the model and the date instead, for example "iPhone (iPhone17,3), 7 Nov 2026".

   On the **old server**, sign in on its web page. The app then gets this phone's session for notifications by itself (`POST /api/parent-sessions` with the web view's cookie, sent natively, so the token never enters the page). **Stop notifications** under the bell removes it, and so does an adult who revokes the phone. After that it stays off until **Turn on notifications** is tapped there.
4. **Approve.**
   - In the app, the inbox is the web app's.
   - The buttons of a notification run in the background without unlocking, including from an Apple Watch. If one doesn't go through, or the server hasn't answered after 20 seconds, a follow-up notification says so.
   - Both parents share one inbox, and the first decision wins. A stale action is answered with an **Already handled** notification.
   - When an item is settled elsewhere, the server sends a background push. The app removes that item's notification from the lock screen and updates the badge, so a stale button can't be tapped later. Apple throttles background pushes, so this is best effort.
   - The old server is LAN-only. Away from home without the VPN, the app says **Can't reach OpenCozy. Are you home or on the VPN?** with **Try again**.

## How it works

### The web view

- **One origin.** The web view loads only the paired (kid) or connected (parent) origin: same scheme, host and port. A link elsewhere opens in Safari; `mailto:` and `tel:` go to the system; frames from other origins and anything else are dropped. `target=_blank` and `window.open` follow the same rules in the same web view. JavaScript `alert`, `confirm` and `prompt` show native alerts, so the web app's confirmations work.
- **One bar for parents.** Until the page reports its inbox count and rail through `navigation`, the system shows the bell and More. In compact width it also gets Inbox and Menu once the page is ready. In regular width with a rail, the page shows the destinations, bell and More. The page keeps its own controls until the app answers. Folding only changes which controls are visible. The web view and document stay in place.
- **Bridge.** Only the main frame on that origin can send messages. On a parent phone, `openNotifications` and `openMore` present native controls. Only a person can choose a menu action. The app sends `toolbar` or `rail` to acknowledge navigation and `openInbox` or `openMenu` for button taps.
- **Cookies persist** in the default website data store, shared by the app's web views.
- **Web data never crosses roles.** The server prefers an adult cookie over the kid device's, so a parent sign-in left in the store would make the kid web view act as the adult. The app wipes every cookie and all storage (`removeData(ofTypes: allWebsiteDataTypes())`):
  - at once, when the role changes, on unpair, when the server refuses the device (its own 401/403), and when a parent phone signs out or forgets its servers;
  - before any web view loads for a different owner than last time (kid device ID and server, or parent and server). A stamp in `UserDefaults` makes this hold across crashes and relaunches. On a kid device this runs before the first exchange of each pairing.
- **Parent home:** a parent phone opens `/inbox` (on the old server `/manage/inbox`). Signed out, the app asks to sign in (on the old server, that page does).
- **Web Inspector** is off in every build unless `SWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited) OPENCOZY_WEB_INSPECTOR` is in `Config/Local.xcconfig`. Household installs are Xcode Debug builds, so `DEBUG` alone doesn't enable it.
- **Offline:** a page that can't load shows **Can't reach OpenCozy. Are you home or on the VPN?** with **Try again**. Pull to refresh reloads.
- **User agent:** the app appends `OpenCozy-iOS`, so the web app can tell it's in the app.

### Kid web session (child's device)

- On launch, the app makes a signed `POST /api/device/web-session` (body `{}`) and loads the one-time exchange URL it returns. That sets a child-device session cookie scoped to this device's current child. The URL is accepted only if it's `/device/session` on the paired origin.
- The server answers `201 { url, expiresAt }`; the URL works once, within 60 seconds, then redirects to `/kid`. The session lasts 24 hours.
- **Session ended:** when the web view reaches `/device/expired` (the server's signal, whether by a full load or a client-side route change), lands on `/login`, or a page answers 401, the app gets a new exchange URL instead of showing that page. The child never signs in by hand. More than 3 exchanges in 2 minutes stop with an explanation and **Try again**, so a server that keeps refusing the cookie can't loop.
- OpenCozy's own 401 or 403 from the exchange locks the device, as in a sync. A 404 means the server predates the web shell and says so.
- **Bridge:** the page may call `window.webkit.messageHandlers.opencozy.postMessage({type: "screenTimeChanged"})` after a screen-time redemption or after spending banked iPad time (feature-detect it). The app then re-syncs shields at once. The child device ignores parent navigation requests. The app also re-syncs whenever a page finishes loading, on pull to refresh, every 60 seconds and on returning to the foreground, so shields still follow a page that doesn't send the message.

### Signed requests (child's device)

- Every request carries `X-OpenCozy-Device`, `-Timestamp`, `-Nonce` and `-Signature` and no `Authorization` header. The signature is an ECDSA P-256 signature, made by the Secure Enclave key, over the contract's canonical `OPENCOZY-DEVICE-V1` string: method, path and query as sent, timestamp, nonce, the SHA-256 of the body, and the device ID.
- The Secure Enclave key works after the first unlock since boot. It never leaves the chip and is never backed up or synced. Pairing again replaces it only once the server accepts the new key.
- Before signing, any query-string character outside RFC 3986's unreserved set is percent-encoded, and that exact URL is sent. The server signs over WHATWG `url.search`, which would otherwise encode some characters (such as `'`) that Foundation leaves raw.
- The server accepts timestamps within 60 seconds of its own time. The app tracks the offset from `serverTime` on every sync. After OpenCozy's own 401, it also checks the response's `Date` header; if that's more than 30 seconds off, it corrects the offset and retries once.
- Every request also sends `X-OpenCozy-Client: OpenCozy-iOS/<version>`, so the server can refuse (426) an app too old for it.
- Every sync starts with `GET /api/device`, and the app renders for whichever child the server reports. The App Group keeps whose the stored window is. If the server names another child, also after a restart, the device locks and drops what the shield queued before it asks for the new child's time. Pairing sends `platform` (`ipad` or `iphone`) and `name`.

### Screen time (child's device)

- **Redeeming** happens in the web view (the web app's rewards page). The app only reads the result: see the bridge above.
- **Syncing:** the app syncs on launch, on returning to the foreground, every 60 seconds while it's on screen, when the page reports a redemption or finishes loading, and when a window ends. A sync requested while one is running is queued, not dropped. Responses are ordered, so an older in-flight response can't overwrite a newer window. A reward redeemed elsewhere, such as on the wall display, therefore reaches the device within a minute while OpenCozy is open, or when it's next opened.
- **Revoked or unassigned device:** OpenCozy's own refusal, or a device with no child, locks at once and tells the child a parent needs to check **Manage → Devices**. Only the server's JSON error with the code that belongs to the status counts (401 `unauthorized`, 403 `forbidden`). Any other 401 or 403 (a Cloudflare error page, a Wi-Fi sign-in page), a 5xx, a time-out or no connection changes nothing: time that is running runs on, and a locked device stays locked.
- **Window:** the app reads `GET /api/children/{childId}/screen-time` and takes `unlockedUntil`, the end of everything running and queued back to back. It converts that time to the device's clock using `serverTime`, so the device's own clock skew doesn't matter. The result is stored in the App Group.
- **Locking (fail closed):** `ScreenTimeLock.reconcile` shields the selection unless the stored window is still open. It runs on every sync, when the countdown hits zero, and in every monitor callback.
  - At each sync, the window is stored with a reading of the wall clock, `CLOCK_MONOTONIC` (time since boot, including sleep), the boot session ID and the time zone. Before the next sync, the window counts as locked if the wall clock and the monotonic clock disagree by more than 60 seconds (the clock was changed), if the device rebooted, or if the time zone changed. Otherwise the shorter of the two remainders counts. Going online and opening OpenCozy restores any genuine remaining time from the server.
  - The shield is lifted only while a schedule is in place that will lock it again. If `startMonitoring` throws, the stored window is cleared so the app and the extension agree it's locked; the next sync tries again.
  - **It opens only once iOS has called the monitor** since that schedule was set (`waitsForMonitor`). The schedule starts at once, so the call should come within seconds while the device is in use ([Apple calls it only then](https://developer.apple.com/documentation/deviceactivity/deviceactivitymonitor/intervaldidstart(for:))), and the monitor then lifts the shield itself, also with the app closed. The server already hears that the device is open, so that it wakes it at the end. An app that waits for more than a minute sets the schedule anew. If no call ever comes, the device stays locked: whatever has to lock it again doesn't run. More time while it is open needs no new call. A call for `org.opencozy.play` (below) doesn't count, because that one may be left from the window before.
  - While the apps are open, the app never stops a running schedule to replace it. `startMonitoring` overwrites it, and Apple documents that stopping a running interval fires `intervalDidEnd`. While they are locked it does stop the one before, because [a developer reports](https://developer.apple.com/forums/thread/758309) that iOS 18 doesn't call the start of a replaced one. An unchanged schedule isn't re-armed at all, to avoid Apple's "too tightly scheduled" error.
  - Nothing ever clears settings: neither the app nor the extension, even if the selection is missing, empty or unreadable. Existing shields stay in place. The App Group has no fallback to standard defaults; if it's misconfigured, Parent setup shows an error and the self-test fails.
- **Re-locking:** a one-off DeviceActivity schedule (`org.opencozy.grant`) runs from now to the window's end. Its `intervalDidEnd`, and `intervalWillEndWarning` for short windows, re-apply the shield in the monitor extension, even when the app isn't running. More layers cover a lost callback:
  - a second schedule (`org.opencozy.backstop`) ends a minute after the window (or after the 16-minute minimum) and reconciles again;
  - a third one (`org.opencozy.play`) has the monitor called while the chosen apps are used, in 20 even steps that reach past the end (`MonitorPlan.useSteps`), until a day later. Only the app and the shield's button set it. If the system refuses it, the rest goes on without it. Some of these calls come seconds after the schedule was set, or late: they only lock what is over, so an early one changes nothing;
  - a notification that time is over locks in the notification extension, see below;
  - while the app is running, it reconciles and re-syncs a second after the window ends;
  - before skipping a re-arm, the app checks the system's own schedule (`DeviceActivityCenter.schedule(for:)`), not only what it stored, and re-arms if it is missing or different.
  - twelve daily schedules (`org.opencozy.round.*`), each an hour long, call the monitor every hour. A round only locks what is over, and never touches time that runs. So whatever is lost, for example because the iPad was restarting at the end of the window, the apps are open for an hour too long at most, as far as the system calls the monitor at all;
  - the server wakes the app a minute, five minutes and half an hour after the end, until the device has said that it is locked.
  - An end callback locks unless time genuinely remains. If more than 2 minutes remain (minute rounding, a window longer than one schedule), the extension arms a new schedule for the remainder. It never leaves the shield off with nothing scheduled. A callback within 10 seconds of arming comes from the schedule just replaced and is ignored while more than 20 seconds remain.
  - `intervalDidStart` only shields an expired window; it never arms. The schedule is recorded in the App Group before `startMonitoring`, because overwriting a schedule can fire the old one's callback in the extension while the app is still arming.
- **Why relocking has this many layers.** Relocking depends on callbacks the system can deliver late, twice or not at all, so no single path is trusted. The app runs its own end-of-window refresh as well as the monitor extension. A schedule is recorded before it is armed, so a callback from the schedule it overwrites can't arm it again. A re-arm is skipped only when the system itself still holds the matching schedule, not merely when the app's record says so.
  - An end callback within 10 seconds of arming comes from the schedule that arming just replaced, and the new schedule is kept. That stops the extension re-arming in a loop.
  - Schedule date components include `.timeZone`, so they name an absolute instant.
- **Many apps:** Apple documents a limit of 50 for the exceptions of a category shield, and developers report that a store with more than 50 single apps locks none of them. Picking a whole category in Apple's picker also adds each of its apps, so that is soon reached. The single apps are therefore spread over several stores of 50 (`org.opencozy.screen-time`, `….2` and so on). Check on a device.
- **Blocked websites:** the screen-time response carries the household's `webFilter` lists (Manage → Devices → Blocked websites), stored in the App Group. Every reconcile applies them in a separate ManagedSettings store (`org.opencozy.web-filter`, `webContent.blockedByFilter = .specific(…)`), which covers every browser since all iOS browsers use WebKit, and works off the home network: game portals always, games only while the window is open (the reconcile's outcome is `unlocked`). Without a selection it fails closed. At most 50 domains are applied, portals first; Parent setup → Status shows the counts and any that didn't fit.
- **Offline:** if the server can't be reached, the last window the server confirmed still runs to its end. No new time can be unlocked offline, except by a parent behind the PIN.
- **Ended early:** when a parent ends time, the server names the first window to drop (`ending`) and gives the new, earlier `unlockedUntil`. The app stores and enforces that first, locking at once if nothing is left to run, and only then calls `POST /api/device/screen-time/locked`, because the server puts the rest back in the bank when that call arrives. The other way round, the time could be used twice. It tries three times in a row, and again at every sync, also after a restart, because the server keeps naming the window. After each answer it syncs again and confirms the next window if one is named.

### The ways it locks again (child's device)

| Way | When | With the app swiped away |
| --- | --- | --- |
| The end of the window's schedule | At the end | Yes |
| The second schedule | A minute later, and not before 16 minutes after the start | Yes |
| Use of the locked apps | After one step of use past the end at most: 2 minutes for a window of half an hour, 4 for an hour | Yes |
| The hourly rounds | At the next full hour | Yes |
| The notification "iPad time is over" | A few seconds after the end, once. Or as soon as a parent ends time, and then again every five minutes until the device says that it has locked. Needs internet, and the permission to show notifications | Not proven yet |
| OpenCozy itself | A second after the end while it runs, when it is opened, and when the server wakes it | No |

The first four all need iOS to call the monitor. The notification would be the only one that works without it and without the app.

**The notification extension** only tries to lock. It never sets a schedule and never opens anything. The notification says when time was over, by the server's clock. The extension writes that down (`timeOver` in the App Group), and from then on a window that the server gave before it doesn't count, also if the app is just storing one. Time that was given since, the 30 minutes that a parent opened behind the PIN, and **One more minute** run on. The notification is shown in every case.

iOS wouldn't say so if it didn't let this extension lock. So the try is only noted (`triedLock`), and the app looks before anything else whether the apps are shielded (`checkTriedLock`). If they aren't, the device counts as open since the end of its time, and parents hear that it locked late, as without the notification. If the monitor is called first, it locks for sure, and nobody hears how long it was open. In both cases new time still waits for a call from iOS. If new time begins at the very moment in which a notification locks, the apps can stay locked until OpenCozy or the monitor looks next.

**What only a real device can show:**

- whether iOS lets the notification extension lock at all. Apple documents that it starts for a swiped-away app, but not that it may use ManagedSettings. If it can't, the other ways are all there is, and a late lock is reported as before;
- whether the app reads right what another process has shielded. If it read nothing, parents could hear of a late lock that wasn't one;
- whether the calls for use come after the end, and how late. If iOS sends all of them right after the schedule was set, as some developers report, none is left for the end;
- whether iOS takes 20 such steps when very many apps are chosen;
- which of the schedules iOS forgets, and when.

**Parent setup → Status** answers these. It says how many schedules iOS still holds (12 hourly ones, and 3 while time runs) and whether notifications may be shown. **What the lock did** lists when something looked at the lock, which of the schedules it was, and what came of it. "Was locked" again and again is written once, until something else happens. The list stays on the device and names no app and no child.

To try it, swipe OpenCozy away and let time end. First look whether the apps are locked, **before** you open OpenCozy, because that locks too. Then read the list. "Notification: tried to lock" says only that the notification came. The next line of OpenCozy itself tells whether it worked: "was locked" if it did, "locked" if OpenCozy had to do it. If a schedule comes between the two, the list can't tell.

### Open without time (child's device)

Parents see in **Manage → Devices** and under **Screen time** whether each device is locked, as it says itself (`PUT /api/device/lock`). It says so after a sync when it isn't what it said last. The ways to a device that is open although no time is left, and what stands against each:

| Way | What happens |
| --- | --- |
| No connection | The time it was last told runs to its end, never longer |
| A missed push, after a parent ended time | The same. The server wakes the device again and again until it has locked, and parents see that they are waiting for it. Most of these are shown too, because iOS gives no silent one to an app that was swiped away |
| OpenCozy closed, callbacks lost | [The other ways to lock](#the-ways-it-locks-again-childs-device) |
| iOS doesn't call the monitor at all | It doesn't open: each time waits for a first call. If the calls stop while it is open, what is left is the notification at the end, if iOS lets it lock, or somebody who opens OpenCozy |
| A restart, a changed clock or time zone | Whatever runs next locks. The clock can't be set by hand |
| Screen Time permission taken away | Apple lifts every lock at once and doesn't tell the app. The app notices when it is opened or woken, and parents get a notification after ten minutes. A closed app that isn't woken can't say it: after three days parents hear that the device is silent |
| OpenCozy deleted | Apple asks a parent first, as long as the permission was given for a child. Not tried on a device yet |
| The permission given back | Apple has voided the chosen apps, so the old choice may lock nothing. The app asks a parent to choose them again, and parents see it until then. **Still open:** if both happened while OpenCozy wasn't running, it can't know |
| No apps chosen, or the choice can't be read | The device says so. Parents get a notification after ten minutes |
| More than 50 single apps | Spread over several stores, see above |
| A parent opened it behind the PIN | Parents see it, and until when. So a child who knows the PIN is seen too |
| It locked late all the same | The app notices when it puts the lock back while the device is in use, more than five minutes late. Parents get a notification and see both times for a week |

The old server doesn't take this report.

### Opened by a parent (child's device)

**Parent setup → Open for 30 minutes** lifts the lock at once, without internet and without a server, also when the device was never paired. It is a third window (`openedByParent` in the App Group) beside the server's and **One more minute**, with the same schedule, backstop and clock rules as those.

- **It always ends:** after 30 minutes, with the app open, closed or killed. A restart, a changed clock or another time zone ends it as soon as the app or the monitor runs. If the system refuses the schedule that locks again, it doesn't open and says so, and the child's own time runs on.
- **Whichever window ends last counts,** and none shortens another. Pressed again, it is 30 minutes from then.
- **What ends it early:** **Lock now** in the same place, unpairing, another child, another server, and OpenCozy's own refusal of the device. A sync that says "no time", or a parent who ends the child's time in OpenCozy, doesn't. **Lock now** ends only these 30 minutes: the child's own time runs on. If the system refuses the schedule for that, the device locks, keeps the time and tries again at the next reconcile.
- **It takes nothing from the child:** no banked time, and it neither uses nor renews **One more minute**.
- **Only behind the PIN.** The web page, a notification and a link can't reach it. It needs the Screen Time permission and chosen apps, and says what is missing. Refused by OpenCozy, the device has to be paired again first, because the next sync would lock it.
- **Parents see it** under **Manage → Devices** while it lasts, once the device is online. **Not in the child's history:** that needs a new kind of event in the contract and the new server's database, and the old server would refuse it together with the other events sent.

### Counting only real use (design, not built)

Today a spend opens a wall-clock window: 30 minutes is 30 minutes whether the child uses the iPad or puts it down. DeviceActivity can count real use instead, but that conflicts with the product rule that spent time is final and windows never move, so it needs a product decision first. This is the design if that rule changes.

- **What Apple offers.** A `DeviceActivitySchedule` can carry `DeviceActivityEvent`s: each names apps, categories and web domains (the locked selection) and a `threshold`, and the monitor extension's `eventDidReachThreshold` fires once the child's foreground use of them within the schedule's interval reaches it. The device counts this, offline, and the app never sees the usage itself.
- **Metered grants.** A spend would reserve a chunk (30 minutes) as a *metered* grant, not a window: no fixed end, only a latest end (the end of allowed hours, or midnight). The device lifts the shield and arms a schedule from now to that latest end, with events at 5, 10, … 30 minutes of use. Each event is recorded in the App Group and uploaded as a `screen_time_event` (`kind: "usage"`, seconds used so far), like **One more minute**. The last threshold shields at once in the extension. Reaching the latest end shields as today.
- **Server.** A metered grant debits the bank by reported use, not by the clock. When it closes (all used, the latest end, a new spend, or the device reporting the child locked it), the unused share goes back to the bank. Reports are monotonic per grant and capped at the reserved chunk, so a replay or a lost report never over-charges. Until a report arrives, the server treats the reserved time as spent, so a second device can't spend it as well.
- **Costs.** Thresholds count use only inside one schedule interval, and Apple's 15-minute minimum interval and limit of about 20 active schedules still apply. Events arrive with some delay (up to about a minute), and use of always-allowed apps never counts. Parents would see "used 12 of 30 min" instead of an end time, and the kid view's countdown would become a remaining-use meter that only the device knows.
- **Why not now.** It changes what a spend means: windows would move, and history would need corrections. It needs per-device reporting before the server can show the truth, and it can't be tested in the simulator. The wall-clock window stays until a parent asks for this.

### Notifications (child's device)

A paired child's device asks for notification permission at launch (and after pairing), registers its APNs token with the server (`PUT /api/device/push`), and syncs whenever a push arrives. The server sends a silent push whenever a parent gives, ends, forfeits or cancels iPad time or changes allowed hours, so the device shields or unshields at once. No notification unlocks anything: the app asks the server and sets the shields by its answer.

Beside that, the new server tells the child, in plain words without names:

| When | The device also wakes the app |
| --- | --- |
| A parent answered **Ask for more time**: until when, or not now | yes |
| A parent ended iPad time. Again without a sound, in place of the first, until the device has locked | yes, and it tries to lock before it is shown |
| iPad time ran out. Without a sound | yes, and it tries to lock before it is shown |
| A parent canceled time saved for later | yes |
| A TV is on that the child could start with their own time | no |
| 5 minutes of TV time are left, once for each time of watching | no |

### Notifications (a parent's phone)

Apple can read a notification, so the server sends only plain words for its kind ("A chore waits for your OK") and the ID of what it is about. Before iOS shows it, `NotificationService/` asks the server what this one says (`GET /api/phone/notifications/{itemId}`), with this phone's own sign-in, and puts in the title, the text and the buttons. The server words all of it, as it is at that moment.

- **The plain words stay, without buttons,** if the server hasn't answered within 10 seconds, if nobody is signed in, if it has been answered by now, and for the old server's. A tap opens the app.
- **The sign-in.** App and extension read it from a keychain group that only they are signed for (`Phone/PhoneAccess.swift`), together with the server's address: the token never goes to an address from a notification. The extension never signs the phone out. Signing out in the app takes the sign-in away for both, and every notification that is still on the phone. An app from before the extension kept it in its own place: the new app moves it the first time it runs, so until then the plain words stay. If it can't be moved, it stays where it was, and the phone signed in.
- **Buttons.** iOS shows only those of a category that it knows, so the extension registers one for each set of buttons (`NoticeCategory`). A button that the app doesn't know is left out. The old server's notifications keep their own two categories.
- **Without a sound:** a TV's question that the child can answer on their own device.

### Communication apps are never locked

Messages, FaceTime, Phone and Contacts stay open even if the parent picks them, or picks a category that contains them (Messages and FaceTime are in Social). The picker flow says: "Messages and FaceTime are always allowed; set who they can contact in Screen Time → Communication Limits."

Family Controls tokens are opaque. In the app and the monitor extension, an app token can't be turned into a bundle identifier, and a token can't be made from one. So the app identifies these apps in two ways:

1. **Always allowed (guaranteed for the apps listed).** Under **Parent setup → Locked apps → Always allowed…**, the parent picks the apps in a second `FamilyActivityPicker`; the list shows their names and icons. Every time the shield is applied, those tokens are subtracted from the locked apps and passed as the `except:` set of the category shield (`ShieldSettings.ActivityCategoryPolicy.specific(_:except:)`). Category shields can exempt individual apps; there is no exemption API by bundle identifier.
2. **Detected (best effort).** When the system is about to shield an app, it hands the shield-configuration extension that app's `Application`, including its bundle identifier. If the app is Messages (`com.apple.MobileSMS`), FaceTime (`com.apple.facetime`), Phone (`com.apple.mobilephone`) or Contacts (`com.apple.MobileAddressBook`), the extension:
   - records the token in the App Group as always allowed, so every later shield leaves it out;
   - lifts that app's shield in the store straight away;
   - shows "Messages is always allowed. Close this and open Messages again."

   This needs the extension to share the App Group, and it only kicks in once the child has opened the app and met the shield. Apple doesn't document whether a shield-configuration extension may write to the App Group or the ManagedSettings store; if it can't, the shield tells the child to ask a parent to add the app under **Always allowed**.

## Known Apple limitations

- **Minimum interval of 15 minutes.** Apple documents [a 15-minute minimum interval](https://developer.apple.com/documentation/deviceactivity/deviceactivitycenter/monitoringerror/intervaltooshort) for DeviceActivity schedules (`intervalTooShort`). For a window under 16 minutes, the app stretches the schedule to 16 minutes and sets [`warningTime`](https://developer.apple.com/documentation/deviceactivity/deviceactivityschedule/warningtime) so that `intervalWillEndWarning` fires at the real end. `intervalDidEnd` is a backstop. `warningTime` is in whole minutes, so the schedule end is padded to keep the warning on the real end. This approach is suggested on Apple's developer forums. It still needs testing on a device.
- **Maximum of one week.** The forums report a one-week maximum interval (`intervalTooLong`). Plans are capped just below a week. Real windows are far shorter.
- **Callback timing.** The system delivers DeviceActivity callbacks, and they can be late, typically by seconds and occasionally longer. The forums also report occasional missed callbacks. The app re-checks whenever it's opened, and the hourly rounds look again while it is closed. Developers report versions of iOS that don't call the monitor at all. Then the apps don't open, because each time waits for a first call. How long that call takes on a real device still has to be measured.
- **Pushes are best effort.** A parent's change wakes the device with a push, but Apple throttles background pushes, so without one the device re-locks at the next sync, when OpenCozy is opened or foregrounded. A refusal locks at the next sync. The monitor extension doesn't call the API. Apple documents that the shield configuration extension can't make network requests, but says nothing either way for the monitor extension.
- **Clock and time-zone changes.** Clock jumps, reboots and time-zone changes are detected whenever the app or the extension runs, and they lock. Apple doesn't document whether DeviceActivity honours `.timeZone` in schedule components, so this needs a device check. If it doesn't and the clock is set back while the app is closed, the end callback can still arrive late. So the app also turns on **Set Automatically** for the date and time and keeps it on (`dateAndTime.requireAutomaticDateAndTime`) as long as apps are chosen, on every reconcile. That holds on a device that isn't paired too: a parent can open it there, and a clock that was wrong before would jump just then. The rule goes with the lock itself: to give a device away, remove OpenCozy's Screen Time access or the app. A new setup without chosen apps clears it as well. Check on a device that the switch is on and can't be turned off, and that it is free again after that.
- **Opaque tokens.** The picker's selection is a set of opaque tokens that only work on this device. It's stored in the App Group, never sent to the server, and has to be chosen again on each device.
- **Opening OpenCozy from the shield.** `ShieldActionResponse.openParentalControlsApp` needs iOS 26.5. On older versions, the shield shows only **OK**.
- **Simulator.** The simulator can't do real child authorization or shielding. Authorization, shields and DeviceActivity callbacks have to be tested on a real device with a child account. Notifications from Apple, passkeys in the old web app and the camera scanner also need a real device. `xcrun simctl push` shows a notification, but doesn't start the notification extension (iOS 27.3), so there the plain words stay.

## Tests

`Tests/Support/FixtureAPI.swift` holds fictional data for the tests. `AppModel(preview:)` skips every Family Controls call. `Tests/Support/StandInServer.swift` answers the app's own HTTP clients without a network, and plays both servers in the tests for the move. Other parent-mode tests inject a fake `ParentAPI`. The web view's rules (`WebPolicy`, `ShellMessage`, `WebSession`) are plain types tested without WebKit.
