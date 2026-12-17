//! `/secure/question/ask|list|resolve|card_answered`：Agent 向用户提问、查看本组问题、关掉自己的
//! 问题，以及 ask_user 提问卡的镜像（`via_card_id`）与卡上作答。
//!
//! 接线只在这里：[`router`] 由 Security Gateway 的 `build_router` 以一行 `.merge(...)` 并入，
//! 鉴权中间件照旧作用于它们。调用对话取 sidecar 按当前轮填写的 `from_thread_id`（模型传不进来），
//! 与 `/secure/peer/*` 相同；请求里其它 thread 字段一概忽略。规则在 [`super::agent`]。
//! 业务拒绝返回 200 + `{ok:false, error:{code, message, retryable}}`，只有鉴权与内部故障走 HTTP 错误码。

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::agent::{self, AskInput, CardAnswer};
use super::codes;
use super::service;
use super::types::{Applied, QuestionError, ThreadQuestion};
use crate::security::server::{auth, SecurityState};
use crate::storage::db::open_user_db;

pub(crate) const ROUTE_QUESTION_ASK: &str = "/secure/question/ask";
pub(crate) const ROUTE_QUESTION_LIST: &str = "/secure/question/list";
pub(crate) const ROUTE_QUESTION_RESOLVE: &str = "/secure/question/resolve";
pub(crate) const ROUTE_QUESTION_CARD_ANSWERED: &str = "/secure/question/card_answered";
/// 对话卡片的只读镜像（审批 / 安全确认、凭据、登录态、分享），入队即返回，见 [`super::mirror`]。
pub(crate) const ROUTE_QUESTION_CARD_MIRROR: &str = "/secure/question/card_mirror";

pub(crate) type QuestionHttpError = (StatusCode, Json<Value>);

/// `/secure/question/*` 路由；`build_router` 里 `.merge(crate::thread_question::routes::router())`。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_QUESTION_ASK, post(ask))
        .route(ROUTE_QUESTION_LIST, post(list))
        .route(ROUTE_QUESTION_RESOLVE, post(resolve))
        .route(ROUTE_QUESTION_CARD_ANSWERED, post(card_answered))
        .route(ROUTE_QUESTION_CARD_MIRROR, post(super::mirror::card_mirror))
}

#[derive(Debug, Deserialize)]
pub(crate) struct QuestionAskRequest {
    pub from_thread_id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub options: Option<Vec<String>>,
    #[serde(default)]
    pub turn_id: Option<String>,
    #[serde(default)]
    pub message_id: Option<String>,
    #[serde(default)]
    pub seq_no: Option<i64>,
    #[serde(default)]
    pub via_card_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct QuestionCardAnsweredRequest {
    #[serde(default)]
    pub from_thread_id: String,
    pub via_card_id: String,
    #[serde(default)]
    pub answer_text: String,
    #[serde(default)]
    pub answer_option: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct QuestionListRequest {
    pub from_thread_id: String,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct QuestionResolveRequest {
    pub from_thread_id: String,
    pub id: String,
    #[serde(default)]
    pub reason: String,
}

fn http_error(status: StatusCode, code: &str, message: &str) -> QuestionHttpError {
    (status, Json(json!({ "code": code, "message": message })))
}

pub(crate) fn require_sidecar_token(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), QuestionHttpError> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err(http_error(
            StatusCode::UNAUTHORIZED,
            codes::QUESTION_SCOPE_DENIED,
            "invalid sidecar token",
        ))
    }
}

pub(crate) fn error_json(error: &QuestionError) -> Value {
    json!({
        "ok": false,
        "error": { "code": error.code, "message": error.message, "retryable": error.retryable() },
    })
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 在阻塞线程池里打开 `user.db` 执行 `job`；业务拒绝留在返回值里，只有内部故障走 HTTP 错误。
async fn execute<T: Send + 'static>(
    state: &SecurityState,
    job: impl FnOnce(&rusqlite::Connection) -> Result<T, QuestionError> + Send + 'static,
) -> Result<Result<T, QuestionError>, QuestionHttpError> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || -> Result<T, QuestionError> {
        let conn = open_user_db(&user_root)?;
        job(&conn)
    })
    .await
    .map_err(|error| {
        http_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            codes::QUESTION_STORE_FAILED,
            &error.to_string(),
        )
    })
}

/// 写操作：与账号切换、对话删除（级联作废问题）排同一条队，提交后广播。
async fn write<T: Send + 'static>(
    state: &SecurityState,
    job: impl FnOnce(&rusqlite::Connection) -> Result<Applied<T>, QuestionError> + Send + 'static,
) -> Result<Result<T, QuestionError>, QuestionHttpError> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    let _index_guard = state.conversations_index_lock.lock().await;
    let result = execute(state, job).await?;
    Ok(result.map(|applied| {
        service::notify(&applied.changed, &applied.inbox);
        applied.value
    }))
}

pub(crate) fn ask_input(request: &QuestionAskRequest) -> AskInput {
    AskInput {
        title: request.title.clone(),
        body: request.body.clone(),
        options: request.options.clone().unwrap_or_default(),
        turn_id: request.turn_id.clone().unwrap_or_default(),
        message_id: request.message_id.clone(),
        seq_no: request.seq_no,
        via_card_id: request.via_card_id.clone(),
    }
}

/// 提问卡（`card`）遇到上限（11-22 起只有总上限）不算失败：`ok:true, recorded:false`，卡片照常弹、只是不进表。
pub(crate) fn asked_json(result: &Result<ThreadQuestion, QuestionError>, card: bool) -> Value {
    match result {
        Ok(q) => json!({
            "ok": true, "recorded": true, "id": q.id, "no": q.no,
            "master_thread_id": q.master_thread_id,
        }),
        Err(error) if card && agent::is_limit(error) => json!({
            "ok": true, "recorded": false, "code": error.code, "message": error.message,
        }),
        Err(error) => error_json(error),
    }
}

pub(crate) async fn ask(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<QuestionAskRequest>,
) -> Result<Json<Value>, QuestionHttpError> {
    require_sidecar_token(&state, &headers)?;
    let card = request
        .via_card_id
        .as_deref()
        .is_some_and(|id| !id.trim().is_empty());
    let result = write(&state, move |conn| {
        agent::ask(
            conn,
            &request.from_thread_id,
            &ask_input(&request),
            now_ms(),
        )
    })
    .await?;
    if let Err(error) = &result {
        tracing::info!(
            event = "question_ask_rejected",
            code = error.code,
            "agent question rejected"
        );
    }
    Ok(Json(asked_json(&result, card)))
}

pub(crate) async fn list(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<QuestionListRequest>,
) -> Result<Json<Value>, QuestionHttpError> {
    require_sidecar_token(&state, &headers)?;
    let result = execute(&state, move |conn| {
        agent::list(conn, &request.from_thread_id, request.status.as_deref())
    })
    .await?;
    Ok(Json(match result {
        Ok((master, questions)) => {
            json!({ "ok": true, "master_thread_id": master, "questions": questions })
        }
        Err(error) => error_json(&error),
    }))
}

pub(crate) async fn resolve(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<QuestionResolveRequest>,
) -> Result<Json<Value>, QuestionHttpError> {
    require_sidecar_token(&state, &headers)?;
    let result = write(&state, move |conn| {
        agent::resolve(
            conn,
            &request.from_thread_id,
            &request.id,
            &request.reason,
            now_ms(),
        )
    })
    .await?;
    Ok(Json(match result {
        Ok(q) => json!({ "ok": true, "id": q.id, "no": q.no, "status": q.status }),
        Err(error) => error_json(&error),
    }))
}

/// 卡上作答：对应记录直接记为已送达；没有对应记录也返回 `ok:true`（`ids` 为空）。
pub(crate) async fn card_answered(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<QuestionCardAnsweredRequest>,
) -> Result<Json<Value>, QuestionHttpError> {
    require_sidecar_token(&state, &headers)?;
    let answer = CardAnswer {
        via_card_id: request.via_card_id,
        answer_text: request.answer_text,
        answer_option: request.answer_option,
    };
    let caller = request.from_thread_id;
    let result = write(&state, move |conn| {
        agent::card_answered(conn, &caller, &answer, now_ms())
    })
    .await?;
    Ok(Json(match result {
        Ok(done) => {
            let ids: Vec<&str> = done.iter().map(|q| q.id.as_str()).collect();
            json!({ "ok": true, "ids": ids })
        }
        Err(error) => error_json(&error),
    }))
}
