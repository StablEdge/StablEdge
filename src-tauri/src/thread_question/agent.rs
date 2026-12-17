//! Agent 提问：`/secure/question/ask|list|resolve` 背后的规则。
//!
//! 调用对话（`caller`）由 sidecar 按当前轮的 thread 填写，模型传不进来；这里再校验它可见、
//! 在适用范围内（[`super::scope::question_scope`]），归属、来源、回答目标全部由宿主按调用对话
//! 推出，请求里别的 thread 字段一概不看。记录复用 [`service::record`]（正文校验、中和、编号）。

use rusqlite::Connection;
use serde::Serialize;

use super::codes;
use super::constants::{
    AGENT_SOURCE_KINDS, LIST_STATUS_ALL, LIST_STATUS_ANSWERED, LIST_STATUS_DELIVERED,
    LIST_STATUS_OPEN, QUESTION_ANSWER_SUMMARY_MAX_CHARS, QUESTION_BODY_MAX_CHARS,
    QUESTION_GROUP_OPEN_MAX, QUESTION_TURN_ASK_MAX, QUESTION_TURN_WINDOW_MS,
    SOURCE_KIND_AGENT_CARD, VOID_BY_SOURCE,
};
use super::scope::{self, Placement};
use super::service::{self, NewQuestion, Origin};
use super::types::{Applied, QuestionError, ThreadQuestion};
use crate::storage::db::thread_question::{
    self as store, STATUS_ANSWERED, STATUS_DELIVERED, STATUS_PENDING,
};

type AgentResult<T> = Result<T, QuestionError>;

/// `/secure/question/ask` 的内容与出处（出处由 sidecar 从运行时上下文填，可为空）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AskInput {
    pub title: String,
    pub body: String,
    pub options: Vec<String>,
    pub turn_id: String,
    pub message_id: Option<String>,
    pub seq_no: Option<i64>,
    /// ask_user 提问卡 id：带了就记为 `agent_card`，同一张卡重复记返回已有的那条。
    pub via_card_id: Option<String>,
}

/// 提问卡上的回答（`/secure/question/card_answered`）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CardAnswer {
    pub via_card_id: String,
    pub answer_text: String,
    pub answer_option: Option<String>,
}

/// 上限拒绝（[`codes::CARD_SOFT_LIMIT_CODES`]）：提问卡遇到它时不算失败（卡照常弹，只是不进表）。
pub fn is_limit(error: &QuestionError) -> bool {
    codes::CARD_SOFT_LIMIT_CODES.contains(&error.code)
}

/// `/secure/question/list` 的一条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentQuestionItem {
    pub id: String,
    pub no: i64,
    pub title: String,
    pub status: String,
    pub source_thread_id: String,
    pub source_title: Option<String>,
    /// 回答（选项与文字）的前 [`QUESTION_ANSWER_SUMMARY_MAX_CHARS`] 个字符；未答为 `None`。
    pub answer: Option<String>,
}

/// 调用对话可见且在适用范围内，返回它的归属。
fn eligible_caller(conn: &Connection, caller: &str) -> AgentResult<Placement> {
    let caller = caller.trim();
    if caller.is_empty() {
        return Err(QuestionError::new(
            codes::QUESTION_ARGUMENT_INVALID,
            "current conversation is unknown",
        ));
    }
    // 可见性、子代理守卫都在 `scope::is_linked` 里，这里不再重复判断。
    scope::placement(conn, caller)?.ok_or_else(|| {
        QuestionError::new(
            codes::QUESTION_NOT_ELIGIBLE,
            "this conversation is not linked to other conversations as a main conversation or co-conversation",
        )
    })
}

/// 组内待答上限与本轮提问上限。轮次 id 为空时按 [`QUESTION_TURN_WINDOW_MS`] 时间窗口计。
fn check_limits(
    conn: &Connection,
    master: &str,
    caller: &str,
    turn_id: &str,
    now_ms: i64,
) -> AgentResult<()> {
    let open = store::mirror::count_open_questions(conn, master)?;
    if usize::try_from(open).unwrap_or(usize::MAX) >= QUESTION_GROUP_OPEN_MAX {
        return Err(QuestionError::new(
            codes::QUESTION_GROUP_OPEN_LIMIT,
            format!("{QUESTION_GROUP_OPEN_MAX} questions are already open in this group; handle the existing questions first"),
        ));
    }
    let since = now_ms - QUESTION_TURN_WINDOW_MS;
    let asked = store::count_asked(conn, caller, &AGENT_SOURCE_KINDS, turn_id, since)?;
    if usize::try_from(asked).unwrap_or(usize::MAX) >= QUESTION_TURN_ASK_MAX {
        return Err(QuestionError::new(
            codes::QUESTION_TURN_LIMIT,
            format!("at most {QUESTION_TURN_ASK_MAX} questions per turn; handle the existing questions first"),
        ));
    }
    Ok(())
}

/// Agent 提一个问题（记到调用对话所属的组）。ask_user 卡（`via`）不过限流、只受总上限（用户 11-22 定）。
pub fn ask(
    conn: &Connection,
    caller: &str,
    input: &AskInput,
    now_ms: i64,
) -> AgentResult<Applied<ThreadQuestion>> {
    let caller = caller.trim();
    let placement = eligible_caller(conn, caller)?;
    let via = input
        .via_card_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    if let Some(via) = via {
        let known = store::find_by_via(conn, via, SOURCE_KIND_AGENT_CARD)?;
        if let Some(row) = known.into_iter().find(|row| row.source_thread_id == caller) {
            return Ok(Applied::quiet(ThreadQuestion::from(row)));
        }
    }
    let turn_id = input.turn_id.trim().to_owned();
    let question = NewQuestion {
        master_thread_id: placement.master_thread_id.clone(),
        title: input.title.clone(),
        body: input.body.clone(),
        options: input.options.clone(),
        source_turn_id: turn_id.clone(),
        source_message_id: input.message_id.clone().filter(|id| !id.trim().is_empty()),
        source_seq_no: input.seq_no,
        source_excerpt: None,
    };
    let origin = Origin {
        master_thread_id: &placement.master_thread_id,
        source_kind: if via.is_some() {
            SOURCE_KIND_AGENT_CARD
        } else {
            placement.source_kind
        },
        source_thread_id: caller,
        answer_to_thread_id: caller,
        via,
    };
    service::record(conn, &question, origin, now_ms, |tx| match via {
        Some(_) => service::check_pending_max(tx, &placement.master_thread_id),
        None => check_limits(tx, &placement.master_thread_id, caller, &turn_id, now_ms),
    })
}

/// `status` 取值到库里的状态；`None` 表示全部（含作废）。
fn status_filter(status: Option<&str>) -> AgentResult<Option<&'static str>> {
    match status
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(LIST_STATUS_OPEN)
    {
        LIST_STATUS_OPEN => Ok(Some(STATUS_PENDING)),
        LIST_STATUS_ANSWERED => Ok(Some(STATUS_ANSWERED)),
        LIST_STATUS_DELIVERED => Ok(Some(STATUS_DELIVERED)),
        LIST_STATUS_ALL => Ok(None),
        other => Err(QuestionError::new(
            codes::QUESTION_ARGUMENT_INVALID,
            format!("status must be open, answered, delivered or all, got {other}"),
        )),
    }
}

fn answer_summary(question: &ThreadQuestion) -> Option<String> {
    let parts: Vec<&str> = [
        question.answer_option.as_deref(),
        question.answer_text.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .filter(|text| !text.is_empty())
    .collect();
    (!parts.is_empty()).then(|| {
        parts
            .join(" / ")
            .chars()
            .take(QUESTION_ANSWER_SUMMARY_MAX_CHARS)
            .collect()
    })
}

/// 调用对话所属那一组的问题，按编号升序。返回 `(master_thread_id, 问题)`；卡片镜像不给 Agent。
pub fn list(
    conn: &Connection,
    caller: &str,
    status: Option<&str>,
) -> AgentResult<(String, Vec<AgentQuestionItem>)> {
    let filter = status_filter(status)?;
    let placement = eligible_caller(conn, caller)?;
    let listed = service::list(conn, &placement.master_thread_id, filter)?;
    let items = listed
        .questions
        .into_iter()
        .filter(|q| q.card_kind.is_none())
        .map(|q| AgentQuestionItem {
            answer: answer_summary(&q),
            id: q.id,
            no: q.no,
            title: q.title,
            status: q.status,
            source_thread_id: q.source_thread_id,
            source_title: q.source_title,
        })
        .collect();
    Ok((placement.master_thread_id, items))
}

/// 提问对话关掉自己的 Agent 提的、还没送达的问题（复用 `void`，作废人记 `source`）。
pub fn resolve(
    conn: &Connection,
    caller: &str,
    id: &str,
    reason: &str,
    now_ms: i64,
) -> AgentResult<Applied<ThreadQuestion>> {
    let caller = caller.trim();
    eligible_caller(conn, caller)?;
    let id = id.trim();
    let row = service::existing(conn, id)?;
    service::ensure_writable(&row)?;
    if row.source_thread_id != caller || !AGENT_SOURCE_KINDS.contains(&row.source_kind.as_str()) {
        return Err(QuestionError::new(
            codes::QUESTION_NOT_OWNER,
            "only questions asked by this conversation's Agent can be resolved here",
        ));
    }
    service::void_as(conn, id, reason, row.revision, VOID_BY_SOURCE, now_ms)
}

/// 用户在提问卡上作答（卡片仍在等待，答案当轮已交给 Agent）：对应记录直接记为已送达，不走认领。
/// `caller` 非空时只认它自己提的；找不到记录（没进表、已送达或已作废）时什么也不做。
/// 答案来自卡片，可能不在问题的选项里（多选、自由输入），只截断不校验；两者都空时保留已写的回答。
pub fn card_answered(
    conn: &Connection,
    caller: &str,
    answer: &CardAnswer,
    now_ms: i64,
) -> AgentResult<Applied<Vec<ThreadQuestion>>> {
    let via = answer.via_card_id.trim();
    if via.is_empty() {
        return Err(QuestionError::new(
            codes::QUESTION_ARGUMENT_INVALID,
            "via_card_id is required",
        ));
    }
    let caller = caller.trim();
    let clip = |text: &str| -> String { text.chars().take(QUESTION_BODY_MAX_CHARS).collect() };
    let text = clip(&answer.answer_text);
    let option = answer
        .answer_option
        .as_deref()
        .filter(|o| !o.trim().is_empty())
        .map(clip);
    let written =
        (!text.trim().is_empty() || option.is_some()).then_some((text.as_str(), option.as_deref()));
    let tx = service::immediate(conn)?;
    let mut done = Vec::new();
    let mut changed = Vec::new();
    for row in store::find_by_via(&tx, via, SOURCE_KIND_AGENT_CARD)? {
        if !caller.is_empty() && row.source_thread_id != caller {
            continue;
        }
        if store::mark_card_delivered(&tx, &row.id, written, now_ms)? == 0 {
            continue;
        }
        changed.push(service::changed(
            &tx,
            &row.master_thread_id,
            vec![row.id.clone()],
        )?);
        if let Some(updated) = store::get(&tx, &row.id)? {
            done.push(ThreadQuestion::from(updated));
        }
    }
    tx.commit()?;
    Ok(Applied {
        value: done,
        changed,
        inbox: Vec::new(),
    })
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_card_tests.rs"]
mod card_tests;

#[cfg(test)]
#[path = "scope_tests.rs"]
mod scope_tests;
