//! `html_preview_*` 域：给编辑器 / 对话预览窗里的 HTML 开脚本预览会话（0.4.5）。
//!
//! 前端拿到 `url` 后让 sandbox iframe（`allow-scripts allow-same-origin allow-forms`）指向它；
//! iframe 卸载或换联网档位时调 [`html_preview_session_close`]。安全模型见 [`crate::html_preview`]。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::fs_dispatch::{local_only_error, remote_profile_for};
use crate::html_preview::constants::HTML_PREVIEW_ASSET_PREFIX;
use crate::html_preview::scope::{plan_session, OpenRefusal};
use crate::html_preview::session::PreviewSession;
use crate::html_preview::{
    sessions, HtmlPreviewNetwork, HTML_PREVIEW_NOT_HTML, HTML_PREVIEW_PATH_DENIED,
    HTML_PREVIEW_UNAVAILABLE,
};
use crate::state::AppState;
use serde::Serialize;
use specta::Type;
use std::path::PathBuf;
use tauri::State;

/// 开好的预览会话。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HtmlPreviewSessionInfo {
    /// 关闭会话用。
    pub token: String,
    /// iframe 的 `src`：`http://127.0.0.1:<端口>/html-preview/<令牌>/<文件名>`。
    pub url: String,
    /// 预览页的源（`http://127.0.0.1:<端口>`）：前端只收这个源发来的桥消息。
    pub origin: String,
    /// 文件在工作区 / 允许根下。为假时前端默认「不联网」（用户仍可手动改）。
    pub in_workspace: bool,
    pub network: HtmlPreviewNetwork,
}

fn refusal_error(op: &str, refusal: OpenRefusal, path: &str) -> SerializableError {
    match refusal {
        OpenRefusal::NotFound => {
            SerializableError::validation(format!("{op}.path: 文件不存在: {path}"))
        }
        OpenRefusal::NotHtml => SerializableError::new(
            HTML_PREVIEW_NOT_HTML,
            format!("{op}.path: only .html / .htm files can run scripts"),
        ),
        OpenRefusal::Denied(reason) => {
            SerializableError::new(HTML_PREVIEW_PATH_DENIED, format!("{op}.path: {reason}"))
        }
    }
}

/// 给本地 HTML 文件开脚本预览会话。
///
/// 错误码：远程工作区路径 → `SSH_LOCAL_ONLY_OPERATION`；文件不存在 → `VALIDATION_FAILED`；
/// 不是 `.html` / `.htm` → `HTML_PREVIEW_NOT_HTML`；受保护目录或盘符根下 →
/// `HTML_PREVIEW_PATH_DENIED`；预览端口还没绑好 → `HTML_PREVIEW_UNAVAILABLE`（可重试）。
#[tauri::command]
#[specta::specta]
pub async fn html_preview_session_open(
    state: State<'_, AppState>,
    path: String,
    network: HtmlPreviewNetwork,
) -> CommandResult<HtmlPreviewSessionInfo> {
    const OP: &str = "html_preview_session_open";
    if remote_profile_for(&state, &path).await.is_some() {
        return Err(local_only_error(OP));
    }
    let store = sessions();
    let Some(port) = store.port() else {
        return Err(SerializableError::unavailable(
            HTML_PREVIEW_UNAVAILABLE,
            format!("{OP}: preview port is not bound yet"),
        ));
    };
    let fs_guard = state.fs_guard.clone();
    let file = PathBuf::from(&path);
    let plan = tokio::task::spawn_blocking(move || {
        let guard = fs_guard.blocking_read();
        plan_session(&guard, &file)
    })
    .await
    .map_err(|e| SerializableError::internal(HTML_PREVIEW_UNAVAILABLE, e))?
    .map_err(|refusal| refusal_error(OP, refusal, &path))?;
    let entry = urlencoding::encode(&plan.entry).into_owned();
    let token = store.insert(PreviewSession {
        root: plan.root,
        guarded: plan.guarded,
        network,
    });
    let origin = format!("http://127.0.0.1:{port}");
    Ok(HtmlPreviewSessionInfo {
        url: format!("{origin}{HTML_PREVIEW_ASSET_PREFIX}/{token}/{entry}"),
        token,
        origin,
        in_workspace: plan.in_workspace,
        network,
    })
}

/// 关闭预览会话；令牌不存在也算成功（幂等）。
#[tauri::command]
#[specta::specta]
pub async fn html_preview_session_close(token: String) -> CommandResult<()> {
    sessions().remove(&token);
    Ok(())
}
