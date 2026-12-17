//! `fs_watch_*` 域命令（薄入口，0.4.5 任务 34-4）。逻辑在 [`crate::fs_watch`]。

use tauri::{AppHandle, State, Window};

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::git::window_allowed_roots;
use crate::fs_watch::codes::TRACK_FAILED;
use crate::fs_watch::types::FsWatchStatus;
use crate::state::AppState;

/// 本窗口要监听的根整体替换为 `roots`（空数组 = 停止监听）。
///
/// 前端在活跃工作区变化时调用：单项目传项目根（跟随对话工作树时传工作树根），
/// 联调组传各本地成员根。越界、不存在、超出上限或启动失败的根进 `skipped`，不报错。
/// 宿主总开关关闭时返回 `enabled = false`，不建任何监听。
#[tauri::command]
#[specta::specta]
pub async fn fs_watch_track_roots(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    roots: Vec<String>,
) -> CommandResult<FsWatchStatus> {
    const OP: &str = "fs_watch_track_roots";
    let allowed = window_allowed_roots(&state, &window);
    let label = window.label().to_string();
    // 建监听和规范化路径都会碰磁盘，放到阻塞线程池，不占 IPC 的异步 worker。
    tokio::task::spawn_blocking(move || crate::fs_watch::track_roots(&app, &label, roots, &allowed))
        .await
        .map_err(|error| SerializableError::internal(TRACK_FAILED, format!("{OP}: {error}")))
}
