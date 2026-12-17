//! 任务命令里纯终端宿主也要用的主体（不带 tauri 类型）：新建、本人验收、读一条。
//!
//! 图形版的 `issue_create` / `issue_review`（`super::command`，只在图形版编）只转发到这里；确认卡宿主执行
//! （[`crate::confirm_cards`]）直接调。

use super::{with_store, write};
use crate::commands::error::CommandResult;
use crate::commands::issue_new_thread::{ensure_model_for_new_thread, new_thread, opens_thread};
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueCreateInput, IssueRecord};
use crate::issues::{lifecycle, rows, store};
use crate::state::{AccountScopeToken, AppState};

/// 新建并派发。负责人是 Agent 且没选会话时，宿主在选的项目里新开一条对话来执行，
/// 并记住选的模型；没有新开对话却传了模型时拒绝，不静默忽略。
pub(crate) async fn create(
    state: &AppState,
    input: IssueCreateInput,
    scope_token: &AccountScopeToken,
) -> CommandResult<IssueRecord> {
    write(state, scope_token, "issue_create", move |conn, root| {
        let mut input = input;
        let agent = input.assignee_kind == AssigneeKind::Agent;
        let wants_thread = opens_thread(agent, input.assignee_thread_id.as_deref());
        let model_key = input.model_key.take();
        ensure_model_for_new_thread(model_key.as_deref(), wants_thread)?;
        if wants_thread {
            let title = input.title.trim().to_owned();
            let workspace = input.workspace_uuid.as_deref();
            input.assignee_thread_id =
                Some(new_thread(root, &title, workspace, model_key.as_deref())?);
        }
        lifecycle::create(conn, &input, &Policy::current(), store::now_ms())
    })
    .await
}

/// 本人验收：通过或打回。主体在 [`crate::commands::issue_todo_core::review`]（终端桥共用）。
pub(crate) async fn review(
    state: &AppState,
    id: String,
    accept: bool,
    reason: String,
    scope_token: &AccountScopeToken,
) -> CommandResult<IssueRecord> {
    crate::commands::issue_todo_core::review(state, scope_token, id, accept, reason).await
}

/// 读一条任务（只读，不拿账号写锁）。
pub(crate) async fn get(state: &AppState, id: String) -> CommandResult<IssueRecord> {
    with_store(state.user_root(), move |conn, _| {
        Ok(rows::get(conn, &id, store::now_ms())?.record)
    })
    .await
}
