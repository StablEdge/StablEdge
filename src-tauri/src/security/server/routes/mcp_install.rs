//! `/secure/mcp/install/*`：Agent 两段式安装本地 MCP（W3，结构文档 §2.2）。只给 sidecar 用。
//!
//! | 路径 | 请求 | 返回 |
//! |---|---|---|
//! | `/secure/mcp/install/preview` | `{thread_id, mcp_servers, unattended?}` | `status: ok {preview_token, servers} / error` |
//! | `/secure/mcp/install/approval` | `{approval_id, thread_id, preview_token, gate_thread_id?}` | `200 {registered:true}` / `400·403 {code, message, retryable, reason?}`；外部任务会话 `403 LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED` |
//! | `/secure/mcp/install/commit` | `{thread_id, preview_token, approval:{approval_id, decision}, unattended?, turn_id?, gate_thread_id?}` | `status: ok {written, enabled:false} / error`；审批核验拒绝 `403` |
//!
//! 业务结果一律 HTTP 200 + `status`；缺 token / token 不符走 401，请求体形状不对由 axum 回 422。
//! 每条路由自查 sidecar token（主端口中间件之外再守一道）。

use super::super::{auth, SecurityState};
use super::install_approval_gate::{external_session, mcp_origin_denied, register_mcp_with};
use super::install_approval_ticket::{
    verify, ApprovalRegisterRequest, ApprovalRegistered, InstallRouteError, Peeked,
};
use crate::issues::external_gate::gate_thread;
use crate::mcp::install::dto::{
    InstallCommitRequest, InstallCommitResponse, InstallDecision, InstallPreviewRequest,
    InstallPreviewResponse,
};
use crate::mcp::install::token::INSTALL_TOKENS;
use crate::security::approval_ticket::decide::InstallKind;
use crate::security::approval_ticket::gate::InstallClaim;
use crate::security::approval_ticket::{now_secs, tickets, TicketBinding};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{extract::State, Json, Router};
use std::time::Instant;

pub(crate) const ROUTE_INSTALL_PREVIEW: &str = "/secure/mcp/install/preview";
pub(crate) const ROUTE_INSTALL_COMMIT: &str = "/secure/mcp/install/commit";
pub(crate) const ROUTE_INSTALL_APPROVAL: &str = "/secure/mcp/install/approval";

/// 两条路由；经 `routes::local_ability_routers` 聚合后由 `build_router` 并入总路由（token 层之上），鉴权中间件照旧作用于它们。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_INSTALL_PREVIEW, post(preview))
        .route(ROUTE_INSTALL_COMMIT, post(commit))
        .route(ROUTE_INSTALL_APPROVAL, post(approval))
}

/// 宿主按预览票据推导的绑定：整批服务器名（排序去重）。
pub(crate) fn peek_mcp(preview_token: &str, thread_id: &str) -> Option<Peeked> {
    let (names, host_risk_codes) = INSTALL_TOKENS.peek(preview_token, thread_id, Instant::now())?;
    Some(Peeked {
        binding: TicketBinding::batch(&names),
        host_risk_codes,
    })
}

/// sidecar 弹安装卡前登记审批票据（Q359）；作答只能由用户经 Tauri 命令写入。
/// Q398：外部任务会话在这里就拒绝（403 专用码），不登记票据，sidecar 不弹卡；commit 处另有一道。
async fn approval(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ApprovalRegisterRequest>,
) -> Result<Json<ApprovalRegistered>, InstallRouteError> {
    require_sidecar_token(&state.security_token, &headers)?;
    let thread = gate_thread(request.gate_thread_id.clone(), &request.thread_id);
    let external = external_session(state.user_root(), thread).await;
    let binding = peek_mcp(&request.preview_token, &request.thread_id).map(|peeked| peeked.binding);
    let registered = register_mcp_with(&request, binding, external, tickets(), now_secs())?;
    Ok(Json(registered))
}

fn require_sidecar_token(token: &str, headers: &HeaderMap) -> Result<(), SecurityError> {
    if auth::token_matches(auth::supplied_token(headers), token) {
        Ok(())
    } else {
        Err(SecurityError::Unauthorized(
            "mcp install route requires sidecar token".into(),
        ))
    }
}

async fn preview(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<InstallPreviewRequest>,
) -> Result<Json<InstallPreviewResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    tracing::info!(
        thread_id = %request.thread_id,
        servers = request.mcp_servers.len(),
        unattended = request.unattended.is_some(),
        "mcp install preview"
    );
    Ok(Json(state.mcp.install_preview(request).await))
}

async fn commit(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<InstallCommitRequest>,
) -> Result<Json<InstallCommitResponse>, InstallRouteError> {
    require_sidecar_token(&state.security_token, &headers)?;
    // Q398 第二道：外部任务会话直接拒绝，票据有效也不放行；在审批核验与兑现预览票据之前。
    let thread = gate_thread(request.gate_thread_id.clone(), &request.thread_id);
    if let Some(denied) = mcp_origin_denied(state.user_root(), thread.clone()).await {
        return Ok(Json(denied));
    }
    // 宿主审批核验（Q359）：在兑现预览票据与写库之前核销审批票据；用户拒绝照旧走 `deny` 分支。
    if request.approval.decision == InstallDecision::Once {
        let claim = InstallClaim {
            approval_id: Some(request.approval.approval_id.clone()),
            thread_id: Some(request.thread_id.clone()),
            turn_id: request.turn_id.clone(),
        };
        let peeked = peek_mcp(&request.preview_token, &request.thread_id);
        let token = request.preview_token.clone();
        verify(
            state.user_root(),
            thread,
            InstallKind::Mcp,
            claim,
            &token,
            peeked,
        )
        .await?;
    }
    Ok(Json(state.mcp.install_commit(request).await))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderValue, StatusCode};
    use axum::response::IntoResponse;

    fn status_of(headers: &HeaderMap) -> Option<StatusCode> {
        require_sidecar_token("secret", headers)
            .err()
            .map(|error| error.into_response().status())
    }

    /// 网关层错误不折成 200：缺 token / token 不符一律 401。
    #[test]
    fn missing_or_wrong_token_is_4xx() {
        assert_eq!(status_of(&HeaderMap::new()), Some(StatusCode::UNAUTHORIZED));
        let mut wrong = HeaderMap::new();
        wrong.insert(
            auth::SECURITY_TOKEN_HEADER,
            HeaderValue::from_static("nope"),
        );
        let status = status_of(&wrong).unwrap();
        assert!(status.is_client_error(), "{status}");
        let mut right = HeaderMap::new();
        right.insert(
            auth::SECURITY_TOKEN_HEADER,
            HeaderValue::from_static("secret"),
        );
        assert_eq!(status_of(&right), None);
    }

    #[test]
    fn routes_live_under_secure_mcp_install() {
        for route in [
            ROUTE_INSTALL_PREVIEW,
            ROUTE_INSTALL_COMMIT,
            ROUTE_INSTALL_APPROVAL,
        ] {
            assert!(route.starts_with("/secure/mcp/install/"), "{route}");
        }
    }
}
