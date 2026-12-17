//! 对话级宿主事件（对话安全档、访问范围、流槽空闲、对话定时、归档），从 `constants.rs` 拆出；codegen 并入 `HOST_EVENT`
//! （`codegen_ipc.rs`），前端仍按 `EVENT.HOST.*` 引用。

/// 手机随行：已配对手机第一次出示对话安全档签名公钥，等本机用户确认（docs/手机随行配对方案.md §6.20）。
///
/// payload: `MobileSafetyKeyRequestPayload`（`mobile::events`）。
pub const MOBILE_SAFETY_KEY_REQUEST: &str = "mobile_safety_key_request";
/// 手机随行：安全档公钥登记已了结（允许 / 拒绝 / 超时），确认框据此收起。
///
/// payload: `MobileSafetyKeyResolvedPayload`（`mobile::events`）。
pub const MOBILE_SAFETY_KEY_RESOLVED: &str = "mobile_safety_key_resolved";
/// 对话安全档：宿主状态变化（revision +1）。广播到所有窗口，字段与帧 `thread.safety.changed` 相同
/// （docs/mode/手机安全档契约.md §3.6、§7.3）。
///
/// payload: `ThreadSafetyChangedPayload`（`thread_safety`）。
pub const THREAD_SAFETY_CHANGED: &str = "thread_safety_changed";
/// 对话访问范围：某个对话的覆盖在宿主变化（revision +1）。广播到所有窗口（docs/events.md §2.61）。
///
/// payload: `ThreadAccessScopeChangedPayload`（`thread_access_scope`）。
pub const THREAD_ACCESS_SCOPE_CHANGED: &str = "thread_access_scope_changed";
/// 对话的 agent 流槽已在宿主注销（收尾写库之后），被 `AGENT_THREAD_STREAM_ACTIVE` 拒绝的发送方
/// 据此立即重投（docs/events.md §2.49）。只在确实注销了本轮 session 时广播。
///
/// payload: `ThreadIdlePayload`（`ipc::payloads`）。
pub const AGENT_THREAD_IDLE: &str = "agent_thread_idle";
/// 对话定时：定时项增删改（created / cancelled / completed / paused / resumed / updated）。
/// 广播到所有窗口，输入框提示条与任务中心「对话定时」页重拉（docs/events.md §2.53）。
///
/// payload: `ThreadScheduleChangedPayload`（`task_sched::thread::types`）。
pub const THREAD_SCHEDULE_CHANGED: &str = "thread_schedule_changed";
/// 对话定时：运行记录变化；`status = queued` 兼作投递唤醒信号（作用同 `peer_inbox_changed`）。
/// 广播到所有窗口，由宿主在认领时判定归哪个窗口投递（docs/events.md §2.54）。
///
/// payload: `ThreadScheduleRunChangedPayload`（`task_sched::thread::types`）。
pub const THREAD_SCHEDULE_RUN_CHANGED: &str = "thread_schedule_run_changed";
/// 项目归档：`workspace_core::manage::set_archived`（图形版 `workspace_set_archived`、终端桥共用）让归档状态
/// 实际变化时广播到所有窗口（0.4.7，docs/events.md §2.63）。
///
/// payload: `WorkspaceArchiveChangedPayload`（`commands::archive_core`）。
pub const WORKSPACE_ARCHIVE_CHANGED: &str = "workspace_archive_changed";
/// 项目重定位：任一入口的 move 确认成功后广播到所有窗口（0.4.7，docs/events.md §2.64）。
///
/// payload: `WorkspaceRelocatedPayload`（`commands::workspace_core::relocate`）。
pub const WORKSPACE_RELOCATED: &str = "workspace_relocated";
/// 对话归档：`storage::thread_archive_core` 的 set_archived 有实际改动（kind 为 archived / restored）、
/// purge 成功（kind 为 purged）时广播到所有窗口；图形版 `thread_set_archived` / `thread_purge` 与终端桥共用
/// （0.4.7，docs/events.md §2.63）。
///
/// payload: `ThreadArchiveChangedPayload`（`commands::archive_core`）。
pub const THREAD_ARCHIVE_CHANGED: &str = "thread_archive_changed";

/// codegen 枚举源，并入 `events::ALL` 之后输出。规则同 `events::ALL`。
pub const ALL: &[(&str, &str)] = &[
    ("MOBILE_SAFETY_KEY_REQUEST", MOBILE_SAFETY_KEY_REQUEST),
    ("MOBILE_SAFETY_KEY_RESOLVED", MOBILE_SAFETY_KEY_RESOLVED),
    ("THREAD_SAFETY_CHANGED", THREAD_SAFETY_CHANGED),
    ("THREAD_ACCESS_SCOPE_CHANGED", THREAD_ACCESS_SCOPE_CHANGED),
    ("AGENT_THREAD_IDLE", AGENT_THREAD_IDLE),
    ("THREAD_SCHEDULE_CHANGED", THREAD_SCHEDULE_CHANGED),
    ("THREAD_SCHEDULE_RUN_CHANGED", THREAD_SCHEDULE_RUN_CHANGED),
    ("WORKSPACE_ARCHIVE_CHANGED", WORKSPACE_ARCHIVE_CHANGED),
    ("WORKSPACE_RELOCATED", WORKSPACE_RELOCATED),
    ("THREAD_ARCHIVE_CHANGED", THREAD_ARCHIVE_CHANGED),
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
