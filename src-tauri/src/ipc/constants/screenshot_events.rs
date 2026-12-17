//! 输入框截图的宿主事件（0.4.6）。codegen 枚举源是本模块的 [`ALL`]，由
//! `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不重复登记）。

/// 截图会话事件，详见 `docs/events.md` §2.72。
///
/// payload: `ScreenshotEvent`（`crate::screenshot`），按 `kind` 区分：`captured` 只发目标窗口，
/// `ended` / `hotkey_state` 发所有应用窗口；`overlay_active` 不走事件，经框选窗口的通道发。
pub const SCREENSHOT_EVENT: &str = "screenshot_event";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
pub const ALL: &[(&str, &str)] = &[("SCREENSHOT_EVENT", SCREENSHOT_EVENT)];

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
