# The server

A Cloudflare Worker and two kinds of Durable Objects, in Rust. Nothing is deployed yet. Why it is built this
way: [docs/cloudflare-plan.md](../docs/cloudflare-plan.md).

```text
crates/rules     Points and time: plain functions, no Cloudflare
crates/mcp       The protocol of Claude's own apps, as a copy: its first lines say of what
crates/api       The contract in Rust: types, limits, who may call what. src/generated is made by `cargo xtask gen`
crates/worker    The Worker (src/*.rs) and the household (src/household/*.rs)
crates/xtask     The generator
operator/        The way in for whoever runs the installation
local/           The world around it, for tests and `make dev`: made-up families, and stand-ins for services outside
test/            Tests against the built Worker
```

`make cloud` at the root checks all of it, as CI does. While you work: `npm run build`, then
`node --test --test-force-exit test/chores.test.mjs`. That needs Node 24, the Rust in `rust-toolchain.toml`,
`cargo install worker-build@0.9.0 --locked`, and `npm ci` once.
The build is a quick one, for the tests only (`local/build.mjs`): CI builds the Worker that would ship exactly as it ships.

`make dev` starts the app with two made-up families: open http://localhost:5173/signin and choose who you are, a
parent, the wall or a child. The first time it installs `worker-build` if that is missing, which takes a few minutes.
A browser is one person at a time, so take a private window for a second one. The web app reloads as you edit it. For
the server, stop it and start it again, which also makes the families anew.
`make dev WEB_PORT=5183 API_PORT=8797` runs a second one beside it. Safari doesn't take the cookies on localhost.

`test/workerd.test.mjs` starts the same code in plain [workerd](https://github.com/cloudflare/workerd), without Cloudflare, so that
running it at home stays possible. That isn't offered yet: sign-in, notifications and a way to move are missing there. A proxy
in front has to set `CF-Connecting-IP` itself and throw away what a browser sent under that name: the limits count by it.

## The path of a request

1. **Worker** (`front.rs`): host, path, other sites' pages, size. It turns what the caller shows into a *door*: the
   hash of a token, or a device's ID (`door.rs`).
2. **Directory** (`directory.rs`): which household that door leads to, and whether that household has started. It
   knows hashes and random IDs, no names. The Worker remembers an answer for a minute.
3. **Household** (`household/mod.rs`), one object per family with its own database. It decides everything again by
   itself: who is this, does the contract let them, is the child in the path one of theirs, was this
   `Idempotency-Key` used before. Then your handler runs, in one transaction with the recorded answer.
4. After the change is stored: live messages, the alarm for the next job, new and closed doors for the Directory.

The app's objects answer only calls signed by the app, each for one object and good for a minute. Every call goes through
`objects.rs`, which signs it and, at the other end, checks it. Tests ask an object with `world.object`, which signs like the app.

## Add an area

An area is a file in `src/household/`. `chores.rs` (what parents set up) and `today.rs` (what happens with it) are the
example. The shared files get one line each, in alphabetical order.

1. **Contract.** If something is missing there, add it in `api/src/` and run `make gen`.
2. **Tables.** `pub const STEPS: &[&str]` in your file, and a line in `AREAS`. Each text is one step and runs once in
   every household. A step that is on main never changes; add the next one behind it. Put what must always hold into
   the table (`CHECK`, `UNIQUE`, `REFERENCES`), as `points.rs` does.
3. **Handlers.** `read(&Look, &Caller, …Read)` and `change(&Change, &Caller, …Change)`, and a line in `read` and
   `change` in `mod.rs` for your tag. Take your operations out of `NOT_READY`. The input is already checked against
   the contract's limits.
   - A `Look` can only read. A `Change` can also write (`run`, `returning`), and all of it is stored or nothing is:
     return a refusal at any point.
   - The time is `look.now`, the same for the whole request. New IDs: `change.new_id()`.
   - Values go in as one JSON object and come out as one: `SELECT json_object('id', id) AS json … WHERE id = ?1->>'id'`.
     If the names are the contract's, the row is the contract's type.
   - An ID in the body, or one in the path that isn't a child's, is yours to check: `people::live_child`,
     `caller.may_act_for`, otherwise `not_found()`.
   - The rules decide (`crates/rules`): load the state, call the rule, store the state. Its refusals become answers with `?`.
4. **Points** only through `points::moved`. **The inbox:** a line in `inbox.rs` with your `waiting` and `decide`.
5. **Live messages.** `change.tell(Topic::Today, Some(child))`, for each topic whose data changed. The sockets sleep
   with the household; `live.rs` knows which wall may hear what. What is one parent's own goes
   through `change.tell_only`, to that parent's credentials. It isn't only for the screens: by the same topics the house
   hears that time was taken away ([the line of the house](#the-line-of-the-house)).
6. **Jobs.** `change.later(Kind::…, key, when)` has something done at that time; a line for the kind and one in `run`,
   in `jobs.rs`. A handler never waits: whatever asks the outside world is a job. It can run twice, so store what
   it has done. The exceptions are where somebody waits for the answer, `google.rs` and `help.rs`: they come from
   `Household::answer`, hold nothing while they wait, and then look at everything again. Rows with an end get a `clean`, called from `clean_up`. What a child did gets thinner with age in
   `thin.rs`: after 30 days only the day is left of a time (`day_only`), after a year no words. Nothing that is open, and
   nothing that keeps something from being paid twice, goes with it.
7. **Notifications.** `push::parents(change, What::…)` tells the parents, `push::child(change, child, ForChild::…)` a child
   on their own devices, and `push::device(change, id)` wakes a child's device without a word. All three only write a job.
   Apple can read what we send, so it names nobody and nothing. A parent's phone asks for the real words and the buttons
   before it shows them: `notices.rs` has them. A new kind goes into the test in `test/push.test.mjs` that looks for names.
   An `Asked` is sent only while its item is in the inbox. When one leaves it other than
   by a parent's answer, say `Answered`. News that is told only once and that a parent must not miss is an alarm (`is_alarm`):
   it waits for the end of a mute and for a parent's first phone, and `still_true` says when it has no use any more. What ends by itself, a phone's sign-in or an
   installed app, is told a week before and on the last day (`ending.rs`), in spite of a mute that lasts longer. `local/outside/apple.mjs` stands in for Apple in tests and keeps what was sent.
8. **Export.** A parent can download everything: a list in `export.rs` with your columns, or a line in
   `test/export.test.mjs` with the reason why one stays out.
9. **Import.** If families had the same in the app from before, it comes along: [What an area adds](#what-an-area-adds).
   Otherwise your tables go into the list in `test/import.test.mjs`, with the reason.
10. **Tests.** A file in `local/things/` that makes one of each of your things and says what a good request looks like.
   With it `test/access.test.mjs` asks each of your operations as everybody, from both families. Then
   `test/<area>.test.mjs` for what must hold: money, points, safety, time. `home.pass(seconds)` moves a family's clock.
11. **`make dev`.** What each made-up family should have to look at goes into `dev` in the same file in `local/things/`. A
   service that the Worker asks outside is played by a file in `local/outside/`, with its `address` and `answer(request)`;
   nothing else is reached, from the tests either. Both folders are read whole, so there is no list to add to.

An operation that is open to everybody (`x-actors: [public]`), such as pairing, has no household yet. It starts in
`Public` in `front.rs`, which asks the Directory and then a household, with a `Call` of its own. An address outside
`/api` that isn't a page of the app, such as the link that opens a child's page, gets a line in `answer` in `lib.rs`,
and one in `web/vite.config.ts` for `make dev`.

Two things that the wall and a child's page rely on: a 401 means that this credential is over, and nothing else (they
delete what they have saved), and a command sent again later, also with a child's new session, gets its first answer.

## Never

- Log, or put into an error, anything a person wrote. The log has one line per request and places in the code.
  Clippy refuses the console and other ways around `runtime.rs`, `objects.rs` and `settings.rs`.
- `await` between reading something and storing what follows from it. Other requests run in between.
- Let a household rely on the Worker or the Directory for what somebody may do. They only find the way. The one
  thing the Worker checks for it is a sign-in, against Access (`access_token.rs`).
- Store a token, or a secret as text. Tokens are made by `credentials::issue` and stored as a hash. What has to be
  read again, such as a calendar link, is stored as `change.seal("calendar")?.close_text(&row_id, &link)?` gives it.
- Put anything behind the feature `local` that a real household could need, or reach it from a request.

## Putting it online for the first time

The owner does this by hand, in a Cloudflare account that only OpenCozy uses, with one script. `first/up.mjs` asks for a key that
ends the next day and does the rest step by step: Access, the storage, the secrets, the Worker, its address, the family and its
first backup. It checks each step, and after a failure the same command goes on from there.

1. `node cloud/first/prepare.mjs <folder>` builds everything from a commit without changes and puts it into that folder. The Mac on
   which the script runs needs only Node and `cloudflared`.
2. If the house already knows some of the children by a fixed ID, `ids.json` goes into the folder: `{"name in lower case": "<uuid>"}`. It
   is private, so it is never in Git, and the script deletes it once the family is there.
3. In the folder: `node up.mjs`. Later also with `backup`, `apple` (Apple's key), `again` (a newer version), `move` (another
   address) or `away` (all of it goes).

**Another address:** `move` keeps the family, the keys and the rule at Access. The old address works until the new one leads to the
Worker, and is guarded until it is gone; `move` with the old address goes back. Parents sign in again, and every iPad and wall screen
is paired again, because each keeps the address that it was paired at. Whatever else knows the address is changed by hand: the
house's settings (its keys stay) and the return address of Google's client for calendars.

`test/first.test.mjs` runs the script against a made-up account (`local/up/`).

## The secrets

Each is set with `npx wrangler secret put <name>` in `cloud/`. Cloudflare never shows one again, so keep a copy of the first
three outside Cloudflare. [When the whole account is gone](#when-the-account-is-gone), `SEAL_KEY` is what everything
depends on.

| Secret | What it is | Without it, or when it is lost |
| --- | --- | --- |
| `ADDRESS_KEY` | The key under which the Directory knows parents' addresses: 32 random bytes | Nobody can sign in. With a new one, every parent's door has to be found again |
| `SEAL_KEY` | Encrypts calendar links, push addresses, families' AI keys and backups: 32 random bytes in base64 | All of that is lost for good, the backups too |
| `OBJECT_KEY` | Signs every call to the app's objects: 32 random bytes in base64 | Nothing works, but nothing is lost: set a new one. [The operator](#the-operator) needs it too |
| `APNS_KEY` | Apple's key for notifications, the text of the .p8 file | No notifications |
| `GOOGLE_CLIENT_SECRET` | [Our client at Google](#google-calendars) | No Google calendars |
| `AI_KEY` | A key at Anthropic, only if [this server pays for AI help](#ai-help) | Families need a key of their own |

`openssl rand -base64 32` makes an `OBJECT_KEY` or a `SEAL_KEY`. A new `OBJECT_KEY` takes a moment to arrive everywhere, and
until then some requests fail.

## What Access has to be set to

Signing in relies on these settings in Cloudflare Access, and the Worker can't see whether they are right:

- **An application for one path**, `/signin` on the app's own host. Its audience tag is `ACCESS_AUDIENCE`, the team's name
  `ACCESS_TEAM` (`wrangler.jsonc`).
- **Session duration: the shortest, "immediate timeout".** With a longer one Access sends the token it made before. The
  Worker takes only one that is at most two minutes old and that it hasn't seen, so signing in a second time fails, and
  with it everything that asks for a fresh sign-in.
- **A second check at every login** (Face ID, a fingerprint or a security key), and the shortest global session. Without
  it Access may make a new token without asking anybody, and then a fresh sign-in shows only that the browser is the same.
- **Exact addresses** in the policy, one per parent. Never everybody with a Google account.

Try them after each change: sign in, sign in again within two minutes, and again after five. Each time it has to work and
to ask for the second check. This comes from Cloudflare's documentation and hasn't been tried on a real account yet.

[The operator](#before-the-first-run) has an application of its own there, with other settings.

## The operator

Whoever runs the installation makes families, starts them, and brings back backups. No request from outside leads to any
of that (`household/operator.rs`), and the app has no key for it. The way in is there only while it is used:

```text
$ cd cloud && node operator/ask.mjs
Ready.
new @/somewhere/private/family.json
The new object is 6f…
200 {"household":"…","parents":["…"],"children":["…"]}
```

`ask.mjs` deploys `operator/worker.js`, a second Worker that binds to the app's objects, asks it one question per line,
and deletes it at the end, also after an error or Ctrl-C. Cloudflare Access stands in front of that Worker's address. So
before `Ready.` a browser window opens, where the operator has five minutes to sign in, as parents do. The Worker checks
Access's token itself (`operator/access.js`): it answers one address, in a token made for this Worker at most 30 minutes
ago. So a policy that is too wide lets nobody else in, and without Access nobody gets in at all. It refuses everybody 30
minutes after it was deployed. If one is left from an earlier time, the next run deletes it first.

It needs these settings in its environment, and says so before it deploys anything:

| Setting | |
| --- | --- |
| `OBJECT_KEY` | The same as [the app's](#the-secrets), because the objects answer only what is signed with it |
| `ACCESS_TEAM` | The same as [the app's](#what-access-has-to-be-set-to) |
| `OPERATOR_AUDIENCE` | The audience tag of the operator's own application at Access |
| `OPERATOR_EMAIL` | The address with which the operator signs in there |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | A token for this one account that may make and delete Workers, and read R2 |

[Only an admin of all Workers](https://developers.cloudflare.com/workers/authorization/) may do what the last one does, so
that token reaches everything in the account. Make it for the day, let it end by itself, and run this only on the computer
that releases the app. What the second Worker needs of the rest it gets as secrets, and they go with it at the end.

### Before the first run

1. Install `cloudflared`, Cloudflare's program for signing in from the command line: `brew install cloudflared` on a Mac.
2. The account needs a workers.dev subdomain. The Worker's address is `opencozy-operator.<subdomain>.workers.dev`.
3. **The second check** (Face ID, a fingerprint or a security key): turn it on at Access, and enroll the operator's in the App
   Launcher, at `<team>.cloudflareaccess.com`, if there is none yet. The App Launcher is off at first: turn it on for exact
   addresses only. Do this before the rest, because for the first one the Google sign-in is enough.
4. At Access, make a self-hosted application of its own for exactly that hostname, with no path. Don't add the hostname to
   the app's application instead: then a sign-in to the app would count here too. It stays there, also while there is no
   Worker. Don't use the "Access" tab of the Worker itself: that rule is for one Worker, and each run makes a new one.
5. Its only policy allows one address, the operator's. No bypass, no public path and no service token. It asks for the
   second check, as the app does.
6. **Session duration: 30 minutes.** That is as long as the Worker answers, and it refuses a token that is older. The
   shortest, which the app has, is too short here: every question brings the same token. If Access hands out the token of
   an earlier run again, this one ends sooner, and says so.
7. Leave **Managed OAuth** off. With it Access answers a program with a 401 and not with its login page, which `ask.mjs`
   waits for. Leave the binding cookie off too: it is for browsers only.
8. Its audience tag is `OPERATOR_AUDIENCE`.

`cloudflared` gets a folder of its own for each run, which goes at the end with the tokens in it. If the computer stops in the
middle of a run, delete `opencozy-operator-*` in the temporary folder (`$TMPDIR` on a Mac).

If it says that Access doesn't stand in front of the Worker, or that the Worker doesn't let you in, one of these isn't
right. All of this comes from Cloudflare's documentation and from `cloudflared` itself, and hasn't been tried on a real
account yet.

### What it can be asked

| Line | |
| --- | --- |
| `families`, `backups` | What there is, and in which object. No names |
| `new {"Make": …}` | A new family, not started. It has a `name`, a `zone` (`America/New_York`), `parents` (each a `name` and an `email`) and `children` (each a `name`, and if they had one in the app from before, that `id`; also a `color`) |
| `<object> try-import @…`, `<object> import @…` | [The import](#the-import) |
| `<object> {"Started": true}` | Its apps use this server from now on. With `false` they go back to the one from before; the Worker takes up to a minute to notice, so start that one after it. The house's line closes at once |
| `<object> {"AddParent": …}` | One more parent, with a `name` and an `email` |
| `<object> "Who"` | Which family is in it, and from which backup |
| `<object> "BackUp"`, `new {"Restore": …}`, `<object> {"TakeOver": …}`, `<object> "OpenDoors"` | [Backups](#backups) |
| `<object> "Holds"`, `<object> {"Erase": …}` | [Erasing a copy](#erasing-a-copy) |

- `@` and a path instead of the question reads it from a file. Real names belong there, and the file outside of every Git
  repository; the script refuses it otherwise.
- `import`, `AddParent`, `Restore`, `TakeOver` and `{"Started": false}` say which family and which backup they are about,
  and want the family's ID on the next line.
- When the lines come from a file or a program, the first refusal ends it.
- When `Make` stops halfway, ask the same again at the object that it had named. It goes on, with the same ID.
- Later parents are added in the app (`household/adults.rs`). `AddParent` is for when no parent can sign in any more. The
  others get a notification about it. Whoever is new can remove the account that is lost, in the app.
- Access has a list of addresses of its own, so a later parent's goes in there too.

## The import

For a family that had the app from before. [The operator](#the-operator) fills their household with a file of what they
had there, and all of it is kept or nothing (`household/import.rs`).

1. Make the family, its children with their old IDs: from `family.json`, out of an earlier backup. Something nearly always
   waits in that one, so the tool needs `--leave-waiting` there. That is fine, because only this file of it is used.
   Parents sign in, walls and devices are paired, and the house gets its keys. Until it has started, those keys hear only
   `not_started`, which shows that they are good. Nothing else works yet.
2. In the app from before, parents answer what waits for them, and give each one-time chore that isn't done yet a date
   after this day. Stop it when no time runs. Then make a backup of it, and [the files](#the-backup-from-before) from
   that, and go on the same day. Never start it again while this one says "started".
   Compare the new `family.json` with the one from step 1. If they differ, stop: the family here was made from the first.
3. `<object> "BackUp"`. This one is the way to a second try: it has the family without the data.
4. `<object> try-import @/somewhere/private/move.jsonl` says how it would go, and keeps nothing. Then the same with `import`.
5. `<object> {"Started": true}`, and right after it `<object> "BackUp"`. Until the next night the newest backup, also
   [the house's](#the-copy-at-home), would otherwise be the one from before the import.

It answers how many lines of each kind it took, and `match`: every child has the points, the iPad seconds and the TV
seconds of the file's last line. If not, it says `no match` and for how many children. A line that it refuses it calls
by its number. It never says what is in it.

**To practice,** stop after step 4 and compare what every child has with `report.txt`. Then the copy is wiped: `Restore`
the backup of step 3 into a new object, `TakeOver` there, and [erase](#erasing-a-copy) the one with the import.

The next day is then the household's first. Nothing dated earlier can be ticked, approved or paid here, late or not,
because it may have been paid there. A parent can still take back what was. What a learning app sends has no date, only
an ID, and the IDs that were paid come along. So one that is sent again isn't paid again, and a new one counts at once.

### The way back

The app from before stays ready for a while. To go back to it: `<object> {"Started": false}`, wait a minute, and start that
one. It knows nothing of what happened here, so a parent enters it there by hand, from "Changed since the switch"
(`/since-switch`, `household/since_switch.rs`): what each child brought along and has now, what was done and is paid
already, and everything that still waits, however old it is. The page works also while this server says "not started". It
can't work while this server doesn't answer at all, so whoever sees trouble coming opens it first.

### The backup from before

`operator/old.mjs` reads it on your machine, without a network, and writes what `Make` and `import` take:

```text
$ cd cloud && node operator/old.mjs /somewhere/private/backup.sql "2026-03-09 20:15" /somewhere/private/move
```

- The backup is what `pg_dump` writes as plain text. From another format: `pg_restore -f backup.sql backup.dump`.
- The time is when it was made. By that it knows what still ran, so with a wrong one it can miss iPad time that a child
  still had. It refuses one that is later than now, or earlier than the newest thing in the backup. It shows both, and
  when the last iPad time ends: check them.
- What waits for a parent, and time that runs, doesn't come along. It counts those first and writes nothing. It is better
  to settle them in the old app and make a new backup. `--leave-waiting` goes on without them.
- One-time chores for the day of the move or earlier that aren't paid are among those. In both apps they stay on the
  wall until somebody does them, but here nothing dated before the first day counts, so the wall doesn't show them. Give
  them a later date in the old app, or go on and do it here: `report.txt` names them, and "Chores" has them as missed.
- What else stays behind has a line with its count, such as who watched a TV when. None of that holds points or time.
- The new folder gets `family.json`, `move.jsonl` and `report.txt`, which only you can read. In the report is what every
  child has, to compare with the old app, and which TV gets which number, for the house. The screen shows only counts.
- It stops at a table or a column that it doesn't know, or when the old app's tables are at another step.
- Neither the backup nor the folder can be in a Git repository. Delete them when the move is done.

### The file

JSON, one object per line, `{"<kind>": {…}}`, at most 16 MB: that is some 25,000 finished chores. A line comes after
those that it names. A kind or a field that isn't here is refused, so nothing gets lost without a word. Times are UTC
(`2026-03-09T12:00:00Z`) and never later than now, days are `2026-03-09`, IDs are the old ones, and what there isn't is
`null`. `archived` is a time, but for rules and recipes just `true` or `false`.

| Kind | |
| --- | --- |
| `move` | The first line: `format`, which is 1 |
| `parent` | `id`, any text, and `email`. In `by` below the `id` says who decided. If no parent here has the address, `by` stays empty, and the answer counts those |
| `lockMessage` | What a locked iPad says: just the text |
| `blockedSites` | `gamePortals`, always blocked, and `games`, blocked while no iPad time runs: the names, as in the contract |
| `child` | `id`, `created`, `archived`. The child has to be in the household |
| `hours` | `child`, `schoolNights` and `weekends`, each `["15:00", "19:00"]` |
| `reward` | `id`, `title`, `cost`, `target` (`ipad` or `tv`) and `minutes` for screen time, `created`, `archived`, `version` |
| `redemption` | `id`, `reward`, `child`, `title`, `cost`, `target`, `minutes`, `at`, `fulfilled`, `cancelled`, `version`. One of the two times has to be there: what still waits doesn't come along |
| `task` | `id`, `kind` (`chore` or `routine`), `child`, `title`, `points`, `days` (Sunday 1, Monday 2, Tuesday 4, up to Saturday 64, added together) or 0 and a `date`, `steps` (`id`, `title`), `created`, `archived`, `version` |
| `day` | A task on one day: `task`, `day`, `child`, `points`, `ticked` (steps), `reason` if it was sent back, and `finishes`: `id`, `title`, `points`, `at`, `approved`, `decided`, `by`. A `finish` that was approved has the ID of its points |
| `entry` | A change of points, oldest first: `id`, `child`, `kind` (`award`, `reversal`, `spend`, `refund`), `points` (below 0 for a reversal and a spend), `for` (`{"day": {"task": …, "day": …}}`, `{"redemption": …}` or `{"learningAward": …}`), `title`, `by`, `at`. Each has to be what `rules::points` would make of it |
| `awardRule` | What an activity in a learning app is worth, also an archived one: `id`, `activity`, `points`, `dailyLimit`, `archived`, `version` |
| `learningLink` | `child`, `provider`, `account`, `at` |
| `learningAward` | What was paid for something done there, also if it was taken back: `id`, `event` (the app's ID for it, a UUID), `child`, `rule`, `ruleVersion`, `points`, `day`, `provider`, `account`, `activity` |
| `time` | Banked time: `child`, `screen` (`ipad` or `tv`), `seconds`. It arrives as a gift from nobody |
| `recipe` | `id`, `title`, `servings`, `ingredients`, `steps`, `archived`, `version` |
| `meal` | `id`, `date`, `slot`, `recipe`, `version` |
| `tv` | `id`, `number` (the house calls it `tv-` and this: from 1, in the order they were made), `name`, `room`, `hours` when it is simply online, as in the contract, `created` |
| `view` | `id`, `name`, `cards` as in the contract, `version` |
| `totals` | The last line, a list with every child of the household once: `child`, `points`, `ipad`, `tv` |

### What an area adds

A kind of line in `Line` and what `Import::line` does with it, your tables in `FILLED`, and a row above. Points only
through `points::bring`, time only through `bank::changed`. `test/import.test.mjs` asks about every table that is neither
filled nor in its list. Points for something else need another `Source`, and a check in `nothing_is_loose`. A refusal's
words can't quote what is in the file.

## Backups

`household/backup.rs` writes one each night at 3 AM, on the family's clock: every table, as it finds them in the
database, so yours is in it without a word from you. It holds only `TEXT` and `INTEGER` columns, exactly; with any other
it fails. It is sealed with `SEAL_KEY` and lies in R2 as `<household>/<time>`. After 30 days it goes. When none has worked
for two nights, the parents hear of it, once. What counts is when the last one worked, so it doesn't matter whether the
next one failed, crashed or never began.

`household/restore.rs` brings one back. [The operator](#the-operator) asks:

1. `<object> "BackUp"`, at the one that has the family, if it still answers: what came after the last backup is lost
   otherwise.
2. `new {"Restore": "<household>/<time>"}`. The new object takes all of the file or nothing, reads it again
   from its tables, and answers how many rows it has. Nobody can ask it yet.
3. `<object> {"TakeOver": {"lost": false, "parents": []}}`, at the new one. The old object stops, and then the Directory
   sends everybody to the new one. If it fails, ask again; if it refuses, the family stays where it is. With `lost` it goes on
   although the old one doesn't answer. Then ask it for `"BackUp"`, or the newest one is from before until the next night.
4. When all is well at the new one, [erase](#erasing-a-copy) the old one. After a practice of only steps 1 and 2, erase
   the new one.

- An object that has stopped closes its sockets and refuses everything (503 `moved`), and the Worker asks the Directory
  again. The operator's `BackUp`, `OpenDoors` and `Started` are refused there too: they would tell of the old copy. It
  keeps its data until it is erased, and `TakeOver` at that one is the way back, also when step 3 stopped halfway.
- Before an object does its jobs, it asks the Directory whether the family is still there, and stops if not. So one that
  was lost and wakes up later doesn't back up its old copy, or send anything. It stops as well when it tells the
  Directory about a door, which believes only the object that has the family. When the Directory doesn't answer within
  ten seconds, the other jobs go on, but the nightly backup waits and is tried again: an old copy would be the newest
  backup. For up to a minute the Worker may still send somebody there, and what they change is lost.
- Codes that open something once don't come back. If your area has any, add a line in `still_open`.
- Whoever was removed since the backup stays out: a parent, a phone, a wall, a child's device, a key. Whoever came since
  has to sign in or pair again. A parent whose address was changed since is out too, unless their ID is in `parents`. It
  refuses to leave a family without a parent.
- All else is as it was that night. A child who was archived since is there again, and a device that was given to another
  child is back with the one from before, and works. So look at both afterwards.
- The bucket gets a rule, once, so that nobody can delete a backup in its first 14 days:
  `wrangler r2 bucket lock add opencozy-backups two-weeks "" --retention-days 14`.
- `SEAL_KEY` isn't in the backups. Without it they are worth nothing, so it has to be kept somewhere else too.

### The copy at home

All of those lie in the same account as the app. So the house fetches a copy each night (`household/house_copy.rs`), with a
key that has the permission `backup:copy` and is for all children. A parent makes it under "Connections". It gets two things:

- `GET /api/house/backup`: the newest backup, sealed, as it lies in R2. `X-OpenCozy-Backup` is its name, and it opens
  under that name only, so the house keeps both. `X-OpenCozy-Backup-Time` says when it was made. A file shorter than
  `Content-Length` was cut off.
- `GET /api/house/totals`: what each child has right now, what they are owed, and the change since the family moved here, as
  a text that tells a parent what to enter in another app. No names: a child is a letter and a color. It is children's data
  all the same, so whoever keeps it encrypts it first.

Once a newer copy is there, the house throws away those older than 30 days, as this server does with its own: by then what a
family deleted has to be gone from every backup. The newest one stays, however old it is.

Each key may ask six times a minute (`COPIES` in `wrangler.jsonc`). Before the family has started here, and after it went
back, both say `not_started`. So the house keeps the last copy from when this server counted, and none of a try-out.

### When the account is gone

What it takes is a file from home with its name, and `SEAL_KEY`. `ADDRESS_KEY` and `OBJECT_KEY` can be new ones, because
`TakeOver` tells the new Directory about every door. Keep `SEAL_KEY` and `ADDRESS_KEY` outside Cloudflare all the same:
the old `ADDRESS_KEY` saves the walls from counting as being on a new network.

1. Deploy to the new account as the first time: fill in `HOST`, the domain under `routes` and Access's `vars`, and make the
   bucket, as `wrangler.jsonc` says; set the [secrets](#the-secrets) and [Access](#what-access-has-to-be-set-to); build the web
   app into `web/dist` (`pnpm --dir web build` at the root). With the same `HOST`, walls, devices and keys go on as before.
   With another one they have to be paired again.
2. Put the file into the bucket under its name, `<household>/<time>`:
   `npx wrangler r2 object put "opencozy-backups/<household>/<time>" --file <file> --remote`.
3. [The operator](#the-operator) asks `new {"Restore": "<household>/<time>"}`, and then at that object
   `{"TakeOver": {"lost": true, "parents": []}}`. The family is there, and has started. `"BackUp"` right after it.

What came after that night is lost. Whoever was removed since is in again, because nobody can tell any more: look at
"Connections", the walls, the devices and the parents. `test/house_copy.test.mjs` does these steps with a made-up family.

### Erasing a copy

An object that a family has left, or that was only filled for practice, keeps everything until it is erased:

1. `<object> "Holds"` shows the family's name, how many children there are, when somebody last did something in it and
   from which backup it was filled, and the last two of the home, which would stay. It changes nothing. `CAREFUL` says that
   this one may have something that the home hasn't. An import doesn't show in the time.
2. Below it is the line that erases it, if the home answers: `<object> {"Erase": {"object": "<object>", "rest": "…"}}`.
   `rest` is another one each time that an object goes to rest, so a line from before is refused. All that is stored
   there goes, its alarm too, and nothing here can bring it back. The answer is `{"empty":true}`, also the second time.

- It goes only while it rests, the Directory names another object as the family's home, and that one says itself that it
  has the family and is awake. If one of them doesn't answer, nothing goes: this may be all there is.
- One that was given up as lost isn't resting yet when it comes back. It stops by itself with its next job, at the latest
  that night.
- Once you have asked for `Erase`, count on no way back to that object, also if it answered with an error. Asking again
  finishes it.
- The Directory remembers the ID, so no family can ever be in that object again, also if a `TakeOver` was on its way. Asked
  for anything later, it has no family, and stores nothing. A `Restore` always goes into a new one.
- **The backups in R2 are something else, and stay.** The family's home throws each away 30 days after it was made, and
  nobody can delete one in its first 14. Cloudflare can also take a database back up to 30 days, and doesn't say whether
  that ends when it is erased.

### When the Directory is lost or wrong

Nobody finds their family without it, and it isn't in the backups. All it knows can be told again by the households:

- **Doors are missing:** `"OpenDoors"` at an object sends all of its doors again. A door too many does no harm, because
  the household checks for itself who comes in.
- **It is gone:** `{"TakeOver": {"lost": true, "parents": []}}` at each object that has a family. If that is gone too,
  restore a backup into a new one first. The Directory then learns the family and all of its doors; nobody can tell who was
  removed since that backup. It counts as started; before the move, say `{"Started": false}` at once. `backups` says which
  object a family was in when each was made.
- **Rewinding it:** Cloudflare can take an object's database back to any moment of the last 30 days, but only from its own
  code (`getBookmarkForTime`, `onNextSessionRestoreBookmark`), and we have none for that. Because of the two above we don't
  need it. If it is ever done: the doors opened since are missing, and a family that moved since is sent to the object it
  left. So ask for `"OpenDoors"` at each object, and then for `TakeOver` at those that had moved, with `lost` if the one
  they left was erased.

## The line of the house

The house has to know which TVs may be online and whose games may pass. It can ask every few seconds, or keep one
WebSocket open and hear it the moment it changes: `GET /api/house/line`, `household/line.rs`. What both sides say, and how
long the house may go by the last thing it heard, is in the contract under `openHouseLine`.

- **It gives what asking would give at that moment.** It is the same code (`house.rs`), worked out anew for every state, for
  a key that is looked up again. Only `renew` is noted as the house asking.
- **Whatever can take time away tells its topic:** `Tv`, `Children` or `Household` for TVs, `Today` or `Children` for
  games. That goes for a parent's tap and for a job. `Household::settle` tells the line before anything waits.
- **In doubt it closes without a word.** The house then counts down what it heard last, five minutes at most, and asks at
  once. A line that is closed here counts for nothing, whatever its other end still sends.
- **It sleeps with the household.** What has to outlast that is kept with the socket: the door of its key, and two times.
- **Whether the family is still here** only the Directory knows, for example after an object was given up as lost. The
  household asks it when a line opens, and again with every second `renew`. A family that rests, moves or goes back to
  the server from before closes its lines at once.
- **One for each key, and 8 for a household.**

In `make dev` the made-up houses stay on one (`local/house.mjs`), and the terminal says which TVs are online.

## Google calendars

A parent connects a Google account on Google's own page, and `google.rs` then reads its calendars. For that the
installation needs a client of its own at Google. It isn't the one that Cloudflare Access signs parents in with.

1. At https://console.cloud.google.com make a project, and turn on the **Google Calendar API** in it.
2. Under **Google Auth Platform**, set the audience to **External** and publish the app. While it is in testing, Google
   ends each permission after seven days. It needs no review for a family: Google shows a warning, and **Advanced** leads
   past it.
3. There, under **Data access**, add the scopes `calendar.readonly`, `openid` and `userinfo.email`, and nothing more.
4. Under **Clients**, make a client of the type **Web application** with this one redirect address, where `HOST` is the
   setting of that name: `https://HOST/api/calendar/google/callback`.
5. Set `GOOGLE_CLIENT_ID`, and the secret with `npx wrangler secret put GOOGLE_CLIENT_SECRET`.

Until then the calendars screen doesn't offer Google. A new client means that every account has to be connected again.

## AI help

A parent asks a question about the family's day, and an AI service that a parent chose answers. `household/help.rs` has
the rules, `household/help_family.rs` everything that the service sees, `household/help.txt` what it is told, and `ai.rs`
talks to it. It is off until all of this is true, and without it nothing is sent:

- This server has it: `AI_HELP` is `on` in `wrangler.jsonc`. As shipped it is empty.
- A parent has set it up, with a key of the family's own. Or this server pays: `AI_SERVICE` is `anthropic`, `AI_MODEL` a
  model's name, and the secret `AI_KEY` is set. No family's use is limited in money then, only in questions, 200 a month at
  most, so set a limit at Anthropic too.
- Every parent has said yes to these terms (`TERMS`), to this service and to who pays. After a change of any of them
  everybody is asked again. One no, or a new parent, turns it off for all.

**What is sent.** First the question, the day, and the parent's last three questions with their answers. The service says
which parts it needs to see, and gets only those:

| Part | What is in it |
| --- | --- |
| `day` | The chores and routines of one day, whose they are and whether they are done |
| `calendar` | Titles, times, all day or not, and which children it is for, 31 days at most. A private event has no title. A calendar that isn't shown on the wall (`showOnDisplay`) is left out, and nothing says so |
| `meals` | What is planned and its note, four weeks at most |
| `points` | Each child's points, and the rewards with their prices |

Of a child it sees the first name and a code (`c1`). It never sees a place, a note or a guest of an event, the names
of calendars, screen time, TVs, addresses, the family's name or an ID of ours. What people wrote into a title is sent as
they wrote it. A request has at most 24 KB, and says how much was left out. **Something new in `help_family.rs` is one more
thing that leaves this server:** change the words that parents say yes to (`start.tsx` and `terms.ts` in
`web/src/routes/help/`), and raise both numbers, `TERMS` in `terms.ts` and in `help.rs`. A test fails when they differ. A page
that is still open with the old words can't say yes, only no.

**To whom.** A key is sealed for one service at one address, and no redirect is followed. Whichever service it is also learns
the name of this app's domain: Cloudflare writes it into
[a header of its own, `CF-Worker`](https://developers.cloudflare.com/fundamentals/reference/http-headers/).

- **Anthropic** keeps what is sent for about 30 days ([Opus 5.6 at least that long](https://support.claude.com/en/articles/15425695)),
  what its safety checks flag for up to two years, and may not train on it.
- **OpenAI** keeps it for up to 30 days and doesn't [train on it by default](https://developers.openai.com/api/docs/guides/your-data).
  Every request says `store: false`. It asks for approved zero data retention before it gets
  [personal data of children under 13](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance), so a
  parent has to confirm that for the account, and this server never pays there.
- **A `compatible` service** is any that speaks like OpenAI, at a public https address (the rule of `feed.rs`). What it
  keeps is between the family and that service.
- **Google isn't offered**, and its addresses are refused: its terms don't allow [the Gemini API in an app that people under
  18 are likely to use](https://ai.google.dev/gemini-api/terms).

**What it can do.** Nothing. The service gets no tools and nothing that opens this app, and its answer is shown as plain text. A meal
or a chore that it suggests is checked and stored, and added only when a parent taps: **Add** for one, or **Add all** for
everything in the list that isn't added yet, with a single tap. The rules are those for one that a parent types.

**What stays.** Questions and answers are sealed, only the parent who asked sees them, and after 24 hours they are deleted. At
once, when the key or that parent is removed, when their sign-in address changes, or when they say no. A new address is
also a parent who hasn't said yes yet. A backup leaves them out. It has the key, sealed, but after a restore AI help
has to be set up again and everybody asked again. Cloudflare can take an object's database back for 30 days, with what was
deleted since, still sealed. The numbers of questions and tokens stay until the month is over, because the limits rest on them:
one question at a time and 30 a day for each parent, and for the family what a parent has set for a month.

The cost that parents see comes from the list prices in `ai.rs`, by a model's name. Look at them when a model is added or a price
changes. A model that isn't in the list still works, without a cost. The page says "at least", because a request that ran out
of time can't be counted. One request counts for 100,000 tokens in and out at most, whatever the service says.

`local/outside/ai.mjs` plays the services in tests and in `make dev`: it takes any key that begins with `made-up-`, and is
no AI. In `make dev` Maple House has it set up, and Harbor House can be. No real service has been asked yet.

## A parent's own Claude

The other way round: a parent adds this app to their own Claude as a connector, with the address `/mcp`, and asks there.
`connector.rs` takes the messages, `household/claude.rs` has the yes and the limits, `household/claude_tools.rs` everything that
Claude can see, and `household/claude_proposals.rs` what it proposes. It needs no AI help and no key. It is off until:

- This server has an application for it at Access, `ACCESS_CLAUDE_AUDIENCE` in `wrangler.jsonc`. As shipped it is empty, and then
  `/mcp` is a 404 and the pages don't show any of this.
- Every parent has said yes to these terms (`TERMS`), another yes than for AI help. It is looked at with every message. One no, or a
  new parent, turns it off for all, and a no deletes what waits.

**Who it is:** Access signs in whoever connects Claude, and adds its token to each message. The address in it finds the parent, as
at `/signin`. The tokens of the two applications open nothing of each other, and no key made here opens `/mcp`.
Somebody who is no parent here gets a 403, because a 401 would make Claude ask them to sign in again and again. A message with an
`Origin` comes from a web page and is refused.

**What it sees** are the parts of AI help, from the same code, and `time`: each child's saved minutes for the iPad and for TV, what
runs until when, and their allowed hours. Never the name of a parent, a device, a TV or a room. What Claude read stays in that
parent's chats, and we can't delete it there. **Something new that a tool answers is one more thing that leaves this server:** change the
words that parents say yes to, and raise both numbers, `TERMS` in `web/src/routes/claude/terms.ts` and in `claude.rs`.

**What it can do** is propose meals and chores. A proposal is a row of its own and changes nothing. Each entry becomes a meal or a
chore only when a parent adds it in the app, and then everything is looked at once more: the slot is still empty, the child is still
there, the day isn't over, and there is no such chore yet. At most five wait, for seven days.

**Limits:** 60 messages a minute and 600 an hour for each parent, 30 proposals an hour, 64 KB for a message, 48 KB of the family in
an answer, and a million rows a day for each family: Cloudflare's free plan reads five million a day for the whole account. The log
has the tool's name, how it went, the time and the sizes. A backup has none of this, and a restore asks everybody again.

**What these limits don't stop:** a message that is refused still costs a request to the Worker, and one to an object once Access's
token was good. So a Claude that is stuck in a loop and asks 1.2 times a second all day uses up the 100,000 requests a day that the
free plan has for the whole account, and then the app is out until midnight UTC. Only a rate limit at Cloudflare, in front of
`/mcp`, can hold that back (below). The free plan also has 100,000 rows written a day. Each message that counts takes at least one
of them, which alone is up to 14,400 a day for each parent; one over a limit takes none.

**What the owner sets at Cloudflare one day.** This comes from Cloudflare's and Claude's documentation, and **none of it has been
tried**:

1. In Access a second application for the path `/mcp` on the app's own host, with the same exact addresses as the first, and with
   **managed OAuth** on. Claude then finds the sign-in by itself.
2. Who may be sent back to: `https://claude.ai/api/mcp/auth_callback` for Claude on the web and the phone, and the addresses of this
   computer (localhost and loopback) for Claude Code.
3. An access token lasts 15 minutes, and the sign-in is renewed for up to 14 days.
4. A rate limit for `/mcp`, before the next step turns it on. The free plan has
   [one rule](https://developers.cloudflare.com/waf/rate-limiting-rules/#availability) for the whole domain, so the one that the app has
   already ([Cost](../docs/cloudflare-plan.md#cost)) has to cover `/mcp` too. It counts for 10 seconds and then blocks for 10: with 10
   messages in 10 seconds, the loop from above comes to about 47,000 a day.
5. That application's audience tag as `ACCESS_CLAUDE_AUDIENCE`. If it is the same as `ACCESS_AUDIENCE`, `/mcp` stays closed.

This comes after the app is online. `first/up.mjs` stops when it finds another application on the same host, also for `move`: remove
this one first, and make it again for the new address.

Not known before then: whether Access shows Claude the way to the sign-in (`/.well-known/oauth-authorization-server`) when its
application covers only `/mcp`. This Worker answers 404 under `/.well-known/`. And whether Claude on the web and the phone gets
through: there are reports that it doesn't, while Claude Code does.

In `make dev` Maple House has it on. There a parent's address is the token:
`claude mcp add --transport http cozy http://localhost:5173/mcp --header "Authorization: Bearer olive@example.test"`.
