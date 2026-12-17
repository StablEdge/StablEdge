//! 执行进度摘要（Q175 ③b）：只读负责对话里 Agent 自己报的计划（`todo_write` 落盘的
//! `todo_list` 段），不拿工具调用凑步骤。
//!
//! 存储口径：对话正文在 `user.db` 的 `segment_row`（v49 起每段一行，见
//! [`crate::storage::db::thread_content`]），`todo_list` 段的清单在 `metadata.todos`，每项
//! `{id, content, activeForm, status}`，status 取 `pending / in_progress / completed`
//! （sidecar `tools/todo_tool.py::normalize_todos`，前端 `streamMisc.ts::handleTodoUpdate`）。
//! 同一轮里清单原位更新，所以按段序倒序取最新一段即是当前计划。
//!
//! 读不到计划（没有负责对话、对话还没报计划、旧格式或解析失败）时只给最近一次动作时间，不报错。

use super::codes::IssueResult;
use super::model::text_enum;
use super::rows;
use crate::storage::db::thread_content;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 段类型与清单字段名，与前端 `SegmentType` / sidecar `todo_update` 事件一致。
pub const TODO_SEG_TYPE: &str = "todo_list";
const SEG_TYPE_KEY: &str = "segType";
const SEG_METADATA_KEY: &str = "metadata";
const SEG_TODOS_KEY: &str = "todos";
const TODO_CONTENT_KEY: &str = "content";
const TODO_STATUS_KEY: &str = "status";
const SEG_CREATED_AT_KEY: &str = "createdAt";
/// 步骤列表最多带回的条数；Agent 报几十步已是极端情况，超出部分只计数不列出。
pub const PROGRESS_STEPS_MAX: usize = 50;

const LATEST_TODO_SQL: &str = "SELECT content_json FROM segment_row \
     WHERE thread_id = ?1 AND json_extract(content_json, '$.segType') = ?2 \
     ORDER BY seq_no DESC, created_at_ms DESC, ord DESC LIMIT 1";
const LATEST_ACTIVITY_SQL: &str =
    "SELECT MAX(created_at_ms), COUNT(*) FROM segment_row WHERE thread_id = ?1";

text_enum!(
    /// 计划里一步的状态，字符串与 `todo_write` 的 status 相同。
    IssueStepStatus {
        Pending => "pending",
        InProgress => "in_progress",
        Completed => "completed",
    }
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueProgressStep {
    pub title: String,
    pub status: IssueStepStatus,
}

/// `total == 0` 表示 Agent 没报计划，界面只显示「进行中 · 最近一次动作 X 分钟前」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueProgress {
    pub done: u32,
    pub total: u32,
    pub steps: Vec<IssueProgressStep>,
    pub last_activity_at: i64,
}

impl IssueProgress {
    fn activity_only(last_activity_at: i64) -> Self {
        Self {
            done: 0,
            total: 0,
            steps: Vec::new(),
            last_activity_at,
        }
    }
}

/// 读任务的执行进度。`user_db` 打不开时传 `None`，只回最近一次动作时间。
pub fn read(
    issues: &Connection,
    user_db: Option<&Connection>,
    issue_id: &str,
    now: i64,
) -> IssueResult<IssueProgress> {
    let issue = rows::get(issues, issue_id, now)?.record;
    let thread = issue
        .assignee_thread_id
        .as_deref()
        .filter(|id| !id.trim().is_empty());
    let (Some(thread), Some(conn)) = (thread, user_db) else {
        return Ok(IssueProgress::activity_only(issue.activity_at));
    };
    Ok(from_thread(conn, thread, issue.activity_at))
}

/// 读对话失败一律降级成只有时间，进度摘要不能挡住详情。
fn from_thread(conn: &Connection, thread_id: &str, fallback_at: i64) -> IssueProgress {
    let (latest_at, segment) = match latest_rows(conn, thread_id) {
        Ok(Some(found)) => found,
        Ok(None) => latest_legacy(conn, thread_id).unwrap_or((None, None)),
        Err(error) => {
            tracing::debug!("issues: 读执行进度失败：{error}");
            (None, None)
        }
    };
    let last_activity_at = latest_at.map_or(fallback_at, |at| at.max(fallback_at));
    match segment.as_ref().and_then(parse_todo_segment) {
        Some(steps) => summarize(steps, last_activity_at),
        None => IssueProgress::activity_only(last_activity_at),
    }
}

type Latest = (Option<i64>, Option<Value>);

/// 逐段行：最近一段的时间与最新的 `todo_list` 段。对话没有逐段行时返回 `None`。
fn latest_rows(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<Latest>> {
    let (latest_at, count) = match conn.query_row(LATEST_ACTIVITY_SQL, [thread_id], |row| {
        Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, i64>(1)?))
    }) {
        Ok(found) => found,
        Err(error) if thread_content::is_missing_table(&error) => return Ok(None),
        Err(error) => return Err(error),
    };
    if count == 0 {
        return Ok(None);
    }
    let segment = conn
        .query_row(LATEST_TODO_SQL, [thread_id, TODO_SEG_TYPE], |row| {
            row.get::<_, String>(0)
        })
        .optional()?
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    Ok(Some((latest_at, segment)))
}

/// 旧格式（整条对话一行 JSON 数组）：倒序找最新的 `todo_list` 段。
fn latest_legacy(conn: &Connection, thread_id: &str) -> Option<Latest> {
    let raw = thread_content::read(conn, thread_id).ok()??;
    let segments: Vec<Value> = serde_json::from_str(&raw).ok()?;
    let latest_at = segments
        .iter()
        .filter_map(|segment| segment.get(SEG_CREATED_AT_KEY).and_then(Value::as_i64))
        .max();
    let todo = segments
        .into_iter()
        .rev()
        .find(|segment| segment.get(SEG_TYPE_KEY).and_then(Value::as_str) == Some(TODO_SEG_TYPE));
    Some((latest_at, todo))
}

/// 解析 `metadata.todos`；没有清单、不是数组、没有一条合法步骤时返回 `None`（按旧格式兜底）。
pub fn parse_todo_segment(segment: &Value) -> Option<Vec<IssueProgressStep>> {
    let todos = segment
        .get(SEG_METADATA_KEY)?
        .get(SEG_TODOS_KEY)?
        .as_array()?;
    let steps: Vec<IssueProgressStep> = todos
        .iter()
        .filter_map(|item| {
            let title = item.get(TODO_CONTENT_KEY)?.as_str()?.trim();
            let status = IssueStepStatus::parse(item.get(TODO_STATUS_KEY)?.as_str()?)?;
            (!title.is_empty()).then(|| IssueProgressStep {
                title: title.to_owned(),
                status,
            })
        })
        .collect();
    (!steps.is_empty()).then_some(steps)
}

fn to_u32(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

fn summarize(steps: Vec<IssueProgressStep>, last_activity_at: i64) -> IssueProgress {
    let done = steps
        .iter()
        .filter(|step| step.status == IssueStepStatus::Completed)
        .count();
    IssueProgress {
        done: to_u32(done),
        total: to_u32(steps.len()),
        steps: steps.into_iter().take(PROGRESS_STEPS_MAX).collect(),
        last_activity_at,
    }
}
