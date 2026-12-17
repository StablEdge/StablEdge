//! cli / mcp 两条 Agent 安装路由共用的宿主核验：会话来源推导（Q398 / Q359）。
//!
//! 依赖 6a3719b38（gate2-external）的 `gate::external_session_of`。

use super::install_approval_ticket::{
    register_with, ApprovalRegisterRequest, ApprovalRegistered, GateError, GatewayError,
};
use crate::mcp::codes::LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED;
use crate::mcp::install::dto::InstallCommitResponse;
use crate::security::approval_ticket::decide::InstallKind;
use crate::security::approval_ticket::gate::external_session_of;
use crate::security::approval_ticket::{TicketBinding, TicketStore};
use axum::http::StatusCode;
use axum::Json;
use std::path::PathBuf;

/// 永久规则（Q398 选 C）：外部任务会话永远不能安装 MCP 服务器。
const MCP_EXTERNAL_DENIED_MESSAGE: &str =
    "installing MCP servers is never allowed in external task sessions; install it from a local conversation";

/// 会话是否为外部任务会话；只有明确 Free 才是 `false`，推导中断按外部处理（fail closed）。
pub(crate) async fn external_session(user_root: PathBuf, thread: Option<String>) -> bool {
    tokio::task::spawn_blocking(move || external_session_of(Some(&user_root), thread.as_deref()))
        .await
        .unwrap_or(true)
}

/// Q398：外部会话的 mcp install 审批登记直接拒绝（403，sidecar 据此不弹卡）；不登记票据、不碰预览票据。
/// `external` 由路由按 `gate_thread(gate_thread_id, thread_id)` 经 [`external_session`] 推导（推导中断按外部）。
pub(crate) fn register_mcp_with(
    request: &ApprovalRegisterRequest,
    binding: Option<TicketBinding>,
    external: bool,
    store: &TicketStore,
    now: i64,
) -> Result<ApprovalRegistered, GateError> {
    if external {
        return Err(mcp_external_denied());
    }
    register_with(InstallKind::Mcp, request, binding, store, now)
}

fn mcp_external_denied() -> GateError {
    let body = GatewayError {
        code: LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED.to_owned(),
        message: MCP_EXTERNAL_DENIED_MESSAGE.to_owned(),
        retryable: false,
        reason: None,
    };
    (StatusCode::FORBIDDEN, Json(body))
}

/// Q398 第二道：外部会话的 mcp install commit 也直接拒绝；在审批核验之前，不碰预览票据与审批票据。
pub(crate) async fn mcp_origin_denied(
    user_root: PathBuf,
    thread: Option<String>,
) -> Option<InstallCommitResponse> {
    external_session(user_root, thread)
        .await
        .then(|| InstallCommitResponse::Error {
            error_code: LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED.to_owned(),
            message: MCP_EXTERNAL_DENIED_MESSAGE.to_owned(),
        })
}

const CLI_EXTERNAL_DENIED_MESSAGE: &str =
    "installing CLI tools is not allowed in external task sessions";

/// Q400 纵深（0.4.7 P3 §3.2 第三道）：外部会话的 cli install 审批登记直接拒绝（403，sidecar 据此不弹卡）；
/// 不登记票据、不碰预览票据。`external` 由路由按 `gate_thread(gate_thread_id, thread_id)` 经 [`external_session`] 推导。
pub(crate) fn register_cli_with(
    request: &ApprovalRegisterRequest,
    binding: Option<TicketBinding>,
    external: bool,
    store: &TicketStore,
    now: i64,
) -> Result<ApprovalRegistered, GateError> {
    if external {
        let body = GatewayError {
            code: crate::cli::codes::LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED.to_owned(),
            message: CLI_EXTERNAL_DENIED_MESSAGE.to_owned(),
            retryable: false,
            reason: None,
        };
        return Err((StatusCode::FORBIDDEN, Json(body)));
    }
    register_with(InstallKind::Cli, request, binding, store, now)
}

/// Q400：外部会话永久不能安装 CLI；preview 与 commit（在执行封顶之前）都按来源直接拒绝，不弹卡。
/// 复用 [`external_session`]：只有明确 Free 才放行，推导中断 / 查不清按外部处理。
pub(crate) async fn cli_origin_denied(
    user_root: PathBuf,
    thread: Option<String>,
) -> Option<crate::cli::codes::CliError> {
    external_session(user_root, thread).await.then(|| {
        crate::cli::codes::CliError::coded(
            crate::cli::codes::LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED,
            CLI_EXTERNAL_DENIED_MESSAGE,
        )
    })
}
