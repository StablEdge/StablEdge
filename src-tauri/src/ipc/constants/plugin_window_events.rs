//! 插件独立窗口一组宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。前三条的 codegen 枚举源仍是 `events::ALL`；
//! Q459 窗口中继两条的枚举源是本模块的 [`RELAY_ALL`]，由 `codegen_ipc::host_events` 并入。

/// 插件独立窗口打开 / 关闭 / 聚焦 / 失焦（广播，不含 label / token）。详见 `docs/events.md` §2.34。
///
/// payload: `PluginWindowChangedPayload`（`plugin::window`）。
pub const PLUGIN_WINDOW_CHANGED: &str = "plugin_window_changed";
/// 插件窗口间通信（W4）：同插件 surface 之间的消息，用 `emit_to` 只发给宿主工作区窗口
/// 与同插件的插件窗口，不全局广播。详见 `docs/events.md` §2.41。
///
/// payload: `PluginSurfaceMessagePayload`（`plugin::window`）。
pub const PLUGIN_SURFACE_MESSAGE: &str = "plugin_surface_message";
/// 插件网页窗口导航完成或被拦截（广播，只含主机与注册域）。详见 `docs/events.md` §2.42。
///
/// payload: `PluginWindowWebNavigatedPayload`（`plugin::window::web`）。
pub const PLUGIN_WINDOW_WEB_NAVIGATED: &str = "plugin_window_web_navigated";
/// 窗口中继请求（Q459）：插件窗口的 `agent.lite.*` / `agent.trigger` / `account.*` 由宿主核完授权后
/// 只 `emit_to` 主窗口代发。详见 `docs/events.md` §2.57。
///
/// payload: `PluginWindowRelayRequestPayload`（`plugin::window`）。
pub const PLUGIN_WINDOW_RELAY_REQUEST: &str = "plugin_window_relay_request";
/// 窗口中继事件（Q459）：`agent.lite.run` 只 `emit_to` 发起的那个插件窗口，`account.changed`
/// 只投给持有 `account.*` 的插件窗口。详见 `docs/events.md` §2.57。
///
/// payload: `PluginWindowRelayEventPayload`（`plugin::window`）。
pub const PLUGIN_WINDOW_RELAY_EVENT: &str = "plugin_window_relay_event";

/// 窗口中继两条事件的 codegen 枚举源，并入 `events::ALL` 之后输出。规则同 `events::ALL`。
pub const RELAY_ALL: &[(&str, &str)] = &[
    ("PLUGIN_WINDOW_RELAY_REQUEST", PLUGIN_WINDOW_RELAY_REQUEST),
    ("PLUGIN_WINDOW_RELAY_EVENT", PLUGIN_WINDOW_RELAY_EVENT),
];

/// 0.4.6 插件包裹跨窗口拖拽：宿主读系统光标后给主窗口的 move / cancel / hold，只 `emit_to` 主窗口、
/// 不要应答。详见 `docs/events.md`「插件包裹跨窗口拖拽」一节。
///
/// payload: `PluginChipDragWindowSignalPayload`（`plugin::window::chip_drag`）。
pub const PLUGIN_CHIP_DRAG_WINDOW_SIGNAL: &str = "plugin_chip_drag_window_signal";

/// 跨窗口拖拽事件的 codegen 枚举源，接在 [`RELAY_ALL`] 之后输出。规则同 `events::ALL`。
pub const CHIP_DRAG_ALL: &[(&str, &str)] = &[(
    "PLUGIN_CHIP_DRAG_WINDOW_SIGNAL",
    PLUGIN_CHIP_DRAG_WINDOW_SIGNAL,
)];

#[cfg(test)]
mod tests {
    #[test]
    fn relay_names_are_snake_case_and_do_not_clash_with_events() {
        for &(name, value) in super::RELAY_ALL.iter().chain(super::CHIP_DRAG_ALL) {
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
