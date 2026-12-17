//! 用户主题一组宿主事件（0.4.6），从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。codegen 枚举源是本模块的 [`ALL`]，
//! 由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不再重复登记）。

/// 当前账号的生效主题变了（应用 / 撤回 / 恢复默认 / 删除当前主题 / 覆盖导入当前主题）。
/// 详见 `docs/events.md` §2.66。
///
/// payload: `ThemeChangedPayload { themeId, revision }`（`theme::report`）；全窗口广播，
/// 插件独立窗口经 `listen_bridge` 白名单转发。各窗口据此重新 `ui_theme_load`。
pub const UI_THEME_CHANGED: &str = "ui_theme_changed";

/// `.sdt` 导入进度。详见 `docs/events.md` §2.67。
///
/// payload: `ThemeImportProgress { requestId, stage, doneBytes, totalBytes, currentEntry }`
/// （`theme::report`）；只发给发起导入的窗口，前端按 `requestId` 过滤。
pub const UI_THEME_IMPORT_PROGRESS: &str = "ui_theme_import_progress";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
/// `events` 里的同名 `ALL` 是显式项，会遮住 glob 重导出的这一个，两者互不干扰。
pub const ALL: &[(&str, &str)] = &[
    ("UI_THEME_CHANGED", UI_THEME_CHANGED),
    ("UI_THEME_IMPORT_PROGRESS", UI_THEME_IMPORT_PROGRESS),
];

#[cfg(test)]
mod tests {
    #[test]
    fn names_are_snake_case_and_do_not_clash_with_events() {
        for &(name, value) in super::ALL {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{name}: {value}"
            );
            assert!(super::super::events::ALL
                .iter()
                .all(|&(n, v)| n != name && v != value));
        }
    }
}
