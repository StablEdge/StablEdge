//! 宿主登记的「本轮」状态表：安装判定只认这里，不认 sidecar 请求里自报的无人值守 / 安全开关。
//!
//! 只有 Tauri 侧发流入口（桌面 `agent_send_message`、渠道 `run_headless_turn`）写入：
//! [`TurnTable::begin`] 登记本轮并返回 [`TurnGuard`]，guard 被丢弃（正常收尾、早退、panic）时
//! 本轮条目随之失效。「本轮始终允许」也记在条目上，因此天然只活到本轮结束。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock, Mutex};

/// 渠道 / 任务节点权限档 `full`（与 `channel::config::RemotePermission::profile`、
/// sidecar `UNATTENDED_PROFILE_FULL` 一致）。
pub const UNATTENDED_PROFILE_FULL: &str = "full";

/// 本轮是谁发起的；只用于审计。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnSource {
    /// 桌面端用户在场发送。
    Desktop,
    /// 任务中心节点（前端以无人值守发送，非渠道）。
    TaskNode,
    /// IM 渠道无人值守轮次。
    ChannelHeadless,
}

impl TurnSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::TaskNode => "task_node",
            Self::ChannelHeadless => "channel_headless",
        }
    }
}

/// 一轮的宿主可读状态。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnRecord {
    pub thread_id: String,
    /// `assistant_turn_id`，缺省为 `stream_id`（与 sidecar `current_turn_id` 同值）。
    pub turn_id: String,
    pub unattended: bool,
    pub unattended_profile: Option<String>,
    pub allowed_tools: Vec<String>,
    /// 宿主算出的本轮安全确认开关；`None` 表示宿主读不到（判定时按需要确认处理）。
    pub safety_enabled: Option<bool>,
    pub source: TurnSource,
    /// 用户在确认卡上点过「本轮始终允许」的 (审批作用域, 类别)。
    pub always_allow: HashSet<(String, String)>,
}

impl TurnRecord {
    pub fn new(thread_id: &str, turn_id: &str, source: TurnSource) -> Self {
        Self {
            thread_id: thread_id.to_owned(),
            turn_id: turn_id.to_owned(),
            unattended: false,
            unattended_profile: None,
            allowed_tools: Vec::new(),
            safety_enabled: None,
            source,
            always_allow: HashSet::new(),
        }
    }
}

type Table = Arc<Mutex<HashMap<String, TurnRecord>>>;

/// 按对话索引的本轮状态表（同一对话同一时刻只有一轮在跑，见 `stream_abort`）。
#[derive(Clone, Default)]
pub struct TurnTable {
    inner: Table,
}

static GLOBAL: LazyLock<TurnTable> = LazyLock::new(TurnTable::default);

/// 进程内唯一的表；切账号时由 teardown 调 [`TurnTable::clear`]。
pub fn global() -> &'static TurnTable {
    &GLOBAL
}

impl TurnTable {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, TurnRecord>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 登记本轮（覆盖该对话上一轮遗留的条目），返回让条目失效的 guard。
    pub fn begin(&self, record: TurnRecord) -> TurnGuard {
        let guard = TurnGuard {
            table: self.inner.clone(),
            thread_id: record.thread_id.clone(),
            turn_id: record.turn_id.clone(),
        };
        self.lock().insert(record.thread_id.clone(), record);
        guard
    }

    /// 该对话当前这一轮的快照。
    pub fn get(&self, thread_id: &str) -> Option<TurnRecord> {
        self.lock().get(thread_id).cloned()
    }

    /// 用户在确认卡上选了「本轮始终允许」：只记到该对话当前这一轮。没有在跑的轮次时不记。
    pub fn mark_always_allow(&self, thread_id: &str, scope: &str, category: &str) -> bool {
        match self.lock().get_mut(thread_id) {
            Some(record) => {
                record
                    .always_allow
                    .insert((scope.to_owned(), category.to_owned()));
                true
            }
            None => false,
        }
    }

    /// 现在登记着一轮的全部对话 id（无序；存储迁移判断「有没有对话在跑」用）。
    pub fn thread_ids(&self) -> Vec<String> {
        self.lock().keys().cloned().collect()
    }

    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn clear(&self) {
        self.lock().clear();
    }
}

/// 本轮结束（Drop）时移除条目；新一轮已覆盖同一对话时不误删。
pub struct TurnGuard {
    table: Table,
    thread_id: String,
    turn_id: String,
}

impl Drop for TurnGuard {
    fn drop(&mut self) {
        let mut table = self.table.lock().unwrap_or_else(|e| e.into_inner());
        if table
            .get(&self.thread_id)
            .is_some_and(|record| record.turn_id == self.turn_id)
        {
            table.remove(&self.thread_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_drop_ends_turn_and_always_allow() {
        let table = TurnTable::default();
        let guard = table.begin(TurnRecord::new("t1", "turn-1", TurnSource::Desktop));
        assert!(table.mark_always_allow("t1", "t1", "skill_install"));
        assert!(table
            .get("t1")
            .unwrap()
            .always_allow
            .contains(&("t1".to_string(), "skill_install".to_string())));
        drop(guard);
        assert!(table.get("t1").is_none());
        assert!(!table.mark_always_allow("t1", "t1", "skill_install"));
    }

    #[test]
    fn next_turn_starts_without_always_allow() {
        let table = TurnTable::default();
        let first = table.begin(TurnRecord::new("t1", "turn-1", TurnSource::Desktop));
        table.mark_always_allow("t1", "t1", "skill_install");
        drop(first);
        let _second = table.begin(TurnRecord::new("t1", "turn-2", TurnSource::Desktop));
        assert!(table.get("t1").unwrap().always_allow.is_empty());
    }

    #[test]
    fn stale_guard_does_not_remove_newer_turn() {
        let table = TurnTable::default();
        let stale = table.begin(TurnRecord::new("t1", "turn-1", TurnSource::Desktop));
        let _fresh = table.begin(TurnRecord::new("t1", "turn-2", TurnSource::Desktop));
        drop(stale);
        assert_eq!(table.get("t1").unwrap().turn_id, "turn-2");
    }

    #[test]
    fn thread_ids_lists_live_turns_only() {
        let table = TurnTable::default();
        let first = table.begin(TurnRecord::new("t1", "turn-1", TurnSource::Desktop));
        let _second = table.begin(TurnRecord::new("t2", "turn-1", TurnSource::ChannelHeadless));
        let mut ids = table.thread_ids();
        ids.sort();
        assert_eq!(ids, vec!["t1".to_string(), "t2".to_string()]);
        drop(first);
        assert_eq!(table.thread_ids(), vec!["t2".to_string()]);
    }

    #[test]
    fn clear_drops_all_turns() {
        let table = TurnTable::default();
        let _guard = table.begin(TurnRecord::new("t1", "turn-1", TurnSource::TaskNode));
        table.clear();
        assert!(table.get("t1").is_none());
    }
}
