/**
 * `settings_changed` 事件里的 `section` 取值（支8b 的三个页面用），与宿主
 * `src-tauri/src/tui_bridge/protocol_settings_write.rs` 的 `sections` 一致；那边改了这里跟着改。
 * 终端（或另一个窗口）改了这些数据，宿主推 `settings_changed`，打开着的设置页据此重读。
 */
export const SETTINGS_SECTION_MEMORY = "memory";
export const SETTINGS_SECTION_PROJECT_RULES = "project_rules";
export const SETTINGS_SECTION_SANDBOX_NETWORK = "sandbox_network";

/** 各页订阅的 section 列表（模块级常量，免得每次渲染都换一个数组）。 */
export const MEMORY_SECTIONS: readonly string[] = [SETTINGS_SECTION_MEMORY];
export const PROJECT_RULES_SECTIONS: readonly string[] = [SETTINGS_SECTION_PROJECT_RULES];
export const SANDBOX_NETWORK_SECTIONS: readonly string[] = [SETTINGS_SECTION_SANDBOX_NETWORK];
