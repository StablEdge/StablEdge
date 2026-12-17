//! `/secure/peer/send`、`/secure/peer/reply`、`/secure/peer/create`：主对话 Agent 给另一条对话
//! 发消息 / 回复 / 新建对话并交付任务；`/secure/peer/create/target` 只解析 `create` 的目标项目
//! （确认卡之前用，不写库）。
//!
//! 发件对话由 sidecar 按当前轮的 thread 填写（模型传不进来）；校验、限流、落库在
//! [`crate::peer::service`] 与 [`crate::peer::create`]，回执 JSON 在 [`crate::peer::receipt`]。成功后广播 `peer_inbox_changed` 让负责的
//! 窗口认领投递；新建对话另发 `conversation_created`，让前端把新对话的标签打开。
//! send / reply 带 `delivery="steer"` 时先落库，再试着插进收件对话正在运行的轮（[`crate::peer::steer`]）；
//! 插进去了就不广播，回落时照常广播并在回执里写 `steer_fallback`。
//! 业务拒绝返回 200 + `{ok:false, error:{code, message, retryable}}`，只有鉴权与内部故障走
//! HTTP 错误码——模型要看到的是可改正的错误码，而不是一次失败的网关调用。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::issues::external_gate::{guard_channel, ExternalChannel};
use crate::peer::create::{self, CreateRequest};
use crate::peer::inbox;
use crate::peer::receipt::{created_json, outcome_json, sent_json, target_json};
use crate::peer::service::{self, PeerError, Sent};
use crate::peer::steer::{self, SteerOutcome};
use crate::peer::target;
use crate::peer::types::{codes, delivery, steer_fallback, ConversationCreatedPayload};
use crate::security::server::{auth, SecurityState};
use crate::storage::db::open_user_db;

const PEER_SCOPE_DENIED: &str = "PEER_SCOPE_DENIED";

type PeerHttpError = (StatusCode, Json<Value>);

/// `/secure/peer/*` 四条路由；由 `build_router` 并入总路由，鉴权中间件照旧作用于它们。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route("/secure/peer/send", post(send))
        .route("/secure/peer/reply", post(reply))
        .route("/secure/peer/create", post(create))
        .route("/secure/peer/create/target", post(create_target))
}

#[derive(Deserialize)]
pub(crate) struct PeerSendRequest {
    from_thread_id: String,
    to_thread_id: String,
    message: String,
    /// `queue`（缺省）/ `steer`；其它值按 `queue`。
    #[serde(default)]
    delivery: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct PeerReplyRequest {
    from_thread_id: String,
    message_id: String,
    message: String,
    #[serde(default)]
    delivery: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct PeerCreateRequest {
    from_thread_id: String,
    title: String,
    message: String,
    /// 目标项目（名称 / uuid / `@global`）；缺省沿用发起对话的项目。
    #[serde(default)]
    workspace: Option<String>,
    /// 新对话的模型（sidecar 已校验）；写进 `thread.meta.model_key`。缺省不记。
    #[serde(default)]
    model_key: Option<String>,
    /// 新对话的思考强度（确认卡上选定，sidecar 已校验）；写进 `thread.meta.reasoning_effort`。
    #[serde(default)]
    reasoning_effort: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct PeerCreateTargetRequest {
    from_thread_id: String,
    #[serde(default)]
    workspace: Option<String>,
}

/// 新建对话时账号作用域刚好在切换：以 `PEER_STORE_FAILED` 拒绝，message 标明原因。
const SCOPE_STALE: &str = "SCOPE_STALE: account scope changed while creating the conversation";

fn http_error(status: StatusCode, code: &str, message: &str) -> PeerHttpError {
    (status, Json(json!({ "code": code, "message": message })))
}

fn require_sidecar_token(state: &SecurityState, headers: &HeaderMap) -> Result<(), PeerHttpError> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err(http_error(
            StatusCode::UNAUTHORIZED,
            PEER_SCOPE_DENIED,
            "invalid sidecar token",
        ))
    }
}

/// 受任务约束的发件对话按「对外发消息」档重校（Q136-C9 P2）；不通过时以业务拒绝返回，码见
/// [`crate::issues::external_gate`]。
async fn external_check(
    state: &SecurityState,
    from_thread_id: &str,
    channel: ExternalChannel,
    target: &str,
) -> Result<(), PeerError> {
    let thread = Some(from_thread_id.to_owned());
    guard_channel(state.user_root(), thread, channel, target)
        .await
        .map_err(|denied| PeerError::new(denied.code, denied.message))
}

/// 在阻塞线程池里打开 `user.db` 执行 `job`；业务拒绝留在返回值里，只有内部故障走 HTTP 错误。
async fn execute<T: Send + 'static>(
    state: &SecurityState,
    job: impl FnOnce(&rusqlite::Connection, i64) -> Result<T, PeerError> + Send + 'static,
) -> Result<Result<T, PeerError>, PeerHttpError> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || {
        let conn = open_user_db(&user_root)
            .map_err(|error| PeerError::new(codes::STORE_FAILED, error.to_string()))?;
        job(&conn, chrono::Utc::now().timestamp_millis())
    })
    .await
    .map_err(|error| {
        http_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            codes::STORE_FAILED,
            &error.to_string(),
        )
    })
}

fn wants_steer(requested: Option<&str>) -> bool {
    requested == Some(delivery::STEER)
}

/// 请求了插话时试着插进收件对话正在运行的轮；信已落库，做不到就留在队列里。
async fn steer_if_requested(
    result: &Result<Sent, PeerError>,
    requested: Option<&str>,
) -> Option<SteerOutcome> {
    if !wants_steer(requested) {
        return None;
    }
    let Ok(sent) = result else {
        return None;
    };
    let Ok(app) = crate::host::context() else {
        return Some(SteerOutcome::Queued(steer_fallback::UNAVAILABLE));
    };
    let state = app.state();
    Some(steer::try_steer(state, &sent.to_thread_id, &sent.message_id).await)
}

fn log_and_notify(result: &Result<Sent, PeerError>, steer: Option<SteerOutcome>) {
    match result {
        Ok(sent) => {
            tracing::info!(
                event = "peer_message_sent",
                message_id = %sent.message_id,
                to = %sent.to_thread_id,
                hop = sent.hop,
                steer = ?steer,
                "peer message queued"
            );
            // 插进运行中的轮就不广播：这条信已被插话认领，窗口认领不到，广播只会空跑一次。
            if steer != Some(SteerOutcome::Steered) {
                inbox::notify(&sent.to_thread_id);
            }
        }
        Err(error) => tracing::info!(
            event = "peer_message_rejected",
            code = error.code,
            "peer message rejected"
        ),
    }
}

pub(crate) async fn send(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PeerSendRequest>,
) -> Result<Json<Value>, PeerHttpError> {
    require_sidecar_token(&state, &headers)?;
    let (from, to) = (&request.from_thread_id, &request.to_thread_id);
    if let Err(denied) = external_check(&state, from, ExternalChannel::PeerSend, to).await {
        return Ok(Json(outcome_json(&Err(denied))));
    }
    let requested = request.delivery.clone();
    let result = execute(&state, move |conn, now| {
        service::send(
            conn,
            &request.from_thread_id,
            &request.to_thread_id,
            &request.message,
            now,
        )
    })
    .await?;
    let steer = steer_if_requested(&result, requested.as_deref()).await;
    log_and_notify(&result, steer);
    Ok(Json(sent_json(&result, steer)))
}

pub(crate) async fn reply(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PeerReplyRequest>,
) -> Result<Json<Value>, PeerHttpError> {
    require_sidecar_token(&state, &headers)?;
    let (from, to) = (&request.from_thread_id, &request.message_id);
    if let Err(denied) = external_check(&state, from, ExternalChannel::PeerReply, to).await {
        return Ok(Json(outcome_json(&Err(denied))));
    }
    let requested = request.delivery.clone();
    let result = execute(&state, move |conn, now| {
        service::reply(
            conn,
            &request.from_thread_id,
            &request.message_id,
            &request.message,
            now,
        )
    })
    .await?;
    let steer = steer_if_requested(&result, requested.as_deref()).await;
    log_and_notify(&result, steer);
    Ok(Json(sent_json(&result, steer)))
}

/// 新建对话并把 `message` 作为第一封来信投进去。先发 `conversation_created`（前端据此把标签
/// 打开、沿用发起对话的模型），再发 `peer_inbox_changed`（负责的窗口认领后新对话自动开跑）。
pub(crate) async fn create(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PeerCreateRequest>,
) -> Result<Json<Value>, PeerHttpError> {
    require_sidecar_token(&state, &headers)?;
    let (from, to) = (&request.from_thread_id, &request.title);
    if let Err(denied) = external_check(&state, from, ExternalChannel::PeerCreate, to).await {
        return Ok(Json(created_json(&Err(denied))));
    }
    // 会写 thread / workspace_thread 行：与 `thread_create`、账号切换串行（账号切换靠这把锁排空写入），
    // 拿锁前后各取一次作用域快照，切换中途就拒绝，免得新对话写进别的账号（同 `subagent_state`）。
    let expected_scope = state.account_scope.snapshot();
    let _guard = state.conversations_index_lock.lock().await;
    let current_scope = state.account_scope.snapshot();
    if current_scope.principal_key != expected_scope.principal_key
        || current_scope.storage_tenant_key != expected_scope.storage_tenant_key
        || current_scope.storage_user_key != expected_scope.storage_user_key
    {
        let stale = Err(PeerError::new(codes::STORE_FAILED, SCOPE_STALE));
        return Ok(Json(created_json(&stale)));
    }
    let from_thread_id = request.from_thread_id.clone();
    let result = execute(&state, move |conn, now| {
        let create_request = CreateRequest {
            from_thread_id: &request.from_thread_id,
            title: &request.title,
            body: &request.message,
            workspace: request.workspace.as_deref(),
            model_key: request.model_key.as_deref(),
            reasoning_effort: request.reasoning_effort.as_deref(),
        };
        create::create(conn, &create_request, now)
    })
    .await?;
    match &result {
        Ok(created) => {
            tracing::info!(
                event = "peer_thread_created",
                message_id = %created.sent.message_id,
                thread_id = %created.thread_id,
                cross_project = created.target.cross_project,
                model_key = created.model_key.as_deref().unwrap_or(""),
                reasoning_effort = created.reasoning_effort.as_deref().unwrap_or(""),
                "agent created a conversation"
            );
            inbox::notify_created(&ConversationCreatedPayload {
                thread_id: created.thread_id.clone(),
                from_thread_id,
                workspace_uuid: created.target.workspace_uuid().map(str::to_owned),
                title: created.title.clone(),
                model_key: created.model_key.clone(),
                reasoning_effort: created.reasoning_effort.clone(),
            });
            inbox::notify(&created.thread_id);
        }
        Err(error) => tracing::info!(
            event = "peer_thread_create_rejected",
            code = error.code,
            "agent conversation create rejected"
        ),
    }
    Ok(Json(created_json(&result)))
}

/// 只解析 `create` 的目标项目、不写库：sidecar 在弹确认卡前调用，卡上写清目标项目、是否跨项目；
/// 找不到 / 重名时直接把候选回给模型，不让用户白批一次。真正新建时宿主会再解析一次。
pub(crate) async fn create_target(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PeerCreateTargetRequest>,
) -> Result<Json<Value>, PeerHttpError> {
    require_sidecar_token(&state, &headers)?;
    let from = &request.from_thread_id;
    let to = request.workspace.as_deref().unwrap_or_default();
    let channel = ExternalChannel::PeerCreateTarget;
    if let Err(denied) = external_check(&state, from, channel, to).await {
        return Ok(Json(target_json(&Err(denied))));
    }
    let result = execute(&state, move |conn, _now| {
        target::resolve_for_thread(conn, &request.from_thread_id, request.workspace.as_deref())
    })
    .await?;
    Ok(Json(target_json(&result)))
}
