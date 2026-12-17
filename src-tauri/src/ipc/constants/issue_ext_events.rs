//! 外部任务平台（0.4.7）的宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。codegen 枚举源是本模块的 [`ISSUE_EXT_ALL`]，
//! 由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不再重复登记）。

/// 一条外部审批的决定行有变化（执行完：已生效、已被别人处理、失败）。详见 `docs/events.md` §2.65。
///
/// payload: `IssueExtDecisionChangedPayload { decision_id, platform, external_id, intake_id?, issue_id?, state }`
/// （`issues::platform::ext_decide_events`）；全窗口广播。
pub const ISSUE_EXT_DECISION_CHANGED: &str = "issue_ext_decision_changed";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
pub const ISSUE_EXT_ALL: &[(&str, &str)] =
    &[("ISSUE_EXT_DECISION_CHANGED", ISSUE_EXT_DECISION_CHANGED)];

#[cfg(test)]
mod tests {
    #[test]
    fn names_are_snake_case_and_do_not_clash_with_events() {
        for &(name, value) in super::ISSUE_EXT_ALL {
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
