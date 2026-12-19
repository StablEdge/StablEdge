//! 窗口背景壁纸垫底命令薄入口；逻辑在 [`crate::backdrop_wallpaper`]。
//!
//! 读的是本机桌面设置，不是账号数据，也不写任何东西，因此不带 `AccountScopeToken`。
//! 不进插件窗口壳页的白名单：插件窗口除插件自绘内容外必须完全透明，用不到它。

use crate::backdrop_wallpaper::{self, BackdropWallpaper};
use crate::commands::error::CommandResult;

/// 当前桌面壁纸缩小模糊后的小图（Data URL）。只有 Linux（GNOME 系桌面）真正去取；
/// Windows / macOS 直接返回 `not_applicable`。取不到时 `status = unavailable` 并带原因码，
/// 不报错：前端照旧走实色兜底。解码在阻塞线程池里做，不占主线程。
#[tauri::command]
#[specta::specta]
pub async fn window_backdrop_wallpaper() -> CommandResult<BackdropWallpaper> {
    Ok(backdrop_wallpaper::current().await)
}
