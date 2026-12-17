//! Agent 偏好写后通知一组宿主事件（方案 C 支8），从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。codegen 枚举源是本模块的 [`ALL`]，
//! 由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不再重复登记）。

/// Agent 偏好某一组改好了（图形版或终端发起都会发）。详见 `docs/events.md` §2.69。
///
/// payload: `SettingsChangedPayload { section, fields, initiator }`，不带值，收到后自己重读。
pub const SETTINGS_CHANGED: &str = "settings_changed";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
/// `events` 里的同名 `ALL` 是显式项，会遮住 glob 重导出的这一个，两者互不干扰。
pub const ALL: &[(&str, &str)] = &[("SETTINGS_CHANGED", SETTINGS_CHANGED)];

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
