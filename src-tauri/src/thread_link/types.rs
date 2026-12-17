//! 主从对话的对外类型：命令返回值、事件 payload、业务错误。字段 snake_case，与 peer 一致。

use serde::{Deserialize, Serialize};

use super::codes;

/// 一个主对话连同它名下的从对话（左栏一组）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadLinkGroup {
    pub master_thread_id: String,
    pub master_workspace_uuid: Option<String>,
    /// 任一从对话与主对话不在同一项目即为真（左栏据此把组放到「跨项目」处）。
    pub cross_workspace: bool,
    pub slaves: Vec<ThreadLinkSlave>,
}

/// 组里的一个从对话。`report_*` 是 P2 的状态上报，P1 恒为初始值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadLinkSlave {
    pub thread_id: String,
    pub workspace_uuid: Option<String>,
    pub sort_order: i64,
    pub created_at_ms: i64,
    pub cross_workspace: bool,
    pub report_state: Option<String>,
    pub report_seq: i64,
    pub report_at_ms: Option<i64>,
}

/// `thread_link_changed` 事件：这些主对话的组有变化（含刚被删除或刚失去全部从对话的主对话）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadLinkChangedPayload {
    pub master_thread_ids: Vec<String>,
}

/// 业务错误：`code` 取 [`codes`]，只有存储失败可重试。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadLinkError {
    pub code: &'static str,
    pub message: String,
}

impl ThreadLinkError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn retryable(&self) -> bool {
        self.code == codes::THREAD_LINK_STORE_FAILED
    }
}

impl From<rusqlite::Error> for ThreadLinkError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(codes::THREAD_LINK_STORE_FAILED, error.to_string())
    }
}

/// 写操作的结果连同需要广播的主对话。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Applied<T> {
    pub value: T,
    pub changed_masters: Vec<String>,
}
