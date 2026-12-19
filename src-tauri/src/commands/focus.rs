//! 专注模式的宿主命令：列出可锁定的窗口与显示器、取缩略图、取截图存成对话附件、
//! 开始与停止盯梢。
//!
//! 取帧与变化检测都在 [`crate::focus`]；这里只是把它们接到前端。
//! 整个模块只在 `focus-screen` 特性下编译（`commands/mod.rs`），纯终端宿主没有屏幕与窗口专注。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::file_manager::chat_attachment::store_in_bytes;
use crate::commands::file_manager::AttachmentRecord;
#[cfg(test)]
use crate::focus::capture::SelectionMode;
use crate::focus::capture::{
    self, CaptureError, DisplayInfo, FocusSelection, FocusTarget, WindowInfo,
};
use crate::focus::region::{self, FocusRegions};
#[cfg(feature = "gui")]
use crate::focus::watch;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use crate::state::AppState;
use base64::Engine;
use serde::Serialize;
use specta::Type;

#[path = "focus_caps.rs"]
mod caps;
pub use caps::FocusCapabilities;
use caps::{capabilities_from, REASON_CAPTURE_FAILED, SESSION_TYPE_ENV};
#[cfg(test)]
use caps::{FocusCaptureAvailability, REASON_NO_SOURCE_TYPES};
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

const FOCUS_LIST_FAILED: &str = "FOCUS_LIST_FAILED";
/// 终端版正在专注（宿主里的专注 runner 有活动会话），图形版不能再开盯梢。
pub(crate) const FOCUS_TUI_ACTIVE: &str = "FOCUS_TUI_ACTIVE";
/// 上面那条错误的文案键（按宿主当前界面语言渲染成 message）。
const FOCUS_TUI_ACTIVE_KEY: &str = "tui:focus.error.tuiActive";
const FOCUS_CAPTURE_FAILED: &str = "FOCUS_CAPTURE_FAILED";
const FOCUS_INVALID_REGIONS: &str = "FOCUS_INVALID_REGIONS";
/// 缩略图默认宽度（像素）。选目标的卡片上看得清是哪扇窗就够了。
const PREVIEW_DEFAULT_WIDTH: u32 = 480;
const PREVIEW_MAX_WIDTH: u32 = 1920;
/// 附给 agent 的截图宽度上限：视觉模型本身会把长边缩到 1.5K 左右，再大只是多花上传。
const SNAPSHOT_MAX_WIDTH: u32 = 1600;

/// 可以锁定的目标。
#[derive(Debug, Clone, Serialize, Type)]
pub struct FocusTargetList {
    pub windows: Vec<WindowInfo>,
    pub displays: Vec<DisplayInfo>,
}

/// 列出当前可以锁定的应用窗口与显示器。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn focus_list_targets() -> CommandResult<FocusTargetList> {
    tokio::task::spawn_blocking(|| {
        let displays = capture::list_displays()
            .map_err(|message| SerializableError::unavailable(FOCUS_LIST_FAILED, message))?;
        Ok(FocusTargetList {
            windows: capture::list_windows(),
            displays,
        })
    })
    .await
    .map_err(|error| SerializableError::unavailable(FOCUS_LIST_FAILED, error.to_string()))?
}

/// 这台机器上能不能盯屏幕、窗口，以及怎么选。列表方式按实测（真截到一帧才算能），
/// 与终端版 `hello.focus` 同一份探测和 30 秒缓存；系统弹框方式按 portal 报的来源类型
/// （弹框前截不到画面，没法实测）。选择弹窗据此决定长什么样、盯不了时说明原因。
#[tauri::command]
#[specta::specta]
pub async fn focus_capabilities() -> CommandResult<FocusCapabilities> {
    let mode = tokio::task::spawn_blocking(capture::selection_mode)
        .await
        .map_err(|error| SerializableError::unavailable(FOCUS_CAPTURE_FAILED, error.to_string()))?;
    // 只有列表方式用得上实测；其它方式下不去截。
    let probe = match mode.selection {
        Some(FocusSelection::List) => crate::tui_bridge::focus_capture_probe().await,
        _ => (Err(REASON_CAPTURE_FAILED), Err(REASON_CAPTURE_FAILED)),
    };
    Ok(capabilities_from(
        probe,
        mode,
        std::env::var(SESSION_TYPE_ENV).ok(),
    ))
}

/// 目标当前画面的缩略图，JPEG data URL。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn focus_preview(target: FocusTarget, max_width: Option<u32>) -> CommandResult<String> {
    let width = max_width
        .unwrap_or(PREVIEW_DEFAULT_WIDTH)
        .clamp(1, PREVIEW_MAX_WIDTH);
    tokio::task::spawn_blocking(move || preview(&target, width))
        .await
        .map_err(|error| SerializableError::unavailable(FOCUS_CAPTURE_FAILED, error.to_string()))?
}

fn preview(target: &FocusTarget, max_width: u32) -> CommandResult<String> {
    let jpeg = scaled_jpeg(target, &FocusRegions::default(), max_width)?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(jpeg)
    ))
}

/// 取目标当前画面存成对话附件（`{thread_id}/in/`），给专注轮次附给 agent 看。
/// 截图与盯梢看到的一致：按 `regions` 涂掉蒙版、只留裁切框内。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn focus_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    target: FocusTarget,
    thread_id: String,
    scope_token: AccountScopeToken,
    regions: Option<FocusRegions>,
) -> CommandResult<AttachmentRecord> {
    let regions = checked_regions(regions)?;
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, SNAPSHOT_OP)
            .await?;
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    snapshot_inner(&state, target, thread_id, regions).await
}

const SNAPSHOT_OP: &str = "focus_snapshot";

/// [`focus_snapshot`] 去掉账号写守卫的部分：宿主内部（终端版专注 runner）直接调，
/// 账号与公司仍是宿主当前会话的（`conversations_dir` 跟着当前账号走）。`regions` 由调用方校验。
pub(crate) async fn snapshot_inner(
    state: &AppState,
    target: FocusTarget,
    thread_id: String,
    regions: FocusRegions,
) -> CommandResult<AttachmentRecord> {
    let conversations_dir = state.conversations_dir();
    tokio::task::spawn_blocking(move || {
        let jpeg = scaled_jpeg(&target, &regions, SNAPSHOT_MAX_WIDTH)?;
        let name = format!("focus-{}.jpg", chrono::Local::now().format("%H%M%S"));
        store_in_bytes(&conversations_dir, &thread_id, &jpeg, &name, SNAPSHOT_OP)
    })
    .await
    .map_err(|error| SerializableError::unavailable(FOCUS_CAPTURE_FAILED, error.to_string()))?
}

fn checked_regions(regions: Option<FocusRegions>) -> CommandResult<FocusRegions> {
    let regions = regions.unwrap_or_default();
    regions
        .validate()
        .map_err(|message| SerializableError::new(FOCUS_INVALID_REGIONS, message))?;
    Ok(regions)
}

fn scaled_jpeg(
    target: &FocusTarget,
    regions: &FocusRegions,
    max_width: u32,
) -> CommandResult<Vec<u8>> {
    let frame = capture::capture(target).map_err(|error| {
        let message = error.to_string();
        match error {
            CaptureError::Gone(_) | CaptureError::Hidden => {
                SerializableError::new(FOCUS_CAPTURE_FAILED, message)
            }
            CaptureError::Failed(_) => {
                SerializableError::unavailable(FOCUS_CAPTURE_FAILED, message)
            }
        }
    })?;
    let frame = region::apply(frame, regions);
    let (width, height) = frame.dimensions();
    let frame = if width > max_width {
        let scaled_height = ((u64::from(height) * u64::from(max_width)) / u64::from(width)).max(1);
        image::imageops::thumbnail(&frame, max_width, scaled_height as u32)
    } else {
        frame
    };
    crate::screenshot_encode::encode_jpeg(&image::DynamicImage::ImageRgba8(frame))
        .map_err(|message| SerializableError::unavailable(FOCUS_CAPTURE_FAILED, message))
}

/// 开始盯一个目标，返回盯梢 id。画面变了发 `focus_change`，停了发 `focus_watch_stopped`。
///
/// `solid_wallpaper`：盯梢期间桌面壁纸换成纯色，所有要求纯色的盯梢都停了再换回。
/// `regions`：只盯裁切框内、不看蒙版盖住的地方。
///
/// 系统弹框选的画面（`portal`）这一路还没开时先凭记住的选择重开，桌面可能再弹一次框；
/// 用户取消报 `FOCUS_PORTAL_CANCELLED`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn focus_watch_start(
    app: AppHandle,
    target: FocusTarget,
    solid_wallpaper: Option<bool>,
    regions: Option<FocusRegions>,
) -> CommandResult<String> {
    ensure_tui_not_focusing()?;
    let regions = checked_regions(regions)?;
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    if let FocusTarget::Portal { id } = &target {
        let user_root = crate::host::app_state().user_root();
        crate::commands::focus_portal::ensure_open(user_root, id.clone()).await?;
    }
    Ok(watch::start(
        target,
        regions,
        solid_wallpaper.unwrap_or(false),
    ))
}

/// 终端版正在专注时，图形版的开始盯梢命令一律拒绝（两边互斥，反向见 `tui_bridge::focus`）。
pub(crate) fn ensure_tui_not_focusing() -> CommandResult<()> {
    if crate::tui_bridge::focus_runner_active() {
        return Err(SerializableError::new(
            FOCUS_TUI_ACTIVE,
            crate::tui_bridge::render_text(FOCUS_TUI_ACTIVE_KEY, &[]),
        ));
    }
    Ok(())
}

/// 停止一个盯梢。已经停了返回 `false`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn focus_watch_stop(watch_id: String) -> CommandResult<bool> {
    Ok(watch::stop(&watch_id))
}

#[cfg(test)]
#[path = "focus_tests.rs"]
mod tests;
