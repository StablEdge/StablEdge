//! unrestricted 插件拦截用的两个集合（docs/mode/手机安全档契约.md §7.8）。
//!
//! - U：`plugin_worker_grant` 里授予了 `execution_policy=unrestricted` 的插件。
//! - A(t)：[`thread_plugins_for`]，两层拦截与发送兜底都只调它。
//!
//! 宿主不会因为插件改写安全档状态：这里只回答「交集是否非空」。
use std::collections::HashSet;
use std::path::Path;

use super::store;
use crate::commands::agent::activation::with_resident;
use crate::commands::storage::channel_thread_plugins::{is_channel_thread, read_thread_plugins};
use crate::state::AppState;

/// A(t) = 常驻 ∪（IM 对话读 `meta_json.plugins`，桌面对话读 `thread_plugin_registry`）。
/// 只读，不持 `index_lock`。
pub(crate) fn thread_plugins_for(
    root: &Path,
    resident: &[String],
    thread_id: &str,
) -> rusqlite::Result<Vec<String>> {
    let own = if is_channel_thread(thread_id) {
        let conn = crate::storage::db::open_user_db(root)?;
        read_thread_plugins(&conn, thread_id)?
    } else {
        store::registry_get(root, thread_id)?
    };
    Ok(with_resident(resident, &own))
}

pub(crate) fn unrestricted_ids(root: &Path) -> rusqlite::Result<Vec<String>> {
    crate::plugin::worker_policy_grants::unrestricted_plugin_ids(root)
}

/// A(t) ∩ U，保持 A(t) 的顺序。
pub(crate) fn intersect(active: &[String], unrestricted: &[String]) -> Vec<String> {
    let u: HashSet<&str> = unrestricted.iter().map(String::as_str).collect();
    active
        .iter()
        .filter(|id| u.contains(id.as_str()))
        .cloned()
        .collect()
}

/// 对话 t 当前接入的 unrestricted 插件（空 = 不拦）。
pub(crate) async fn blocking_plugins(
    state: &AppState,
    thread_id: &str,
) -> rusqlite::Result<Vec<String>> {
    let resident = state.user_config.read().await.resident_plugin_ids.clone();
    let root = state.user_root();
    let active = thread_plugins_for(&root, &resident, thread_id)?;
    if active.is_empty() {
        return Ok(Vec::new());
    }
    Ok(intersect(&active, &unrestricted_ids(&root)?))
}

/// 插件 id 是否 ∈ U（第 2 层 `plugin.toggle` 拦截用）。
pub(crate) fn is_unrestricted(root: &Path, plugin_id: &str) -> rusqlite::Result<bool> {
    Ok(unrestricted_ids(root)?.iter().any(|id| id == plugin_id))
}

/// 网关路由没有 `AppHandle`：按 root 读对话档位来源（与 `with_cache` 同一份缓存，
/// 账号不一致时同样先重载）。Q314 接入卡片判「手机放宽档」用。
pub(crate) fn source_for_root(root: &Path, thread_id: &str) -> super::Source {
    super::effective::with_cache_at(root, |cache| cache.view(thread_id).source)
}

/// 发送时这一轮的 `safety_confirmation`（§7.1 生效路径，按顺序）：
/// 1. 到期检查；2. 把本轮实际签发的插件登记进表；3. 对话处于手机放宽且 A(t) ∩ U 非空 →
///    `Some(true)`（发送兜底，只影响这一轮，不改状态）；4. 有覆盖 `Some(enabled)`，没有 `None`。
///
/// 前端传来的值被忽略，不一致时记一条 debug。
pub(crate) async fn turn_safety(
    state: &AppState,
    thread_id: &str,
    issued_plugins: &[String],
    from_frontend: Option<bool>,
) -> Option<bool> {
    super::expiry::expire_if_due(state, thread_id).await;
    let root = state.user_root();
    // 与 `plugin_thread_activation_sync` 同一写法：整组覆盖为本轮实际签发的插件（§7.8.1 末条）。
    if !is_channel_thread(thread_id) {
        if let Err(error) = sync_registry(&root, thread_id, issued_plugins) {
            tracing::warn!(target: "thread_safety", %error, thread_id, "turn plugin registry failed");
        }
    }
    let row = super::row(state, thread_id);
    let decided = match &row {
        Some(row) if row.source == super::Source::Mobile => {
            match blocking_plugins(state, thread_id).await {
                Ok(hit) if hit.is_empty() => Some(row.level.enabled()),
                Ok(hit) => {
                    tracing::info!(target: "thread_safety", thread_id, plugins = ?hit,
                        "unrestricted plugin active on a phone-relaxed conversation; this turn confirms");
                    Some(true)
                }
                Err(error) => {
                    // 读不到插件集合时按需要确认执行，宁严勿宽。
                    tracing::warn!(target: "thread_safety", %error, thread_id, "plugin set query failed");
                    Some(true)
                }
            }
        }
        Some(row) => Some(row.level.enabled()),
        None => None,
    };
    // 网关路由（本地 MCP）没有这一轮的上下文，记下兜底结果供它读。
    super::effective::note_turn(
        thread_id,
        super::effective::forced_by_fallback(row.as_ref(), decided),
    );
    if from_frontend.is_some() && from_frontend != decided {
        tracing::debug!(target: "thread_safety", thread_id, ?from_frontend, ?decided,
            "frontend safety_confirmation ignored");
    }
    decided
}

/// 桌面发送：按宿主状态算本轮开关，插件集合取本轮实际签发的 binding（含常驻）。
pub(crate) async fn request_safety(
    state: &AppState,
    request: &crate::commands::agent::request::SendMessageRequest,
) -> Option<bool> {
    let bindings = request.plugin_bindings.iter().flatten();
    let issued: Vec<String> = bindings.map(|b| b.plugin_id.clone()).collect();
    turn_safety(
        state,
        &request.thread_id,
        &issued,
        request.safety_confirmation,
    )
    .await
}

/// IM 渠道一轮（`run_headless_turn`）：与桌面共用安全档（同一个 thread id 空间），发送兜底同样适用
/// （§7.8.1）。宿主 `AppState` 尚未就绪（只在启动早期）时回落全局默认。
pub(crate) async fn headless_safety(
    thread_id: &str,
    bindings: &[crate::commands::agent::request::PluginBindingRequest],
) -> Option<bool> {
    let Some(state) = crate::host::try_app_state() else {
        tracing::warn!(target: "thread_safety", thread_id, "app state not ready; global default applies");
        return None;
    };
    let issued: Vec<String> = bindings.iter().map(|b| b.plugin_id.clone()).collect();
    turn_safety(state, thread_id, &issued, None).await
}

/// Q314 卡片点「接入」：在本对话现有登记上追加一个插件（不动其它插件），
/// 桌面对话才写；草稿键、非法 id 与渠道对话忽略，与 [`sync_registry`] 同口径。
pub(crate) fn activate_for_thread(
    root: &Path,
    thread_id: &str,
    plugin_id: &str,
) -> rusqlite::Result<()> {
    let mut ids = store::registry_get(root, thread_id)?;
    if !ids.iter().any(|id| id == plugin_id) {
        ids.push(plugin_id.to_owned());
    }
    sync_registry(root, thread_id, &ids)
}

/// 整组覆盖桌面对话的插件登记（命令 `plugin_thread_activation_sync` 与发送时登记共用）。
/// IM 对话不登记（它的集合在 `meta_json`），草稿键与非法 id 忽略。
pub(crate) fn sync_registry(
    root: &Path,
    thread_id: &str,
    plugin_ids: &[String],
) -> rusqlite::Result<()> {
    if !super::valid_thread_id(thread_id) || is_channel_thread(thread_id) {
        return Ok(());
    }
    let mut seen = HashSet::new();
    let ids: Vec<String> = plugin_ids
        .iter()
        .filter(|id| !id.is_empty() && seen.insert(id.as_str()))
        .cloned()
        .collect();
    store::registry_set(root, thread_id, &ids, super::write::now_ms())
}
