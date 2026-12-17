//! 回答、改答与作废，以及卡片镜像的只读护栏（方案 §6.5）。
//!
//! [`answer_in`] 是单条命令与批量作答（`service_batch`）共用的内层：在调用方给的事务里校验、写回答、
//! 按 `handoff` 决定要不要暂缓认领；外壳 [`answer`] 的行为与拆分前一致（提问卡问题一律暂缓）。
//! 只读护栏 [`ensure_writable`] 挂在 [`editable`] 里，回答、作废、Agent 关闭、批量作答都经过它。

use rusqlite::Connection;

// 本文件经 `#[path]` 挂成 `service::answer`：`super` 是 `service`，`super::super` 才是 `thread_question`。
use super::super::codes;
use super::super::constants::{
    QUESTION_CARD_HANDOFF_MS, SOURCE_KIND_AGENT_CARD, SOURCE_KIND_AGENT_CONFIRM, VOID_BY_USER,
};
use super::super::rules;
use super::super::types::{Applied, QuestionError, ThreadQuestion};
use super::{changed, conflict, immediate, not_found, notify_inbox_later, reload, QuestionResult};
use crate::storage::db::thread_question::{
    self as store, QuestionRow, STATUS_ANSWERED, STATUS_PENDING,
};

/// 卡片镜像（`card_kind` 非空，或来源是确认卡）只能回对话里的卡上处理：面板与 Agent 都不能改它。
pub(crate) fn ensure_writable(row: &QuestionRow) -> QuestionResult<()> {
    if row.card_kind.is_some() || row.source_kind == SOURCE_KIND_AGENT_CONFIRM {
        return Err(QuestionError::new(
            codes::QUESTION_READ_ONLY,
            format!(
                "question {} mirrors a card in the conversation; handle it on the card",
                row.id
            ),
        ));
    }
    Ok(())
}

/// 按 id 取行，不存在时返回 `QUESTION_NOT_FOUND`。
pub(crate) fn existing(conn: &Connection, id: &str) -> QuestionResult<QuestionRow> {
    store::get(conn, id)?.ok_or_else(|| not_found(id))
}

/// 校验存在、可写（不是镜像）、版本一致，且状态在 `allowed` 里。
fn editable(
    conn: &Connection,
    id: &str,
    base_revision: i64,
    allowed: [&str; 2],
) -> QuestionResult<QuestionRow> {
    let row = existing(conn, id)?;
    ensure_writable(&row)?;
    if !allowed.contains(&row.status.as_str()) {
        return Err(conflict("question is already delivered or void"));
    }
    if row.revision != base_revision {
        return Err(conflict("question changed elsewhere; reload and retry"));
    }
    Ok(row)
}

/// 一条回答的入参（批量作答逐条用；单条命令由 [`answer`] 组装）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AnswerInput<'a> {
    pub id: &'a str,
    pub answer_text: &'a str,
    pub answer_option: Option<&'a str>,
    pub base_revision: i64,
    /// 提问卡问题是否先暂缓认领、留给前端转交给仍在等的卡片；普通问题不看它，永不暂缓。
    pub handoff: bool,
}

/// 在 `tx` 里写一条回答（不提交）。返回重读的问题与是否暂缓了认领。
pub(crate) fn answer_in(
    tx: &Connection,
    input: AnswerInput<'_>,
    now_ms: i64,
) -> QuestionResult<(ThreadQuestion, bool)> {
    let id = input.id;
    let row = editable(
        tx,
        id,
        input.base_revision,
        [STATUS_PENDING, STATUS_ANSWERED],
    )?;
    let (text, option) =
        rules::answer_content(&row.options, input.answer_text, input.answer_option)?;
    if store::answer(tx, id, input.base_revision, text, option, now_ms)? == 0 {
        return Err(conflict("question changed elsewhere; reload and retry"));
    }
    let held = input.handoff && row.source_kind == SOURCE_KIND_AGENT_CARD;
    if held {
        store::hold(tx, id, now_ms + QUESTION_CARD_HANDOFF_MS)?;
    }
    Ok((reload(tx, id)?, held))
}

/// 回答或改答：只用于待答、已答未送达的问题；改答后回传计数与错误清零，重新等待回传。
/// 提问卡问题（`agent_card`）先暂缓认领 [`QUESTION_CARD_HANDOFF_MS`]、不立即提醒回传，留给前端
/// 转交给仍在等待的卡片；命令层随后调 [`after_answer`] 在暂缓结束时补发提醒。
pub fn answer(
    conn: &Connection,
    id: &str,
    answer_text: &str,
    answer_option: Option<&str>,
    base_revision: i64,
    now_ms: i64,
) -> QuestionResult<Applied<ThreadQuestion>> {
    let tx = immediate(conn)?;
    let input = AnswerInput {
        id,
        answer_text,
        answer_option,
        base_revision,
        handoff: true,
    };
    let (value, held) = answer_in(&tx, input, now_ms)?;
    let event = changed(&tx, &value.master_thread_id, vec![id.to_owned()])?;
    tx.commit()?;
    let inbox = if held {
        Vec::new()
    } else {
        vec![value.answer_to_thread_id.clone()]
    };
    Ok(Applied {
        value,
        changed: vec![event],
        inbox,
    })
}

/// 提问卡问题在表里答完：暂缓结束后补发 `thread_question_inbox_changed`，卡片没收下就照常回传。
pub fn after_answer(question: &ThreadQuestion) {
    if question.source_kind == SOURCE_KIND_AGENT_CARD && question.status == STATUS_ANSWERED {
        notify_inbox_later(
            question.answer_to_thread_id.clone(),
            QUESTION_CARD_HANDOFF_MS,
        );
    }
}

/// 用户作废：已送达的不能作废；已写的回答保留。
pub fn void(
    conn: &Connection,
    id: &str,
    reason: &str,
    base_revision: i64,
    now_ms: i64,
) -> QuestionResult<Applied<ThreadQuestion>> {
    void_as(conn, id, reason, base_revision, VOID_BY_USER, now_ms)
}

/// 作废并记下作废人（`user` / `source`）；规则同 [`void`]。
pub(crate) fn void_as(
    conn: &Connection,
    id: &str,
    reason: &str,
    base_revision: i64,
    void_by: &str,
    now_ms: i64,
) -> QuestionResult<Applied<ThreadQuestion>> {
    let reason = rules::void_reason(reason)?;
    let tx = immediate(conn)?;
    let row = editable(&tx, id, base_revision, [STATUS_PENDING, STATUS_ANSWERED])?;
    if store::void(&tx, id, base_revision, void_by, reason, now_ms)? == 0 {
        return Err(conflict("question changed elsewhere; reload and retry"));
    }
    let value = reload(&tx, id)?;
    let event = changed(&tx, &row.master_thread_id, vec![id.to_owned()])?;
    tx.commit()?;
    Ok(Applied {
        value,
        changed: vec![event],
        inbox: Vec::new(),
    })
}
