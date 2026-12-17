//! cli / mcp Agent 安装的宿主审批核验（Q359）：登记票据（`/secure/{cli,mcp}/install/approval`）与 commit 前核销。
//!
//! 拒绝码一律复用 `approval_ticket::codes` 的 `SKILL_INSTALL_APPROVAL_*`（sidecar 按 `INSTALL_APPROVAL_` 识别）。
//! 绑定（binding）与风险码由宿主从预览票据推导，不信任请求体。依赖 6a3719b38（gate2-external）的
//! `check_commit(.., external_session, ..)`。

use super::install_approval_gate::external_session;
use crate::security::approval_ticket::decide::InstallKind;
use crate::security::approval_ticket::gate::{
    check_commit, CommitTarget, GateRejection, InstallClaim,
};
use crate::security::approval_ticket::turns::TurnTable;
use crate::security::approval_ticket::{
    codes, now_secs, tickets, turns, validate_registration, TicketBinding, TicketRequest,
    TicketStore,
};
use crate::security::error::SecurityError;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// 登记请求：binding 由宿主按 `preview_token` 推导，不收 sidecar 给的候选。
#[derive(Debug, Deserialize)]
pub(crate) struct ApprovalRegisterRequest {
    pub approval_id: String,
    pub thread_id: String,
    pub preview_token: String,
    /// 判会话来源用的会话（子代理为作用域会话），与 commit 同名同口径；缺省用 `thread_id`。
    /// mcp（Q398）与 cli（Q400，0.4.7 P3 补）登记都用它：外部会话拒绝登记。
    #[serde(default)]
    pub gate_thread_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct ApprovalRegistered {
    pub registered: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct GatewayError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

pub(crate) type GateError = (StatusCode, Json<GatewayError>);

/// 安装路由的错误：网关鉴权错误照旧，审批核验拒绝走 400 / 403 + [`GatewayError`]。
pub(crate) enum InstallRouteError {
    Security(SecurityError),
    Gate(GateError),
}

impl From<SecurityError> for InstallRouteError {
    fn from(error: SecurityError) -> Self {
        Self::Security(error)
    }
}

impl From<GateError> for InstallRouteError {
    fn from(error: GateError) -> Self {
        Self::Gate(error)
    }
}

impl IntoResponse for InstallRouteError {
    fn into_response(self) -> Response {
        match self {
            Self::Security(error) => error.into_response(),
            Self::Gate(error) => error.into_response(),
        }
    }
}

pub(crate) fn gate_error(code: &'static str, reason: Option<&str>) -> GateError {
    let message = match reason {
        Some(reason) => format!("{code}: install requires user approval (reason={reason})"),
        None => code.to_string(),
    };
    // 缺必填参数是请求本身不合法；其余审批拒绝是权限问题。
    let status = if code == codes::SKILL_INSTALL_APPROVAL_FIELD_REQUIRED {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::FORBIDDEN
    };
    let body = GatewayError {
        code: code.to_string(),
        message,
        retryable: false,
        reason: reason.map(str::to_owned),
    };
    (status, Json(body))
}

fn rejection(rejection: GateRejection) -> GateError {
    gate_error(rejection.code, Some(rejection.reason))
}

/// 登记票据主体；`binding` 是宿主按预览票据推导的结果，`None` 表示预览不存在 / 过期 / 不属于本对话。
pub(crate) fn register_with(
    kind: InstallKind,
    request: &ApprovalRegisterRequest,
    binding: Option<TicketBinding>,
    store: &TicketStore,
    now: i64,
) -> Result<ApprovalRegistered, GateError> {
    validate_registration(
        kind,
        &request.approval_id,
        &request.thread_id,
        &request.preview_token,
    )
    .map_err(|code| gate_error(code, None))?;
    let binding =
        binding.ok_or_else(|| gate_error(codes::SKILL_INSTALL_APPROVAL_PREVIEW_MISSING, None))?;
    let ticket = TicketRequest {
        kind,
        approval_id: &request.approval_id,
        thread_id: &request.thread_id,
        preview_token: &request.preview_token,
        binding,
    };
    store
        .register(ticket, now)
        .map(|()| ApprovalRegistered { registered: true })
        .map_err(|code| gate_error(code, None))
}

/// 预览票据推导出的核验对象：绑定 + 预览时冻结的宿主风险码。
pub(crate) struct Peeked {
    pub binding: TicketBinding,
    pub host_risk_codes: Vec<String>,
}

/// 核验主体（可注入 turn 表 / 票据表 / 时钟）。`peeked = None`（预览票据已失效）时不在这里拦：
/// 后续兑现预览票据必然失败，安装不会执行。
#[allow(clippy::too_many_arguments)]
pub(crate) fn verify_with(
    kind: InstallKind,
    claim: &InstallClaim,
    preview_token: &str,
    peeked: Option<Peeked>,
    external_session: bool,
    turns: &TurnTable,
    store: &TicketStore,
    now: i64,
) -> Result<(), GateError> {
    let Some(peeked) = peeked else {
        return Ok(());
    };
    let target = CommitTarget {
        kind,
        preview_token,
        binding: peeked.binding,
        host_risk_codes: &peeked.host_risk_codes,
    };
    check_commit(claim, target, external_session, turns, store, now)
        .map(|_| ())
        .map_err(rejection)
}

/// commit 前核验并核销票据；会话来源按 `origin_thread`（`gate_thread(gate_thread_id, thread_id)`）推导，中断按外部。
pub(crate) async fn verify(
    user_root: PathBuf,
    origin_thread: Option<String>,
    kind: InstallKind,
    claim: InstallClaim,
    preview_token: &str,
    peeked: Option<Peeked>,
) -> Result<(), GateError> {
    let external = external_session(user_root, origin_thread).await;
    let now = now_secs();
    verify_with(
        kind,
        &claim,
        preview_token,
        peeked,
        external,
        turns::global(),
        tickets(),
        now,
    )
}

#[cfg(test)]
#[path = "install_approval_ticket_tests.rs"]
mod tests;
