//! 任务卡片的数据形状与读行。

use super::store::from_json;
use rusqlite::Row;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TeamTaskStatus {
    Todo,
    Running,
    Review,
    Accepted,
    Rejected,
    Interrupted,
}

impl TeamTaskStatus {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::Running => "running",
            Self::Review => "review",
            Self::Accepted => "accepted",
            Self::Rejected => "rejected",
            Self::Interrupted => "interrupted",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        [
            Self::Todo,
            Self::Running,
            Self::Review,
            Self::Accepted,
            Self::Rejected,
            Self::Interrupted,
        ]
        .into_iter()
        .find(|status| status.as_str() == raw)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TaskProgressKind {
    Start,
    Tool,
    Steer,
    Submit,
    Question,
    Accept,
    Reject,
    Interrupt,
    Fail,
    /// 成员问同事。
    Consult,
    /// 同事的回答（或等不到回答）。
    ConsultReply,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgress {
    pub at: i64,
    pub kind: TaskProgressKind,
    pub text: String,
    /// 问同事的两步里，对方的角色 id。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamTask {
    pub id: String,
    pub thread_id: String,
    pub member_id: String,
    pub title: String,
    pub detail: String,
    pub status: TeamTaskStatus,
    /// 最近一次交付是否打了勾；还没交付过为 `false`。
    pub ticked: bool,
    pub result: String,
    pub files: Vec<String>,
    pub reject_reason: String,
    pub progress: Vec<TaskProgress>,
    pub attempt: i64,
    /// 这次执行的 worker id，界面据此找到成员当前的过程。
    pub worker_id: String,
    pub created_at: i64,
    pub updated_at: i64,
}

pub(super) const COLUMNS: &str =
    "id, thread_id, member_id, title, detail, status, ticked, result, files_json,
    reject_reason, progress_json, attempt, worker_id, created_at, updated_at";

pub(super) fn read_task(row: &Row<'_>) -> rusqlite::Result<TeamTask> {
    let status: String = row.get(5)?;
    let files: String = row.get(8)?;
    let progress: String = row.get(10)?;
    Ok(TeamTask {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        member_id: row.get(2)?,
        title: row.get(3)?,
        detail: row.get(4)?,
        status: TeamTaskStatus::parse(&status).ok_or_else(|| {
            rusqlite::Error::FromSqlConversionFailure(
                5,
                rusqlite::types::Type::Text,
                format!("未知任务状态 {status}").into(),
            )
        })?,
        ticked: row.get(6)?,
        result: row.get(7)?,
        files: from_json(&files, 8)?,
        reject_reason: row.get(9)?,
        progress: from_json(&progress, 10)?,
        attempt: row.get(11)?,
        worker_id: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

pub(super) fn clip(text: &str, max_chars: usize) -> String {
    let text = text.trim();
    match text.char_indices().nth(max_chars) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}
