//! `/secure/agent-output/record`：Sidecar 最终产物登记薄路由。

use super::super::extractors::resolve_path_with_thread;
use super::super::{auth, SecurityState};
use crate::agent_output::constants::codes;
use crate::agent_output::{AgentOutputError, AgentOutputRecordRequest, AgentOutputRow};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;

/// 日志里路径摘要取 sha256 的前多少位十六进制；与 sidecar `log_id_digest` 同口径。
const PATH_DIGEST_HEX_CHARS: usize = 12;
const PATH_DIGEST_PREFIX: &str = "sha256:";

type RouteResult<T> = Result<Json<T>, (StatusCode, Json<GatewayError>)>;

#[derive(Serialize)]
pub(crate) struct GatewayError {
    code: String,
    message: String,
    retryable: bool,
}

pub(crate) async fn record(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(mut request): Json<AgentOutputRecordRequest>,
) -> RouteResult<AgentOutputRow> {
    authorize(&state, &headers)?;
    request.path = resolve_path_with_thread(&state, &request.path, Some(&request.thread_id))
        .await
        .map_err(|e| {
            (
                StatusCode::BAD_REQUEST,
                Json(GatewayError {
                    code: codes::VALIDATION_FAILED.to_string(),
                    message: e.to_string(),
                    retryable: false,
                }),
            )
        })?;
    let guard = state.fs_guard.read().await;
    let service =
        crate::agent_output::AgentOutputService::new(state.user_root(), state.conversations_dir());
    let path = request.path.clone();
    service
        .record(request, &guard)
        .map(Json)
        .map_err(|error| route_error(error, &path))
}

fn authorize(
    state: &SecurityState,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, Json<GatewayError>)> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        return Ok(());
    }
    Err((
        StatusCode::UNAUTHORIZED,
        Json(GatewayError {
            code: codes::UNAUTHORIZED.to_string(),
            message: "Security Gateway authentication failed".to_string(),
            retryable: false,
        }),
    ))
}

fn route_error(error: AgentOutputError, path: &str) -> (StatusCode, Json<GatewayError>) {
    let status = status_for(&error);
    let summary = path_summary(path);
    tracing::warn!(
        target: "agent_output",
        code = error.code(),
        status = status.as_u16(),
        path_len = summary.len,
        path_ext = %summary.extension,
        path_digest = %summary.digest,
        "agent output record rejected"
    );
    (
        status,
        Json(GatewayError {
            code: error.code().to_string(),
            message: error.to_string(),
            retryable: error.retryable(),
        }),
    )
}

fn status_for(error: &AgentOutputError) -> StatusCode {
    match error {
        AgentOutputError::Validation(_) => StatusCode::BAD_REQUEST,
        AgentOutputError::PathNotFound => StatusCode::NOT_FOUND,
        AgentOutputError::PathIsDirectory
        | AgentOutputError::Io(_)
        | AgentOutputError::Manifest(_) => StatusCode::UNPROCESSABLE_ENTITY,
        AgentOutputError::Database(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// 可关联但不可还原的路径摘要：完整路径含用户名与项目名，不进日志。
struct PathSummary {
    len: usize,
    extension: String,
    digest: String,
}

fn path_summary(path: &str) -> PathSummary {
    let extension = Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let hex = format!("{:x}", Sha256::digest(path.as_bytes()));
    PathSummary {
        len: path.chars().count(),
        extension,
        digest: format!("{PATH_DIGEST_PREFIX}{}", &hex[..PATH_DIGEST_HEX_CHARS]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_output_path_summary_hides_the_path() {
        let path = "/Users/alice/项目/演示.MP4";
        let summary = path_summary(path);
        assert_eq!(summary.extension, "mp4");
        assert_eq!(summary.len, path.chars().count());
        assert!(summary.digest.starts_with(PATH_DIGEST_PREFIX));
        assert_eq!(
            summary.digest.len(),
            PATH_DIGEST_PREFIX.len() + PATH_DIGEST_HEX_CHARS
        );
        assert!(!summary.digest.contains("alice"));
        assert_eq!(summary.digest, path_summary(path).digest);
    }

    #[test]
    fn agent_output_path_errors_keep_code_and_status() {
        let (status, Json(body)) = route_error(AgentOutputError::PathIsDirectory, "/tmp/out");
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body.code, codes::PATH_IS_DIRECTORY);
        let (status, Json(body)) = route_error(AgentOutputError::PathNotFound, "/tmp/a.mp4");
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body.code, codes::PATH_NOT_FOUND);
        assert!(!body.retryable);
    }
}
