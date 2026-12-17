//! 主题窗口图标（`brand.windowIcon`）：套到所有窗口（含任务栏）与托盘。当前图标存进程级静态，
//! 之后新建的窗口也用它；切账号 / 退出登录时由 `account_switch` 调 [`restore_default`] 清掉。
//! 主题图标坏了（解不开、超尺寸）只记 warn 并还原默认图标，不当错误返回。

use super::{account_themes_root, blocking};
use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::theme::codes::{ID_INVALID, NOT_FOUND};
use crate::theme::window_icon;
use serde::Serialize;
use specta::Type;
use std::sync::{Mutex, OnceLock};
#[cfg(feature = "gui")]
use tauri::image::Image;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager, Runtime, State};

/// 与 `commands::window` 里托盘的 id 一致。
const TRAY_ID: &str = "main-tray";

static THEMED: Mutex<Option<Image<'static>>> = Mutex::new(None);
static DEFAULT_ICON: OnceLock<Option<Image<'static>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowIconApplyResult {
    /// 是否换上了主题图标；`false` 表示用的是默认图标。
    pub applied: bool,
}

fn default_icon() -> Option<Image<'static>> {
    DEFAULT_ICON
        .get_or_init(|| {
            let png = include_bytes!("../../../icons/icon.png");
            let decoded = image::load_from_memory_with_format(png, image::ImageFormat::Png).ok()?;
            let rgba = decoded.to_rgba8();
            let (width, height) = rgba.dimensions();
            Some(Image::new_owned(rgba.into_raw(), width, height))
        })
        .clone()
}

fn themed_icon() -> Option<Image<'static>> {
    THEMED.lock().ok().and_then(|guard| guard.clone())
}

/// 新窗口该用的图标：有主题图标用主题的，否则用打包的默认图标。
pub fn current_icon() -> Option<Image<'static>> {
    themed_icon().or_else(default_icon)
}

fn set_themed(icon: Option<Image<'static>>) {
    if let Ok(mut guard) = THEMED.lock() {
        *guard = icon;
    }
}

/// 把当前图标套到全部窗口与托盘。托盘没有主题图标时用打包配置的默认窗口图标（与建托盘时同源）。
fn apply_all<R: Runtime>(app: &AppHandle<R>) {
    let themed = themed_icon();
    if let Some(icon) = themed.clone().or_else(default_icon) {
        for window in app.windows().into_values() {
            let _ = window.set_icon(icon.clone());
        }
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = match themed {
            Some(icon) => tray.set_icon(Some(icon)),
            None => tray.set_icon(app.default_window_icon().cloned()),
        };
    }
}

/// 清掉主题图标并还原默认（切账号、退出登录）。
pub fn restore_default<R: Runtime>(app: &AppHandle<R>) {
    let had_theme = themed_icon().is_some();
    set_themed(None);
    if had_theme {
        apply_all(app);
    }
}

/// 换窗口图标：`themeId` 为空还原默认；主题必须在当前账号的主题库里，否则 `UI_THEME_NOT_FOUND`。
/// 只读主题库，不写任何数据，所以不过写 guard。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_window_icon_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    theme_id: Option<String>,
) -> CommandResult<WindowIconApplyResult> {
    let Some(theme_id) = theme_id else {
        restore_default(&app);
        return Ok(WindowIconApplyResult { applied: false });
    };
    let root = account_themes_root(&state);
    let loaded = blocking(move || match window_icon::load(&root, &theme_id) {
        // 主题本身不在库里（或 id 不合法）照实报错；图标坏了只退回默认图标。
        Err(error) if error.code != NOT_FOUND && error.code != ID_INVALID => {
            tracing::warn!(
                code = error.code,
                "theme window icon unusable; using default"
            );
            Ok(None)
        }
        other => other,
    })
    .await;
    let icon = match loaded {
        Ok(decoded) => decoded.map(|icon| Image::new_owned(icon.rgba, icon.width, icon.height)),
        Err(error) => {
            restore_default(&app);
            return Err(error);
        }
    };
    let applied = icon.is_some();
    set_themed(icon);
    apply_all(&app);
    Ok(WindowIconApplyResult { applied })
}
