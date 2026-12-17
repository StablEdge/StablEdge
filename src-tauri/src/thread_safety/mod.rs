//! 对话安全档：宿主是唯一状态来源（docs/mode/手机安全档契约.md §7）。
//!
//! - 状态行在 `user.db.thread_safety_state`，全局 revision 在 `app_meta.thread_safety_revision`，
//!   两者同一个事务写（[`store`]）。启动或换账号后整表读进内存缓存，之后读走缓存。
//! - 所有写入都进 [`write::write`]（全局默认走 [`global::set_global`]），持模块级 FIFO 锁，
//!   锁内广播事件 `thread_safety_changed` 与帧 `thread.safety.changed`，所有接收方看到的
//!   revision 严格递增。
//! - 前端只是镜像；手机帧在 `mobile/thread_safety_flow.rs` 校验后调同一个 `write`。
/// 错误码与常量（契约 §7.9、§11）。
mod codes;
pub(crate) mod effective;
pub(crate) mod expiry;
pub(crate) mod global;
pub(crate) mod plugin_guard;
pub(crate) mod store;
pub(crate) mod write;

#[cfg(test)]
mod broadcast_tests;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, RwLock};

use crate::state::AppState;
use serde::{Deserialize, Serialize};
use specta::Type;

pub(crate) use codes::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadSafetyLevel", rename_all = "snake_case")]
pub enum Level {
    Confirm,
    AutoAllow,
}

impl Level {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "confirm" => Some(Self::Confirm),
            "auto_allow" => Some(Self::AutoAllow),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Confirm => "confirm",
            Self::AutoAllow => "auto_allow",
        }
    }

    /// 与 `safety_confirmation` / `agent_safety_confirmation_enabled` 同义：true = 需要确认。
    pub fn from_enabled(enabled: bool) -> Self {
        if enabled {
            Self::Confirm
        } else {
            Self::AutoAllow
        }
    }

    pub fn enabled(self) -> bool {
        self == Self::Confirm
    }
}

/// 当前档位从哪来（§0.3）。没有状态行即 `global`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadSafetySource", rename_all = "snake_case")]
pub enum Source {
    Global,
    Desktop,
    Mobile,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Desktop => "desktop",
            Self::Mobile => "mobile",
        }
    }
}

/// 这次改动是谁发起的（§3.6）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadSafetyInitiator", rename_all = "snake_case")]
pub enum Initiator {
    Desktop,
    Mobile,
    Host,
}

/// 变化原因（§7.3），三端同值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename = "ThreadSafetyReason", rename_all = "snake_case")]
pub enum Reason {
    Set,
    Inherited,
    Expired,
    ThreadDeleted,
    GlobalChanged,
    Imported,
}

/// 一行覆盖（只存有覆盖的对话）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub level: Level,
    /// 只会是 `Desktop` / `Mobile`。
    pub source: Source,
    pub expires_at: Option<i64>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub updated_at: i64,
}

impl Row {
    /// 比较时不看 `updated_at`：同样的状态再写一次算无变化。
    pub fn same_state(&self, other: &Row) -> bool {
        self.level == other.level
            && self.source == other.source
            && self.expires_at == other.expires_at
            && self.device_id == other.device_id
    }
}

/// 状态四元组（ack、命令返回值）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename = "ThreadSafetyStateView")]
pub struct StateView {
    pub level: Level,
    pub source: Source,
    pub expires_at: Option<i64>,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename = "ThreadSafetySnapshotEntry")]
pub struct SnapshotEntry {
    pub conversation_id: String,
    pub level: Level,
    pub source: Source,
    pub expires_at: Option<i64>,
    pub device_name: Option<String>,
}

/// `thread_safety_snapshot` 与全部 `thread.safety.get` 的 ack 同结构（§3.5）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename = "ThreadSafetySnapshot")]
pub struct Snapshot {
    pub revision: u64,
    pub global_level: Level,
    pub entries: Vec<SnapshotEntry>,
}

/// 事件 `thread_safety_changed` 与帧 `thread.safety.changed` 的载荷（§3.6，字段完全相同）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct ThreadSafetyChangedPayload {
    pub revision: u64,
    pub initiator: Initiator,
    pub reason: Reason,
    pub global_level: Level,
    pub conversation_id: Option<String>,
    pub level: Option<Level>,
    pub source: Option<Source>,
    pub expires_at: Option<i64>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
}

// ── 内存缓存 ──────────────────────────────────────────────

#[derive(Debug, Default)]
pub(crate) struct Cache {
    /// 缓存属于哪个账号目录；与当前账号不同即重载。
    pub root: Option<PathBuf>,
    pub revision: u64,
    /// 读到 sidecar 之前按 `confirm` 处理（§7.1）。全局默认属于本机 sidecar，换账号不清。
    pub global_level: Option<Level>,
    pub rows: HashMap<String, Row>,
}

impl Cache {
    pub fn global(&self) -> Level {
        self.global_level.unwrap_or(Level::Confirm)
    }

    pub fn view(&self, thread_id: &str) -> StateView {
        match self.rows.get(thread_id) {
            Some(row) => StateView {
                level: row.level,
                source: row.source,
                expires_at: row.expires_at,
                revision: self.revision,
            },
            None => self.global_view(),
        }
    }

    pub fn global_view(&self) -> StateView {
        StateView {
            level: self.global(),
            source: Source::Global,
            expires_at: None,
            revision: self.revision,
        }
    }

    /// 最多 [`THREAD_SAFETY_MAX_ENTRIES`] 条，按 `updated_at` 倒序截断。
    pub fn snapshot(&self) -> Snapshot {
        let mut rows: Vec<(&String, &Row)> = self.rows.iter().collect();
        rows.sort_by(|a, b| b.1.updated_at.cmp(&a.1.updated_at).then(a.0.cmp(b.0)));
        rows.truncate(THREAD_SAFETY_MAX_ENTRIES);
        Snapshot {
            revision: self.revision,
            global_level: self.global(),
            entries: rows
                .into_iter()
                .map(|(id, row)| SnapshotEntry {
                    conversation_id: id.clone(),
                    level: row.level,
                    source: row.source,
                    expires_at: row.expires_at,
                    device_name: (row.source == Source::Mobile)
                        .then(|| row.device_name.clone())
                        .flatten(),
                })
                .collect(),
        }
    }
}

pub(crate) static CACHE: LazyLock<RwLock<Cache>> = LazyLock::new(RwLock::default);
/// 写入锁：tokio Mutex 按获得顺序（FIFO）排队，后写覆盖先写（§7.2 第 1 步）。
pub(crate) static WRITE_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));

/// 读缓存；当前账号与缓存不一致时先重载（换账号、首次访问）。
pub(crate) fn with_cache<T>(state: &AppState, read: impl FnOnce(&Cache) -> T) -> T {
    effective::with_cache_at(&state.user_root(), read)
}

pub(crate) fn with_cache_mut<T>(edit: impl FnOnce(&mut Cache) -> T) -> T {
    let mut cache = CACHE.write().unwrap_or_else(|e| e.into_inner());
    edit(&mut cache)
}

fn reload(cache: &mut Cache, root: &Path) {
    match store::load(root) {
        Ok(loaded) => {
            cache.root = Some(root.to_path_buf());
            cache.revision = loaded.revision;
            cache.rows = loaded.rows;
        }
        Err(error) => {
            // 不记 root：下次访问再试。期间按「没有覆盖」处理，发送时 sidecar 回落全局。
            tracing::warn!(target: "thread_safety", %error, "could not load thread safety state");
            cache.root = None;
            cache.revision = 0;
            cache.rows.clear();
        }
    }
}

pub(crate) fn view(state: &AppState, thread_id: &str) -> StateView {
    with_cache(state, |cache| cache.view(thread_id))
}

pub(crate) fn row(state: &AppState, thread_id: &str) -> Option<Row> {
    with_cache(state, |cache| cache.rows.get(thread_id).cloned())
}

pub(crate) fn snapshot(state: &AppState) -> Snapshot {
    with_cache(state, Cache::snapshot)
}

pub(crate) fn thread_exists(root: &Path, thread_id: &str) -> rusqlite::Result<bool> {
    let conn = crate::storage::db::open_user_db(root)?;
    Ok(crate::commands::storage::get_thread(&conn, thread_id)?.is_some())
}

/// 真实对话 id：非空、不是草稿键、不含换行、不超过 128 字符。
pub(crate) fn valid_thread_id(id: &str) -> bool {
    !id.is_empty() && id != DRAFT_KEY && !id.contains('\n') && id.chars().count() <= 128
}

/// 同时发给本机所有窗口（经 [`crate::host::emit`]）与所有在线手机（§7.3）；调用方在写锁内调用。
pub(crate) fn broadcast(payload: &ThreadSafetyChangedPayload) {
    tracing::info!(target: "thread_safety", revision = payload.revision, reason = ?payload.reason,
        initiator = ?payload.initiator, conversation_id = ?payload.conversation_id, "changed");
    if let Err(error) = crate::host::emit(
        crate::ipc::constants::thread_events::THREAD_SAFETY_CHANGED,
        payload,
    ) {
        tracing::debug!(target: "thread_safety", %error, "emit failed");
    }
    match serde_json::to_value(payload) {
        Ok(body) => crate::mobile::broadcast_thread_safety_changed(body),
        Err(error) => {
            tracing::warn!(target: "thread_safety", %error, "encode changed frame failed")
        }
    }
}

/// 启动：载入缓存、清掉已到期的行、起到期定时器（§10.2）。须在 `AppState` 就绪后调。
pub(crate) fn init() {
    with_cache(crate::host::app_state(), |_| ());
    expiry::spawn();
}

/// 换账号后：重载缓存，广播一次 `imported`（`conversation_id=null`），前端随即整份对账（§9.1）。
pub(crate) async fn on_account_switched(state: &AppState) {
    let _guard = WRITE_LOCK.lock().await;
    let root = state.user_root();
    let payload = with_cache_mut(|cache| {
        reload(cache, &root);
        ThreadSafetyChangedPayload {
            revision: cache.revision,
            initiator: Initiator::Host,
            reason: Reason::Imported,
            global_level: cache.global(),
            conversation_id: None,
            level: None,
            source: None,
            expires_at: None,
            device_id: None,
            device_name: None,
        }
    });
    broadcast(&payload);
    expiry::reschedule();
}
