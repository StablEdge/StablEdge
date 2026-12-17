//! `/secure/mcp/*`：sidecar 访问本地 MCP 的唯一入口（设计 §12）。
//!
//! 宿主持有子进程与密钥；sidecar 只能列目录、取定义、发起调用（含审批票据）、取消、轮询进度。
//! 每条路由自查 sidecar token（主端口中间件之外再守一道），请求体一律宽进：多带的字段忽略。
//!
//! | 路径 | 请求 | 返回 |
//! |---|---|---|
//! | `/secure/mcp/index` | `{thread_id?}` | `{servers:[{name,description}], catalog_version, unavailable?:[{name,state,error_code?,message?}]}` |
//! | `/secure/mcp/search` | `{query, limit?, server?, thread_id?}` | `{items:[…]}` |
//! | `/secure/mcp/describe` | `{names:[…], thread_id?}` | `{tools:[…]}` |
//! | `/secure/mcp/call` | `{call_id, name, arguments, thread_id, …}` | `status: ok / approval_required / error` |
//! | `/secure/mcp/cancel` | `{call_id, request_id?, thread_id?, reason?}` | `{cancelled}` |
//! | `/secure/mcp/progress` | `{call_id, after_seq?}` | `{update?:{seq,progress,total?,message?}, running}` |
//!
//! 带本人身份的远程 MCP（0.4.7 P3 §3.2）：外部会话（[`identity_gate::external_session`]，没带会话也算）
//! 在 index / search / describe 里看不到，call 直接拒 `LOCAL_CLI_EXTERNAL_SESSION_DENIED`。

use super::super::route_timeout::timed;
use super::super::{auth, SecurityState};
use crate::cli::codes::LOCAL_CLI_EXTERNAL_SESSION_DENIED;
use crate::cli::identity_gate::{self, EXTERNAL_DENIED_MESSAGE};
use crate::issues::exec_cap::{self, ExecCategory, ExecOrigin};
use crate::issues::external_gate::{gate_thread, guard_channel, ExternalChannel};
use crate::mcp::gateway_types::{
    CallRequest, CallResponse, CancelRequest, CancelResponse, DescribeRequest, DescribeResponse,
    IndexRequest, IndexResponse, ProgressRequest, ProgressResponse, SearchRequest, SearchResponse,
};
use crate::security::error::SecurityError;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{extract::State, Json, Router};
use std::time::Duration;

pub(crate) const ROUTE_INDEX: &str = "/secure/mcp/index";
pub(crate) const ROUTE_SEARCH: &str = "/secure/mcp/search";
pub(crate) const ROUTE_DESCRIBE: &str = "/secure/mcp/describe";
pub(crate) const ROUTE_CALL: &str = "/secure/mcp/call";
pub(crate) const ROUTE_CANCEL: &str = "/secure/mcp/cancel";
pub(crate) const ROUTE_PROGRESS: &str = "/secure/mcp/progress";

/// describe 只读 user.db，不启动进程；cancel / progress 只动内存。index / search 可能为没有快照的服务器
/// 启动一次（受服务器自己的启动超时约束），call 受工具超时约束，二者不加路由级超时。
const DESCRIBE_TIMEOUT: Duration = Duration::from_secs(8);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(4);
const PROGRESS_TIMEOUT: Duration = Duration::from_secs(4);

/// 六条路由；由 `build_router` 并入总路由，鉴权中间件照旧作用于它们。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_INDEX, post(index))
        .route(ROUTE_SEARCH, post(search))
        .route(ROUTE_DESCRIBE, timed(post(describe), DESCRIBE_TIMEOUT))
        .route(ROUTE_CALL, post(call))
        .route(ROUTE_CANCEL, timed(post(cancel), CANCEL_TIMEOUT))
        .route(ROUTE_PROGRESS, timed(post(progress), PROGRESS_TIMEOUT))
}

fn require_sidecar_token(token: &str, headers: &HeaderMap) -> Result<(), SecurityError> {
    if auth::token_matches(auth::supplied_token(headers), token) {
        Ok(())
    } else {
        Err(SecurityError::Unauthorized(
            "mcp route requires sidecar token".into(),
        ))
    }
}

async fn index(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<IndexRequest>,
) -> Result<Json<IndexResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    // 先取版本号再读目录：读的过程中又有变化时版本号只会偏旧，sidecar 下次比对时再取一次。
    let version = crate::mcp::events::catalog_version();
    let hide = identity_gate::external_session(state.user_root(), request.thread_id.clone()).await;
    let mut response = state
        .mcp
        .index(request, hide)
        .await
        .map_err(|e| e.to_security())?;
    response.catalog_version = Some(version);
    Ok(Json(response))
}

async fn search(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SearchRequest>,
) -> Result<Json<SearchResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    let hide = identity_gate::external_session(state.user_root(), request.thread_id.clone()).await;
    state
        .mcp
        .search(request, hide)
        .await
        .map(Json)
        .map_err(|e| e.to_security())
}

async fn describe(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<DescribeRequest>,
) -> Result<Json<DescribeResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    let hide = identity_gate::external_session(state.user_root(), request.thread_id.clone()).await;
    state
        .mcp
        .describe(request, hide)
        .await
        .map(Json)
        .map_err(|e| e.to_security())
}

/// 业务结果（含拒绝、需审批、工具报错）一律 200 + `status`；只有鉴权失败走 HTTP 错误。
async fn call(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<CallRequest>,
) -> Result<Json<CallResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    tracing::info!(
        call_id = %request.call_id,
        request_id = request.request_id.as_deref().unwrap_or_default(),
        thread_id = %request.thread_id,
        turn_id = request.turn_id.as_deref().unwrap_or_default(),
        unattended = request.unattended.is_some(),
        "mcp gateway call"
    );
    // 受任务约束的会话按「对外发消息」档重校（Q136-C9 P2）；判约束用 `gate_thread_id`，缺失时用 `thread_id`。
    let thread = gate_thread(request.gate_thread_id.clone(), &request.thread_id);
    // 外部任务执行封顶（Q315）在前：no_exec 下 MCP 一律不调，不设白名单。
    let (origin, category) = (ExecOrigin::Agent, ExecCategory::McpCall);
    if let Err(denied) = exec_cap::guard(state.user_root(), thread.clone(), origin, category).await
    {
        return Ok(Json(CallResponse::Error {
            error_code: denied.code.to_owned(),
            message: denied.message,
        }));
    }
    if let Some(denied) = identity_denied(&state, &request, thread.clone()).await {
        return Ok(Json(denied));
    }
    let channel = ExternalChannel::McpCall;
    if let Err(denied) = guard_channel(state.user_root(), thread, channel, &request.name).await {
        let (error_code, message) = (denied.code.to_owned(), denied.message);
        return Ok(Json(CallResponse::Error {
            error_code,
            message,
        }));
    }
    Ok(Json(state.mcp.call(request).await))
}

/// 带本人身份的服务器的工具：外部会话拒。判定门禁用 `gate_thread`，归属链再看实际 `thread_id`；
/// 目录读不了时按目录错误返回（fail-closed）。
async fn identity_denied(
    state: &SecurityState,
    request: &CallRequest,
    gate: Option<String>,
) -> Option<CallResponse> {
    let thread = Some(request.thread_id.clone());
    match state
        .mcp
        .tool_identity_bearing(thread.clone(), &request.name)
        .await
    {
        Err(error) => return Some(CallResponse::error(&error)),
        Ok(false) => return None,
        Ok(true) => {}
    }
    let root = state.user_root();
    let external = identity_gate::external_session(root.clone(), gate.clone()).await
        || (gate != thread && identity_gate::external_session(root, thread).await);
    if !external {
        return None;
    }
    tracing::warn!(call_id = %request.call_id, "identity-bearing mcp call denied in external session");
    Some(CallResponse::Error {
        error_code: LOCAL_CLI_EXTERNAL_SESSION_DENIED.to_owned(),
        message: EXTERNAL_DENIED_MESSAGE.to_owned(),
    })
}

async fn cancel(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<CancelRequest>,
) -> Result<Json<CancelResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    Ok(Json(state.mcp.cancel(&request)))
}

/// 进度只给工具卡：不记审计、不打日志（sidecar 每 250ms 轮询一次）。
async fn progress(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ProgressRequest>,
) -> Result<Json<ProgressResponse>, SecurityError> {
    require_sidecar_token(&state.security_token, &headers)?;
    Ok(Json(state.mcp.progress(&request)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn token_is_required_on_every_mcp_route() {
        let empty = HeaderMap::new();
        assert!(matches!(
            require_sidecar_token("secret", &empty),
            Err(SecurityError::Unauthorized(_))
        ));
        let mut wrong = HeaderMap::new();
        wrong.insert(
            auth::SECURITY_TOKEN_HEADER,
            HeaderValue::from_static("nope"),
        );
        assert!(require_sidecar_token("secret", &wrong).is_err());
        let mut right = HeaderMap::new();
        right.insert(
            auth::SECURITY_TOKEN_HEADER,
            HeaderValue::from_static("secret"),
        );
        assert!(require_sidecar_token("secret", &right).is_ok());
    }

    #[test]
    fn routes_live_under_secure_mcp() {
        for route in [
            ROUTE_INDEX,
            ROUTE_SEARCH,
            ROUTE_DESCRIBE,
            ROUTE_CALL,
            ROUTE_CANCEL,
            ROUTE_PROGRESS,
        ] {
            assert!(route.starts_with("/secure/mcp/"), "{route}");
        }
    }
}
