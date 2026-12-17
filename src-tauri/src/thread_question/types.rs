//! 问题表的对外类型：命令返回值、事件 payload、送达引用与业务错误。字段 snake_case，与 thread_link 一致。

use serde::{Deserialize, Serialize};

use super::codes;
use super::constants::MIRROR_SOURCE_KINDS;
use crate::storage::db::thread_question::QuestionRow;

/// 一个问题（不含租约 id）。`options` 没有选项时为空数组；`answer_option` 存选项文本。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestion {
    pub id: String,
    pub master_thread_id: String,
    pub no: i64,
    /// `user` / `master_agent` / `slave_agent` / `agent_card`（ask_user 提问卡镜像）；
    /// 旧设计里的 `slave_card` 宿主不再写入。
    pub source_kind: String,
    pub source_thread_id: String,
    pub source_turn_id: String,
    pub source_message_id: Option<String>,
    pub source_seq_no: Option<i64>,
    pub source_turn_no: Option<i64>,
    pub source_excerpt: Option<String>,
    pub source_title: Option<String>,
    /// 卡片 id：只有 `source_kind` 为 `agent_card`（提问卡 `questionId`）或 `agent_confirm`（确认卡
    /// `approvalId`）时有值，前端据此把记录与对话里的卡片对上；其它来源一律为 `None`（不外露 peer 消息 id）。
    pub via_card_id: Option<String>,
    /// 卡片只读镜像的类别：`confirm` / `credential` / `secret_env` / `login_state` / `share`；
    /// `None` 是普通问题。镜像的 `no` 是负数、`body` 恒为空、`answer_text` 恒为 `None`，
    /// 结局在 `answer_option`（approved / rejected / answered / saved）或 `void_reason`。
    pub card_kind: Option<String>,
    pub title: String,
    pub body: String,
    pub options: Vec<String>,
    pub answer_to_thread_id: String,
    /// `pending` / `answered` / `delivered` / `void`。
    pub status: String,
    pub answer_text: Option<String>,
    pub answer_option: Option<String>,
    pub answered_at_ms: Option<i64>,
    pub delivery_attempts: i64,
    pub delivery_error: Option<String>,
    pub delivered_at_ms: Option<i64>,
    pub delivered_segment_id: Option<String>,
    pub void_by: Option<String>,
    pub void_reason: Option<String>,
    pub revision: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

impl From<QuestionRow> for ThreadQuestion {
    fn from(row: QuestionRow) -> Self {
        let via_card_id = row
            .via_peer_message_id
            .filter(|_| MIRROR_SOURCE_KINDS.contains(&row.source_kind.as_str()));
        Self {
            via_card_id,
            card_kind: row.card_kind,
            id: row.id,
            master_thread_id: row.master_thread_id,
            no: row.no,
            source_kind: row.source_kind,
            source_thread_id: row.source_thread_id,
            source_turn_id: row.source_turn_id,
            source_message_id: row.source_message_id,
            source_seq_no: row.source_seq_no,
            source_turn_no: row.source_turn_no,
            source_excerpt: row.source_excerpt,
            source_title: row.source_title,
            title: row.title,
            body: row.body,
            options: row.options,
            answer_to_thread_id: row.answer_to_thread_id,
            status: row.status,
            answer_text: row.answer_text,
            answer_option: row.answer_option,
            answered_at_ms: row.answered_at_ms,
            delivery_attempts: row.delivery_attempts,
            delivery_error: row.delivery_error,
            delivered_at_ms: row.delivered_at_ms,
            delivered_segment_id: row.delivered_segment_id,
            void_by: row.void_by,
            void_reason: row.void_reason,
            revision: row.revision,
            created_at_ms: row.created_at_ms,
            updated_at_ms: row.updated_at_ms,
        }
    }
}

/// `thread_question_list` 的返回值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestionList {
    pub questions: Vec<ThreadQuestion>,
    pub pending_count: i64,
}

/// 跨主对话待答汇总里的一条：问题 + 主对话、来源对话的当前标题（对话已删时为 `None`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestionPendingItem {
    pub question: ThreadQuestion,
    pub master_title: Option<String>,
    pub source_thread_title: Option<String>,
}

/// `thread_question_pending_all` 的返回值：所有主对话里待回答的问题，等得最久的在前；
/// `count` 恒等于 `items.len()`。刷新复用 `thread_question_changed`，不另设事件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestionPendingAll {
    pub items: Vec<ThreadQuestionPendingItem>,
    pub count: i64,
}

/// `thread_question_claim` 的返回值：这次认领到的已答问题，回传到 `thread_id`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestionClaim {
    pub claim_id: String,
    pub thread_id: String,
    pub lease_until_ms: i64,
    pub questions: Vec<ThreadQuestion>,
}

/// `thread_question_changed` 事件：主对话的问题表有变化（主对话被删时 `question_ids` 为空）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestionChangedPayload {
    pub master_thread_id: String,
    pub question_ids: Vec<String>,
    pub pending_count: i64,
}

/// `thread_question_inbox_changed` 事件：有回答等着回传到这条对话。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadQuestionInboxChangedPayload {
    pub thread_id: String,
}

/// 回传一轮时随 `SendMessageRequest.question_answers` 下发的问题引用（sidecar 写进 foot
/// `question_answers`）。由前端按认领结果拼：`no` 为 `Q-<no>`，`text` 为问题原文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct QuestionAnswerRef {
    pub id: String,
    pub no: String,
    pub from: String,
    pub source_thread_id: String,
    pub source_turn_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_no: Option<i64>,
    pub text: String,
}

/// `thread_question_answer_batch` 的一条（字段同单条 `thread_question_answer`）。`handoff` 只对
/// 提问卡问题（`agent_card`）有意义：为真时先暂缓认领，留给前端转交给仍在等的卡片。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BatchAnswerItem {
    pub id: String,
    pub answer_text: String,
    #[serde(default)]
    pub answer_option: Option<String>,
    pub base_revision: i64,
    #[serde(default)]
    pub handoff: bool,
}

/// 批量作答里一条的结果：成功时带重读的问题；失败时带错误码（`QUESTION_STATE_CONFLICT` /
/// `QUESTION_READ_ONLY` / `QUESTION_NOT_FOUND` / `QUESTION_BODY_INVALID`）与说明。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BatchAnswerItemResult {
    pub id: String,
    pub ok: bool,
    pub question: Option<ThreadQuestion>,
    pub code: Option<String>,
    pub message: Option<String>,
}

/// `thread_question_answer_batch` 的返回值：与入参同序，部分成功。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BatchAnswerResult {
    pub results: Vec<BatchAnswerItemResult>,
}

/// 业务错误：`code` 取 [`codes`]，只有存储失败可重试。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestionError {
    pub code: &'static str,
    pub message: String,
}

impl QuestionError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn retryable(&self) -> bool {
        self.code == codes::QUESTION_STORE_FAILED
    }
}

impl From<rusqlite::Error> for QuestionError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(codes::QUESTION_STORE_FAILED, error.to_string())
    }
}

/// 写操作的结果连同提交后要广播的事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Applied<T> {
    pub value: T,
    pub changed: Vec<ThreadQuestionChangedPayload>,
    pub inbox: Vec<String>,
}

impl<T> Applied<T> {
    pub(crate) fn quiet(value: T) -> Self {
        Self {
            value,
            changed: Vec::new(),
            inbox: Vec::new(),
        }
    }
}
