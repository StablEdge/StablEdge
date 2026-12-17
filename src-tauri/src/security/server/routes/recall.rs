use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;

use crate::recall::conversation;
use crate::recall::query_deadline::{QueryDeadline, RECALL_QUERY_DEADLINE, RECALL_QUERY_TIMEOUT};
use crate::recall::same_title::same_title_groups;
use crate::recall::thread_ref::{self, Resolution, ThreadRefError};
use crate::security::server::{auth, SecurityState};
use crate::storage::db::open_user_db;

#[path = "recall_backfill.rs"]
mod recall_backfill;
use recall_backfill::schedule_recall_backfill;

#[derive(Deserialize)]
pub(crate) struct ConversationSearchRequest {
    query: String,
    #[serde(default = "default_limit")]
    limit: usize,
    before: Option<i64>,
    after: Option<i64>,
}

/// 给了 `segment_ids` 时按 id 读取（与分页前的行为一致），`limit` / `before` / `after` 被忽略；
/// sidecar 在工具层已把二者同传当作参数错误拦下。不给 `segment_ids` 时分页读取，
/// 游标语义见 `recall/conversation_page.rs`。
#[derive(Deserialize)]
pub(crate) struct ConversationGetRequest {
    thread_id: String,
    segment_ids: Option<Vec<String>>,
    limit: Option<usize>,
    before: Option<i64>,
    after: Option<i64>,
}

enum GetResult {
    Selected(Vec<conversation::VisibleConversationSegment>),
    Page(conversation::ConversationPage),
}

pub(crate) async fn conversation_search(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ConversationSearchRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    require_sidecar_token(&state, &headers)?;
    let user_root = state.user_root();
    let query = request.query.clone();
    let query_for_search = query.clone();
    let (hits, same_title, indexing) = tokio::task::spawn_blocking({
        let user_root = user_root.clone();
        move || -> Result<_, String> {
            let conn = open_user_db(&user_root)
                .map_err(|error| format!("{}: {error}", conversation::RECALL_INDEX_UNAVAILABLE))?;
            let deadline = QueryDeadline::arm(&conn, RECALL_QUERY_DEADLINE);
            let run = || -> Result<_, String> {
                let hits = conversation::search(
                    &conn,
                    None,
                    &query_for_search,
                    request.limit,
                    request.before,
                    request.after,
                )?;
                let same_title = same_title_groups(&conn, &hits).map_err(|error| {
                    format!("{}: {error}", conversation::RECALL_INDEX_UNAVAILABLE)
                })?;
                let indexing = conversation::has_unindexed_threads_cached(&conn, &user_root)
                    .map_err(|error| {
                        format!("{}: {error}", conversation::RECALL_INDEX_UNAVAILABLE)
                    })?;
                Ok((hits, same_title, indexing))
            };
            run().map_err(|message| deadline.explain(message))
        }
    })
    .await
    .map_err(task_error)?
    .map_err(recall_error)?;
    if indexing {
        schedule_recall_backfill(user_root);
    }
    tracing::info!(
        event = "recall_conversation_search",
        scope = "all_visible_workspaces",
        query_chars = query.chars().count(),
        hit_count = hits.len(),
        indexing,
        "conversation recall audit"
    );
    // `same_title`：命中标题在可见对话里重名时列出全部同名对话（含未命中的），没有重名就不带。
    let mut body = serde_json::json!({ "hits": hits, "indexing": indexing });
    if !same_title.is_empty() {
        body["same_title"] = serde_json::json!(same_title);
    }
    Ok(Json(body))
}

/// 短码解析失败或读取失败；前者的 HTTP 体附候选对话。
enum GetFailure {
    Recall(String),
    Ref(ThreadRefError),
}

impl From<String> for GetFailure {
    fn from(message: String) -> Self {
        Self::Recall(message)
    }
}

pub(crate) async fn conversation_get(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<ConversationGetRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    require_sidecar_token(&state, &headers)?;
    let user_root = state.user_root();
    let raw_thread_id = request.thread_id.trim().to_string();
    let mut response_thread_id = request.thread_id;
    let segment_ids = request.segment_ids;
    let page = conversation::PageRequest {
        limit: request.limit,
        before: request.before,
        after: request.after,
    };
    let raw_for_error = raw_thread_id.clone();
    let (result, workspace, resolution) =
        tokio::task::spawn_blocking(move || -> Result<_, GetFailure> {
            let conn = open_user_db(&user_root)
                .map_err(|error| format!("{}: {error}", conversation::RECALL_INDEX_UNAVAILABLE))?;
            let deadline = QueryDeadline::arm(&conn, RECALL_QUERY_DEADLINE);
            let run = || -> Result<_, GetFailure> {
                // 短码先按前缀换成完整 id；完整 id 原样通过，可见性仍由下面的读取校验。
                let resolution =
                    thread_ref::resolve(&conn, &raw_thread_id).map_err(GetFailure::Ref)?;
                let thread_id = resolution.thread_id.clone();
                let result = match segment_ids {
                    Some(ids) => GetResult::Selected(conversation::get(
                        &conn,
                        None,
                        &thread_id,
                        Some(ids.as_slice()),
                    )?),
                    None => GetResult::Page(conversation::get_page(&conn, None, &thread_id, page)?),
                };
                let workspace = conversation::visible_thread_workspace(&conn, &thread_id)?;
                Ok((result, workspace, resolution))
            };
            run().map_err(|failure| match failure {
                GetFailure::Recall(message) => GetFailure::Recall(deadline.explain(message)),
                _ if deadline.expired() => GetFailure::Recall(deadline.explain(String::new())),
                other => other,
            })
        })
        .await
        .map_err(task_error)?
        .map_err(|failure| match failure {
            GetFailure::Recall(message) => recall_error(message),
            GetFailure::Ref(error) => thread_ref_error(error, &raw_for_error),
        })?;
    let Resolution { thread_id, matched } = resolution;
    if matched.is_some() {
        response_thread_id = thread_id;
    }
    let mut body = get_response(response_thread_id, workspace, result);
    if let Some(matched) = matched {
        body["resolved_thread_id"] = serde_json::json!(matched.thread_id);
        body["resolved_title"] = serde_json::json!(matched.title);
        body["resolved_workspace_name"] = serde_json::json!(matched.workspace_name);
        body["resolved_updated_at"] = serde_json::json!(matched.updated_at);
    }
    Ok(Json(body))
}

/// 短码解析失败：歧义为 409 `THREAD_ID_AMBIGUOUS`，前缀太短 / 找不到为 404
/// `CONVERSATION_NOT_VISIBLE`（与完整 id 不可见同码）；候选放在 `candidates`。
fn thread_ref_error(error: ThreadRefError, raw: &str) -> RecallHttpError {
    let message = error.message(raw);
    let (status, code) = match &error {
        ThreadRefError::Store(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            conversation::RECALL_INDEX_UNAVAILABLE,
        ),
        ThreadRefError::Ambiguous { .. } => (StatusCode::CONFLICT, thread_ref::THREAD_ID_AMBIGUOUS),
        ThreadRefError::TooShort | ThreadRefError::NotFound(_) => (
            StatusCode::NOT_FOUND,
            conversation::CONVERSATION_NOT_VISIBLE,
        ),
    };
    let candidates = error.into_candidates();
    let mut body = serde_json::json!({ "code": code, "message": message });
    if !candidates.is_empty() {
        body["candidates"] = serde_json::json!(candidates);
    }
    (status, Json(body))
}

fn get_response(
    thread_id: String,
    workspace: Option<String>,
    result: GetResult,
) -> serde_json::Value {
    let mut body = serde_json::json!({
        "thread_id": thread_id,
        "workspace_uuid": workspace,
        "scope": "all_visible_workspaces",
    });
    let extra = match result {
        GetResult::Selected(segments) => serde_json::json!({ "segments": segments }),
        GetResult::Page(page) => serde_json::to_value(page).unwrap_or_default(),
    };
    if let (Some(body), serde_json::Value::Object(extra)) = (body.as_object_mut(), extra) {
        body.extend(extra);
    }
    body
}

fn default_limit() -> usize {
    20
}

type RecallHttpError = (StatusCode, Json<serde_json::Value>);

fn require_sidecar_token(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), RecallHttpError> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err(error(
            StatusCode::UNAUTHORIZED,
            "RECALL_SCOPE_DENIED",
            "invalid sidecar token",
        ))
    }
}

fn recall_error(message: String) -> RecallHttpError {
    let code = message
        .split_once(':')
        .map(|(code, _)| code)
        .unwrap_or(conversation::RECALL_INDEX_UNAVAILABLE);
    let status = if code == conversation::CONVERSATION_NOT_VISIBLE {
        StatusCode::NOT_FOUND
    } else if code == RECALL_QUERY_TIMEOUT {
        StatusCode::GATEWAY_TIMEOUT
    } else if code == conversation::RECALL_RESULT_LIMIT_EXCEEDED
        || code == conversation::RECALL_CURSOR_INVALID
    {
        StatusCode::UNPROCESSABLE_ENTITY
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    error(status, code, &message)
}

fn task_error(error_value: tokio::task::JoinError) -> RecallHttpError {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        conversation::RECALL_INDEX_UNAVAILABLE,
        &error_value.to_string(),
    )
}

fn error(status: StatusCode, code: &str, message: &str) -> RecallHttpError {
    (
        status,
        Json(serde_json::json!({ "code": code, "message": message })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_request_accepts_paging_fields() {
        let request: ConversationGetRequest = serde_json::from_value(serde_json::json!({
            "thread_id": "t", "limit": 5, "before": 12, "after": null
        }))
        .expect("request");
        assert_eq!(request.limit, Some(5));
        assert_eq!(request.before, Some(12));
        assert!(request.segment_ids.is_none());
    }

    #[test]
    fn selected_response_keeps_legacy_shape() {
        let body = get_response("t".into(), None, GetResult::Selected(Vec::new()));
        let mut keys: Vec<_> = body.as_object().expect("object").keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            vec!["scope", "segments", "thread_id", "workspace_uuid"],
            "segment_ids 路径不带分页字段"
        );
    }

    #[test]
    fn cursor_errors_map_to_unprocessable() {
        let (status, _) = recall_error(format!("{}: missing", conversation::RECALL_CURSOR_INVALID));
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let (status, _) = recall_error(format!(
            "{}: hidden",
            conversation::CONVERSATION_NOT_VISIBLE
        ));
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[test]
    fn interrupted_queries_map_to_gateway_timeout_with_code() {
        let message = crate::recall::query_deadline::timeout_message(RECALL_QUERY_DEADLINE);
        let (status, Json(body)) = recall_error(message);
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(body["code"], RECALL_QUERY_TIMEOUT);
        assert!(!body["message"].as_str().unwrap_or_default().is_empty());
    }
}
