//! 多窗口：每个工作区窗口各自的「当前项目」。
//!
//! `user.db` 里持久化的 active workspace 仍是进程级单值，语义收窄为「最近聚焦窗口
//! 的项目」——它驱动 `fs_guard` 的主工作区、默认 CWD、全局对话的 scope 回退与重启恢复。
//! 各窗口自己的项目登记在这里：搜索、git、终端、`workspace_get_state` 按调用窗口解析，
//! 界面侧文件白名单取所有已登记项目的并集。
//!
//! 项目不互斥：几个窗口可以同时登记同一个项目。互斥的是对话——一个对话同一时间只在一个窗口里
//! 打开，见 [`super::window_threads`]。
//!
//! 未登记的窗口（单窗口时的 `main`）一律回退持久化值，行为与多窗口之前完全一致。
//! 登记值只是 uuid；账号切换后旧 uuid 在新库里查不到，自然不产生任何放行。

use super::db::{
    open_user_db, runtime_get, workspace_get, WorkspaceRow, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

/// label → 该窗口的项目 uuid（`None` = 全局对话 / 未关联项目）。
static REGISTRY: Mutex<BTreeMap<String, Option<String>>> = Mutex::new(BTreeMap::new());

fn with_registry<T>(f: impl FnOnce(&mut BTreeMap<String, Option<String>>) -> T) -> T {
    let mut guard = REGISTRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// 窗口切换项目（`None` = 全局），不拒绝。返回登记值是否确有变化。
pub fn claim(label: &str, uuid: Option<&str>) -> bool {
    with_registry(|map| {
        let next = uuid.map(str::to_owned);
        let changed = map.get(label) != Some(&next);
        map.insert(label.to_owned(), next);
        changed
    })
}

/// 窗口尚未登记时按 `fallback` 登记（已登记则不动），返回登记后的值。
pub fn ensure(label: &str, fallback: Option<&str>) -> Option<String> {
    with_registry(|map| {
        map.entry(label.to_owned())
            .or_insert_with(|| fallback.map(str::to_owned))
            .clone()
    })
}

/// 按项目找展示该项目对话的窗口：`prefer` 的当前项目就是它时取 `prefer`，否则取第一个登记它的
/// 窗口（全局同理）。没有窗口登记该项目时返回 `None`（单窗口或项目所在窗口都已切走）。
pub fn window_for_workspace(uuid: Option<&str>, prefer: &str) -> Option<String> {
    let wanted = uuid.map(str::to_owned);
    with_registry(|map| {
        if map.get(prefer) == Some(&wanted) {
            return Some(prefer.to_owned());
        }
        map.iter()
            .find(|(_, value)| **value == wanted)
            .map(|(label, _)| label.clone())
    })
}

/// `Some(value)` = 已登记；`None` = 未登记（调用方应回退持久化值）。
pub fn lookup(label: &str) -> Option<Option<String>> {
    with_registry(|map| map.get(label).cloned())
}

/// 窗口销毁。返回是否确有登记（有才需要重算白名单）。
pub fn forget(label: &str) -> bool {
    with_registry(|map| map.remove(label).is_some())
}

/// 账号作用域切换：旧账号的登记全部作废，窗口重载后重新登记。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn clear() {
    with_registry(BTreeMap::clear);
}

/// 一个窗口都没登记（无窗口宿主据此判断前端投递器不在场，见 `host::delivery::claimer`）。
pub fn is_empty() -> bool {
    with_registry(|map| map.is_empty())
}

/// 所有已登记窗口的项目（去重）。
pub fn assigned_uuids() -> Vec<String> {
    with_registry(|map| {
        let mut uuids: Vec<String> = map.values().flatten().cloned().collect();
        uuids.sort();
        uuids.dedup();
        uuids
    })
}

/// 持久化的当前项目 uuid（最近聚焦窗口的项目）。
pub fn persisted_active_uuid(user_root: &Path) -> Result<Option<String>, String> {
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    runtime_get(&conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID).map_err(|e| format!("read active: {e}"))
}

/// 调用窗口的当前项目 uuid：已登记用登记值，否则回退持久化值。
pub fn active_uuid_for(user_root: &Path, label: &str) -> Result<Option<String>, String> {
    match lookup(label) {
        Some(value) => Ok(value),
        None => persisted_active_uuid(user_root),
    }
}

/// 调用窗口的当前项目行；项目已被删除时视为全局。
pub fn active_row_for(user_root: &Path, label: &str) -> Result<Option<WorkspaceRow>, String> {
    let Some(uuid) = active_uuid_for(user_root, label)? else {
        return Ok(None);
    };
    let conn = open_user_db(user_root).map_err(|e| format!("open user.db: {e}"))?;
    workspace_get(&conn, &uuid).map_err(|e| format!("get workspace: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 注册表是进程级静态量：测试只用各自独有的 label，并在结束时清掉自己的登记。
    #[test]
    fn claim_ensure_lookup_forget_round_trip() {
        let a = "workspace-test-registry-a";
        let b = "workspace-test-registry-b";
        assert_eq!(lookup(a), None);
        assert_eq!(ensure(a, Some("ws-1")), Some("ws-1".into()));
        assert_eq!(
            ensure(a, Some("ws-2")),
            Some("ws-1".into()),
            "ensure keeps existing"
        );
        assert!(claim(a, None));
        assert_eq!(lookup(a), Some(None), "global is a real assignment");
        assert!(claim(b, Some("ws-3")));
        assert!(assigned_uuids().contains(&"ws-3".to_string()));
        assert!(forget(a));
        assert!(!forget(a));
        assert!(forget(b));
        assert!(!assigned_uuids().contains(&"ws-3".to_string()));
    }

    #[test]
    fn two_windows_can_hold_the_same_project() {
        let a = "workspace-test-claim-a";
        let b = "workspace-test-claim-b";
        let c = "workspace-test-claim-c";
        assert!(claim(a, Some("ws-claim")));
        assert!(!claim(a, Some("ws-claim")), "re-claim is a no-op");
        assert!(claim(b, Some("ws-claim")), "projects are not exclusive");
        assert_eq!(lookup(b), Some(Some("ws-claim".into())));
        assert_eq!(
            ensure(c, Some("ws-claim")),
            Some("ws-claim".into()),
            "fallback is kept even when another window holds it"
        );
        assert_eq!(
            assigned_uuids().iter().filter(|u| *u == "ws-claim").count(),
            1
        );

        assert!(forget(a));
        assert_eq!(lookup(b), Some(Some("ws-claim".into())), "others keep it");
        assert!(forget(b));
        assert!(forget(c));
    }

    #[test]
    fn window_for_workspace_routes_project_and_global_threads() {
        let a = "workspace-test-route-a";
        let b = "workspace-test-route-b";
        let c = "workspace-test-route-c";
        let d = "workspace-test-route-d";
        assert!(claim(a, Some("ws-route")));
        assert!(claim(b, None));
        assert!(claim(c, None));
        assert!(claim(d, Some("ws-route")));

        assert_eq!(
            window_for_workspace(Some("ws-route"), b).as_deref(),
            Some(a),
            "first window holding the project"
        );
        assert_eq!(
            window_for_workspace(Some("ws-route"), d).as_deref(),
            Some(d),
            "prefer wins when it holds the project"
        );
        assert_eq!(window_for_workspace(Some("ws-route-missing"), a), None);
        assert_eq!(window_for_workspace(None, c).as_deref(), Some(c));
        assert!(matches!(
            window_for_workspace(None, a).as_deref(),
            Some(label) if label == b || label == c || !label.starts_with("workspace-test-route")
        ));

        assert!(forget(a));
        assert!(forget(b));
        assert!(forget(c));
        assert!(forget(d));
    }
}
