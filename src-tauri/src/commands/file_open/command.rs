//! 打开请求的窗口通知与 Tauri command（只在 GUI 宿主编译）。
//!
//! 从 `commands/file_open.rs` 原样移出；请求识别、去重队列仍在上层模块。

use std::path::Path;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, Runtime};

use super::{
    enqueue, open_requests, take_matching, OpenRequest, OpenRequestKind, LAUNCH_ARGS_TAKEN, PENDING,
};
use crate::commands::error::CommandResult;
use crate::commands::window_workspace::last_focused_workspace_window;
use crate::ipc::constants::events::APP_OPEN_REQUESTED;

/// 把新入队的请求逐条通知最近聚焦的工作区窗口；没有工作区窗口时留在队列里等冷启动取。
fn notify<R: Runtime>(app: &AppHandle<R>, added: &[OpenRequest]) {
    if added.is_empty() {
        return;
    }
    let Some(window) = last_focused_workspace_window(app) else {
        return;
    };
    for request in added {
        if let Err(error) = app.emit_to(window.label(), APP_OPEN_REQUESTED, request) {
            tracing::warn!(error = %error, "notify open request failed");
        }
    }
}

/// 单实例回调：第二次启动带来的插件包 / 主题包入队，并通知最近聚焦的工作区窗口来取。
pub fn forward_second_instance<R: Runtime>(app: &AppHandle<R>, argv: &[String], cwd: &str) {
    let added = enqueue(open_requests(argv, Path::new(cwd)));
    notify(app, &added);
}

/// 宿主内部（Skill 网关「预览主题」）发起的打开请求。`path` 必须是存在的本机绝对路径、
/// 扩展名与 `kind` 相符，否则不入队并返回 `false`；已在队列里的同一请求算成功、不重复通知。
pub fn request_open<R: Runtime>(app: &AppHandle<R>, kind: OpenRequestKind, path: &Path) -> bool {
    let valid =
        path.is_absolute() && path.is_file() && OpenRequestKind::of_path(path) == Some(kind);
    if !valid {
        return false;
    }
    let added = enqueue(vec![OpenRequest {
        kind,
        path: path.to_string_lossy().into_owned(),
    }]);
    notify(app, &added);
    true
}

/// 取走待处理的打开请求（取一次清一次）。给了 `kind` 时只取这一类，其余留着。
#[tauri::command]
#[specta::specta]
pub fn app_take_open_requests(kind: Option<OpenRequestKind>) -> CommandResult<Vec<OpenRequest>> {
    if !LAUNCH_ARGS_TAKEN.swap(true, Ordering::SeqCst) {
        let argv: Vec<String> = std::env::args().collect();
        let cwd = std::env::current_dir().unwrap_or_default();
        enqueue(open_requests(&argv, &cwd));
    }
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    Ok(take_matching(&mut pending, kind))
}
