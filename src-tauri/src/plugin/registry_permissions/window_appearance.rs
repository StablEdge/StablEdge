//! 窗口外观权限清单。单独成子模块是为了不撑大 `registry_permissions.rs`。

use super::{
    PERMISSION_UI_WINDOW, PERMISSION_UI_WINDOW_ALWAYS_ON_TOP, PERMISSION_UI_WINDOW_HIDE_TASKBAR,
    PERMISSION_UI_WINDOW_POSITION, PERMISSION_UI_WINDOW_TRANSPARENT,
};

/// 窗口外观五项缺省授予（用户 11-14），否则无边框窗口以不透明、不置顶的降级形态出现。只在调用方
/// 没给勾选结果、库里也没有该键（权限 + workspace）记录时生效，见 `registry_permissions_tx`。
/// 与前端 `PLUGIN_WINDOW_APPEARANCE_PERMISSIONS` 须一致；网页窗口两项与 autostart 不在此列。
pub(crate) const WINDOW_APPEARANCE_PERMISSIONS: &[&str] = &[
    PERMISSION_UI_WINDOW,
    PERMISSION_UI_WINDOW_TRANSPARENT,
    PERMISSION_UI_WINDOW_ALWAYS_ON_TOP,
    PERMISSION_UI_WINDOW_HIDE_TASKBAR,
    PERMISSION_UI_WINDOW_POSITION,
];

pub(crate) fn is_window_appearance_permission(permission: &str) -> bool {
    WINDOW_APPEARANCE_PERMISSIONS.contains(&permission)
}
