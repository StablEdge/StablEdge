//! 插件独立窗口（`docs/mode/插件窗口能力方案.md` §6–§8）。
//!
//! 窗口加载宿主自己的前端（壳页），壳页按自己的 label 取 session 后挂 sandbox iframe；
//! 插件代码始终在 iframe 里，不直接拿到 IPC。本模块负责建窗、上限、几何、生命周期与清理，
//! `commands/plugins/window.rs` 只做薄入口。
//!
//! 登记表是进程级单例：窗口本身就是进程级资源，账号切换时由 [`cleanup::close_all`] 清空。
//!
//! 网页窗口（`content` 为 https 网页）不加载壳页、不签发 workspace 会话，见 [`web`]。

pub(crate) mod auth_gate;
pub(crate) mod autostart;
mod bounds_store;
#[cfg(feature = "gui")]
mod builder;
#[cfg(test)]
mod capability_tests;
#[cfg(feature = "gui")]
pub(crate) mod chip_drag;
pub(crate) mod cleanup;
#[cfg(feature = "gui")]
mod codes;
#[cfg(feature = "gui")]
pub(crate) mod events;
#[cfg(feature = "gui")]
mod geometry;
#[cfg(feature = "gui")]
mod gesture;
#[cfg(feature = "gui")]
pub(crate) mod guard;
#[cfg(feature = "gui")]
pub(crate) mod listen_bridge;
pub(crate) mod main_window;
#[cfg(feature = "gui")]
mod messaging;
#[cfg(feature = "gui")]
mod messaging_types;
#[cfg(feature = "gui")]
mod monitors;
#[cfg(feature = "gui")]
mod native_move;
#[cfg(feature = "gui")]
mod ops;
#[cfg(feature = "gui")]
mod ops_window;
#[cfg(feature = "gui")]
mod placement;
#[cfg(feature = "gui")]
mod position;
#[cfg(feature = "gui")]
pub(crate) mod relay;
#[cfg(feature = "gui")]
mod relay_policy;
#[cfg(all(test, feature = "gui"))]
mod relay_policy_tests;
#[cfg(feature = "gui")]
mod relay_types;
#[cfg(feature = "gui")]
pub(crate) mod relay_worker;
pub(crate) mod resident;
#[cfg(feature = "gui")]
mod resident_migration;
#[cfg(feature = "gui")]
mod resident_open;
#[cfg(feature = "gui")]
mod reveal_gate;
pub(crate) mod spec;
#[cfg(feature = "gui")]
pub(crate) mod topmost;
mod types;
pub(crate) mod uninstall_cleanup;
pub(crate) mod web;

#[cfg(feature = "gui")]
pub(crate) use messaging::post_message;
#[cfg(feature = "gui")]
pub use messaging_types::*;
#[cfg(feature = "gui")]
pub(crate) use ops::{bootstrap, open};
#[cfg(feature = "gui")]
pub(crate) use ops_window::{close, displays, focus, list, set_layout, set_position, set_title};
#[cfg(feature = "gui")]
pub use relay_types::*;
#[cfg(feature = "gui")]
pub(crate) use reveal_gate::reveal;
pub use types::*;

use std::collections::HashMap;
#[cfg(feature = "gui")]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(feature = "gui")]
use std::sync::OnceLock;
use std::sync::{LazyLock, Mutex, MutexGuard};

#[cfg(feature = "gui")]
use tauri::AppHandle;

#[cfg(feature = "gui")]
use crate::ipc::constants::windows::PLUGIN_WINDOW_PREFIX;
use crate::plugin::workspace::PluginWindowSurfaceSession;

/// 每个插件同时打开的窗口上限。
#[cfg(feature = "gui")]
pub(crate) const MAX_WINDOWS_PER_PLUGIN: usize = 4;
/// 全部插件同时打开的窗口上限。
#[cfg(feature = "gui")]
pub(crate) const MAX_WINDOWS_GLOBAL: usize = 12;

#[cfg(feature = "gui")]
static APP: OnceLock<AppHandle> = OnceLock::new();
#[cfg(feature = "gui")]
static WINDOW_SEQ: AtomicU64 = AtomicU64::new(0);
static REGISTRY: LazyLock<Mutex<HashMap<String, WindowEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 启动时登记 AppHandle：停用 / 卸载 / 登出等清理入口只有 `AppState`，没有句柄。
#[cfg(feature = "gui")]
pub(crate) fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

#[cfg(feature = "gui")]
fn app_handle() -> Option<&'static AppHandle> {
    APP.get()
}

/// 一个打开中的插件窗口。`label` 只在宿主内部使用，对插件与广播只给不透明的 `handle`。
#[derive(Debug, Clone)]
pub(crate) struct WindowEntry {
    pub label: String,
    pub handle: String,
    pub plugin_id: String,
    pub window_id: String,
    pub workspace_id: String,
    pub opener_label: String,
    pub scope_user_hash: String,
    /// 壳页会话；网页窗口没有壳页，为 `None`。
    pub session: Option<PluginWindowSurfaceSession>,
    /// 网页窗口的运行时状态；普通窗口为 `None`。
    pub web: Option<web::WebWindowState>,
    pub spec: spec::WindowSpec,
    pub layout_id: Option<String>,
    pub closing: Option<PluginWindowCloseReason>,
}

fn registry() -> MutexGuard<'static, HashMap<String, WindowEntry>> {
    REGISTRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 是否已到上限（`plugin_count` 为该插件已开窗口数，`total` 为全部）。
#[cfg(feature = "gui")]
fn limit_reached(plugin_count: usize, total: usize) -> bool {
    plugin_count >= MAX_WINDOWS_PER_PLUGIN || total >= MAX_WINDOWS_GLOBAL
}

/// 登记新窗口；到上限返回 `false`。计数与写入在同一把锁里，避免并发打开越过上限。
#[cfg(feature = "gui")]
fn try_insert(entry: WindowEntry) -> bool {
    let mut map = registry();
    let plugin_count = map
        .values()
        .filter(|item| item.plugin_id == entry.plugin_id)
        .count();
    if limit_reached(plugin_count, map.len()) {
        return false;
    }
    map.insert(entry.label.clone(), entry);
    true
}

#[cfg(feature = "gui")]
fn get(label: &str) -> Option<WindowEntry> {
    registry().get(label).cloned()
}

#[cfg(feature = "gui")]
fn find_by_handle(handle: &str) -> Option<WindowEntry> {
    registry()
        .values()
        .find(|entry| entry.handle == handle)
        .cloned()
}

#[cfg(feature = "gui")]
fn find_open(plugin_id: &str, window_id: &str) -> Option<WindowEntry> {
    registry()
        .values()
        .find(|entry| {
            entry.plugin_id == plugin_id && entry.window_id == window_id && entry.closing.is_none()
        })
        .cloned()
}

#[cfg(feature = "gui")]
fn update(label: &str, apply: impl FnOnce(&mut WindowEntry)) {
    if let Some(entry) = registry().get_mut(label) {
        apply(entry);
    }
}

fn remove(label: &str) -> Option<WindowEntry> {
    registry().remove(label)
}

#[cfg(feature = "gui")]
fn snapshot() -> Vec<WindowEntry> {
    registry().values().cloned().collect()
}

/// 标记一批窗口正在关闭并返回它们的 label；已在关闭中的保留最初的原因。
fn mark_closing(
    matches: impl Fn(&WindowEntry) -> bool,
    reason: PluginWindowCloseReason,
) -> Vec<String> {
    let mut map = registry();
    map.values_mut()
        .filter(|entry| matches(entry))
        .map(|entry| {
            entry.closing.get_or_insert(reason);
            entry.label.clone()
        })
        .collect()
}

#[cfg(feature = "gui")]
fn next_label() -> String {
    let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or_default();
    format!("{PLUGIN_WINDOW_PREFIX}{stamp}-{seq}")
}

#[cfg(feature = "gui")]
fn next_handle() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

#[cfg(all(test, feature = "gui"))]
#[path = "mod_tests.rs"]
mod tests;
