//! Agent 操作用户浏览器标签的指示条事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。详见 `docs/events.md`（指示条事件一节）。
//! payload 真相源 `ipc::payloads::BrowserTabAgentActing*Payload`；不含页面内容、输入文本或 URL。

/// Agent 开始操作某个用户标签（指示条出现）。payload: `{ tab_id, thread_id }`。
pub const BROWSER_TAB_AGENT_ACTING_STARTED: &str = "browser_tab_agent_acting_started";
/// Agent 在用户标签上执行了一步。payload: `{ tab_id, thread_id, step }`，`step` 是步骤文案
/// i18n key（`click` / `type` / `press_key` / `js` / `navigate` / `scroll`）。
pub const BROWSER_TAB_AGENT_ACTING_STEP: &str = "browser_tab_agent_acting_step";
/// Agent 对用户标签的操作结束。payload: `{ tab_id, thread_id, reason }`，`reason` ∈
/// `done` / `error` / `stopped` / `took_over`。
pub const BROWSER_TAB_AGENT_ACTING_ENDED: &str = "browser_tab_agent_acting_ended";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
pub const ALL: &[(&str, &str)] = &[
    (
        "BROWSER_TAB_AGENT_ACTING_STARTED",
        BROWSER_TAB_AGENT_ACTING_STARTED,
    ),
    (
        "BROWSER_TAB_AGENT_ACTING_STEP",
        BROWSER_TAB_AGENT_ACTING_STEP,
    ),
    (
        "BROWSER_TAB_AGENT_ACTING_ENDED",
        BROWSER_TAB_AGENT_ACTING_ENDED,
    ),
];

#[cfg(test)]
mod tests {
    #[test]
    fn names_are_snake_case_and_do_not_clash_with_other_host_events() {
        let others = super::super::events::ALL
            .iter()
            .chain(super::super::thread_events::ALL);
        for &(name, value) in super::ALL {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{name}: {value}"
            );
            assert!(others.clone().all(|&(n, v)| n != name && v != value));
        }
    }
}
