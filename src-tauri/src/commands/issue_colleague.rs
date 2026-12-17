//! 改负责人与派给同事（Q175-D6）的宿主命令（薄入口）。业务在 [`crate::issues::colleague`]。
//!
//! - 改回自己、改给 Agent：始终可用，不受同事开关影响；外部来源改给 Agent 按 Q179 封顶。
//! - 派给同事：开关 [`COLLEAGUE_TASK_ENABLED`] 关着时返回 `ISSUE_COLLEAGUE_DISABLED`；开着时经登记点
//!   [`super::team_colleague`]：预登记 → 经 UB 派出 → 落库（失败撤回），网络调用期间不持有账号写锁。
//!   StablEdge Me 没有派给同事（Q-604 乙），登记点按开关关着回。
//!
//! 只允许 UI（主窗口）调用，不进插件窗口白名单、不暴露给 Gateway / CLI / 移动端。

use super::issue_new_thread::{ensure_model_for_new_thread, new_thread, opens_thread};
use super::issue_store::{announce, with_store};
use super::team_colleague::to_colleague;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::issues::codes::ISSUE_INVALID_INPUT;
use crate::issues::colleague::assign;
use crate::issues::colleague::constants::COLLEAGUE_TASK_ENABLED;
use crate::issues::colleague::model::IssueReassignInput;
use crate::issues::colleague::reassign::{reassign_writable, ReassignTarget};
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueRecord};
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
use crate::issues::{rows, store};
use crate::state::{AccountScopeToken, AppState};
#[cfg(feature = "gui")]
use tauri::State;

#[cfg(not(feature = "me"))]
pub(super) fn share_err(error: crate::collab::share::error::ShareError) -> SerializableError {
    error.into()
}

/// `allowExec` 只能和 `kind = agent` 一起传。
const ALLOW_EXEC_AGENT_ONLY_MESSAGE: &str = "只有交给 Agent 时才能放开执行";

pub(super) fn invalid(message: &str) -> SerializableError {
    SerializableError::new(ISSUE_INVALID_INPUT, message)
}

/// 改负责人：`kind` 为 `self` / `agent` / `colleague`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn issue_reassign(
    state: State<'_, AppState>,
    id: String,
    input: IssueReassignInput,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    reassign(&state, id, input, scope_token).await
}

/// `issue_reassign` 的主体（不带 tauri 类型）：确认卡宿主执行（[`crate::confirm_cards`]）直接调。
pub(crate) async fn reassign(
    state: &AppState,
    id: String,
    input: IssueReassignInput,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    // 放开执行只对「交给 Agent」有意义；其余去向传真值一律拒绝，不静默忽略（fail closed）。
    if input.allow_exec && input.kind != Some(AssigneeKind::Agent) {
        return Err(invalid(ALLOW_EXEC_AGENT_ONLY_MESSAGE));
    }
    // 模型只给宿主新开的对话记；改回自己、派给同事、交给已有对话时传了同样拒绝。
    let agent = input.kind == Some(AssigneeKind::Agent);
    let opens = opens_thread(agent, input.assignee_thread_id.as_deref());
    ensure_model_for_new_thread(input.model_key.as_deref(), opens)
        .map_err(|e| SerializableError::new(e.code, e.message))?;
    match input.kind {
        Some(AssigneeKind::Colleague) => {
            assign::ensure_enabled(COLLEAGUE_TASK_ENABLED)
                .map_err(|e| SerializableError::new(e.code, e.message))?;
            to_colleague(state, id, input, scope_token).await
        }
        Some(kind) => local(state, id, kind, input, scope_token).await,
        None => Err(invalid("要指定新的负责人")),
    }
}

/// 改回自己、改给 Agent（Agent 没选对话时宿主新开一条）。
async fn local(
    state: &AppState,
    id: String,
    kind: AssigneeKind,
    input: IssueReassignInput,
    scope_token: AccountScopeToken,
) -> CommandResult<IssueRecord> {
    let _guard = account_write_guard(state, &scope_token, "issue_reassign").await?;
    let record = with_store(state.user_root(), move |conn, root| {
        let now = store::now_ms();
        // 先拦只读镜像：免得没选对话时先新开一条再被拒。事务里的 `reassign_writable` 再查一次。
        ensure_writable(conn, &id, WriteKind::Execution)?;
        let target = match kind {
            AssigneeKind::SelfUser => ReassignTarget::SelfUser,
            _ => {
                let chosen = input.assignee_thread_id.as_deref().map(str::trim);
                let thread_id = match chosen.filter(|t| !t.is_empty()) {
                    Some(thread) => thread.to_owned(),
                    None => {
                        let title = rows::get(conn, &id, now)?.record.title;
                        let workspace = input.workspace_uuid.as_deref();
                        new_thread(root, &title, workspace, input.model_key.as_deref())?
                    }
                };
                ReassignTarget::Agent {
                    thread_id,
                    reviewer_kind: input.reviewer_kind,
                    reviewer_thread_id: input.reviewer_thread_id.clone(),
                    max_tier: input.max_tier,
                    allow_exec: input.allow_exec,
                }
            }
        };
        let tx = conn.transaction()?;
        let record = reassign_writable(&tx, &id, &target, &Policy::current(), now)?;
        tx.commit()?;
        Ok(record)
    })
    .await?;
    announce(&record);
    Ok(record)
}
