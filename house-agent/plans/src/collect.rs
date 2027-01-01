//! A poll succeeds only when every page of all three lists arrived.
use std::collections::HashMap;
use std::time::Duration;

use jiff::Timestamp;
use jiff::civil::{Date, DateTime};
use jiff::tz::TimeZone;
use serde::Deserialize;

use crate::settings::Settings;
use crate::todoist::{Failed, FailureKind, Result, Round};
use crate::wire::{Data, Project, Task};

#[derive(Deserialize)]
struct Active {
    content: String,
    due: Option<Due>,
}

#[derive(Deserialize)]
struct Due {
    date: String,
}

impl Due {
    fn local(&self, zone: &TimeZone) -> Option<(Date, Option<u16>)> {
        // A calendar day and a floating time already use the local clock.
        if self.date.len() == 10 {
            return Some((self.date.parse().ok()?, None));
        }
        let local = match self.date.parse::<Timestamp>() {
            Ok(at) => zone.to_datetime(at),
            Err(_) => self.date.parse::<DateTime>().ok()?,
        };
        let minute = local.hour() as u16 * 60 + local.minute() as u16;
        Some((local.date(), Some(minute)))
    }
}

#[derive(Deserialize)]
struct Folder {
    id: String,
    name: String,
    parent_id: Option<String>,
}

#[derive(Deserialize)]
struct Completion {
    project_id: String,
    completed_at: String,
    duration: Option<Length>,
}

#[derive(Deserialize)]
struct Length {
    amount: u32,
    unit: String,
}

impl Length {
    fn minutes(&self) -> Result<u64> {
        let factor = match self.unit.as_str() {
            "minute" => 1,
            "hour" => 60,
            "day" => 8 * 60,
            _ => return Err(Failed::default()),
        };
        Ok(u64::from(self.amount) * factor)
    }
}

async fn projects(round: &mut Round<'_>, settings: &Settings) -> Result<HashMap<String, Project>> {
    let mut folders = Vec::new();
    round
        .each("/api/v1/projects?limit=200", |row: Folder| {
            folders.push(row);
            Ok(())
        })
        .await?;
    let mut parents = folders.iter().filter(|p| p.name == settings.parent_project);
    let (Some(parent), None) = (parents.next(), parents.next()) else {
        return Err(Failed {
            kind: FailureKind::Parent,
            ..Failed::default()
        });
    };
    let mut work = HashMap::new();
    for folder in folders
        .iter()
        .filter(|p| p.parent_id.as_ref() == Some(&parent.id))
    {
        if let Some(&goal_hours) = settings.goals.get(&folder.name) {
            work.insert(
                folder.id.clone(),
                Project {
                    name: folder.name.clone(),
                    minutes: 0,
                    goal_hours,
                },
            );
        }
    }
    Ok(work)
}

pub async fn collect(mut round: Round<'_>, settings: &Settings, now: Timestamp) -> Result<Data> {
    let (zone, today, mut since) = settings.period(now).ok_or_else(Failed::default)?;
    let mut work = projects(&mut round, settings).await?;
    // Inclusive start, exclusive end. Use less than three months even
    // across February. Adjacent windows share an instant, never a day.
    while since < now && !work.is_empty() {
        let until = now.min(
            since
                .checked_add(Duration::from_secs(84 * 86400))
                .map_err(|_| Failed::default())?,
        );
        let path = format!(
            "/api/v1/tasks/completed/by_completion_date?since={since}&until={until}&limit=200"
        );
        round
            .each(&path, |row: Completion| {
                if let Some(project) = work.get_mut(&row.project_id)
                    && let Some(duration) = row.duration
                {
                    let at: Timestamp = row.completed_at.parse().map_err(|_| Failed::default())?;
                    if (since..until).contains(&at) {
                        project.minutes += duration.minutes()?;
                    }
                }
                Ok(())
            })
            .await?;
        since = until;
    }
    let mut projects: Vec<_> = work.into_values().collect();
    projects.sort_by(|a, b| a.name.cmp(&b.name));
    let mut due = Vec::new();
    round
        .each("/api/v1/tasks?limit=200", |task: Active| {
            if let Some(when) = task.due {
                let (day, minute) = when.local(&zone).ok_or_else(Failed::default)?;
                if day <= today {
                    due.push((
                        day,
                        Task {
                            title: task.content,
                            minute,
                        },
                    ));
                }
            }
            Ok(())
        })
        .await?;
    due.sort_unstable_by(|(a, first), (b, second)| {
        (a, first.minute.unwrap_or(1440), &first.title).cmp(&(
            b,
            second.minute.unwrap_or(1440),
            &second.title,
        ))
    });
    // Bound the wire answer even with a long backlog. Send only the titles
    // the display could use, and count every task we had to leave out.
    let mut data = Data {
        overdue: Vec::new(),
        today: Vec::new(),
        more: due.len(),
        start: settings.start.clone(),
        projects,
    };
    for (day, task) in due.into_iter().take(64) {
        let list = if day < today {
            &mut data.overdue
        } else {
            &mut data.today
        };
        list.push(task);
        data.more -= 1;
    }
    Ok(data)
}
