use super::*;
use std::sync::Mutex;

fn snapshot(root: PathBuf, user_id: &str) -> crate::state::AccountScopeSnapshot {
    crate::state::AccountScopeSnapshot {
        tenant_id: "tenant".to_owned(),
        user_id: user_id.to_owned(),
        user_hash: format!("hash-{user_id}"),
        user_root: root,
        ..Default::default()
    }
}

#[test]
fn workspace_paths_follow_shared_account_scope() {
    let first = tempfile::tempdir().expect("first");
    let second = tempfile::tempdir().expect("second");
    let scope = Arc::new(crate::state::AccountScope::new(snapshot(
        first.path().to_path_buf(),
        "first",
    )));
    let service = PluginWorkspaceService::for_account_scope(scope.clone());

    assert_eq!(
        service.plugin_root(),
        first.path().join(crate::state::paths::PLUGIN)
    );
    scope.replace(snapshot(second.path().to_path_buf(), "second"));
    assert_eq!(
        service.data_root(),
        second.path().join(crate::state::paths::PLUGINDATA)
    );
    assert_eq!(service.registry.user_root(), second.path());
}

#[test]
fn clear_sessions_requests_all_surfaces_close() {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("ignored-plugin"),
        root.path().join("ignored-data"),
        root.path().to_path_buf(),
    );
    let actions = Arc::new(Mutex::new(Vec::new()));
    let sink = actions.clone();
    service.attach_emitter(move |action| sink.lock().expect("actions").push(action.action));

    service.clear_sessions();

    assert!(service.sessions.read().expect("sessions").is_empty());
    assert!(service.uploads.read().expect("uploads").is_empty());
    assert_eq!(*actions.lock().expect("actions"), vec!["close".to_owned()]);
}

#[test]
fn blob_limits_follow_saved_user_config() {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let mut cfg = crate::security::UserConfig::default_config(&user_root);
    cfg.plugin_blob_item_limit_bytes = 8 * 1024 * 1024;
    cfg.plugin_blob_total_limit_bytes = 128 * 1024 * 1024;
    cfg.save(&user_root).expect("save config");
    let service = PluginWorkspaceService::new(
        user_root.join("ignored-plugin"),
        user_root.join("ignored-data"),
        user_root,
    );
    assert_eq!(service.blob_item_limit(), 8 * 1024 * 1024);
    assert_eq!(service.blob_limits().1, 128 * 1024 * 1024);
}

#[test]
fn blob_limits_cache_refreshes_after_invalidate() {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let mut cfg = crate::security::UserConfig::default_config(&user_root);
    cfg.plugin_blob_item_limit_bytes = 8 * 1024 * 1024;
    cfg.save(&user_root).expect("save config");
    let service = PluginWorkspaceService::new(
        user_root.join("ignored-plugin"),
        user_root.join("ignored-data"),
        user_root.clone(),
    );
    assert_eq!(service.blob_item_limit(), 8 * 1024 * 1024);

    cfg.plugin_blob_item_limit_bytes = 16 * 1024 * 1024;
    cfg.save(&user_root).expect("resave config");
    assert_eq!(service.blob_item_limit(), 8 * 1024 * 1024);
    service.invalidate_blob_limits();
    assert_eq!(service.blob_item_limit(), 16 * 1024 * 1024);
}

#[test]
fn blob_limits_cache_follows_account_switch() {
    let first = tempfile::tempdir().expect("first");
    let second = tempfile::tempdir().expect("second");
    let mut cfg = crate::security::UserConfig::default_config(first.path());
    cfg.plugin_blob_item_limit_bytes = 8 * 1024 * 1024;
    cfg.save(first.path()).expect("save first");
    cfg.plugin_blob_item_limit_bytes = 32 * 1024 * 1024;
    cfg.save(second.path()).expect("save second");
    let scope = Arc::new(crate::state::AccountScope::new(snapshot(
        first.path().to_path_buf(),
        "first",
    )));
    let service = PluginWorkspaceService::for_account_scope(scope.clone());
    assert_eq!(service.blob_item_limit(), 8 * 1024 * 1024);

    scope.replace(snapshot(second.path().to_path_buf(), "second"));
    assert_eq!(service.blob_item_limit(), 32 * 1024 * 1024);
}
