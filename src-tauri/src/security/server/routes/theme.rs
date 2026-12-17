//! Skill 网关的主题路由（方案 6.2）：三条都不改用户当前主题。
//!
//! - `/secure/theme/current`：只读，返回当前账号生效的主题（官方主题时为空）与 token 白名单（带范围）；
//! - `/secure/theme/pack`：把用户选的源目录打成 `.sdt` 并用导入同一套校验出报告。只写包、
//!   不导入；路径授权照 `plugin_pack_scope`（不进文件工具 allowlist，受保护目录一律拒）；
//! - `/secure/theme/open_preview`：只让宿主发 `app_open_requested { kind: "theme" }`，界面弹出
//!   导入确认弹窗，导入与应用只能由用户在弹窗里点。路径同样照 `plugin_pack_scope` 拒受保护目录。
//!
//! 鉴权由网关主端口的中间件统一做。由 [`router`] 提供，经 `routes::local_ability_routers` 合进网关。

use std::path::Path;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use super::super::SecurityState;
use crate::theme::codes;
use crate::theme::error::{ThemeError, ThemeResult};
use crate::theme::generated_tokens::{USER_THEME_TOKENS, USER_THEME_TOKENS_VERSION};
use crate::theme::pack::{pack_theme, ThemePackResult};
use crate::theme::report::ThemePayload;
use crate::theme::token_spec::UserThemeTokenSpec;
use crate::theme::{active, store, themes_root};

/// sidecar 主题工具用同名常量。
pub(crate) const ROUTE_THEME_CURRENT: &str = "/secure/theme/current";
pub(crate) const ROUTE_THEME_PACK: &str = "/secure/theme/pack";
pub(crate) const ROUTE_THEME_OPEN_PREVIEW: &str = "/secure/theme/open_preview";

/// 宿主版本，manifest 的 `minAppVersion` 拿它比（与命令层同一个来源）。
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_THEME_CURRENT, post(current))
        .route(ROUTE_THEME_PACK, post(pack))
        .route(ROUTE_THEME_OPEN_PREVIEW, post(open_preview))
}

type RouteResult<T> = Result<Json<T>, (StatusCode, Json<ThemeGatewayError>)>;

#[derive(Debug, Serialize)]
pub(crate) struct ThemeGatewayError {
    code: &'static str,
    message: String,
    retryable: bool,
}

fn failure(status: StatusCode, error: ThemeError) -> (StatusCode, Json<ThemeGatewayError>) {
    (
        status,
        Json(ThemeGatewayError {
            code: error.code,
            message: error.message,
            retryable: error.retryable,
        }),
    )
}

/// 调用方能自己改正的（源目录、清单、路径）给 400，宿主内部故障给 500。
fn theme_failure(error: ThemeError) -> (StatusCode, Json<ThemeGatewayError>) {
    let internal = error.code == codes::IO || error.code == codes::TASK_FAILED;
    let status = if internal {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::BAD_REQUEST
    };
    failure(status, error)
}

async fn blocking<T, F>(task: F) -> RouteResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> ThemeResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| {
            let mut failed =
                ThemeError::new(codes::TASK_FAILED, format!("主题任务没有完成：{error}"));
            failed.retryable = true;
            theme_failure(failed)
        })?
        .map(Json)
        .map_err(theme_failure)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThemeCurrentView {
    /// 当前主题；官方主题时为空。
    theme: Option<ThemePayload>,
    tokens_version: u32,
    tokens: &'static [UserThemeTokenSpec],
}

fn current_view(root: &Path) -> ThemeResult<ThemeCurrentView> {
    let state = active::read(root)?;
    let theme = match state.theme_id.as_deref() {
        Some(theme_id) => Some(store::load_payload_with_layout(root, theme_id, &state)?),
        None => None,
    };
    Ok(ThemeCurrentView {
        theme,
        tokens_version: USER_THEME_TOKENS_VERSION,
        tokens: USER_THEME_TOKENS,
    })
}

pub(crate) async fn current(State(state): State<SecurityState>) -> RouteResult<ThemeCurrentView> {
    let root = themes_root(&state.user_root());
    blocking(move || current_view(&root)).await
}

#[derive(Debug, Deserialize)]
pub(crate) struct ThemePackRequest {
    source_dir: String,
    output_path: String,
}

pub(crate) async fn pack(
    State(state): State<SecurityState>,
    Json(request): Json<ThemePackRequest>,
) -> RouteResult<ThemePackResult> {
    let user_root = state.user_root();
    let (source, output) = crate::security::plugin_pack_scope::authorize_once(
        Path::new(&request.source_dir),
        Path::new(&request.output_path),
        &user_root,
        &state.resource_dir,
    )
    .map_err(|error| {
        failure(
            StatusCode::FORBIDDEN,
            ThemeError::new(codes::PATH_OUT_OF_SCOPE, error.to_string()),
        )
    })?;
    let root = themes_root(&user_root);
    blocking(move || pack_theme(&source, &output, &root, APP_VERSION)).await
}

#[derive(Debug, Deserialize)]
pub(crate) struct ThemeOpenPreviewRequest {
    path: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct ThemeOpenPreviewResult {
    queued: bool,
}

pub(crate) async fn open_preview(
    State(state): State<SecurityState>,
    Json(request): Json<ThemeOpenPreviewRequest>,
) -> RouteResult<ThemeOpenPreviewResult> {
    let path = crate::security::plugin_pack_scope::authorize_existing_file(
        Path::new(&request.path),
        &state.user_root(),
        &state.resource_dir,
    )
    .map_err(|error| {
        failure(
            StatusCode::FORBIDDEN,
            ThemeError::new(codes::PATH_OUT_OF_SCOPE, error.to_string()),
        )
    })?;
    let queued = queue_preview(&path).map_err(|message| {
        let mut error = ThemeError::new(codes::TASK_FAILED, message);
        error.retryable = true;
        theme_failure(error)
    })?;
    if !queued {
        return Err(theme_failure(ThemeError::new(
            codes::OPEN_REQUEST_INVALID,
            "预览路径必须是存在的 .sdt 文件的绝对路径",
        )));
    }
    Ok(Json(ThemeOpenPreviewResult { queued: true }))
}

/// 把主题预览请求交给图形界面的打开队列；路径不合格时返回 `Ok(false)`。
#[cfg(feature = "gui")]
fn queue_preview(path: &Path) -> Result<bool, String> {
    use crate::commands::file_open::{request_open, OpenRequestKind};
    let app = crate::host::gui::app_handle()?;
    Ok(request_open(&app, OpenRequestKind::Theme, path))
}

/// 纯终端宿主没有界面弹导入确认窗，预览请求无处可交。
#[cfg(not(feature = "gui"))]
fn queue_preview(_path: &Path) -> Result<bool, String> {
    Err("纯终端宿主没有图形界面，不能预览主题包".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_theme_has_no_payload_but_lists_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let view = current_view(&themes_root(dir.path())).unwrap();
        assert!(view.theme.is_none());
        assert_eq!(view.tokens_version, USER_THEME_TOKENS_VERSION);
        let json = serde_json::to_value(&view).unwrap();
        let first = &json["tokens"][0];
        assert!(first["name"].as_str().unwrap().starts_with("--"));
        assert!(first.get("kind").is_some() && first.get("login").is_some());
    }

    #[test]
    fn caller_errors_are_400_and_host_faults_are_500() {
        let (status, body) = theme_failure(ThemeError::new(codes::MANIFEST_MISSING, "x"));
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body.0.code, codes::MANIFEST_MISSING);
        let (status, body) = theme_failure(ThemeError::io("write", "disk"));
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(body.0.retryable);
    }
}
