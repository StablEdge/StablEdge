//! UI 偏好一组宿主事件（方案 C 支10b N18），由 `events` 模块重导出，引用路径仍是
//! `crate::ipc::constants::events::*`。codegen 枚举源是本模块的 [`ALL`]，由
//! `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不再重复登记）。

/// 宿主侧（不是图形版前端自己）改了某个 UI 偏好：纯终端 `settings.default_shell.set` 写完后推。
/// 详见 `docs/events.md` §2.71。
///
/// payload: `{ key, value }`（`commands::ui_preferences::ui_pref_changed_payload`）；全窗口广播。
/// 前端 `uiPreferencesStore.applyExternal` 只改内存、不再写回，设置页据此实时刷新。
pub const UI_PREF_CHANGED: &str = "ui_pref_changed";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
pub const ALL: &[(&str, &str)] = &[("UI_PREF_CHANGED", UI_PREF_CHANGED)];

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
