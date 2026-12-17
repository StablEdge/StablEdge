//! 停止命令带来的原因：停止命令命中某条流时先登记，那条流收尾时由中断记录取走。
//!
//! 从 `interrupt.rs` 拆出（行数约束）；`interrupt` 仍原样转出这些名字，调用方不变。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;

pub(crate) const REASON_USER_STOP: &str = "user_stop";
pub(crate) const REASON_USER_INSERT: &str = "user_insert";
/// 宿主自己取消（退出、切换账号、重置存储）或应用在一轮进行中退出。
pub(crate) const REASON_APP_EXIT: &str = "app_exit";
/// 工作流 agent 节点到了节点超时上限，由任务运行时中止。
pub(crate) const REASON_TASK_TIMEOUT: &str = "task_timeout";
/// 用户取消了整次工作流运行，agent 节点随之中止。
pub(crate) const REASON_TASK_CANCEL: &str = "task_cancel";

/// 停止命令的原因。缺省按用户点了停止处理。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    UserStop,
    /// 用户在这一轮进行中插入了新消息。
    UserInsert,
    /// 窗口关闭、登出等应用自身的收尾。
    AppExit,
    /// 工作流节点超时，任务运行时中止了这一轮（不是用户停止）。
    TaskTimeout,
    /// 用户取消了工作流运行，节点里的这一轮随之中止。
    TaskCancel,
}

impl StopReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::UserStop => REASON_USER_STOP,
            Self::UserInsert => REASON_USER_INSERT,
            Self::AppExit => REASON_APP_EXIT,
            Self::TaskTimeout => REASON_TASK_TIMEOUT,
            Self::TaskCancel => REASON_TASK_CANCEL,
        }
    }
}

fn stop_reasons() -> &'static Mutex<HashMap<String, &'static str>> {
    static REASONS: OnceLock<Mutex<HashMap<String, &'static str>>> = OnceLock::new();
    REASONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 停止命令命中某条流时先登记原因，那条流收尾时取走。
pub(crate) fn note_stop_reason(stream_id: &str, reason: StopReason) {
    if let Ok(mut reasons) = stop_reasons().lock() {
        reasons.insert(stream_id.to_string(), reason.as_str());
    }
}

/// 收尾时取走登记的原因（取走后不再保留）。
pub(crate) fn take_stop_reason(stream_id: &str) -> Option<&'static str> {
    stop_reasons().lock().ok()?.remove(stream_id)
}

/// 只读查看登记的原因，给中止日志用；没有登记时按用户停止记。
pub(crate) fn peek_stop_reason(stream_id: &str) -> &'static str {
    stop_reasons()
        .lock()
        .ok()
        .and_then(|reasons| reasons.get(stream_id).copied())
        .unwrap_or(REASON_USER_STOP)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_reasons_round_trip_through_the_registry() {
        note_stop_reason("sr-task-timeout", StopReason::TaskTimeout);
        assert_eq!(peek_stop_reason("sr-task-timeout"), REASON_TASK_TIMEOUT);
        assert_eq!(
            take_stop_reason("sr-task-timeout"),
            Some(REASON_TASK_TIMEOUT)
        );
        assert_eq!(take_stop_reason("sr-task-timeout"), None);
    }

    #[test]
    fn peek_defaults_to_user_stop_when_nothing_was_noted() {
        assert_eq!(peek_stop_reason("sr-never-noted"), REASON_USER_STOP);
    }

    #[test]
    fn task_reasons_deserialize_from_snake_case() {
        let timeout: StopReason = serde_json::from_str("\"task_timeout\"").unwrap();
        let cancel: StopReason = serde_json::from_str("\"task_cancel\"").unwrap();
        assert_eq!(timeout, StopReason::TaskTimeout);
        assert_eq!(cancel, StopReason::TaskCancel);
        assert_eq!(cancel.as_str(), REASON_TASK_CANCEL);
    }
}
