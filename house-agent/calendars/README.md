# iCloud calendars, read at home

A small program that reads a family's iCloud calendars and sends the titles and times of six weeks to the server.
Apple's app-specific password opens the whole Apple Account, not only its calendars, so it stays at home with this
program. It has met only a pretend iCloud so far.

- **It can't change anything at Apple.** It has two kinds of request, `PROPFIND` and `REPORT`, and both only read. The
  password goes only to hosts under `icloud.com`, with TLS, also when an answer leads elsewhere.
- **Only titles and times leave the house.** Places, notes and guests stay in this program. An event that isn't public goes out
  without its title, and the wall says "busy". An event's own ID goes out as a hash.
- **A failure is never "nothing on".** When something goes wrong with a calendar, nothing is sent for it. The server keeps
  what it had and says after three hours that it is old. The other calendars go on.
- **A refused password ends the tries,** because too many can lock the account. The program stays there and does nothing until somebody
  starts it again. So whatever keeps it running must not start it again by the clock.

## Settings

`example.json` shows all of them. Paths are relative to the settings file.

| Setting | |
|---|---|
| `server` | The address of the app, with `https://` |
| `apple_id` | The address of the Apple Account |
| `password_file` | An [app-specific password](https://support.apple.com/en-us/102654), like `xxxx-xxxx-xxxx-xxxx`. Not the account's own |
| `key_file` | A key from "Connections" in the app that may only send calendar events |
| `time_zone` | The same as the household's in the app. It decides when a day begins |
| `calendars` | Up to 50 pairs of a calendar at Apple and its `key` in the app |

Both secrets are in files of their own that belong to the account this runs under, with mode `0600`. Never put one into the settings,
a command or the repository.

1. Write the settings without `calendars`, and the two files.
2. `cargo run --locked -- find settings.json` shows the calendars and a line for each. It writes only to a terminal, because it
   shows their names. Each `find` is one try with the password.
3. In the app, a parent adds a calendar "From home" for each one and chooses its key. Put the lines with those keys into `calendars`.
4. `cargo run --locked --release -- run settings.json`

## What it does

Every 15 minutes it reads each calendar, from yesterday on for 42 days, the most that the server takes at once. It sends what
changed, and everything again once an hour. After a failure it waits 5 minutes, then twice as long each time, up to an hour.

A calendar with more than 300 events with a time or 100 on whole days in those weeks isn't sent at all, and the log says so. An answer of
Apple's may have 8 MiB and take a minute.

The log on stderr has counts, times and what went wrong, and a calendar's number in the settings. It never has a title, a name or an address.

The calendar files are read by `cloud/crates/rules`, like the calendar links on the server. So a repeating event is the same in both.

## Try it

`make house-agent` at the root checks this too, or `cargo test --locked` here. The tests play iCloud and the server on `127.0.0.1`. Only they may use an
address without TLS or another place than Apple's. No setting can.

A made-up calendar in our own server on this machine:

1. `make dev` at the root. Sign in as a parent at http://localhost:5173/signin.
2. Add a calendar "From home" with the key `family`, and under "Connections" a service that may send calendar events. Put its
   key into a file.
3. `SERVER=http://127.0.0.1:8787 KEY_FILE=/path/to/that/file cargo test --locked -- --ignored`
4. The calendar shows swimming at 5 PM on three days, a camp today, and somebody who is busy.
