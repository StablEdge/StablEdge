use super::*;

#[test]
fn handshake_methods_form_runtime_allowlist() {
    let methods = validate_handshake(
        &json!({
            "protocol_version": "2.0",
            "plugin_id": "plugin.demo",
            "worker_id": "main",
            "methods": ["poster.create", "poster.update"],
            "features": [],
        }),
        "plugin.demo",
        "main",
    )
    .expect("valid handshake");

    assert!(methods.contains("poster.create"));
    assert!(methods.contains("poster.update"));
    assert!(!methods.contains("poster.delete"));
}

#[test]
fn empty_handshake_methods_make_worker_lifecycle_only() {
    let methods = validate_handshake(
        &json!({
            "protocol_version": "2.0",
            "plugin_id": "plugin.demo",
            "worker_id": "main",
            "methods": [],
            "features": [],
        }),
        "plugin.demo",
        "main",
    )
    .expect("lifecycle-only handshake");

    assert!(methods.is_empty());
}

#[test]
fn handshake_rejects_non_string_or_empty_methods() {
    for methods in [json!([""]), json!([1]), json!({"poster.create": true})] {
        let result = validate_handshake(
            &json!({
                "protocol_version": "2.0",
                "plugin_id": "plugin.demo",
                "worker_id": "main",
                "methods": methods,
                "features": [],
            }),
            "plugin.demo",
            "main",
        );
        assert_eq!(
            result.expect_err("invalid methods must fail"),
            format!("{PLUGIN_WORKER_HANDSHAKE_INVALID}:methods")
        );
    }
}

/// 能力探测插件 1.2.1 的握手就是漏了 `features`；错误里必须点名字段。
#[test]
fn handshake_names_the_missing_field() {
    let result = validate_handshake(
        &json!({
            "protocol_version": "2.0",
            "plugin_id": "plugin.demo",
            "worker_id": "main",
            "methods": ["probe.echo"],
        }),
        "plugin.demo",
        "main",
    );
    assert_eq!(
        result.expect_err("missing features must fail"),
        format!("{PLUGIN_WORKER_HANDSHAKE_INVALID}:features")
    );
    let mismatched = validate_handshake(
        &json!({
            "protocol_version": "2.0",
            "plugin_id": "plugin.other",
            "worker_id": "main",
            "methods": [],
            "features": [],
        }),
        "plugin.demo",
        "main",
    );
    assert_eq!(
        mismatched.expect_err("plugin mismatch must fail"),
        format!("{PLUGIN_WORKER_HANDSHAKE_INVALID}:plugin_id")
    );
}

#[test]
fn scoped_manager_reads_the_current_account_root() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let scope = Arc::new(crate::state::AccountScope::new(
        crate::state::AccountScopeSnapshot {
            tenant_id: "tenant-a".into(),
            user_id: "user-a".into(),
            user_hash: "hash-a".into(),
            user_root: first.path().to_path_buf(),
            ..Default::default()
        },
    ));
    let keyring = Arc::new(crate::security::keyring::ApiKeyStore::new(
        "stabledge-test-global-worker".to_owned(),
    ));
    let manager = GlobalWorkerManager::new_scoped(
        scope.clone(),
        first.path().to_path_buf(),
        Arc::new(WorkerTokenBroker::default()),
        keyring.clone(),
        Arc::new(crate::plugin::oauth::PluginOAuthBroker::new(
            keyring,
            scope.clone(),
        )),
        Arc::new(
            crate::plugin::workspace::PluginWorkspaceService::for_account_scope(scope.clone()),
        ),
    );

    assert_eq!(manager.user_root(), first.path());
    scope.replace(crate::state::AccountScopeSnapshot {
        tenant_id: "tenant-b".into(),
        user_id: "user-b".into(),
        user_hash: "hash-b".into(),
        user_root: second.path().to_path_buf(),
        ..Default::default()
    });
    assert_eq!(manager.user_root(), second.path());
}

pub(super) fn scoped_manager(root: &std::path::Path) -> GlobalWorkerManager {
    let scope = Arc::new(crate::state::AccountScope::new(
        crate::state::AccountScopeSnapshot {
            tenant_id: "tenant-a".into(),
            user_id: "user-a".into(),
            user_hash: "hash-a".into(),
            user_root: root.to_path_buf(),
            ..Default::default()
        },
    ));
    let keyring = Arc::new(crate::security::keyring::ApiKeyStore::new(
        "stabledge-test-global-worker".to_owned(),
    ));
    GlobalWorkerManager::new_scoped(
        scope.clone(),
        root.to_path_buf(),
        Arc::new(WorkerTokenBroker::default()),
        keyring.clone(),
        Arc::new(crate::plugin::oauth::PluginOAuthBroker::new(
            keyring,
            scope.clone(),
        )),
        Arc::new(crate::plugin::workspace::PluginWorkspaceService::for_account_scope(scope)),
    )
}

/// 预算内的崩溃只退避；达到预算返回 QUARANTINED，并把 stderr 尾部带在 detail 里，
/// 作者才知道 Worker 到底为什么反复退出。
#[tokio::test]
async fn crash_budget_quarantines_with_stderr_detail() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let key = "plugin:com.example@1.0.0/main";

    for _ in 0..(crate::global_worker::codes::CRASH_BUDGET - 1) {
        manager
            .record_crash(key, None, "")
            .await
            .expect("crashes under budget only back off");
    }
    let quarantined = manager
        .record_crash(key, None, "Error: boom | at main.mjs:1")
        .await
        .expect_err("hitting the budget must quarantine");
    assert_eq!(
        quarantined,
        "PLUGIN_WORKER_QUARANTINED:Error: boom | at main.mjs:1"
    );
}

/// 插件生命周期 stop（停用 / 卸载 / 重装）是人为重置：之后的首次崩溃必须重新从 1
/// 计数，否则作者修好代码重新启用插件仍会拿到隔离。
#[tokio::test]
async fn lifecycle_stop_resets_the_crash_budget() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let key = "plugin:com.example@1.0.0/main";

    for _ in 0..(crate::global_worker::codes::CRASH_BUDGET - 1) {
        manager.record_crash(key, None, "").await.unwrap();
    }
    manager.stop_key_and_reset_budget(key).await;
    manager
        .record_crash(key, None, "")
        .await
        .expect("budget restarts after a lifecycle stop");
}

/// 覆盖安装按插件前缀清预算：旧版本 key 一起清，其他插件的账不动。
#[tokio::test]
async fn prefix_stop_resets_only_that_plugins_budget() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let old_version = "plugin:com.example@1.0.0:main";
    let other_plugin = "plugin:com.other@1.0.0:main";

    for _ in 0..(crate::global_worker::codes::CRASH_BUDGET - 1) {
        manager.record_crash(old_version, None, "").await.unwrap();
        manager.record_crash(other_plugin, None, "").await.unwrap();
    }
    manager
        .stop_prefix_and_reset_budget("plugin:com.example@")
        .await;
    manager
        .record_crash(old_version, None, "")
        .await
        .expect("reinstalled plugin starts with a fresh budget");
    manager
        .record_crash(other_plugin, None, "")
        .await
        .expect_err("unrelated plugin keeps its budget");
}

/// `worker.cancel` 走的普通 stop 不能清预算，否则插件 UI 反复 cancel 就能绕过隔离。
#[tokio::test]
async fn plain_stop_keeps_the_crash_budget() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    let key = "plugin:com.example@1.0.0/main";

    for _ in 0..(crate::global_worker::codes::CRASH_BUDGET - 1) {
        manager.record_crash(key, None, "").await.unwrap();
    }
    manager.stop_key(key).await;
    manager
        .record_crash(key, None, "")
        .await
        .expect_err("cancel must not reset the budget");
}
