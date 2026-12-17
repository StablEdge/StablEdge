//! `PluginManager` 生命周期广播的单元测试。
//!
//! 单独成文件而不是 `manager.rs` 里的 `mod tests`：`manager.rs` 受插件运行时 350 行
//! 上限约束（`check:structure` 的 `plugin-rust-file-limit`），测试体量不该去挤实现。
use super::manager::PluginManager;
use super::protocol::PluginLifecycleEvent;
use std::sync::{Arc, Mutex};

fn manager(root: std::path::PathBuf) -> PluginManager {
    PluginManager::for_user(root, std::path::PathBuf::from("resources"))
}

fn snapshot(root: std::path::PathBuf, user_id: &str) -> crate::state::AccountScopeSnapshot {
    crate::state::AccountScopeSnapshot {
        tenant_id: "tenant".to_owned(),
        user_id: user_id.to_owned(),
        user_hash: format!("hash-{user_id}"),
        user_root: root,
        ..Default::default()
    }
}

#[test]
fn emit_lifecycle_delivers_to_attached_emitter() {
    let dir = tempfile::tempdir().expect("tempdir");
    let manager = manager(dir.path().to_path_buf());
    let seen: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    manager.attach_lifecycle_emitter(move |event| {
        sink.lock()
            .expect("sink")
            .push((event.plugin_id, event.status));
    });

    manager.emit_lifecycle(PluginLifecycleEvent {
        plugin_id: "demo".to_owned(),
        status: "enabled".to_owned(),
        code: None,
    });

    assert_eq!(
        *seen.lock().expect("sink"),
        vec![("demo".to_owned(), "enabled".to_owned())]
    );
}

// 生命周期命令在任何时刻都可能广播，包括 emitter 还没挂上的启动早期
// （seed 安装就发生在 `attach_lifecycle_emitter` 之前）。
#[test]
fn emit_lifecycle_without_emitter_is_a_noop() {
    let dir = tempfile::tempdir().expect("tempdir");
    manager(dir.path().to_path_buf()).emit_lifecycle(PluginLifecycleEvent {
        plugin_id: "demo".to_owned(),
        status: "disabled".to_owned(),
        code: None,
    });
}

#[test]
fn account_scoped_manager_resolves_paths_after_scope_replace() {
    let first = tempfile::tempdir().expect("first");
    let second = tempfile::tempdir().expect("second");
    let scope = Arc::new(crate::state::AccountScope::new(snapshot(
        first.path().to_path_buf(),
        "first",
    )));
    let manager =
        PluginManager::for_account_scope(scope.clone(), std::path::PathBuf::from("resources"));

    assert_eq!(
        manager.plugin_root(),
        first.path().join(crate::state::paths::PLUGIN)
    );
    assert_eq!(manager.registry().user_root(), first.path());

    scope.replace(snapshot(second.path().to_path_buf(), "second"));

    assert_eq!(
        manager.data_root(),
        second.path().join(crate::state::paths::PLUGINDATA)
    );
    assert_eq!(manager.registry().user_root(), second.path());
}
