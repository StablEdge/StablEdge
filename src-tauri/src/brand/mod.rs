//! 品牌显示名（宿主侧）：常量来自 `generated.rs`（由 scripts/brand-apply.mjs 按 brand.json 生成）。
//!
//! 默认品牌下这里的 helper 什么都不做，各调用点保留原有取值（内部版那条线上是
//! `flavor::DISPLAY_NAME`）；非默认品牌由这些 helper 统一把窗口标题、托盘提示换成品牌显示名。
//! `IS_DEFAULT` 只在本模块里判断，调用点不写品牌分支。字段说明见 docs/品牌配置.md。

mod generated;

pub use generated::DISPLAY_NAME;
use generated::IS_DEFAULT;

/// 宿主文案模板里的产品名占位符，由 [`with_display_name`] 换成 [`DISPLAY_NAME`]。
pub const NAME_PLACEHOLDER: &str = "{app}";

/// 窗口标题 / 托盘提示要不要覆盖：默认品牌返回 `None`（保留调用点原值），否则返回 `name`。
pub fn resolve_title(is_default: bool, name: &str) -> Option<&str> {
    (!is_default).then_some(name)
}

/// 把文案模板里的 [`NAME_PLACEHOLDER`] 换成品牌显示名。
pub fn with_display_name(template: &str) -> String {
    template.replace(NAME_PLACEHOLDER, DISPLAY_NAME)
}

/// 非默认品牌：把窗口标题设成品牌显示名。建窗之后调用；默认品牌不动。
pub fn apply_window_title<R: tauri::Runtime>(window: &tauri::Window<R>) {
    let Some(title) = resolve_title(IS_DEFAULT, DISPLAY_NAME) else {
        return;
    };
    if let Err(error) = window.set_title(title) {
        tracing::warn!(%error, "brand window title not applied");
    }
}

/// 非默认品牌：把托盘提示设成品牌显示名。托盘建好之后调用；默认品牌不动。
pub fn apply_tray_tooltip<R: tauri::Runtime>(tray: &tauri::tray::TrayIcon<R>) {
    let Some(tooltip) = resolve_title(IS_DEFAULT, DISPLAY_NAME) else {
        return;
    };
    if let Err(error) = tray.set_tooltip(Some(tooltip)) {
        tracing::warn!(%error, "brand tray tooltip not applied");
    }
}

#[cfg(test)]
mod tests;
