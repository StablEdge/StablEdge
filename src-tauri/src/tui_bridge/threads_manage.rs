//! 对话管理（方案 C N2）：改名、删除（宿主侧二次确认）、导出 Markdown、分叉（[`fork`]，同样两步确认）。
//!
//! 业务全部复用图形版：改名 / 删除走 `commands::storage::thread_manage`（图形版 `thread_update` /
//! `thread_delete`、手机随行同一份主体；删除先停在跑的流），导出走 `commands::storage::thread_export`
//! （前端导出器的 Rust 移植）。改名的通知都在主体里（终端、图形版侧栏各一次）；删除后另通知
//! 图形版侧栏刷新（同手机随行）。
//! 线上常量在 [`names`]（`protocol_threads_manage.rs`）。

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::text::{keys, localized, render};
use super::threads::{notify_thread, validate_thread_id};
use crate::commands::storage::thread_export::{self, ExportInput};
use crate::commands::storage::{thread_manage, thread_running, ThreadInfo};
use crate::state::AppState;
use crate::storage::db::constants::WORKSPACE_KIND_LOCAL;

#[path = "protocol_threads_manage.rs"]
mod names;
use names::methods;

#[path = "threads_fork.rs"]
mod fork;

/// 本模块的文案键（`tui.json` 的 `bridge` 组）。
pub(super) mod text_keys {
    /// 对话不存在（已删或 id 写错）。
    pub const THREAD_NOT_FOUND: &str = "tui:bridge.threadNotFound";
    /// `{{title}}`：删除前的二次确认（同图形版 `thread.deleteConfirm`）。
    pub const DELETE_CONFIRM: &str = "tui:bridge.threadDeleteConfirm";
    /// `{{error}}`：导出文件没写成。
    pub const EXPORT_FAILED: &str = "tui:bridge.exportFailed";
    /// `{{title}}`：分叉前的确认。
    pub const FORK_CONFIRM: &str = "tui:bridge.threadForkConfirm";
}

const PARAM_THREAD_ID: &str = "thread_id";
const PARAM_TITLE: &str = "title";
const PARAM_CONFIRM: &str = "confirm";
const PARAM_DIR: &str = "dir";
/// 确认码附带的对话概要字段名。
const FIELD_THREAD: &str = "thread";
/// 标题上限（同图形版 `THREAD_TITLE_MAX_LENGTH`）。
const MAX_TITLE_CHARS: usize = 60;
/// 页眉里导出时间的写法（本地时间）。
const EXPORT_TIME_FORMAT: &str = "%Y-%m-%d %H:%M:%S";
/// 重名时最多试到 `-<n>`。
const MAX_NAME_ATTEMPTS: usize = 100;
/// 没有任何可用目录时报给 `{{error}}` 的原文。
const NO_EXPORT_DIR: &str = "no writable directory";

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    matches!(
        method,
        methods::THREADS_RENAME
            | methods::THREADS_DELETE
            | methods::THREADS_EXPORT
            | methods::THREADS_FORK
    )
}

/// 本模块报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 4] {
    names::CAPABILITIES
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::THREADS_RENAME => rename(params).await,
        methods::THREADS_DELETE => delete(params).await,
        methods::THREADS_FORK => fork::fork(params).await,
        _ => export(params).await,
    }
}

fn not_found() -> BridgeError {
    localized(codes::NOT_FOUND, text_keys::THREAD_NOT_FOUND, &[])
}

fn export_failed(error: &str) -> BridgeError {
    localized(
        names::codes::EXPORT_FAILED,
        text_keys::EXPORT_FAILED,
        &[("error", error)],
    )
}

/// 去掉首尾空白后按字截到 [`MAX_TITLE_CHARS`]（同图形版 `renameThread`；空标题已由 `required_str` 拦下）。
fn clip_title(raw: &str) -> String {
    raw.trim().chars().take(MAX_TITLE_CHARS).collect()
}

async fn is_running(state: &AppState, id: &str) -> bool {
    !thread_running::running_threads(state, &[id.to_owned()])
        .await
        .is_empty()
}

/// 账号正在切换时不写（同原来现签令牌失败的口径）；写入本身仍在主体里拿作用域读锁。
fn ensure_scope_idle(state: &AppState) -> Result<(), BridgeError> {
    state
        .issue_account_scope_token()
        .map(drop)
        .ok_or_else(|| localized(codes::NOT_READY, super::mobile::keys::BUSY, &[]))
}

async fn rename(params: &Value) -> BridgeResult {
    let id = validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?;
    let title = clip_title(required_str(params, PARAM_TITLE)?);
    let state = crate::host::app_state();
    ensure_scope_idle(state)?;
    thread_manage::thread_info(state, id)
        .await?
        .ok_or_else(not_found)?;
    thread_manage::rename(state, id, &title).await?;
    Ok(json!({ "id": id, "title": title }))
}

/// 删除没带 `confirm` 时的应答。
fn confirm_required(info: &ThreadInfo, busy: bool) -> BridgeError {
    confirm_card(info, busy, text_keys::DELETE_CONFIRM)
}

/// 没带 `confirm` 时的应答：什么都不做，附上确认卡要显示的对话概要（`prompt` 是带 `{{title}}` 的确认文案键）。
fn confirm_card(info: &ThreadInfo, busy: bool, prompt: &str) -> BridgeError {
    localized(
        super::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED,
        prompt,
        &[("title", &info.title)],
    )
    .with_field(
        FIELD_THREAD,
        json!({
            "id": info.id,
            "title": info.title,
            "msg_count": info.msg_count,
            "updated_at": info.updated_at,
            "busy": busy,
        }),
    )
}

async fn delete(params: &Value) -> BridgeResult {
    let id = validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?;
    let state = crate::host::app_state();
    let info = thread_manage::thread_info(state, id)
        .await?
        .ok_or_else(not_found)?;
    if params.get(PARAM_CONFIRM).and_then(Value::as_bool) != Some(true) {
        return Err(confirm_required(&info, is_running(state, id).await));
    }
    ensure_scope_idle(state)?;
    // 终端版用户确认后的删除：连带子代理对话（Q-286-6）。
    let aborted = thread_manage::delete_counting(state, id, true).await?;
    notify_thread(id, false);
    Ok(json!({ "deleted": true, "id": id, "aborted": aborted }))
}

/// 导出目录：给了就用（必须是已存在的绝对路径），否则依次用项目目录、项目主目录、用户主目录。
fn export_dir(
    state: &AppState,
    info: &ThreadInfo,
    given: Option<&str>,
) -> Result<PathBuf, BridgeError> {
    if let Some(raw) = given {
        let path = super::workspace::absolute(raw)?;
        if !path.is_dir() {
            let shown = path.display().to_string();
            return Err(localized(
                codes::NOT_FOUND,
                keys::DIR_MISSING,
                &[("path", &shown)],
            ));
        }
        return Ok(path);
    }
    let project = info.workspace_uuid.as_deref().and_then(|uuid| {
        crate::storage::workspace_ops::list_workspaces(&state.user_root())
            .ok()?
            .into_iter()
            .find(|row| row.uuid == uuid && row.kind == WORKSPACE_KIND_LOCAL)
            .map(|row| row.path)
    });
    let home = || {
        crate::storage::projects_home::projects_home_state(&state.user_root())
            .ok()
            .filter(|home| home.configured)
            .and_then(|home| home.path)
    };
    project
        .filter(|path| path.is_dir())
        .or_else(|| home().filter(|path| path.is_dir()))
        .or_else(|| dirs::home_dir().filter(|path| path.is_dir()))
        .ok_or_else(|| export_failed(NO_EXPORT_DIR))
}

/// 第 `attempt` 次尝试的文件名：第一次原样，之后在扩展名前加 `-<n>`。
fn candidate_name(file_name: &str, attempt: usize) -> String {
    if attempt <= 1 {
        return file_name.to_owned();
    }
    match file_name.rsplit_once('.') {
        Some((stem, ext)) => format!("{stem}-{attempt}.{ext}"),
        None => format!("{file_name}-{attempt}"),
    }
}

/// 新建文件写入（不覆盖已有文件，重名时换 `-2`、`-3`…）；返回写成的路径。
fn write_new_file(dir: &Path, file_name: &str, content: &str) -> std::io::Result<PathBuf> {
    let mut last = std::io::Error::from(std::io::ErrorKind::AlreadyExists);
    for attempt in 1..=MAX_NAME_ATTEMPTS {
        let path = dir.join(candidate_name(file_name, attempt));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(content.as_bytes())?;
                return Ok(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => last = error,
            Err(error) => return Err(error),
        }
    }
    Err(last)
}

/// 分叉来源的父对话标题：不是分叉对话为 `None`，父对话已删为空串（页眉写「未命名」）。
async fn forked_parent_title(state: &AppState, info: &ThreadInfo) -> Option<String> {
    let parent = info.forked_from.as_ref()?;
    let found = thread_manage::thread_info(state, &parent.thread_id)
        .await
        .ok()
        .flatten();
    Some(found.map(|row| row.title).unwrap_or_default())
}

async fn streaming_turn_id(state: &AppState, id: &str) -> Option<String> {
    state
        .stream_abort
        .read()
        .await
        .active_streams()
        .into_iter()
        .find(|stream| stream.thread_id == id)
        .map(|stream| stream.assistant_turn_id)
}

async fn export(params: &Value) -> BridgeResult {
    let id = validate_thread_id(required_str(params, PARAM_THREAD_ID)?)?;
    let state = crate::host::app_state();
    let info = thread_manage::thread_info(state, id)
        .await?
        .ok_or_else(not_found)?;
    let dir = export_dir(state, &info, optional_str(params, PARAM_DIR))?;
    let segments = thread_manage::load_segments(state, id).await?;
    let parent = forked_parent_title(state, &info).await;
    let streaming = streaming_turn_id(state, id).await;
    let now = chrono::Local::now();
    let now_text = now.format(EXPORT_TIME_FORMAT).to_string();
    let input = ExportInput {
        title: &info.title,
        segments: &segments,
        now_text: &now_text,
        forked_from_title: parent.as_deref(),
        streaming_turn_id: streaming.as_deref(),
    };
    let content = thread_export::export_markdown(&input, &render);
    let untitled = render(thread_export::keys::UNTITLED, &[]);
    let file_name =
        thread_export::markdown_export_file_name(&info.title, now.date_naive(), &untitled);
    let written =
        crate::runtime::spawn_blocking(move || write_new_file(&dir, &file_name, &content))
            .await
            .map_err(|error| export_failed(&error.to_string()))?
            .map_err(|error| export_failed(&error.to_string()))?;
    Ok(json!({ "id": id, "path": written.display().to_string() }))
}

#[cfg(test)]
#[path = "threads_manage_tests.rs"]
mod tests;
