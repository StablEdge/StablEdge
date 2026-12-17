//! 回写来源（Q175-D4）给界面看的形状：任务详情右栏「做完回写到」、确认弹窗、列表行「回写没发出去」
//! 都读这一份。只读，不改队列。

use super::dedupe_key::EffectKind;
use super::reply_queue;
use super::types::{IntakeSource, SideEffectReceipt, SideEffectState};
use super::writeback::{origin, supported};
use super::writeback_constants::WRITEBACK_BODY_MAX_CHARS;
use super::writeback_queue;
use crate::issues::codes::IssueResult;
use crate::issues::rows;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// 一个任务的回写情况。没有来源（手动建的任务）时 `source` 为 `None`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueWritebackView {
    pub issue_id: String,
    pub source: Option<IntakeSource>,
    /// 来源原处的链接（界面「回到原处」）。
    pub source_link: Option<String>,
    /// 回复目标（GitHub `owner/repo#n`、飞书原消息 id、飞书项目工作项、来源对话 id）。
    pub target: Option<String>,
    /// 第一批是否支持这个来源回写，且接入时记下了回复目标。
    pub supported: bool,
    /// 以谁的身份发（GitHub 账号名、飞书应用）；命令层按已连接的账号填，不知道时为 `None`。
    pub identity: Option<String>,
    /// 最近一条完成回写；还没有时为 `None`。
    pub effect_id: Option<String>,
    pub state: Option<SideEffectState>,
    pub body: Option<String>,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub updated_at: Option<i64>,
    /// 回写正文的字数上限。
    pub max_chars: u32,
    /// 最近一条完成回写的全部回执（只追加）。
    pub receipts: Vec<SideEffectReceipt>,
}

/// 读一个任务的回写情况。
pub fn view(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<IssueWritebackView> {
    let issue = rows::get(conn, issue_id, now)?.record;
    let from = origin(conn, &issue)?;
    let effect =
        writeback_queue::latest_for_issue(conn, issue_id, EffectKind::CompletionWriteback)?;
    let receipts = match &effect {
        Some(row) => reply_queue::receipts(conn, &row.id)?,
        None => Vec::new(),
    };
    let supported = from
        .as_ref()
        .is_some_and(|o| supported(o.source) && o.target.is_some());
    Ok(IssueWritebackView {
        issue_id: issue.id,
        source: from.as_ref().map(|o| o.source),
        source_link: from.as_ref().map(|o| o.link.clone()).or(issue.source_link),
        target: from.and_then(|o| o.target),
        supported,
        identity: None,
        effect_id: effect.as_ref().map(|row| row.id.clone()),
        state: effect.as_ref().map(|row| row.state),
        body: effect.as_ref().map(|row| row.body.clone()),
        attempts: effect.as_ref().map_or(0, |row| row.attempts),
        last_error: effect.as_ref().and_then(|row| row.last_error.clone()),
        updated_at: effect.as_ref().map(|row| row.updated_at),
        max_chars: u32::try_from(WRITEBACK_BODY_MAX_CHARS).unwrap_or(u32::MAX),
        receipts,
    })
}

/// 一条等本人处理的回写（列表行用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueWritebackAttention {
    pub issue_id: String,
    /// `draft`（等确认）或 `failed`（回写没发出去）。
    pub state: SideEffectState,
}

/// 回写正在等本人处理（草稿未发、或发送失败）的任务，只看每个任务最近的一条回写。
pub fn needs_attention(conn: &Connection) -> IssueResult<Vec<IssueWritebackAttention>> {
    let mut stmt = conn.prepare(
        "SELECT e.issue_id, e.state FROM issue_side_effect e
         WHERE e.kind = ?1 AND e.issue_id IS NOT NULL AND e.state IN (?2, ?3)
           AND NOT EXISTS (SELECT 1 FROM issue_side_effect n
               WHERE n.issue_id = e.issue_id AND n.kind = e.kind
                 AND (n.created_at > e.created_at
                      OR (n.created_at = e.created_at AND n.rowid > e.rowid)))
         ORDER BY e.updated_at DESC",
    )?;
    let rows = stmt.query_map(
        rusqlite::params![
            EffectKind::CompletionWriteback.as_str(),
            SideEffectState::Draft.as_str(),
            SideEffectState::Failed.as_str()
        ],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    let mut out = Vec::new();
    for row in rows {
        let (issue_id, state) = row?;
        if let Some(state) = SideEffectState::parse(&state) {
            out.push(IssueWritebackAttention { issue_id, state });
        }
    }
    Ok(out)
}
