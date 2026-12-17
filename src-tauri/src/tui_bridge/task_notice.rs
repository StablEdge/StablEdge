//! 任务中心定时任务到期、宿主引擎跑不了、要图形版窗口来跑时的提醒（`task_sched::headless_due` 发）。
//!
//! 推送不进 `protocol::events`（那张表由 `scripts/gen-bridge-protocol-doc.mjs` 生成文档），说明手写在
//! `docs/桥协议.md` §4；旧客户端不认识的事件按现有逻辑忽略、不认识的字段照旧忽略，`PROTOCOL_VERSION` 不改。

use serde::Serialize;

use super::broadcast;

/// 推送事件名：负载见 [`NeedsGuiNotice`]。每个任务在宿主进程里只推到一次。
pub(super) const TASK_NEEDS_GUI: &str = "task_needs_gui";

/// `task_needs_gui` 的负载。`due_at` 是到期点（RFC3339），`run_id` 是这次落下的 `skipped` run，
/// `code` 固定 `TASK_SCHEDULE_NEEDS_GUI`；`node_id` / `node_type` 是图里第一个宿主引擎跑不了的节点。
#[derive(Debug, Clone, Serialize)]
pub(crate) struct NeedsGuiNotice<'a> {
    pub task_id: &'a str,
    pub task_name: &'a str,
    pub due_at: &'a str,
    pub run_id: &'a str,
    pub code: &'a str,
    pub node_id: &'a str,
    pub node_type: &'a str,
}

/// 广播一条 `task_needs_gui`；返回收到的连接数（没人连着是 0，调用方下次到期再推）。
pub(crate) fn notify_task_needs_gui(notice: &NeedsGuiNotice<'_>) -> usize {
    let data = serde_json::to_value(notice).unwrap_or_default();
    broadcast::publish(TASK_NEEDS_GUI, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notice_reaches_subscribers_with_all_fields() {
        let mut rx = broadcast::subscribe();
        let reached = notify_task_needs_gui(&NeedsGuiNotice {
            task_id: "t1",
            task_name: "日报",
            due_at: "2026-11-30T08:00:00+00:00",
            run_id: "r1",
            code: "C",
            node_id: "n1",
            node_type: "code",
        });
        assert!(reached >= 1);
        // 广播是进程级的，别的测试也可能在发；找到自己的那一条。
        loop {
            let line = rx.try_recv().expect("notice delivered");
            let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
            if parsed["event"] == TASK_NEEDS_GUI && parsed["data"]["run_id"] == "r1" {
                assert_eq!(parsed["data"]["task_id"], "t1");
                assert_eq!(parsed["data"]["task_name"], "日报");
                assert_eq!(parsed["data"]["due_at"], "2026-11-30T08:00:00+00:00");
                assert_eq!(parsed["data"]["code"], "C");
                assert_eq!(parsed["data"]["node_id"], "n1");
                assert_eq!(parsed["data"]["node_type"], "code");
                break;
            }
        }
    }
}
