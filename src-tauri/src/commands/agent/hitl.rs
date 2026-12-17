//! Human-in-the-loop（HITL）相关命令：tool approval / question answer。
//!
//! 包含：
//!
//! - [`agent_submit_tool_approval`]：把工具调用审批结果（approved / tool_name /
//!   session_wide / session_scope）回传给 sidecar；
//! - [`agent_submit_question_answer`]：把"问用户"的应答回传给 sidecar。
//!
//! 两条命令均共享 [`super::helpers::sidecar_http_client`] 的 `APPROVAL_HTTP_TIMEOUT_SECS`
//! 超时设置，错误形状走 `agent_step_err("<op>.<step>: <e>")`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::rule_proposal::{approval_grant, now_ms};
use crate::state::AppState;
use crate::storage::db::open_user_db;
use serde::{Deserialize, Serialize};
#[cfg(feature = "gui")]
use tauri::State;

use super::constants::{defaults, sidecar_routes};
use super::helpers::{agent_step_err, require_sidecar_agent, sidecar_http_client};

#[derive(Serialize)]
struct TaskGraphOperationResultBody {
    operation_id: String,
    success: bool,
    result_json: Option<String>,
    error: String,
}

#[derive(Deserialize, Serialize, specta::Type)]
pub struct TaskGraphOperationAck {
    success: bool,
}

impl TaskGraphOperationAck {
    /// sidecar 收下了这条结果（`false` = 它已放弃该操作：超时或流已结束）。
    pub fn accepted(&self) -> bool {
        self.success
    }
}

/// 向 sidecar 提交工具调用审批结果。
///
/// `edits` 是用户在确认卡上改过的参数（如 create 的 `model`），原样转发；白名单与重新校验都在
/// sidecar（`approval_edits`），这里不重复维护一份。
///
/// `session_scope` 只在 `session_wide` 为真时有意义：`category` 只买断同类确认，
/// `turn` 买断本轮所有允许总放行的类别。取值由 sidecar 侧校验（未知值按 422 拒绝），
/// 这里不做二次枚举，避免两处各维护一份取值表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_submit_tool_approval(
    state: State<'_, AppState>,
    approval_id: String,
    approved: bool,
    tool_name: Option<String>,
    session_wide: Option<bool>,
    session_scope: Option<String>,
    edits: Option<serde_json::Value>,
) -> CommandResult<serde_json::Value> {
    agent_submit_tool_approval_inner(
        &state,
        approval_id,
        approved,
        tool_name,
        session_wide,
        session_scope,
        edits,
    )
    .await
}

/// [`agent_submit_tool_approval`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn agent_submit_tool_approval_inner(
    state: &AppState,
    approval_id: String,
    approved: bool,
    tool_name: Option<String>,
    session_wide: Option<bool>,
    session_scope: Option<String>,
    edits: Option<serde_json::Value>,
) -> CommandResult<serde_json::Value> {
    const OP: &str = "agent_submit_tool_approval";
    let generation = require_sidecar_agent(state, OP).await?;
    let tool_name = tool_name.unwrap_or_default();
    let is_rule_proposal = tool_name == "rule_proposal";
    let install_ticket = super::hitl_install::record_answer(
        &tool_name,
        &approval_id,
        approved,
        session_wide.unwrap_or(false),
    );
    if is_rule_proposal {
        let conn = open_user_db(&state.user_root())
            .map_err(|error| SerializableError::internal("RULE_PROPOSAL_GRANT_DB", error))?;
        approval_grant::issue(&conn, &approval_id, approved, now_ms())
            .map_err(|error| SerializableError::internal("RULE_PROPOSAL_GRANT_ISSUE", error))?;
    }

    let client = sidecar_http_client(generation, Some(defaults::APPROVAL_HTTP_TIMEOUT_SECS));
    let body = serde_json::json!({
        "approval_id": &approval_id,
        "approved": approved,
        "tool_name": tool_name,
        "session_wide": session_wide.unwrap_or(false),
        "session_scope": session_scope.unwrap_or_else(|| "category".to_string()),
        "edits": edits,
    });
    let response: CommandResult<serde_json::Value> = async {
        let response = client
            .post(sidecar_routes::AGENT_TOOL_APPROVAL)
            .json(&body)
            .send()
            .await
            .map_err(|e| agent_step_err(OP, "request", e))?
            .error_for_status()
            .map_err(|e| agent_step_err(OP, "status", e))?;
        response
            .json::<serde_json::Value>()
            .await
            .map_err(|e| agent_step_err(OP, "parse", e))
    }
    .await;
    let accepted = response
        .as_ref()
        .ok()
        .and_then(|value| value.get("success"))
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if install_ticket && !accepted {
        super::hitl_install::revoke(&approval_id);
    }
    if is_rule_proposal && !accepted {
        let conn = open_user_db(&state.user_root())
            .map_err(|error| SerializableError::internal("RULE_PROPOSAL_GRANT_DB", error))?;
        approval_grant::revoke_unconsumed(&conn, &approval_id)
            .map_err(|error| SerializableError::internal("RULE_PROPOSAL_GRANT_REVOKE", error))?;
    }
    let resp = response?;
    Ok(resp)
}

/// 向 sidecar 提交问题应答。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_submit_question_answer(
    state: State<'_, AppState>,
    question_id: String,
    answer: String,
) -> CommandResult<serde_json::Value> {
    agent_submit_question_answer_inner(&state, question_id, answer).await
}

/// [`agent_submit_question_answer`] 的主体（不带 tauri 类型，终端桥直接调）。
pub async fn agent_submit_question_answer_inner(
    state: &AppState,
    question_id: String,
    answer: String,
) -> CommandResult<serde_json::Value> {
    const OP: &str = "agent_submit_question_answer";
    let generation = require_sidecar_agent(state, OP).await?;

    let client = sidecar_http_client(generation, Some(defaults::APPROVAL_HTTP_TIMEOUT_SECS));
    let resp = client
        .post(sidecar_routes::AGENT_ANSWER_QUESTION)
        .json(&serde_json::json!({
            "question_id": question_id,
            "answer": answer,
        }))
        .send()
        .await
        .map_err(|e| agent_step_err(OP, "request", e))?
        .error_for_status()
        .map_err(|e| agent_step_err(OP, "status", e))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| agent_step_err(OP, "parse", e))?;
    Ok(resp)
}

/// 向 sidecar 提交 Task Builder 画布操作或测试运行结果。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn agent_submit_task_graph_operation_result(
    state: State<'_, AppState>,
    operation_id: String,
    success: bool,
    result_json: Option<String>,
    error: Option<String>,
) -> CommandResult<TaskGraphOperationAck> {
    agent_submit_task_graph_operation_result_inner(
        &state,
        operation_id,
        success,
        result_json,
        error,
    )
    .await
}

/// [`agent_submit_task_graph_operation_result`] 的主体（不带 tauri 类型，终端任务模式直接调）。
pub async fn agent_submit_task_graph_operation_result_inner(
    state: &AppState,
    operation_id: String,
    success: bool,
    result_json: Option<String>,
    error: Option<String>,
) -> CommandResult<TaskGraphOperationAck> {
    const OP: &str = "agent_submit_task_graph_operation_result";
    let generation = require_sidecar_agent(state, OP).await?;
    let body = TaskGraphOperationResultBody {
        operation_id,
        success,
        result_json,
        error: error.unwrap_or_default(),
    };
    let client = sidecar_http_client(generation, Some(defaults::APPROVAL_HTTP_TIMEOUT_SECS));
    let resp = client
        .post(sidecar_routes::AGENT_TASK_GRAPH_OPERATION_RESULT)
        .json(&body)
        .send()
        .await
        .map_err(|e| agent_step_err(OP, "request", e))?
        .error_for_status()
        .map_err(|e| agent_step_err(OP, "status", e))?
        .json::<TaskGraphOperationAck>()
        .await
        .map_err(|e| agent_step_err(OP, "parse", e))?;
    Ok(resp)
}
