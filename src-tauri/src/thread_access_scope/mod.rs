//! 对话级文件访问范围：单个对话可以设成与全局不同的「受限模式 / 全局模式」，宿主是唯一状态来源。
//!
//! - 全局值仍是 `user_config.access_scope`（设置 › Agent › 文件访问范围）。这里只存与全局不同的
//!   对话，一行一个，在 `user.db.thread_access_scope_state`；revision 在
//!   `app_meta.thread_access_scope_revision`，两者同一个事务写（[`store`]）。
//! - 判定只有一个口：`FileSecurityGuard::access_scope_for_thread`
//!   （`security/fs_guard/thread_access.rs`）。先看对话覆盖，没有才用全局；覆盖读不出来按受限。
//! - 写入只走 [`write`]，持模块级 FIFO 锁，锁内广播事件 `thread_access_scope_changed`。
//! - 前端只是镜像。本版手机端不能改，也不发手机帧。
/// 错误码与常量。
mod codes;
pub(crate) mod effective;
pub(crate) mod store;
pub(crate) mod write;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, RwLock};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::security::user_config::AccessScope;
pub(crate) use codes::*;

/// 访问范围取值，与 `user_config.access_scope` 同一套词。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadAccessScopeValue", rename_all = "snake_case")]
pub enum ScopeValue {
    Restricted,
    Full,
}

impl ScopeValue {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            SCOPE_RESTRICTED => Some(Self::Restricted),
            SCOPE_FULL => Some(Self::Full),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Restricted => SCOPE_RESTRICTED,
            Self::Full => SCOPE_FULL,
        }
    }

    /// 库里读出来的值：认不出的一律按受限（宁严勿宽）。
    pub fn from_stored(raw: &str) -> Self {
        Self::parse(raw).unwrap_or(Self::Restricted)
    }
}

impl From<&AccessScope> for ScopeValue {
    fn from(scope: &AccessScope) -> Self {
        match scope {
            AccessScope::Restricted => Self::Restricted,
            AccessScope::Full => Self::Full,
        }
    }
}

impl From<ScopeValue> for AccessScope {
    fn from(scope: ScopeValue) -> Self {
        match scope {
            ScopeValue::Restricted => Self::Restricted,
            ScopeValue::Full => Self::Full,
        }
    }
}

/// 生效值从哪来。没有覆盖行即 `global`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadAccessScopeSource", rename_all = "snake_case")]
pub enum Source {
    Global,
    Thread,
}

/// 变化原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadAccessScopeReason", rename_all = "snake_case")]
pub enum Reason {
    Set,
    Inherited,
    ThreadDeleted,
}

/// 一行覆盖（只存与全局不同的对话）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Row {
    pub scope: ScopeValue,
    pub updated_at: i64,
}

/// 命令返回值：这个对话此刻的生效值与来源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename = "ThreadAccessScopeStateView")]
pub struct StateView {
    pub scope: ScopeValue,
    pub source: Source,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename = "ThreadAccessScopeSnapshotEntry")]
pub struct SnapshotEntry {
    pub conversation_id: String,
    pub scope: ScopeValue,
}

/// `thread_access_scope_snapshot` 的返回值：全部有覆盖的对话。全局值不在这里，前端从用户配置取。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename = "ThreadAccessScopeSnapshot")]
pub struct Snapshot {
    pub revision: u64,
    pub entries: Vec<SnapshotEntry>,
}

/// 事件 `thread_access_scope_changed` 的载荷。`scope = null` 表示这个对话回到跟随全局。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct ThreadAccessScopeChangedPayload {
    pub revision: u64,
    pub reason: Reason,
    pub conversation_id: String,
    pub scope: Option<ScopeValue>,
}

// ── 内存缓存 ──────────────────────────────────────────────

#[derive(Debug, Default)]
pub(crate) struct Cache {
    /// 缓存属于哪个账号目录；与要读的不同即重载（换账号不必另外通知）。
    pub root: Option<PathBuf>,
    pub revision: u64,
    pub rows: HashMap<String, Row>,
    /// 最近一次读失败的账号目录与时刻，[`READ_RETRY_INTERVAL`] 内不重试。
    failed: Option<(PathBuf, Instant)>,
}

impl Cache {
    fn recently_failed(&self, root: &Path) -> bool {
        self.failed
            .as_ref()
            .is_some_and(|(at, when)| at == root && when.elapsed() < READ_RETRY_INTERVAL)
    }

    /// 让缓存属于 `root`（调用方持写锁）。读不出来返回 `false`，此时调用方必须按受限处理。
    fn ensure(&mut self, root: &Path) -> bool {
        if self.root.as_deref() == Some(root) {
            return true;
        }
        if self.recently_failed(root) {
            return false;
        }
        match store::load(root) {
            Ok(loaded) => {
                self.root = Some(root.to_path_buf());
                self.revision = loaded.revision;
                self.rows = loaded.rows;
                if self.failed.as_ref().is_some_and(|(at, _)| at == root) {
                    self.failed = None;
                }
                true
            }
            Err(error) => {
                tracing::warn!(target: "thread_access_scope", %error, "could not load state");
                self.root = None;
                self.revision = 0;
                self.rows.clear();
                self.failed = Some((root.to_path_buf(), Instant::now()));
                false
            }
        }
    }

    pub fn view(&self, thread_id: &str, global: ScopeValue) -> StateView {
        let (scope, source) = match self.rows.get(thread_id) {
            Some(row) => (row.scope, Source::Thread),
            None => (global, Source::Global),
        };
        StateView {
            scope,
            source,
            revision: self.revision,
        }
    }

    /// 最多 [`THREAD_ACCESS_SCOPE_MAX_ENTRIES`] 条，按 `updated_at` 倒序截断。
    pub fn snapshot(&self) -> Snapshot {
        let mut rows: Vec<(&String, &Row)> = self.rows.iter().collect();
        rows.sort_by(|a, b| b.1.updated_at.cmp(&a.1.updated_at).then(a.0.cmp(b.0)));
        rows.truncate(THREAD_ACCESS_SCOPE_MAX_ENTRIES);
        Snapshot {
            revision: self.revision,
            entries: rows
                .into_iter()
                .map(|(id, row)| SnapshotEntry {
                    conversation_id: id.clone(),
                    scope: row.scope,
                })
                .collect(),
        }
    }
}

pub(crate) static CACHE: LazyLock<RwLock<Cache>> = LazyLock::new(RwLock::default);
/// 写入锁：tokio Mutex 按获得顺序（FIFO）排队，后写覆盖先写。
pub(crate) static WRITE_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));

/// 全量镜像；状态读不出来返回 `None`（命令报存储错误，前端按全局显示并可重试）。
pub(crate) fn snapshot_at(root: &Path) -> Option<Snapshot> {
    effective::with_cache_at(root, Cache::snapshot)
}

/// 广播到本机所有窗口。非阻塞投递，调用方在写锁内调用，接收方看到的 revision 严格递增。
pub(crate) fn broadcast(payload: &ThreadAccessScopeChangedPayload) {
    tracing::info!(target: "thread_access_scope", revision = payload.revision, reason = ?payload.reason,
        conversation_id = %payload.conversation_id, scope = ?payload.scope, "changed");
    if let Err(error) = crate::host::emit(
        crate::ipc::constants::thread_events::THREAD_ACCESS_SCOPE_CHANGED,
        payload,
    ) {
        tracing::debug!(target: "thread_access_scope", %error, "emit failed");
    }
}
