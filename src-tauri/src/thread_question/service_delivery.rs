//! 回答回传：认领、结算、对话删除级联与事件广播。
//!
//! 结算三种结局：送达（记下对方用户段）；软释放（不带 error，对话忙等，只清租约，计数不变）；
//! 真失败（带 error，计一次）。没送达且还没到 [`QUESTION_DELIVERY_MAX_ATTEMPTS`] 的，广播
//! `thread_question_inbox_changed` 让前端稍后重新认领；满了就不再广播，问题表显示「回传失败」。

use rusqlite::Connection;

use super::super::constants::{
    QUESTION_CLAIM_ID_PREFIX, QUESTION_DELIVERY_MAX_ATTEMPTS, VOID_BY_SYSTEM,
    VOID_REASON_SOURCE_DELETED, VOID_REASON_TARGET_DELETED,
};
use super::super::rules;
use super::super::types::{
    Applied, ThreadQuestion, ThreadQuestionChangedPayload, ThreadQuestionClaim,
    ThreadQuestionInboxChangedPayload,
};
use super::{changed, immediate, QuestionResult};
use crate::ipc::constants::events::{THREAD_QUESTION_CHANGED, THREAD_QUESTION_INBOX_CHANGED};
use crate::peer::types::CLAIM_LEASE_MS;
use crate::storage::db::thread_question::{self as store, CascadeVoid, QuestionRow};

/// 认领回答送往 `thread_id` 的全部可回传问题；没有时返回 `None`。
pub fn claim(
    conn: &Connection,
    thread_id: &str,
    now_ms: i64,
) -> QuestionResult<Option<ThreadQuestionClaim>> {
    // 两个窗口同时认领时只有一个拿得到。
    let tx = immediate(conn)?;
    let rows = store::claimable(&tx, thread_id, QUESTION_DELIVERY_MAX_ATTEMPTS, now_ms)?;
    if rows.is_empty() {
        return Ok(None);
    }
    let claim_id = format!(
        "{QUESTION_CLAIM_ID_PREFIX}{}",
        uuid::Uuid::new_v4().simple()
    );
    let lease_until_ms = now_ms + CLAIM_LEASE_MS;
    let ids: Vec<String> = rows.iter().map(|row| row.id.clone()).collect();
    store::lease(&tx, &ids, &claim_id, lease_until_ms)?;
    tx.commit()?;
    Ok(Some(ThreadQuestionClaim {
        claim_id,
        thread_id: thread_id.to_owned(),
        lease_until_ms,
        questions: rows.into_iter().map(ThreadQuestion::from).collect(),
    }))
}

/// 按主对话分组受影响的问题 id（行已按主对话排序）。
fn group_by_master(rows: &[QuestionRow]) -> Vec<(String, Vec<String>)> {
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for row in rows {
        match groups.last_mut() {
            Some((master, ids)) if *master == row.master_thread_id => ids.push(row.id.clone()),
            _ => groups.push((row.master_thread_id.clone(), vec![row.id.clone()])),
        }
    }
    groups
}

/// 结算一次认领；迟到的结算（租约已被别人接手或问题已改答）什么也不做。
pub fn settle(
    conn: &Connection,
    claim_id: &str,
    delivered: bool,
    segment_id: Option<&str>,
    error: Option<&str>,
    now_ms: i64,
) -> QuestionResult<Applied<()>> {
    let tx = immediate(conn)?;
    let rows = store::claimed(&tx, claim_id)?;
    if rows.is_empty() {
        return Ok(Applied::quiet(()));
    }
    let error = rules::delivery_error(error);
    if delivered {
        let segment_id = segment_id.filter(|id| !id.is_empty());
        store::settle_delivered(&tx, claim_id, segment_id, now_ms)?;
    } else {
        store::settle_failed(&tx, claim_id, error.as_deref(), now_ms)?;
    }
    let mut events = Vec::new();
    for (master, ids) in group_by_master(&rows) {
        events.push(changed(&tx, &master, ids)?);
    }
    let mut inbox: Vec<String> = Vec::new();
    if !delivered {
        for row in &rows {
            let attempts = row.delivery_attempts + i64::from(error.is_some());
            if attempts < QUESTION_DELIVERY_MAX_ATTEMPTS
                && !inbox.contains(&row.answer_to_thread_id)
            {
                inbox.push(row.answer_to_thread_id.clone());
            }
        }
    }
    tx.commit()?;
    Ok(Applied {
        value: (),
        changed: events,
        inbox,
    })
}

/// 对话删除的级联，只改库不广播：调用方在自己的事务里调用，提交后再 [`notify`]。
pub fn cascade_thread_deleted(
    conn: &Connection,
    thread_id: &str,
    now_ms: i64,
) -> rusqlite::Result<Vec<ThreadQuestionChangedPayload>> {
    let voided = CascadeVoid {
        void_by: VOID_BY_SYSTEM,
        source_deleted: VOID_REASON_SOURCE_DELETED,
        target_deleted: VOID_REASON_TARGET_DELETED,
    };
    let outcome = store::delete_thread(conn, thread_id, voided, now_ms)?;
    let mut events = Vec::with_capacity(outcome.masters.len());
    for (master, ids) in outcome.masters {
        let pending_count = store::count_pending(conn, &master)?;
        events.push(ThreadQuestionChangedPayload {
            master_thread_id: master,
            question_ids: ids,
            pending_count,
        });
    }
    Ok(events)
}

/// 单条对话删除时的级联（与 `thread_link::service::on_thread_deleted` 同一时机广播）。
pub fn on_thread_deleted(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let events = cascade_thread_deleted(conn, thread_id, now_ms)?;
    notify(&events, &[]);
    Ok(())
}

/// `delay_ms` 后再提醒 `thread_id` 有回答待回传（提问卡问题的暂缓认领结束时）；best-effort。
pub fn notify_inbox_later(thread_id: String, delay_ms: i64) {
    let delay = std::time::Duration::from_millis(u64::try_from(delay_ms).unwrap_or_default());
    crate::runtime::spawn_background(async move {
        tokio::time::sleep(delay).await;
        notify(&[], &[thread_id]);
    });
}

/// 广播问题表变化与待回传提醒；best-effort，前端在启动与每轮结束时还会主动补查。
pub fn notify(changed: &[ThreadQuestionChangedPayload], inbox: &[String]) {
    if changed.is_empty() && inbox.is_empty() {
        return;
    }
    let Ok(app) = crate::host::context() else {
        return;
    };
    for payload in changed {
        if let Err(error) = app.emit(THREAD_QUESTION_CHANGED, payload) {
            tracing::warn!(%error, "emit thread_question_changed failed");
        }
    }
    for thread_id in inbox {
        let payload = ThreadQuestionInboxChangedPayload {
            thread_id: thread_id.clone(),
        };
        if let Err(error) = app.emit(THREAD_QUESTION_INBOX_CHANGED, payload) {
            tracing::warn!(%error, thread_id, "emit thread_question_inbox_changed failed");
        }
    }
}
