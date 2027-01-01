# OpenCozy on Cloudflare: the plan

Written 2026-12-24 against `main` at `ee5e174`. **Status on 2026-12-25: steps 1, 2 and 4 to 9 of the
[build order](#8-build-order) are built and run locally, with made-up families. Step 3 is ready and waits for the owner's
Cloudflare settings. Nothing is deployed.** Later steps still need the owner's yes where the table says "Ask".

This repository is public. Anything about a real home (addresses, device names, networks, accounts, how the
move goes on the day) is kept outside it.

## In short

- **OpenCozy becomes one Cloudflare Worker with one Durable Object per household.** The backend is Rust. The
  Go server, Postgres and the Helm chart go.
- **The React app, its design system and the iOS and Android apps stay.** Rust serves the same API contract,
  so the screens barely change.
- **Nothing in the cloud can call into a house.** The house asks every 5 seconds; the server answers "yes, for up to five
  minutes" or "no". After the switch the house opens one connection outward instead and hears it the moment it changes. If that fails, it asks.
- **Parents sign in with Google, through Cloudflare Access.** It replaces our own passkeys. Children's iPads, the wall
  and the house never meet it: they keep keys of their own.
- **The wall screen keeps working without internet:** it shows the saved day and holds ticks to send later.
- **A household moves all at once,** because points buy iPad and TV time. The old app stays ready as the way back.
- **Cost:** Cloudflare's free plan, plus a domain. If one of its limits turns out too small, $5 a month.

## 1. What is worth keeping

All three versions were run with the same made-up family and compared screen by screen: the earlier app, this
rewrite, and the rewrite with [#98](https://github.com/oldsj/opencozy-next/pull/98).

| Screen | Start from | Bring over from the earlier app |
|---|---|---|
| Parent's phone, desktop | [#98](https://github.com/oldsj/opencozy-next/pull/98) | "Watching now" with Turn off, allowed hours on Children, the week of meals on one screen, the Routines page |
| Child's iPad | The rewrite: the child's own color, big ticks | iPad time left on the first screen, iPad and TV icons on rewards |
| Wall | The rewrite's board: larger ticks and text, finished chores stay visible | Meals, calendar and TVs under the board, every child's rewards at once, the completion sound |

**Faults to fix while carrying the screens over.** They are in `main` and in #98:

- A child can't scroll their page on a full-size iPad (`web/src/routes/kid.tsx`, `web/design/src/components/app-frame.css`).
- A chore waiting for a parent looks finished (`checkFor` in `web/src/routes/today.tsx`).
- No screen can add or change a routine, though the API can.
- The wall has no meals or calendar, though the API lets a display read both.

| Part | What happens |
|---|---|
| `web/`, `web/design/` | Kept, with the faults above fixed |
| `api/src/*.yaml` and the TypeScript client | Kept. The contract stays the one source |
| `ios/`, `android/` | Kept, with small changes |
| Ledger, day, occurrence, screen time, TV, access rules | The rules are learned from the Go code and written new in Rust |
| `docs/import.md` | Its mapping and checks are kept; the importer is written new and much smaller |
| Database | Most tables carry over as SQLite. Job leases, single sign-on and passwords go |
| Go server, Postgres, chart, database roles | Removed after the switch, with a tag on the last version |

## 2. What stays at home

| In the house | How it talks to the server |
|---|---|
| Whatever enforces TV time (a router, for example) | Asks every few seconds: which TVs may be online, and for how many seconds, at most 300. Or it keeps one connection open and hears it at once ([the line of the house](../cloud/README.md#the-line-of-the-house)) |
| Whatever enforces game sites | Asks the same way: which children may play now |
| A smart-home system | Reports "this TV is on" or "off", with a key that can do only that, so paid time stops when a TV is turned off. With a second key, it sends the values of the few home tiles a parent picked, such as a temperature |
| Something that can read iCloud calendars | Sends titles and times of the days shown, with a key of its own |
| Wall screen, iPads, phones | Ordinary clients of the server |

- **The house decides what an answer means.** It keeps its own list of devices and matches made-up labels such
  as `tv-1` to them, so the server never holds a hardware address. It applies its own caps and hours.
- **The server never sends commands, addresses, links or code** to the equipment that enforces time.
- **The server holds no smart-home key and no Apple password.** Home tiles only show values, as they do in the
  earlier app. A tile can't switch anything in the house.

| Way to connect | Verdict |
|---|---|
| **The house calls out over HTTPS** | **Chosen.** It covers every current feature and opens no way in |
| A small connector at home that dials out | Not needed yet. It would be worth it for replies within a second, or many kinds of question. Its list of allowed actions would live in the house |
| A tunnel from the cloud to the smart-home system | No. Whoever holds the cloud account could then reach it |
| Server at home, web page in the cloud | No. A home outage still takes the app down, and it needs a way in |
| The wall screen or an iPad as the bridge | No. They sleep, and pages from the cloud would gain power in the house |

### When the internet or Cloudflare is down

| | What happens |
|---|---|
| **Wall screen** | Shows the saved day with "Offline since 5:40 PM", after a restart too. Ticks are held and sent later, each with its own ID and its day. A tick for today or the two days before counts once. One that is refused stays on that screen with the reason, and asks to be shown to a parent, until somebody taps "A parent has seen this". A parent isn't told anywhere else, and can add the points by hand |
| **Celebration** | An offline tick says "Saved, will send", and its points wait for the server. The sound and the celebration come only when the server records a tick right away, not when a held one is sent later |
| **Spending, starting time, approving** | Not possible offline. The button says why |
| **iPad, time running** | Runs to the end the server already confirmed. If a parent ends it early and wants the unused time banked again, it is banked once the iPad confirms that it locked. Otherwise the child could use it twice |
| **iPad, locked** | Stays locked, unless a parent beside it opens it for 30 minutes behind the PIN |
| **TVs and games** | The house follows its own setting, and a parent at home can override it |
| **Phones away from home** | Keep working when only the home's internet is down |

This changes three things in the rewrite:

- It locks an iPad five minutes after the last answer (`locksWithinAllowance`), which would also interrupt a child
  who is online but in another app. That goes.
- A tick must name its day, which the API doesn't ask for yet.
- An iPad locks on any 401 or 403. It should do so only when the answer is OpenCozy's own, because Cloudflare's error
  pages can be a 403 too.

**When the house and the server lose each other,** each side alerts the parents by itself, since either one can be the
one that is down. Paid TV time doesn't start until they are back in touch. The Go server doesn't
have this rule; `crates/rules` does.

## 3. Design

```text
browser, wall, iPads, phones ──> Worker ──> Directory   which household a credential belongs to. No names
the house (calls out only) ────>   │
                                   └──────> Household   one per family: SQLite, one alarm, live sockets
                                               ├─> Apple push
                                               ├─> Google Calendar and calendar links
                                               └─> R2: encrypted nightly backup
```

- **Static files** are served straight from Cloudflare. Only `/api` and `/.well-known` reach Rust.
- **The household's object decides,** never the Worker alone. The household comes from the credential, never from
  the request.
- **The objects answer only the app.** Every call to the Directory or a household is signed with a secret of the
  installation, for that one object and for a minute. Without a right signature an object does nothing.
- **One call at a time per household** replaces the locks, leases and savepoints of the Go server. The
  `Idempotency-Key`, the recorded answers and "never below zero" stay.
- **One alarm with a job table:** end of TV and iPad time, day change, notifications, backup, cleanup. No
  repeating timers, because an object that can't sleep is billed all month.
- **The contract stays the source.** A small tool generates the Rust types, the route table and the access table
  from `api/openapi.yaml`. An operation without a rule for who may call it doesn't build.

```text
cloud/
  crates/rules/    plain Rust: ledger, day, occurrence, chores, screen time, TV, access
  crates/api/      generated from api/openapi.yaml
  crates/worker/   the thin layer that touches Cloudflare
```

**Sign-in**

| Who | How |
|---|---|
| Adults | Google, through Cloudflare Access, then an OpenCozy session: 30 days on the web, 90 on a phone. [To change](#access-every-time). Details below |
| Children's iPads | A key in the iPad's secure chip, bound to one child, signs every request. It can never act as an adult |
| Wall screen | Shows a code that an adult enters. It can do only the listed family actions: no approvals, no opening a TV, no settings. Parents are told if it turns up on another network and can remove it with one tap |
| The house | One key per caller, each with one permission, replaceable on its own |
| Anyone else | The empty app and Cloudflare's sign-in page. No family names, no sign-up |

**Where Cloudflare Access fits.** It guards one path, `/signin`, not the whole app:

1. Access sends the parent to Google, then asks for Face ID, a fingerprint or a security key. It may remember that for 15
   minutes or more and let a second visit through without asking. Step 3 measures it. If so, changes that need a fresh
   sign-in, such as pairing a device, get a check of their own.
2. **The Worker checks the Access token itself:** signature, issuer, expiry, that it was made for this path, that it is at
   most two minutes old and that it wasn't used before. By default a token lasts a day, so an old one could pass as a fresh
   sign-in. Then it looks for an adult with that address and starts an OpenCozy session.
3. Every other call needs that session or a device's own key. A wrong route or a missing Access rule means nobody can sign
   in, never that anyone can.

- **It replaces our passkeys, passwords, single sign-on code and recovery codes.** A library,
  `jsonwebtoken`, checks the token. We still write the session and the hand-over to the iPhone app.
- **Two lists must agree:** exact addresses in Access (never "any Google account") and the adults in OpenCozy. Removing an adult in OpenCozy ends their sessions at once; removing them only in Access doesn't.
- **Sensitive changes** (pairing a device, making a key) go through `/signin` again.
- **Lost Google account:** the other adult still gets in and changes the address in OpenCozy; the operator changes it in Access.
- **iPhone app:** Google [doesn't allow its sign-in inside an app's own web view](https://developers.google.com/identity/protocols/oauth2/policies),
  so the app opens the system's sign-in sheet and gets back a code that works once. After that it uses its phone session.
- **Test copies and previews** sit fully behind Access, unless a device has to reach them. The live Worker has no
  `workers.dev` or preview address. The operator's Worker, which is there only while it is used, has one. It sits fully behind
  an Access application of its own, for the operator alone ([The operator](../cloud/README.md#the-operator)).

<a id="access-every-time"></a>**Decided December 26: Access is to check every request of a parent,** and the OpenCozy session goes. OpenCozy then
remembers only one thing, for ten minutes: that a parent just confirmed with Google and the second check. Sensitive changes need
that, and Access's own token doesn't show it. First a test on a real account, for the browser and for the iPhone app. Until it has
passed, the code does what this section says. If only the iPhone app's part fails, the owner decides about that part again.

**Why it wasn't in front of everything at first:** its sessions last [a month at most](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/),
calls from a page fail when one runs out, and an Access or Google outage would lock out parents who are already signed in.
Devices would need a way around it for most of the API anyway.

| For iPads, the wall and the house | [Access service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) | Our own pairing and keys (**chosen**) |
|---|---|---|
| What it is | An ID and a secret that anyone can copy | iPad: a key that can't leave its chip. Wall and house: a secret stored only as a hash |
| Says who is calling | Which token, not which child or what it may do | The child or screen, and its few permissions |
| Who adds or removes one | Whoever runs the Cloudflare account | A parent, in the app |
| Runs out | After a year by default, and the caller is then cut off | When a parent removes it. The wall's also after 400 days, as the contract has it |
| In the wall's browser | Can't be sent with live updates | Works |

For the router and the smart-home system, a service token could be a second lock later. It isn't worth it now: an expired
token would look like an outage.

**Live updates** are small "today changed" messages over sockets that let the object sleep. Clients refetch, and
refresh every five minutes as a backup.

**Notifications** carry no names, because Apple can read them: "A chore waits for your OK". A parent's iPhone
asks the server for the real words and the buttons before it shows one. Without an answer the plain words
stay, and a tap opens the app. Children get only plain words.

**Photos:** neither app has any. None in the first version.

## 4. Children's data

Neither app stores surnames, birthdays or photos, and the apps picked on an iPad never leave it. Beyond that:

| Data | Kept |
|---|---|
| First name or nickname, color, allowed hours, chores, routines, rewards | Until deleted |
| Points, banked iPad and TV time | Balances always. Exact times become just the day after 30 days, titles go after a year |
| What was done each day | Details 30 days, then done or not done for a year. For a chore with a date, as long as the chore is there |
| iPad and TV history | Details 30 days, then minutes per day for a year |
| Whether each iPad is locked | What it said last. That it locked too late: a week |
| Recorded answers to commands | 7 days. To reports from the house: an hour |
| Calendar | Title and time, from yesterday to about three months ahead. No title of a private event. No descriptions, places or guests, no past |
| Google accounts that calendars are read from | The address, and a sealed token that only reads calendars, until a parent disconnects the account |
| Home tiles | The last value only. Never a camera, a lock or who is home |
| What a parent asked the AI service | 24 hours, sealed, only for that parent, and in no backup. The key: sealed, until a parent removes it |
| What a parent's own Claude proposed | Seven days, sealed, for the parents, and in no backup. When it was used last: 30 days. What it asked: never |
| Adults' Google addresses | In Access's list and its sign-in log. Never a child's: children don't use Access |
| Which networks a wall was on | As a keyed hash, the last eight, until the wall is removed |
| Hardware addresses, internet addresses, names in logs | Never |

Every household thins its own data at night. Nothing that is still open is touched, however old it is: a chore that waits
for an answer, a reward that wasn't given yet, time that is left. A backup is kept for 30 days, so a detail can still be
in one for that long after it is gone here.

**Who can see it:** the family, through the app. Technically also Cloudflare, the operator, and anyone who may
deploy, because that right includes opening the database. Another family has to know this and agree before it joins.
If every parent has said yes to AI help, also the service they chose, for each question what it needs and no more:
[what is sent](../cloud/README.md#ai-help). The same for [a parent's own Claude](../cloud/README.md#a-parents-own-claude), with a yes of
its own.
Encrypting names wouldn't change it, so only what opens other doors is encrypted (calendar sign-ins, push
addresses, a key for AI help), what was asked there, and backups.

**Between families:** separate databases. One test calls every operation as every kind of caller, from the right
family and from another. Export, and deleting a family, come before a second family joins. What is deleted is gone from
backups within 30 days.

**How far a thief gets**

| Stolen | In the house | Children's data |
|---|---|---|
| Cloudflare login or deploy key | Can let TVs, games and iPads on or off, within the house's own limits, and change what the screens show. **Must not reach a lock, door, camera or light:** see below | All of it. This is the main risk: see "The account" below |
| An adult's session | What a parent can do. Sensitive changes need a fresh sign-in | What a parent sees |
| An adult's Google account | Nothing without the second check at the door (Face ID or a key), which each adult sets up first | Same |
| The wall screen | Tick, spend points, ask for a TV | First names, chores, points |
| A key the house uses | At most a false "Who's watching?" or a TV session ended early | Which TV or child ID has time now. The one for the copy: the backup, which stays sealed, and what each child has, by a letter and a color. No names |

**Three rules keep a stolen account out of the house.** The security review checks them before any real data goes in:

- OpenCozy has a domain of its own, so its pages are never on the same site as anything in the house. Nothing else goes on that
  domain, and no key that is kept in the house can edit it.
- A screen that shows only the family runs pages from the cloud, so its app talks only to OpenCozy, on a network that can't
  reach other devices. A screen that also shows the house loads the app from the program in the house instead
  (`house-agent/README.md`). That program has an address of its own, and nobody can change what it serves from the cloud.
- An assistant that reads OpenCozy never also controls the home. Text from the cloud could steer it.

**The account.** OpenCozy has a Cloudflare account of its own, with nothing else in it. So no other app, and no key of one, can reach its
data, its sign-in or its domain. The owner's family is one household in it, on the same setup that others would use.

- A passkey on its login, recovery codes kept safe, no other members, and an alert on the bill.
- The owner makes the first release by hand, on one computer. After that, each release is one exact version that goes live when the
  owner says yes to it on their phone, with Face ID. A small program in another account of the owner's does it, with a key that is limited to this Worker.
  GitHub builds that version and sends it there, only when a batch of work is finished (`AGENTS.md`, "Releases").
  No key that can release is ever on GitHub, a server or a computer where agents work, so nothing goes live by a merge alone.
- The app has a host, an Access application and a list of people of its own, and its Worker binds only to its own storage.
- Two keys in that account, and no others: the release Worker's, for this Worker only, and one for setting things up. The second is in the owner's password app and
  on no computer where agents work. The owner checks that before the first real data.
- Backups, calendar sign-ins and push addresses are encrypted with a key that only this Worker and the owner have.

## 5. Rust

No reason against it. Sockets that sleep, alarms, iPad signatures, clock changes and the generated types all ran in a
local Worker. Three things for whoever builds it:

- Check the Access token from the `Cf-Access-Jwt-Assertion` header, with Access's current public keys. The shortcut,
  `ctx.access`, [is missing in a Worker that also serves static files](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#ctxaccess-limitations),
  and the `worker` crate (0.9.0) doesn't offer it.
- `typify` ignores upper limits: it accepted a reward costing 900 million points. Limited numbers need our own type,
  or bodies are checked with the `jsonschema` crate.
- `calcard` reads calendar files well but expands repeating events wrongly, so the server reads and expands them itself (`cloud/crates/rules/src/ics.rs`).

**Not proven yet:** Apple push and the Access sign-in. Both can only be tried once something is deployed, so they are step 3.

## 6. The first version

| | |
|---|---|
| **Needed to switch** | Children, adults, sign-in through Access. Chores, one-off chores, routines, approvals, undo. Points, rewards, points from learning apps. Banked iPad time, allowed hours, asking for more. TV time, game sites, blocked websites. Parents' notifications. The wall, with the calendar (Google, iCloud and calendar links), meals and recipes. Dashboard views. Home tiles. Pairing. Alerts when the house stops asking, or an iPad hasn't been heard from for three days. A way for a parent to correct points and time |
| **Soon after** | Done: "5 minutes left" for children, real text and buttons in notifications, a parent's own Claude (MCP) |
| **Before a second family** | One-time code to join, deleting a family |
| **Later** | E-ink displays, weather. Neither works in the earlier app |
| **Goes** | Passwords, our own passkeys and single sign-on code, Postgres, the chart |

**The owner decided on 2026-12-24 to keep nearly everything** the earlier app does. The server and the screens have all of
the first row now. What isn't here is at home: whatever enforces TV time and blocks websites on the home network,
something that reads iCloud calendars, and something that reports the TVs and sends the values of the home tiles.

**iCloud calendars change how they work.** [Apple's app-specific password](https://support.apple.com/en-us/102654) signs an
app in to the Apple Account, not only to its calendars, so it stays in the house. Something there reads the calendars and
sends titles and times. If the house is offline, the wall shows the last ones with their age. What reads them is a
small program of its own (`house-agent/calendars/README.md`). It works with made-up calendars and our own server, and hasn't met Apple's yet.

## 7. Moving over

- **All at once, not in slices.** With points in one system and time in the other, there would be two totals and two
  inboxes.
- **A new address,** on OpenCozy's own domain. Adults sign in there with Google, and iPads and the wall pair again. All of
  that can be done and tried in advance, while the old app keeps running. The address is final before the first of them: each
  sign-in and each paired device belongs to it, so a later change would mean doing all of it again.
- **One switch.** The new server says "not started" until its data is in. Apps and devices that know both servers use the
  old one until it says "started", and go back if it says "not started" again. An error never makes them change sides.
  - That answer comes from something so small that it works when the rest is broken. A parent can also change sides by hand.
  - While "not started", the server accepts only sign-in, pairing, keys for the house and the import: no ticks, approvals or spending.
  - Only one server is ever live. The old app never starts again while the new one could still say "started".
- **The iPad app is updated in place,** because Apple allows one parental-controls app at a time. The update keeps the old
  pairing beside the new one, and parents' phones keep both sign-ins.
- **The data goes over a one-way path:** a small export reads a restored backup and streams it into a household that has its
  children, with their old IDs, but no points, time or history yet. It saves only if every child's points, iPad seconds
  and TV seconds match, and otherwise keeps nothing.
  Recipes, the meal plan, dashboard views and learning links go with it, and so do the IDs of learning awards already
  paid, so none is paid twice. Calendars are connected again.
  The operator starts it. It prints counts and "match" or "no match", never names.
- **It refuses to start while anything is in flight:** something in the inbox, or time running.
- **A household has a first day,** the day after its data moved. Nothing dated earlier can be ticked, approved or paid,
  late or not. Otherwise a chore could be paid once on each side.
- **The way back:** the old app stays ready for a while. A "changed since the switch" page lists points, iPad and TV time
  per child, and what was already done that day, so it can be entered by hand and nothing is paid twice.
  A wall display is pointed at the old server by hand: "Change server" in `android/README.md`.

**Repository:** this one, in a new `cloud/` folder. The web app, design system and native apps are already here. The
Go code stays as reference until the switch, then goes in one pull request. The earlier app's repository is archived
when the old app retires.

**Open pull requests:** [#98](https://github.com/oldsj/opencozy-next/pull/98) and the security updates are merged, on
2026-12-24. [#106](https://github.com/oldsj/opencozy-next/pull/106) is mostly Go and can be closed; the rest opens again by
itself. [#6](https://github.com/oldsj/opencozy-next/issues/6): carry the open points into the build steps, then close.

## 8. Build order

Each step is one or a few pull requests and ends with something to check. **S, M, L** are relative sizes.

| # | Step | Size | Done when |
|---|---|---|---|
| 1 | #98, merged. A click-through with a made-up family and canned answers: wall, child's iPad page, parent's inbox, with the faults in section 1 fixed | M | It can be tried on a phone and on the real wall screen |
| 2 | `crates/rules` | M | Random actions never go below zero or pay twice. Both clock changes are right |
| | **Ask: a test deploy** | | |
| 3 | A tiny Worker with made-up data | S | A notification arrives on a phone. A socket stays open for an hour and wakes. A parent signs in through Access on the web and from the iPhone app, and a missing or forged token is refused |
| 4 | Worker, Directory, Household, generated API, the Access check and sessions; then chore, approval, points | L | That path works locally, for two made-up families that can't see each other |
| 5 | Rewards, iPad time, notifications, and the iOS app that knows both servers | L | A simulator locks and unlocks against both, and an error page doesn't lock it |
| 6 | TV and game answers, and the alerts | M | A stand-in for the house gets the right answers. Paid TV time can't start while it is out of touch. Cutting the line, from either end, sends an alert |
| 7 | Wall pairing, live updates, offline day | M | A tick made offline counts once, on its own day |
| 8 | Backup, restore, export, import, the first-day rule, "changed since the switch" | M | A made-up old household matches to the second. A wrong total is refused. A chore paid before the move can't be paid again |
| 9 | The rest of what the earlier app does (section 6): one-off chores, meals and recipes, calendars, learning points, dashboard views, home tiles | L | A made-up family has all of it on the wall. A stand-in for the house sends tiles and calendar events, and its keys can do nothing else |
| | **Ask: first deploy of the app** | | |
| 10 | At the final address: a made-up family on spare devices for a few days, with one practice switch and one way back, the second with the new server broken | M | No points or time lost or doubled. What it used each day stays well under every limit of the free plan ([Cost](#cost)) |
| | **Ask: first real data.** A fresh reviewer reads sign-in, access, import and backups first | | |
| 11 | A practice import, compared and then wiped | S | Real totals match |
| | **Ask: changes at home, then the switch** | | |
| 12 | Home changes and the iPad update, which work with both servers. Every adult signs in at the new address with Google, every device is paired. Then the switch | M | The checks pass |
| | **Ask: retiring the old app** | | |
| 13 | Remove the old app and the Go code | S | A quiet stretch, and a last backup kept |

Steps 1 and 2 can start at once, side by side. Step 4 copies its setup from the owner's first Rust Worker, which is
being built in another project, or from the template made from it.

**Tests: the minimum, in about a minute.** Points and banked time, days and clock changes, every operation for every
caller and two families, sign-in, the same command twice, backup and import totals, no names in the log, and the iPad
lock. Plus one check that it builds and starts. No tests of screens or wording.

**Releases:** this repository's CI builds a version and sends it to the owner's release Worker, but it can't put it live and has no
key, because a deploy key can read every family's data. Each one waits for the owner's yes ([the account](#4-childrens-data)). The
test in step 3 and the first real version the owner makes by hand.

**Backups:** Cloudflare can rewind an object up to 30 days. An encrypted file is also written every night and can't be
deleted for 14 days, and a copy is kept outside Cloudflare. One real restore is practiced before real data goes in.
*The house fetches the copy outside with a key of its own ([the copy at home](../cloud/README.md#the-copy-at-home)); its
program is not part of this repository. The 14 days are a rule that is set once on the storage
([Backups](../cloud/README.md#backups)). Both have to be checked on the real account before the first real data.*

## Cost

The free plan, for one family. Its limits are for the whole account and [start again at midnight UTC](https://developers.cloudflare.com/durable-objects/platform/pricing/).
"Asking" is how it starts: the house asks about TVs and games every 5 seconds. The connection comes after the switch: [one line](../cloud/README.md#the-line-of-the-house)
for TVs and one for games, each renewed every 25 seconds.

| A day | Free | Asking | With the connection |
|---|---|---|---|
| Requests to the Worker | 100,000 | about 39,000 | about 4,500 |
| Requests to objects. 20 messages from the house count as one, messages to it and `ping` frames as none | 100,000 | about 39,000 | about 8,500 |
| Rows read | 5 million | about 1.5 million | about 1.3 to 2.3 million |
| Rows written | 100,000 | about 13,000 | about 9,000 |
| Time awake | 13,000 GB-s | about 100 | about 20 |

- **Where the numbers are from:** rows per question were counted on a local Worker. Requests of phones and alarms are estimates. A household that sleeps reads about 260 rows only to wake up,
  and 25 seconds are enough to fall asleep. So it costs the least when the house renews both lines in the same moment. An object that could sleep
  [isn't billed](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) while it waits, also in the seconds before it does.
- **Computing, 10 ms for each call:** a question from the house takes about 1 ms. The nightly backup takes about 2 ms for a small family and 21 ms with 10,000 more rows.
  Cloudflare allows going over [now and then](https://developers.cloudflare.com/workers/platform/limits/#cpu-time). Whether an object's alarm has that limit at all, its pages don't say clearly.
- **At a limit Cloudflare refuses every call until midnight UTC,** also what strangers have used up counts. For the house that is an outage like any other, and iPads get no new time. So [one rule at
  the domain](https://developers.cloudflare.com/waf/rate-limiting-rules/), which is free, has to stop whoever asks too often before the Worker counts it. The trial shows whether it does.
- **Storage and backups:** free up to 5 GB and 10 GB, but the storage for backups needs a payment card on the account. So does Access, [free up to 50 users](https://www.cloudflare.com/plans/zero-trust-services/).
- **If it doesn't fit:** the paid plan, $5 a month for the whole account. Ten families need it, and pay about $5 with the connection.

Plus a domain, roughly $10 a year (price not checked).

## Not confirmed

- Apple push from our own Worker, and Access's own second check on the free plan and in the iPhone sign-in sheet. The docs
  name no plan limit. Step 3 tests all of it.
- Anything on Cloudflare itself. Everything so far ran locally. On the free plan above all: whether the nightly backup may take longer than 10 ms, and
  whether requests that a rule at the domain refuses count.
- That an iPad keeps its app list and PIN when the update is installed over the old app.
- Which browser engine the wall screen has. Keeping the day offline depends on it. Step 1 checks it.
