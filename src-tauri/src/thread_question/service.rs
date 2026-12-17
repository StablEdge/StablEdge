//! 问题表规则：记录、列出、回答、作废、认领、结算，以及对话删除的级联。
//!
//! 写操作都在一个 IMMEDIATE 事务里先校验再改，返回 [`Applied`]：命令层提交后据它广播
//! `thread_question_changed` / `thread_question_inbox_changed`。认领的租约语义照搬 peer：
//! 租约 `peer::types::CLAIM_LEASE_MS`，过期即可被重新认领；结算按 `claim_id` 匹配，迟到的结算不生效。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::codes;
use super::constants::{QUESTION_ID_PREFIX, QUESTION_PENDING_MAX, SOURCE_KIND_USER};
use super::rules;
use super::types::{
    Applied, QuestionError, ThreadQuestion, ThreadQuestionChangedPayload, ThreadQuestionList,
};
use crate::storage::db::thread_link;
use crate::storage::db::thread_question::{self as store, QuestionRow, STATUS_PENDING};

type QuestionResult<T> = Result<T, QuestionError>;

/// `thread_question_add` 的入参（来源出处由前端按当前轮给出，标题与轮次由宿主补）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewQuestion {
    pub master_thread_id: String,
    pub title: String,
    pub body: String,
    pub options: Vec<String>,
    pub source_turn_id: String,
    pub source_message_id: Option<String>,
    pub source_seq_no: Option<i64>,
    pub source_excerpt: Option<String>,
}

pub(crate) fn immediate(conn: &Connection) -> QuestionResult<Transaction<'_>> {
    Ok(Transaction::new_unchecked(
        conn,
        TransactionBehavior::Immediate,
    )?)
}

fn not_found(id: &str) -> QuestionError {
    QuestionError::new(
        codes::QUESTION_NOT_FOUND,
        format!("question {id} does not exist"),
    )
}

fn conflict(message: &str) -> QuestionError {
    QuestionError::new(codes::QUESTION_STATE_CONFLICT, message)
}

/// 只有带从对话的可见主对话才有问题表。
fn require_master(conn: &Connection, master_thread_id: &str) -> QuestionResult<()> {
    let visible = thread_link::thread_presence(conn, master_thread_id)?
        .is_some_and(|presence| !presence.hidden);
    if !visible || thread_link::slave_ids(conn, master_thread_id)?.is_empty() {
        return Err(QuestionError::new(
            codes::QUESTION_NOT_PERMITTED,
            format!(
                "conversation {master_thread_id} is not a main conversation with sub-conversations"
            ),
        ));
    }
    Ok(())
}

pub(crate) fn changed(
    conn: &Connection,
    master_thread_id: &str,
    question_ids: Vec<String>,
) -> QuestionResult<ThreadQuestionChangedPayload> {
    Ok(ThreadQuestionChangedPayload {
        master_thread_id: master_thread_id.to_owned(),
        question_ids,
        pending_count: store::count_pending(conn, master_thread_id)?,
    })
}

fn reload(conn: &Connection, id: &str) -> QuestionResult<ThreadQuestion> {
    store::get(conn, id)?
        .map(ThreadQuestion::from)
        .ok_or_else(|| not_found(id))
}

/// 读不到轮次不影响记问题：「第几轮」只用于展示，拿不到就留空。
fn turn_no(conn: &Connection, thread_id: &str, input: &NewQuestion) -> Option<i64> {
    store::user_turn_no(conn, thread_id, &input.source_turn_id, input.source_seq_no).unwrap_or_else(
        |error| {
            tracing::warn!(%error, "compute question source_turn_no failed");
            None
        },
    )
}

/// 问题记在哪、谁问的、回答送给谁：用户记的由 [`add`] 填，Agent 提的由宿主按调用对话填。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Origin<'a> {
    pub master_thread_id: &'a str,
    pub source_kind: &'static str,
    pub source_thread_id: &'a str,
    pub answer_to_thread_id: &'a str,
    /// 提问卡 id（只有 `agent_card`），写进 `via_peer_message_id`。
    pub via: Option<&'a str>,
}

/// 用户在主对话里记一个问题：来源与回答目标都是主对话本身，编号取当前最大值加一。
pub fn add(
    conn: &Connection,
    input: &NewQuestion,
    now_ms: i64,
) -> QuestionResult<Applied<ThreadQuestion>> {
    let master = input.master_thread_id.as_str();
    let origin = Origin {
        master_thread_id: master,
        source_kind: SOURCE_KIND_USER,
        source_thread_id: master,
        answer_to_thread_id: master,
        via: None,
    };
    record(conn, input, origin, now_ms, |tx| {
        require_master(tx, master)?;
        check_pending_max(tx, master)
    })
}

/// 每个主对话的待答总上限（普通问题口径：`card_kind IS NULL`，含用户记的、question_ask 与 ask_user
/// 提问卡）。用户记问题与 ask_user 提问卡入表都经过它，防止表无限增长。
pub(crate) fn check_pending_max(conn: &Connection, master: &str) -> QuestionResult<()> {
    let pending = store::mirror::count_open_questions(conn, master)?;
    if usize::try_from(pending).unwrap_or(usize::MAX) >= QUESTION_PENDING_MAX {
        return Err(QuestionError::new(
            codes::QUESTION_PENDING_LIMIT,
            format!("a conversation holds at most {QUESTION_PENDING_MAX} pending questions"),
        ));
    }
    Ok(())
}

/// 记一个问题：校验并中和正文，在同一事务里先跑 `check`（权限与限流），再分配编号、写入。
/// 提交后由调用方按返回的 [`Applied`] 广播。
pub(crate) fn record(
    conn: &Connection,
    input: &NewQuestion,
    origin: Origin<'_>,
    now_ms: i64,
    check: impl FnOnce(&Connection) -> QuestionResult<()>,
) -> QuestionResult<Applied<ThreadQuestion>> {
    let content = rules::question_content(
        &input.title,
        &input.body,
        &input.options,
        input.source_excerpt.as_deref(),
    )?;
    let master = origin.master_thread_id;
    let tx = immediate(conn)?;
    check(&tx)?;
    let id = format!("{QUESTION_ID_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let row = QuestionRow {
        id: id.clone(),
        master_thread_id: master.to_owned(),
        no: store::max_no(&tx, master)?.map_or(1, |max| max + 1),
        source_kind: origin.source_kind.to_owned(),
        source_thread_id: origin.source_thread_id.to_owned(),
        source_turn_id: input.source_turn_id.clone(),
        source_message_id: input.source_message_id.clone(),
        source_seq_no: input.source_seq_no,
        source_turn_no: turn_no(&tx, origin.source_thread_id, input),
        source_excerpt: content.excerpt,
        source_title: store::thread_title(&tx, origin.source_thread_id)?,
        title: content.title,
        body: content.body,
        options: content.options,
        answer_to_thread_id: origin.answer_to_thread_id.to_owned(),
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
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
        via_peer_message_id: origin.via.map(str::to_owned),
        card_kind: None,
    };
    store::insert(&tx, &row)?;
    let event = changed(&tx, master, vec![id])?;
    tx.commit()?;
    Ok(Applied {
        value: ThreadQuestion::from(row),
        changed: vec![event],
        inbox: Vec::new(),
    })
}

/// 主对话的问题，按编号升序；`status` 为 `None` 时返回全部。
pub fn list(
    conn: &Connection,
    master_thread_id: &str,
    status: Option<&str>,
) -> QuestionResult<ThreadQuestionList> {
    let questions = store::list(conn, master_thread_id, status)?
        .into_iter()
        .map(ThreadQuestion::from)
        .collect();
    Ok(ThreadQuestionList {
        questions,
        pending_count: store::count_pending(conn, master_thread_id)?,
    })
}

// 回答 / 作废与镜像的只读护栏（方案 §6.5）；批量作答复用同一个内层。
#[path = "service_answer.rs"]
mod answer;
pub use answer::{after_answer, answer, void};
pub(crate) use answer::{answer_in, ensure_writable, existing, void_as, AnswerInput};
#[path = "service_batch.rs"]
mod batch;
pub use batch::answer_batch;

#[path = "service_delivery.rs"]
mod delivery;
pub use delivery::{
    cascade_thread_deleted, claim, notify, notify_inbox_later, on_thread_deleted, settle,
};

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
