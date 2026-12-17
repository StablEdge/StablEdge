//! 问题表命令：`thread_question_add` / `_list` / `_pending_all` / `_answer` / `_answer_batch` /
//! `_void` / `_claim` / `_settle` / `_card_settled`。
//!
//! 薄入口：列表、汇总、回答、批量回答、作废的主体在 [`super::thread_question_core`]（终端桥共用）；
//! 规则在 [`crate::thread_question::service`]。写命令（含认领、结算）持账号写锁与对话索引锁（与删除
//! 对话互斥），提交后广播 `thread_question_changed` / `thread_question_inbox_changed`。

use tauri::{State, Window};

use super::thread_question_core::{self as core, now_ms, write, QuestionAnswerInput};
use crate::commands::error::CommandResult;
use crate::state::{AccountScopeToken, AppState};
use crate::thread_question::agent::{self, CardAnswer};
use crate::thread_question::service::{self, NewQuestion};
use crate::thread_question::types::{
    Applied, BatchAnswerItem, BatchAnswerResult, ThreadQuestion, ThreadQuestionClaim,
    ThreadQuestionList, ThreadQuestionPendingAll,
};

/// 在主对话里记一个问题（来源与回答目标都是主对话本身）。
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn thread_question_add(
    state: State<'_, AppState>,
    master_thread_id: String,
    title: String,
    body: String,
    options: Option<Vec<String>>,
    source_turn_id: String,
    source_message_id: Option<String>,
    source_seq_no: Option<i64>,
    source_excerpt: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadQuestion> {
    let input = NewQuestion {
        master_thread_id,
        title,
        body,
        options: options.unwrap_or_default(),
        source_turn_id,
        source_message_id,
        source_seq_no,
        source_excerpt,
    };
    write(
        state.inner(),
        &scope_token,
        "thread_question_add",
        move |conn| service::add(conn, &input, now_ms()),
    )
    .await
}

/// 主对话的问题，按编号升序；不传 `status` 返回全部。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_list(
    state: State<'_, AppState>,
    master_thread_id: String,
    status: Option<String>,
) -> CommandResult<ThreadQuestionList> {
    core::list(state.inner(), master_thread_id, status).await
}

/// 所有主对话里待回答的问题，等得最久的在前（待办页「等你回答」）。只读；刷新跟随
/// `thread_question_changed`。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_pending_all(
    state: State<'_, AppState>,
) -> CommandResult<ThreadQuestionPendingAll> {
    core::pending_all(state.inner()).await
}

/// 回答或改答；版本不一致返回 `QUESTION_STATE_CONFLICT`。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_answer(
    state: State<'_, AppState>,
    id: String,
    answer_text: String,
    answer_option: Option<String>,
    base_revision: i64,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadQuestion> {
    let input = QuestionAnswerInput {
        id,
        answer_text,
        answer_option,
        base_revision,
    };
    core::answer(state.inner(), &scope_token, input).await
}

/// 一次回答多个问题（上限 `QUESTION_BATCH_MAX`，部分成功）：单条失败只回滚这一条并带原因码，
/// 超限、空批或 id 重复时整批 `QUESTION_BATCH_INVALID`；每个回答目标对话只提醒一次。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_answer_batch(
    state: State<'_, AppState>,
    items: Vec<BatchAnswerItem>,
    scope_token: AccountScopeToken,
) -> CommandResult<BatchAnswerResult> {
    core::answer_batch(state.inner(), &scope_token, items).await
}

/// 用户作废一个未送达的问题。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_void(
    state: State<'_, AppState>,
    id: String,
    reason: String,
    base_revision: i64,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadQuestion> {
    let input = core::QuestionVoidInput {
        id,
        reason,
        base_revision,
    };
    core::void(state.inner(), &scope_token, input).await
}

/// 认领回答送往 `thread_id` 的已答问题。不归调用窗口投递、或没有可认领的问题时返回 `null`。
// 收 `Window`（宿主注入，不是前端入参）：投递归属与 peer 一致，只看窗口 label。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_claim(
    window: Window,
    state: State<'_, AppState>,
    thread_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<ThreadQuestionClaim>> {
    let caller = window.label().to_owned();
    write(
        state.inner(),
        &scope_token,
        "thread_question_claim",
        move |conn| {
            let owner_window = crate::storage::db::thread_link::thread_presence(conn, &thread_id)?
                .is_some_and(|presence| {
                    let workspace = presence.workspace_uuid.as_deref();
                    crate::peer::inbox::window_may_deliver(&caller, &thread_id, workspace)
                });
            let value = if owner_window {
                service::claim(conn, &thread_id, now_ms())?
            } else {
                None
            };
            Ok(Applied::quiet(value))
        },
    )
    .await
}

/// 结算一次认领：送达记下用户段；没送达时不带 `error` 是软释放，带 `error` 计一次失败。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_settle(
    state: State<'_, AppState>,
    claim_id: String,
    delivered: bool,
    segment_id: Option<String>,
    error: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    write(
        state.inner(),
        &scope_token,
        "thread_question_settle",
        move |conn| {
            service::settle(
                conn,
                &claim_id,
                delivered,
                segment_id.as_deref(),
                error.as_deref(),
                now_ms(),
            )
        },
    )
    .await
}

/// 用户在 ask_user 提问卡上作答后（卡片收下，或失效后把回答转成新消息发出），前端把
/// `via_card_id` 对应的 agent_card 记录标为已送达。与 sidecar 的 `/secure/question/card_answered`
/// 共用 [`agent::card_answered`]（不限调用对话）：只更新 pending / answered 的记录，重复调用或与
/// sidecar 先后到达都只生效一次；没有对应记录时返回空列表。返回本次标为已送达的问题。
#[tauri::command]
#[specta::specta]
pub async fn thread_question_card_settled(
    state: State<'_, AppState>,
    via_card_id: String,
    answer_text: String,
    answer_option: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<ThreadQuestion>> {
    let answer = CardAnswer {
        via_card_id,
        answer_text,
        answer_option,
    };
    write(
        state.inner(),
        &scope_token,
        "thread_question_card_settled",
        move |conn| agent::card_answered(conn, "", &answer, now_ms()),
    )
    .await
}

// 原 `only_store_failures_are_retryable` 单测随 `command_err` 挪到 `thread_question_core_tests.rs`。
