//! Q314：sidecar 弹「接入本对话」卡片前的只读判定（B 方案）。
//!
//! 只回答「能不能接入、不能的原因」，不改变任何接入状态；真正的写入在卡片按钮
//! 调命令 `plugin_thread_activate` 时重复校验后进行。手机放宽档、本电脑模式授权的
//! 判定与命令共用 `plugin::thread_activation`。以子路由挂进 `build_router`（登记见
//! `exec_cap_route_tables` 的 `MERGED_BASE`）。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};

use crate::plugin::thread_activation::check_thread_activation;
use crate::security::server::{auth, SecurityState};

pub(crate) fn router() -> Router<SecurityState> {
    Router::new().route("/secure/plugin/activation/check", post(check))
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ActivationCheckRequest {
    plugin_id: String,
    thread_id: String,
}

pub(crate) async fn check(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(body): Json<ActivationCheckRequest>,
) -> Result<Json<serde_json::Value>, Response> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(StatusCode::UNAUTHORIZED.into_response());
    }
    let root = state.user_root();
    let verdict = tokio::task::spawn_blocking(move || {
        check_thread_activation(&root, &body.thread_id, &body.plugin_id)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?
    .map_err(|error| {
        tracing::warn!(target: "plugin_activation", %error, "activation check failed");
        StatusCode::INTERNAL_SERVER_ERROR.into_response()
    })?;
    Ok(Json(serde_json::to_value(verdict).unwrap_or_default()))
}
