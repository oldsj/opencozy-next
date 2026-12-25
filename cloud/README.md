# The server

A Cloudflare Worker and two kinds of Durable Objects, in Rust. Nothing is deployed yet. Why it is built this
way: [docs/cloudflare-plan.md](../docs/cloudflare-plan.md).

```text
crates/rules     Points and time: plain functions, no Cloudflare
crates/api       The contract in Rust: types, limits, who may call what. src/generated is made by `cargo xtask gen`
crates/worker    The Worker (src/*.rs) and the household (src/household/*.rs)
crates/xtask     The generator
local/           The world around it, for tests and `make dev`: made-up families, and stand-ins for services outside
test/            Tests against the built Worker
```

`make cloud` at the root checks all of it, as CI does. While you work: `npm run build`, then
`node --test --test-force-exit test/chores.test.mjs`. That needs Node 24, the Rust in `rust-toolchain.toml`,
`cargo install worker-build@0.9.0 --locked`, and `npm ci` once.

`make dev` starts the app with two made-up families: open http://localhost:5173/signin and choose who you are, a
parent, the wall or a child. The first time it installs `worker-build` if that is missing, which takes a few minutes.
A browser is one person at a time, so take a private window for a second one. The web app reloads as you edit it. For
the server, stop it and start it again, which also makes the families anew.
`make dev WEB_PORT=5183 API_PORT=8797` runs a second one beside it. Safari doesn't take the cookies on localhost.

## The path of a request

1. **Worker** (`front.rs`): host, path, other sites' pages, size. It turns what the caller shows into a *door*: the
   hash of a token, or a device's ID (`door.rs`).
2. **Directory** (`directory.rs`): which household that door leads to, and whether that household has started. It
   knows hashes and random IDs, no names. The Worker remembers an answer for a minute.
3. **Household** (`household/mod.rs`), one object per family with its own database. It decides everything again by
   itself: who is this, does the contract let them, is the child in the path one of theirs, was this
   `Idempotency-Key` used before. Then your handler runs, in one transaction with the recorded answer.
4. After the change is stored: live messages, the alarm for the next job, new and closed doors for the Directory.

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
   with the household; `live.rs` knows which wall may hear what.
6. **Jobs.** `change.later(Kind::…, key, when)` has something done at that time; a line for the kind and one in `run`,
   in `jobs.rs`. A handler never waits: whatever asks the outside world is a job. It can run twice, so store what
   it has done. Rows with an end get a `clean`, called from `clean_up`.
7. **Notifications.** `push::parents(change, What::…)` tells the parents, `push::device(change, id)` wakes a child's
   device. Both only write a job. An `Asked` is sent only while its item is in the inbox. When one leaves it other than
   by a parent's answer, say `Answered`. `local/outside/apple.mjs` stands in for Apple in tests and keeps what was sent.
8. **Export.** A parent can download everything: a list in `export.rs` with your columns, or a line in
   `test/export.test.mjs` with the reason why one stays out.
9. **Tests.** A file in `local/things/` that makes one of each of your things and says what a good request looks like.
   With it `test/access.test.mjs` asks each of your operations as everybody, from both families. Then
   `test/<area>.test.mjs` for what must hold: money, points, safety, time. `home.pass(seconds)` moves a family's clock.
10. **`make dev`.** What each made-up family should have to look at goes into `dev` in the same file in `local/things/`. A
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

## Backups

`household/backup.rs` writes one each night at 3 AM, on the family's clock: every table, as it finds them in the
database, so yours is in it without a word from you. It holds only `TEXT` and `INTEGER` columns, exactly; with any other
it fails. It is sealed with `SEAL_KEY` and lies in R2 as `<household>/<time>`. After 30 days it goes. When none has worked
for six hours, the parents are told.

`household/restore.rs` brings one back. The operator asks the objects, as `{"Operator": …}`:

1. `"BackUp"`, at the object that has the family, if it still answers: what came after the last backup is lost otherwise.
2. `{"Restore": "<household>/<time>"}`, at an object with a new name. It takes all of the file or nothing, reads it again
   from its tables, and answers how many rows it has. Nobody can ask it yet.
3. `{"TakeOver": {"lost": false, "parents": []}}`, at the same one. The old object stops, and then the Directory sends
   everybody to the new one. If it fails, ask again; if it refuses, the family stays where it is. With `lost` it goes on
   although the old one doesn't answer.

- An object that has stopped closes its sockets and refuses everything (503 `moved`), and the Worker asks the Directory
  again. It keeps its data, and `TakeOver` at that one is the way back, also when step 3 stopped halfway.
- Before an object does its jobs, it asks the Directory whether the family is still there, and stops if not. So one that
  was lost and wakes up later doesn't back up its old copy, or send anything.
- Codes that open something once don't come back. If your area has any, add a line in `still_open`.
- Whoever was removed since the backup stays out: a parent, a phone, a wall, a child's device, a key. Whoever came since
  has to sign in or pair again. A parent whose address was changed since is out too, unless their ID is in `parents`. It
  refuses to leave a family without a parent.
- The bucket gets a rule, once, so that nobody can delete a backup in its first 14 days:
  `wrangler r2 bucket lock add opencozy-backups two-weeks "" --retention-days 14`.
- `SEAL_KEY` isn't in the backups. Without it they are worth nothing, so it has to be kept somewhere else too.

### When the Directory is lost or wrong

Nobody finds their family without it, and it isn't in the backups. All it knows can be told again by the households:

- **Doors are missing:** `"OpenDoors"` at an object sends all of its doors again. A door too many does no harm, because
  the household checks for itself who comes in.
- **It is gone:** `{"TakeOver": {"lost": true, "parents": []}}` at each object that has a family. If that is gone too,
  restore a backup into a new one first. The Directory then learns the family and all of its doors; nobody can tell who was
  removed since that backup. It counts as started, so not before the move, please. Which object a family was in is in its
  newest backup in R2, as the metadata `object`.
- **Rewinding it:** Cloudflare can take an object's database back to any moment of the last 30 days, but only from its own
  code (`getBookmarkForTime`, `onNextSessionRestoreBookmark`), and we have none for that. Because of the two above we don't
  need it. If it is ever done: the doors opened since are missing, and a family that moved since is sent to the object it
  left. So ask for `"OpenDoors"` at each object, and then for `TakeOver` at those that had moved.

## What isn't here yet

- The operator's way in. Making a household, `Operator` (above) and the import are asked straight at an object, which
  only a program that holds the binding can do. Tests do it with `world.object`. The parents in a household are added in
  the app (`household/adults.rs`), and Access has a list of addresses of its own.
- The import. A household that hasn't started answers 409 `not_started` to all but `/started` and what is in
  `BEFORE_THE_START` (`front.rs`), so the import has to go in there.
