//! `/secure/schedule/preview|create|list|delete`：sidecar 的 `schedule_*` 工具经 Security Gateway
//! 预览、登记、列出与删除对话定时项（规则在 [`super::service`] / [`super::lifecycle`]）。路由登记见
//! `security/server/mod.rs` 的 `build_router` 与 `exec_cap_route_tables.rs`。
//!
//! 接线只在这里：[`router`] 由 `build_router` 以一行 `.merge(...)` 并入，鉴权中间件照旧作用。
//! 调用对话取 sidecar 按当前轮填写的 `from_thread_id`（模型传不进来，与 `/secure/question/*` 相同），
//! 所在项目由宿主按对话查出，请求里其它 thread / workspace 字段一概忽略。
//! 业务拒绝返回 200 + `{ok:false, error:{code, message, retryable}}`，只有鉴权与内部故障走 HTTP 错误码。
//!
//! 成功体：preview → `{ok:true, preview: SchedulePreview}`；create → `{ok:true, schedule: ThreadScheduleDto}`；
//! list → `{ok:true, items: [ThreadScheduleDto]}`；delete → `{ok:true, deleted: bool}`。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::codes;
use super::events::{notify, Applied};
use super::lifecycle;
use super::service;
use super::types::{ScheduleError, ScheduleWhen};
use super::vocab::{LIST_SCOPE_THREAD, PROFILE_READ_ONLY, TARGET_ORIGIN_THREAD};
use crate::security::server::{auth, SecurityState};
use crate::storage::db::open_user_db;

pub(crate) const ROUTE_SCHEDULE_PREVIEW: &str = "/secure/schedule/preview";
pub(crate) const ROUTE_SCHEDULE_CREATE: &str = "/secure/schedule/create";
pub(crate) const ROUTE_SCHEDULE_LIST: &str = "/secure/schedule/list";
pub(crate) const ROUTE_SCHEDULE_DELETE: &str = "/secure/schedule/delete";

type ScheduleHttpError = (StatusCode, Json<Value>);

/// `/secure/schedule/*` 路由；`build_router` 里 `.merge(crate::task_sched::thread::routes::router())`。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_SCHEDULE_PREVIEW, post(preview))
        .route(ROUTE_SCHEDULE_CREATE, post(create))
        .route(ROUTE_SCHEDULE_LIST, post(list))
        .route(ROUTE_SCHEDULE_DELETE, post(delete))
}

fn default_target() -> String {
    TARGET_ORIGIN_THREAD.to_owned()
}

fn default_profile() -> String {
    PROFILE_READ_ONLY.to_owned()
}

fn default_scope() -> String {
    LIST_SCOPE_THREAD.to_owned()
}

/// 预览：`timezone` 缺省取本机 IANA 时区。请求体也能序列化，供契约样本往返测试与 sidecar 对拍。
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct SchedulePreviewRequest {
    pub from_thread_id: String,
    pub when: ScheduleWhen,
    #[serde(default)]
    pub timezone: Option<String>,
}

/// 登记：只在用户于确认卡上批准后调用（`confirmed_at` 记宿主收到的时刻）。`unattended = true`
/// 时宿主同样拒绝（`SCHEDULE_UNATTENDED_FORBIDDEN`），与 sidecar 的拦截双保险。
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct ScheduleCreateRequest {
    pub from_thread_id: String,
    pub title: String,
    pub prompt: String,
    pub when: ScheduleWhen,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default = "default_target")]
    pub target: String,
    #[serde(default = "default_profile")]
    pub permission_profile: String,
    #[serde(default)]
    pub unattended: bool,
}

/// 列出：`scope` 取 `thread`（缺省，只看调用对话名下）或 `all`。
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct ScheduleListRequest {
    pub from_thread_id: String,
    #[serde(default = "default_scope")]
    pub scope: String,
}

/// 删除：只能删调用对话名下的项，别的对话的项返回 `SCHEDULE_NOT_FOUND`。
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct ScheduleDeleteRequest {
    pub from_thread_id: String,
    pub id: String,
}

fn http_error(status: StatusCode, code: &str, message: &str) -> ScheduleHttpError {
    (status, Json(json!({ "code": code, "message": message })))
}

fn require_sidecar_token(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), ScheduleHttpError> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err(http_error(
            StatusCode::UNAUTHORIZED,
            codes::SCHEDULE_SCOPE_DENIED,
            "invalid sidecar token",
        ))
    }
}

pub(crate) fn error_json(error: &ScheduleError) -> Value {
    json!({
        "ok": false,
        "error": { "code": error.code, "message": error.message, "retryable": error.retryable() },
    })
}

/// 在阻塞线程池里打开 `user.db` 执行 `job`；业务拒绝留在返回值里，只有内部故障走 HTTP 错误。
async fn execute<T: Send + 'static>(
    state: &SecurityState,
    job: impl FnOnce(&rusqlite::Connection) -> Result<T, ScheduleError> + Send + 'static,
) -> Result<Result<T, ScheduleError>, ScheduleHttpError> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || -> Result<T, ScheduleError> {
        let conn = open_user_db(&user_root)?;
        job(&conn)
    })
    .await
    .map_err(|error| {
        http_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            codes::SCHEDULE_STORE_FAILED,
            &error.to_string(),
        )
    })
}

/// 写操作：与账号切换、对话删除（级联删定时项）排同一条队，提交后广播。
async fn write<T: Send + 'static>(
    state: &SecurityState,
    job: impl FnOnce(&rusqlite::Connection) -> Result<Applied<T>, ScheduleError> + Send + 'static,
) -> Result<Result<T, ScheduleError>, ScheduleHttpError> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    let _index_guard = state.conversations_index_lock.lock().await;
    let result = execute(state, job).await?;
    Ok(result.map(|applied| {
        notify(&applied.changes);
        applied.value
    }))
}

fn reply(result: Result<Value, ScheduleError>) -> Json<Value> {
    Json(match result {
        Ok(body) => body,
        Err(error) => {
            tracing::info!(
                event = "schedule_route_rejected",
                code = error.code,
                "thread schedule request rejected"
            );
            error_json(&error)
        }
    })
}

pub(crate) async fn preview(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<SchedulePreviewRequest>,
) -> Result<Json<Value>, ScheduleHttpError> {
    require_sidecar_token(&state, &headers)?;
    let result = service::preview(&request, chrono::Utc::now());
    Ok(reply(
        result.map(|preview| json!({ "ok": true, "preview": preview })),
    ))
}

pub(crate) async fn create(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ScheduleCreateRequest>,
) -> Result<Json<Value>, ScheduleHttpError> {
    require_sidecar_token(&state, &headers)?;
    let result = write(&state, move |conn| {
        service::create(conn, &request, chrono::Utc::now())
    })
    .await?;
    Ok(reply(result.map(
        |schedule| json!({ "ok": true, "schedule": schedule }),
    )))
}

pub(crate) async fn list(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ScheduleListRequest>,
) -> Result<Json<Value>, ScheduleHttpError> {
    require_sidecar_token(&state, &headers)?;
    let result = execute(&state, move |conn| {
        service::list_for_agent(
            conn,
            &request.from_thread_id,
            &request.scope,
            chrono::Utc::now(),
        )
    })
    .await?;
    Ok(reply(
        result.map(|items| json!({ "ok": true, "items": items })),
    ))
}

pub(crate) async fn delete(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ScheduleDeleteRequest>,
) -> Result<Json<Value>, ScheduleHttpError> {
    require_sidecar_token(&state, &headers)?;
    let result = write(&state, move |conn| {
        lifecycle::delete_own(
            conn,
            &request.from_thread_id,
            &request.id,
            chrono::Utc::now(),
        )
    })
    .await?;
    Ok(reply(
        result.map(|deleted| json!({ "ok": true, "deleted": deleted })),
    ))
}

#[cfg(test)]
#[path = "routes_tests.rs"]
mod tests;
