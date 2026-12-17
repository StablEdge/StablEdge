//! 卡片镜像写入的库操作（同步、可单测）：校验事件、按调用对话求归属、upsert、轮结束清扫、
//! 首次开库清扫与留存。后台写入器（[`super::mirror`]）只负责排队、攒批、拿锁与重试。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use rusqlite::Connection;
use serde::Deserialize;

use super::codes;
use super::constants::{
    CARD_KINDS, CARD_KIND_CONFIRM, MIRROR_OUTCOMES, MIRROR_PHASE_OPEN, MIRROR_PHASE_SETTLED,
    MIRROR_RETENTION_MS, MIRROR_SEGMENT_LOOKBACK, MIRROR_SETTLED_KEEP, MIRROR_SUMMARY_MAX_CHARS,
    MIRROR_TITLE_MAX_CHARS, MIRROR_VOID_REASONS, QUESTION_ID_PREFIX, SOURCE_KIND_AGENT_CARD,
    SOURCE_KIND_AGENT_CONFIRM, VOID_BY_SYSTEM, VOID_REASON_TURN_INTERRUPTED,
};
use super::scope;
use super::service::{changed, immediate};
use super::types::{QuestionError, ThreadQuestionChangedPayload};
use crate::storage::db::thread_question::mirror::{self as rows, MirrorEnd};
use crate::storage::db::thread_question::{self as store, QuestionRow, STATUS_PENDING};

type MirrorResult<T> = Result<T, QuestionError>;

/// `/secure/question/card_mirror` 的请求体：一张卡在某个阶段的完整快照（幂等，可重复投递）。
/// 摘要由 sidecar 按白名单字段拼好（方案 §8），宿主再截断；不收任何答案正文。
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct CardMirrorEvent {
    #[serde(default)]
    pub from_thread_id: String,
    pub card_id: String,
    pub phase: i64,
    pub card_kind: String,
    pub source_kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub turn_id: String,
    #[serde(default)]
    pub outcome: Option<String>,
    #[serde(default)]
    pub void_reason: Option<String>,
    #[serde(default)]
    pub at_ms: Option<i64>,
}

fn invalid(message: impl Into<String>) -> QuestionError {
    QuestionError::new(codes::QUESTION_ARGUMENT_INVALID, message)
}

impl CardMirrorEvent {
    /// 取值校验（不碰库，路由里同步做）：类别、来源、阶段与结局必须彼此一致。
    pub fn validate(&self) -> MirrorResult<()> {
        if self.from_thread_id.trim().is_empty() || self.card_id.trim().is_empty() {
            return Err(invalid("from_thread_id and card_id are required"));
        }
        if !CARD_KINDS.contains(&self.card_kind.as_str()) {
            return Err(invalid(format!("unknown card_kind {}", self.card_kind)));
        }
        let expected = if self.card_kind == CARD_KIND_CONFIRM {
            SOURCE_KIND_AGENT_CONFIRM
        } else {
            SOURCE_KIND_AGENT_CARD
        };
        if self.source_kind != expected {
            return Err(invalid(format!(
                "card_kind {} needs source_kind {expected}",
                self.card_kind
            )));
        }
        let outcome = self.outcome.as_deref();
        let reason = self.void_reason.as_deref();
        let ok = match self.phase {
            MIRROR_PHASE_OPEN => outcome.is_none() && reason.is_none(),
            MIRROR_PHASE_SETTLED => match (outcome, reason) {
                (Some(outcome), None) => MIRROR_OUTCOMES.contains(&outcome),
                (None, Some(reason)) => MIRROR_VOID_REASONS.contains(&reason),
                _ => false,
            },
            _ => false,
        };
        if !ok {
            return Err(invalid("phase, outcome and void_reason do not match"));
        }
        Ok(())
    }

    fn end(&self) -> Option<MirrorEnd<'_>> {
        if let Some(outcome) = self.outcome.as_deref() {
            return Some(MirrorEnd::Delivered { outcome });
        }
        self.void_reason.as_deref().map(|reason| MirrorEnd::Void {
            void_by: VOID_BY_SYSTEM,
            reason,
        })
    }
}

/// 写入器的一项任务（事件装箱：快照有七八个字符串，免得两个变体大小悬殊）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MirrorJob {
    Event(Box<CardMirrorEvent>),
    /// 轮结束：作废这条对话遗留的 pending 镜像，顺手做留存清理。
    SweepTurnEnd(String),
}

/// 本批改动过的问题，按主对话合并（提交后每个主对话发一次 `thread_question_changed`）。
#[derive(Default)]
struct Touched(Vec<(String, Vec<String>)>);

impl Touched {
    fn add(&mut self, master: String, id: String) {
        match self.0.iter_mut().find(|(known, _)| *known == master) {
            Some((_, ids)) => ids.push(id),
            None => self.0.push((master, vec![id])),
        }
    }
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

fn mirror_row(
    conn: &Connection,
    event: &CardMirrorEvent,
    master: &str,
    now_ms: i64,
) -> MirrorResult<QuestionRow> {
    let caller = event.from_thread_id.trim();
    let turn_id = event.turn_id.trim();
    let at = event.at_ms.unwrap_or(now_ms);
    let summary = clip(&event.summary, MIRROR_SUMMARY_MAX_CHARS);
    Ok(QuestionRow {
        id: format!("{QUESTION_ID_PREFIX}{}", uuid::Uuid::new_v4().simple()),
        master_thread_id: master.to_owned(),
        no: 0,
        source_kind: event.source_kind.clone(),
        source_thread_id: caller.to_owned(),
        source_turn_id: turn_id.to_owned(),
        source_message_id: None,
        source_seq_no: None,
        source_turn_no: store::user_turn_no(conn, caller, turn_id, None).unwrap_or(None),
        source_excerpt: (!summary.is_empty()).then_some(summary),
        source_title: store::thread_title(conn, caller)?,
        title: clip(&event.title, MIRROR_TITLE_MAX_CHARS),
        body: String::new(),
        options: Vec::new(),
        answer_to_thread_id: caller.to_owned(),
        status: STATUS_PENDING.to_owned(),
        answer_text: None,
        answer_option: None,
        answered_at_ms: None,
        lease_until_ms: None,
        delivery_attempts: 0,
        delivery_error: None,
        delivered_at_ms: None,
        delivered_segment_id: None,
        void_by: None,
        void_reason: None,
        revision: 0,
        created_at_ms: at,
        updated_at_ms: at,
        via_peer_message_id: Some(event.card_id.trim().to_owned()),
        card_kind: Some(event.card_kind.clone()),
    })
}

/// 一条事件：调用对话不在适用范围（或已删除）时丢弃；结算时补齐卡片段定位。
fn apply_event(
    conn: &Connection,
    event: &CardMirrorEvent,
    now_ms: i64,
    touched: &mut Touched,
) -> MirrorResult<()> {
    if event.validate().is_err() {
        return Ok(());
    }
    let Some(placement) = scope::placement(conn, event.from_thread_id.trim())? else {
        return Ok(());
    };
    let row = mirror_row(conn, event, &placement.master_thread_id, now_ms)?;
    let (caller, card_id) = (row.source_thread_id.clone(), event.card_id.trim());
    let sweep_void = Some(VOID_REASON_TURN_INTERRUPTED);
    if let Some(id) = rows::upsert(conn, row, event.end(), sweep_void, now_ms)? {
        if event.phase == MIRROR_PHASE_SETTLED {
            if let Some((seq_no, seg_id)) =
                store::card_segment(conn, &caller, card_id, MIRROR_SEGMENT_LOOKBACK)?
            {
                rows::set_segment(conn, &id, seq_no, &seg_id)?;
            }
        }
        touched.add(placement.master_thread_id, id);
    }
    Ok(())
}

fn prune(conn: &Connection, source_thread_id: Option<&str>, now_ms: i64) -> MirrorResult<()> {
    for master in rows::mirror_masters(conn, source_thread_id)? {
        rows::prune_settled(
            conn,
            &master,
            MIRROR_SETTLED_KEEP,
            now_ms - MIRROR_RETENTION_MS,
        )?;
    }
    Ok(())
}

fn void_pending(
    conn: &Connection,
    source_thread_id: Option<&str>,
    now_ms: i64,
    touched: &mut Touched,
) -> MirrorResult<()> {
    let reason = VOID_REASON_TURN_INTERRUPTED;
    for (master, id) in rows::void_pending(conn, source_thread_id, VOID_BY_SYSTEM, reason, now_ms)?
    {
        touched.add(master, id);
    }
    prune(conn, source_thread_id, now_ms)
}

/// 一批任务在一个 IMMEDIATE 事务里落库，返回提交后要广播的变化。
pub fn apply(
    conn: &Connection,
    jobs: &[MirrorJob],
    now_ms: i64,
) -> MirrorResult<Vec<ThreadQuestionChangedPayload>> {
    let tx = immediate(conn)?;
    let mut touched = Touched::default();
    for job in jobs {
        match job {
            MirrorJob::Event(event) => apply_event(&tx, event, now_ms, &mut touched)?,
            MirrorJob::SweepTurnEnd(thread_id) => {
                void_pending(&tx, Some(thread_id.as_str()), now_ms, &mut touched)?;
            }
        }
    }
    let events = touched
        .0
        .into_iter()
        .map(|(master, ids)| changed(&tx, &master, ids))
        .collect::<MirrorResult<Vec<_>>>()?;
    tx.commit()?;
    Ok(events)
}

/// 启动清扫：进程重启意味着所有卡都已失效，删掉主对话已不存在的孤行、作废全部 pending 镜像，
/// 再做一遍留存清理。返回作废的条数。
pub fn startup_sweep(conn: &Connection, now_ms: i64) -> MirrorResult<usize> {
    let tx = immediate(conn)?;
    let mut touched = Touched::default();
    rows::delete_orphans(&tx)?;
    void_pending(&tx, None, now_ms, &mut touched)?;
    tx.commit()?;
    Ok(touched.0.iter().map(|(_, ids)| ids.len()).sum())
}

/// 每个 user.db 在本进程第一次打开时做一次 [`startup_sweep`]（先于本进程写入任何镜像）。
/// 失败只记 warn、下次开库再试，不阻止开库。
pub fn sweep_on_first_open(conn: &Connection, db_path: &Path) {
    static SWEPT: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let mut swept = SWEPT
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if swept.contains(db_path) {
        return;
    }
    match startup_sweep(conn, chrono::Utc::now().timestamp_millis()) {
        Ok(_) => {
            swept.insert(db_path.to_path_buf());
        }
        Err(error) => {
            tracing::warn!(code = error.code, error = %error.message, "card mirror startup sweep failed")
        }
    }
}

#[cfg(test)]
#[path = "mirror_guard_tests.rs"]
mod guard_tests;
#[cfg(test)]
#[path = "mirror_tests.rs"]
mod tests;
