//! The entire answer a screen can see. The house agent deserializes and
//! serializes these same types, including the rows inside an answer.
use serde::{Deserialize, Serialize};

pub const MAX_BYTES: usize = 256 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Plans {
    Loading,
    Unknown {
        last_ok: Option<String>,
        age_seconds: Option<u64>,
    },
    Ready {
        last_ok: String,
        age_seconds: u64,
        stale: bool,
        data: Data,
    },
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Data {
    pub overdue: Vec<Task>,
    pub today: Vec<Task>,
    pub more: usize,
    /// "week" or the first local date counted.
    pub start: String,
    pub projects: Vec<Project>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Task {
    pub title: String,
    /// Minutes after midnight on the configured clock. None for an all-day task.
    pub minute: Option<u16>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    pub minutes: u64,
    pub goal_hours: f64,
}
