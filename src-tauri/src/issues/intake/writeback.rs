//! 回写来源（Q175-D4）：任务验收通过后给来源回一句「做完了」，本人确认后才发。
//!
//! - 完成钩子 [`on_end`] 挂在 `lifecycle::end` 上：只有 completed / merged 且任务来自支持回写的
//!   来源、接入时记下了回复目标，才生成一条**草稿**；closed / dropped / cancelled 不生成，需要时
//!   本人在详情里点「回复来源」（[`open_manual`]）。草稿不会被回复队列认领，本人点「发送」
//!   （[`confirm`]）后才转 pending，由轮询经原来源的通道发出（`writeback_send`）。
//! - 正文由本机生成（[`Drafter`]，默认 [`default_draft`]），本人可改；外部文本只当数据，不进正文模板。
//! - 本人点「不回写」（[`skip`]）：草稿转 skipped，动态里记一条「选择不回写」，任务状态不受影响。
//! - 接入回执 [`enqueue_intake_receipt`]：本人接入后给 GitHub / 飞书项目 / Agent 来源回「已接入」，
//!   直接排队（飞书在认领入列时已由渠道钩子回过一句）。
//!
//! 第二批（同事、钉钉、Telegram、微信、「这个来源以后直接发」）只留扩展点：
//! [`supported`] 加来源，`writeback_send::send` 接发送出口。

use super::dedupe_key::EffectKind;
use super::store as intake_store;
use super::types::{IntakeSource, SideEffectState};
use super::writeback_constants::{
    INTAKE_RECEIPT_DUE_CLOSE, INTAKE_RECEIPT_DUE_FORMAT, INTAKE_RECEIPT_DUE_OPEN,
    INTAKE_RECEIPT_SOURCES, INTAKE_RECEIPT_TEXT, NO_TARGET, UNSUPPORTED_SOURCE,
    WRITEBACK_BODY_MAX_CHARS, WRITEBACK_DONE_CLOSE, WRITEBACK_DONE_OPEN, WRITEBACK_SOURCES,
};
use super::writeback_queue::{self, EffectRow, NewEffect};
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_INVALID_INPUT, ISSUE_WRITEBACK_UNSUPPORTED,
};
use crate::issues::constants::{history_kind as hk, HISTORY_ACTOR_HOST, HISTORY_ACTOR_SELF};
use crate::issues::model::{IssueRecord, Outcome};
use crate::issues::rows;
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
use rusqlite::Connection;

/// 回写正文的生成器（扩展点：以后可按交付物、验收意见生成）。只读本机任务，不读外部文本。
pub type Drafter = fn(&IssueRecord) -> String;

/// 兜底正文：`「{任务名}」已完成。`
pub fn default_draft(issue: &IssueRecord) -> String {
    clip(&format!(
        "{WRITEBACK_DONE_OPEN}{}{WRITEBACK_DONE_CLOSE}",
        issue.title.trim()
    ))
}

fn clip(text: &str) -> String {
    text.trim().chars().take(WRITEBACK_BODY_MAX_CHARS).collect()
}

/// 这个来源第一批是否支持回写。
pub fn supported(source: IntakeSource) -> bool {
    WRITEBACK_SOURCES.contains(&source)
}

/// 任务的来源与回复目标：来自待接入、目标非空才有。
pub struct Origin {
    pub intake_id: String,
    pub source: IntakeSource,
    pub target: Option<String>,
    pub link: String,
}

/// 任务对应的待接入来源；手动建的任务（没有待接入）返回 `None`。
pub fn origin(conn: &Connection, issue: &IssueRecord) -> IssueResult<Option<Origin>> {
    let Some(intake_id) = issue.intake_id.as_deref() else {
        return Ok(None);
    };
    Ok(intake_store::find(conn, intake_id)?.map(|row| Origin {
        intake_id: row.item.id,
        source: row.item.source,
        target: row
            .reply_to
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty()),
        link: row.item.link,
    }))
}

/// 还没发出去、可以接着用的草稿或排队中的回写。
fn open_effect(conn: &Connection, issue_id: &str) -> IssueResult<Option<EffectRow>> {
    Ok(
        writeback_queue::latest_for_issue(conn, issue_id, EffectKind::CompletionWriteback)?.filter(
            |row| {
                matches!(
                    row.state,
                    SideEffectState::Draft | SideEffectState::Pending | SideEffectState::Claimed
                )
            },
        ),
    )
}

/// 给任务建一条回写草稿（已有未发出的就复用）。来源不支持或没有回复目标时返回 `None`。
fn draft(
    conn: &Connection,
    issue: &IssueRecord,
    drafter: Drafter,
    now: i64,
) -> IssueResult<Option<String>> {
    let Some(origin) = origin(conn, issue)? else {
        return Ok(None);
    };
    let Some(target) = origin
        .target
        .as_deref()
        .filter(|_| supported(origin.source))
    else {
        return Ok(None);
    };
    if let Some(existing) = open_effect(conn, &issue.id)? {
        return Ok(Some(existing.id));
    }
    let body = drafter(issue);
    let effect = NewEffect {
        intake_id: &origin.intake_id,
        issue_id: Some(&issue.id),
        kind: EffectKind::CompletionWriteback,
        source: origin.source,
        target,
        body: &body,
        state: SideEffectState::Draft,
    };
    writeback_queue::enqueue_kind(conn, &effect, now).map(Some)
}

/// 完成钩子：在 `lifecycle::end` 的事务里调用。只有 completed / merged 才建草稿。
pub fn on_end(conn: &Connection, issue_id: &str, outcome: Outcome, now: i64) -> IssueResult<()> {
    draft_on_end(conn, issue_id, outcome, now).map(drop)
}

/// 同 [`on_end`]，返回建好（或复用）的草稿 id。
pub fn draft_on_end(
    conn: &Connection,
    issue_id: &str,
    outcome: Outcome,
    now: i64,
) -> IssueResult<Option<String>> {
    if !matches!(outcome, Outcome::Completed | Outcome::Merged) {
        return Ok(None);
    }
    let issue = rows::get(conn, issue_id, now)?.record;
    draft(conn, &issue, default_draft, now)
}

/// 本人在详情里点「回复来源」：任何结论都可以，来源不支持或没有来源时报具名错误。
pub fn open_manual(conn: &Connection, issue_id: &str, now: i64) -> IssueResult<String> {
    ensure_writable(conn, issue_id, WriteKind::Execution)?;
    let issue = rows::get(conn, issue_id, now)?.record;
    let message = match origin(conn, &issue)? {
        Some(o) if !supported(o.source) => UNSUPPORTED_SOURCE,
        Some(o) if o.target.is_some() => {
            return draft(conn, &issue, default_draft, now)?
                .ok_or_else(|| IssueError::new(ISSUE_WRITEBACK_UNSUPPORTED, NO_TARGET));
        }
        _ => NO_TARGET,
    };
    Err(IssueError::new(ISSUE_WRITEBACK_UNSUPPORTED, message))
}

/// 本人确认发送：正文去首尾空白后不能为空、不超过上限。只有完成回写的草稿可以确认。
pub fn confirm(conn: &Connection, effect_id: &str, body: &str, now: i64) -> IssueResult<EffectRow> {
    let row = writeback_queue::get(conn, effect_id)?;
    ensure_writeback(conn, &row)?;
    let body = body.trim();
    if body.is_empty() || body.chars().count() > WRITEBACK_BODY_MAX_CHARS {
        return Err(IssueError::new(
            ISSUE_INVALID_INPUT,
            format!("回写内容不能为空，也不能超过 {WRITEBACK_BODY_MAX_CHARS} 字"),
        ));
    }
    writeback_queue::confirm(conn, effect_id, body, now)?;
    writeback_queue::get(conn, effect_id)
}

/// 本人选择不回写：草稿或发送失败的回写转 skipped，动态里记一条。
pub fn skip(conn: &Connection, effect_id: &str, now: i64) -> IssueResult<EffectRow> {
    ensure_writeback(conn, &writeback_queue::get(conn, effect_id)?)?;
    let row = writeback_queue::skip(conn, effect_id, now)?;
    if let Some(issue_id) = row.issue_id.as_deref() {
        rows::add_history(
            conn,
            issue_id,
            HISTORY_ACTOR_SELF,
            hk::WRITEBACK_SKIPPED,
            "",
            now,
        )?;
    }
    writeback_queue::get(conn, effect_id)
}

/// 本人对发送失败的回写点「重试」：回到 pending、失败次数清零（只限完成回写）。
pub fn retry(conn: &mut Connection, effect_id: &str, now: i64) -> IssueResult<EffectRow> {
    ensure_writeback(conn, &writeback_queue::get(conn, effect_id)?)?;
    super::reply_queue::retry(conn, effect_id, now)?;
    writeback_queue::get(conn, effect_id)
}

/// 只有完成回写可以确认 / 不回写 / 重试；挂着的任务是 UB 只读镜像时（Q242）在改队列之前拒。
fn ensure_writeback(conn: &Connection, row: &EffectRow) -> IssueResult<()> {
    if row.kind == EffectKind::CompletionWriteback {
        if let Some(issue_id) = row.issue_id.as_deref() {
            ensure_writable(conn, issue_id, WriteKind::Execution)?;
        }
        return Ok(());
    }
    Err(IssueError::new(
        ISSUE_WRITEBACK_UNSUPPORTED,
        "这条回复不是完成回写",
    ))
}

/// 回写发出后记一条动态。历史 id 取副作用 id：重复结算不会多记，41-4 镜像这条历史时
/// 带的评论标记与回写评论相同，GitHub 上据此认出已发过、不会再发一条。
pub fn record_sent(conn: &Connection, effect_id: &str, now: i64) -> IssueResult<Option<String>> {
    let row = writeback_queue::get(conn, effect_id)?;
    let Some(issue_id) = row
        .issue_id
        .filter(|_| row.kind == EffectKind::CompletionWriteback)
    else {
        return Ok(None);
    };
    rows::add_history_once(
        conn,
        effect_id,
        &issue_id,
        HISTORY_ACTOR_HOST,
        hk::WRITEBACK_SENT,
        &row.body,
        now,
    )?;
    Ok(Some(issue_id))
}

/// 接入后排接入回执的唯一入口：本人接入（命令层）与 auto 接入（`flow` 研判后）都调它（Q305）。
/// 入队失败不影响接入本身，只记一条告警；同一任务只排一条（见 [`enqueue_intake_receipt`]）。
pub fn enqueue_intake_receipt_or_warn(conn: &Connection, issue_id: &str, now: i64) {
    if let Err(error) = enqueue_intake_receipt(conn, issue_id, now) {
        tracing::warn!("issues: 接入回执入队失败：{}", error.message);
    }
}

/// 接入回执的正文：有截止时间写「已接入，{截止}前给你」，没有写「已接入」。
pub fn intake_receipt_body(due_at: Option<i64>) -> String {
    let due = due_at
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|at| {
            at.with_timezone(&chrono::Local)
                .format(INTAKE_RECEIPT_DUE_FORMAT)
                .to_string()
        });
    match due {
        Some(due) => format!("{INTAKE_RECEIPT_DUE_OPEN}{due}{INTAKE_RECEIPT_DUE_CLOSE}"),
        None => INTAKE_RECEIPT_TEXT.to_owned(),
    }
}

/// 接入后给来源回「已接入」：只对 [`INTAKE_RECEIPT_SOURCES`]、有回复目标、还没回过的。
/// 返回副作用 id。接入与回执不在同一个事务里：回执是附带的，排不上不影响接入。
pub fn enqueue_intake_receipt(
    conn: &Connection,
    issue_id: &str,
    now: i64,
) -> IssueResult<Option<String>> {
    let issue = rows::get(conn, issue_id, now)?.record;
    let Some(origin) = origin(conn, &issue)? else {
        return Ok(None);
    };
    let Some(target) = origin
        .target
        .as_deref()
        .filter(|_| INTAKE_RECEIPT_SOURCES.contains(&origin.source))
    else {
        return Ok(None);
    };
    if writeback_queue::latest_for_issue(conn, issue_id, EffectKind::IntakeReceipt)?.is_some() {
        return Ok(None);
    }
    // 外部人员的单（Q308）只回一句固定的「已收到，正在处理」，不带截止时间。
    let body = if super::public_gate::is_external(conn, &origin.intake_id)? {
        super::public_constants::EXTERNAL_RECEIPT_TEXT.to_owned()
    } else {
        intake_receipt_body(issue.due_at)
    };
    let effect = NewEffect {
        intake_id: &origin.intake_id,
        issue_id: Some(issue_id),
        kind: EffectKind::IntakeReceipt,
        source: origin.source,
        target,
        body: &body,
        state: SideEffectState::Pending,
    };
    writeback_queue::enqueue_kind(conn, &effect, now).map(Some)
}
