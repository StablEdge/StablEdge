//! 终端版专注选择小窗的宿主命令（薄入口，业务在 [`crate::focus::pick_window`]）。
//!
//! 只给 `focus-picker-<pick_id>` 小窗自己调：每条命令都按调用方 webview label 核对 `pick_id`，
//! 别的窗口拿到 id 也交不了结果；`plugin/window/guard.rs` 另把这个 label 能调的命令收窄到白名单。
//! 交完结果宿主关窗，前端不需要窗口权限。
//!
//! 错误信息只进日志与调试面板（英文）；小窗给用户看的文字走前端 i18n。

use std::collections::HashMap;

use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Webview};

use crate::commands::error::{CommandResult, SerializableError};
use crate::focus::capture::{self, FocusTarget};
use crate::focus::pick_window::{self, PickInitial, PickOutcome, PickedTarget};
use crate::focus::region::FocusRegions;

const FOCUS_PICK_NOT_FOUND: &str = "FOCUS_PICK_NOT_FOUND";
const FOCUS_PICK_FORBIDDEN: &str = "FOCUS_PICK_FORBIDDEN";
const FOCUS_PICK_INVALID: &str = "FOCUS_PICK_INVALID";
const FOCUS_PICK_FAILED: &str = "FOCUS_PICK_FAILED";

/// 小窗挂载时取的初始数据。
#[derive(Debug, Clone, Serialize, Type)]
pub struct FocusPickBootstrap {
    /// 预先选中的目标与屏蔽裁切；`None` = 从空白开始。
    pub initial: Option<PickInitial>,
    /// 这些进程的窗口不出现在候选里（终端版自己的窗口）。
    pub exclude_pids: Vec<u32>,
    /// 这些句柄的窗口也不出现（终端版所在的那扇顶层窗口）。
    pub exclude_hwnds: Vec<i64>,
}

fn own_pick(webview: &Webview, pick_id: &str) -> CommandResult<()> {
    if pick_window::pick_id_of(webview.label()) == Some(pick_id) {
        Ok(())
    } else {
        Err(SerializableError::new(
            FOCUS_PICK_FORBIDDEN,
            "only the focus picker window of this pick may call it",
        ))
    }
}

fn not_found() -> SerializableError {
    SerializableError::new(FOCUS_PICK_NOT_FOUND, "this pick has already ended")
}

/// 小窗挂载后调：取初始选择与要排除的进程、窗口，宿主随即把窗口换上 `title`（界面语言）并显示。
#[tauri::command]
#[specta::specta]
pub async fn focus_pick_bootstrap(
    app: AppHandle,
    webview: Webview,
    pick_id: String,
    title: Option<String>,
) -> CommandResult<FocusPickBootstrap> {
    own_pick(&webview, &pick_id)?;
    let request = pick_window::request_of(&pick_id).ok_or_else(not_found)?;
    pick_window::reveal(&app, &pick_id, title.as_deref());
    Ok(FocusPickBootstrap {
        initial: request.initial,
        exclude_pids: request.exclude_pids,
        exclude_hwnds: request.exclude_hwnds,
    })
}

/// 用户点确定：交回选中的屏幕 / 窗口与各自的屏蔽裁切，宿主收好后关窗。
/// 返回是否真的交出了（这次选择已经结束时为 `false`）。
#[tauri::command]
#[specta::specta]
pub async fn focus_pick_submit(
    app: AppHandle,
    webview: Webview,
    pick_id: String,
    targets: Vec<PickedTarget>,
    regions: HashMap<String, FocusRegions>,
) -> CommandResult<bool> {
    own_pick(&webview, &pick_id)?;
    let request = pick_window::request_of(&pick_id).ok_or_else(not_found)?;
    let has_windows = targets
        .iter()
        .any(|picked| matches!(picked.target, FocusTarget::Window { .. }));
    let windows = if has_windows {
        tokio::task::spawn_blocking(capture::list_windows)
            .await
            .map_err(|error| SerializableError::unavailable(FOCUS_PICK_FAILED, error.to_string()))?
    } else {
        Vec::new()
    };
    let (targets, regions) = pick_window::normalize_submission(
        targets,
        regions,
        &request.exclude_pids,
        &request.exclude_hwnds,
        &windows,
    )
    .map_err(|error| SerializableError::new(FOCUS_PICK_INVALID, error.to_string()))?;
    let delivered = pick_window::settle(&pick_id, PickOutcome::Picked { targets, regions });
    pick_window::close_window(&app, &pick_id);
    Ok(delivered)
}

/// 用户按 Esc 或点取消：按取消交回，宿主关窗。返回是否真的交出了。
#[tauri::command]
#[specta::specta]
pub async fn focus_pick_cancel(
    app: AppHandle,
    webview: Webview,
    pick_id: String,
) -> CommandResult<bool> {
    own_pick(&webview, &pick_id)?;
    let delivered = pick_window::settle(&pick_id, PickOutcome::Cancelled);
    pick_window::close_window(&app, &pick_id);
    Ok(delivered)
}
