//! Reads a family's iCloud calendars at home and sends their titles and times to OpenCozy. README.md says why.
mod apple;
mod rounds;
mod settings;
#[cfg(test)]
mod tests;
mod web;

use std::io::{IsTerminal, Write, stderr, stdout};
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use jiff::Timestamp;

use apple::Apple;
use rounds::Rounds;
use settings::{Pair, Settings};

const USAGE: &str = "Usage:
  calendars find SETTINGS
  calendars run SETTINGS";

/// Apple's calendars, and for each the line that goes into the settings.
fn find(settings: &Settings) -> Result<String, String> {
    let apple = Apple::new(settings.apple()?).ok_or("Can't start.")?;
    let all = apple.find().map_err(|trouble| format!("{trouble}."))?;
    let mut text = String::from(
        "Copy the lines you want into \"calendars\", with the key a parent chose for each.\n",
    );
    for (number, one) in (1..).zip(all) {
        // Somebody else may have named a shared one, so nothing in it may steer the terminal.
        let name: String = one.name.chars().filter(|c| !c.is_control()).collect();
        let line = serde_json::to_string(&Pair {
            calendar: one.address.to_string(),
            key: format!("calendar-{number}"),
        });
        let line = line.map_err(|_| "Can't write that line.")?;
        text.push_str(&format!("\n{name}\n  {line}\n"));
    }
    Ok(text)
}

fn work(settings: &Settings) -> Result<(), String> {
    let apple = Apple::new(settings.apple()?).ok_or("Can't start.")?;
    let zone = settings.zone.clone();
    let say = move |line: String| {
        let time = zone.to_datetime(Timestamp::now());
        // A log that nobody reads any more is no reason to stop.
        let _ = writeln!(stderr(), "{} {line}", time.strftime("%Y-%m-%d %H:%M"));
    };
    let mut rounds = Rounds::new(settings, apple, Instant::now(), Box::new(say))?;
    loop {
        rounds.round(Timestamp::now(), Instant::now());
        match rounds.wait(Instant::now()) {
            Some(wait) => std::thread::sleep(wait),
            // Not an end: whatever keeps this program running would start it again, and with it the tries.
            None => std::thread::park(),
        }
    }
}

fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [what, file] = args.as_slice() else {
        return Err(USAGE.into());
    };
    let settings = Settings::load(Path::new(file));
    match what.to_str() {
        Some("find") if !stdout().is_terminal() => {
            Err("This shows the names of your calendars, so it writes only to a terminal.".into())
        }
        Some("find") => {
            let text = find(&settings?)?;
            stdout()
                .write_all(text.as_bytes())
                .map_err(|_| "Can't write to the terminal.".into())
        }
        Some("run") => work(&settings?),
        _ => Err(USAGE.into()),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            let _ = writeln!(stderr(), "{message}");
            ExitCode::FAILURE
        }
    }
}
