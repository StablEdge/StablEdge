//! 停用暂停、启用恢复授权的回归用例：安装 → 停用 → 启用后宿主权限、trusted、Worker 页授权
//! 仍然有效；用户自己撤销的不被恢复；旧版停用写坏的必需宿主权限能自愈；卸载彻底作废。

use super::*;
use crate::plugin::host_permissions::{
    HOST_PERMISSION_NET_FETCH, HOST_PERMISSION_SYSTEM_METRICS_READ, PERMISSION_STORAGE_BLOB,
};
use crate::plugin::registry::{PluginRegistry, STATUS_ENABLED};
use crate::plugin::worker_policy_grants::PluginWorkerPolicyGrant;
use crate::plugin_worker::resolver::revoke_plugin_grants;

const PLUGIN_ID: &str = "example.grant-suspension";
const WORKER_ID: &str = "main";
const TRUSTED_POLICY: &str = "trusted";
const REQUIRED_HOST: &str = HOST_PERMISSION_SYSTEM_METRICS_READ;
const OPTIONAL_HOST: &str = HOST_PERMISSION_NET_FETCH;
const WORKER_PERMISSION: &str = PERMISSION_STORAGE_BLOB;
const EMPTY_SCOPE_JSON: &str = "{}";
/// 旧版 `revoke_plugin_grants` 停用时写的 SQL，用来造「修复前停用过」的数据。
const LEGACY_DISABLE_SQL: &str = "UPDATE plugin_worker_grant
     SET granted=0, revoked_at=?2 WHERE plugin_id=?1 AND revoked_at IS NULL";
const LEGACY_DISABLED_AT: i64 = 1;
const DISABLE_CYCLES: usize = 2;

/// trusted Worker，宿主面一条必需、一条可选权限，Worker 申请 `storage.blob`。
fn manifest() -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Grant Suspension",
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "workers": [{
            "id": WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
            "execution_policy": TRUSTED_POLICY
        }],
        "requested_permissions": [{
            "permission": REQUIRED_HOST,
            "worker": HOST_WORKER_ID,
            "optional": false
        }, {
            "permission": OPTIONAL_HOST,
            "worker": HOST_WORKER_ID,
            "optional": true,
            "scope": { "domains": ["https://example.com"], "methods": ["GET"] }
        }, {
            "permission": WORKER_PERMISSION,
            "worker": WORKER_ID,
            "optional": true
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

/// 装好并启用：trusted 与宿主权限按安装写入，可选宿主权限装时勾选，Worker 页授予 `storage.blob`。
fn installed() -> (tempfile::TempDir, PluginRegistry, PluginManifest) {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = manifest();
    registry
        .upsert(
            &manifest,
            "developer",
            STATUS_ENABLED,
            "hash",
            &manifest.effective_permissions(),
        )
        .expect("upsert");
    registry
        .replace_worker_policy_grants(&manifest)
        .expect("trusted grant");
    registry
        .replace_host_permissions(&manifest, Some(&[OPTIONAL_HOST.to_owned()]))
        .expect("host grants");
    set_worker_permission(root.path(), true);
    (root, registry, manifest)
}

/// 走 `plugin_worker_grant_permission` 命令同一个写入函数。
fn set_worker_permission(user_root: &Path, granted: bool) {
    write_worker_permission_grant(
        user_root,
        PLUGIN_ID,
        WORKER_ID,
        WORKER_PERMISSION,
        EMPTY_SCOPE_JSON,
        granted,
    )
    .expect("worker grant");
}

/// 与宿主各读取点同一判定：`granted=1 AND revoked_at IS NULL`。
fn worker_permission_active(user_root: &Path) -> bool {
    open_user_db(user_root)
        .expect("db")
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM plugin_worker_grant
                WHERE plugin_id=?1 AND worker_id=?2 AND permission=?3
                  AND granted=1 AND revoked_at IS NULL
             )",
            params![PLUGIN_ID, WORKER_ID, WORKER_PERMISSION],
            |row| row.get(0),
        )
        .expect("query")
}

fn host_granted(registry: &PluginRegistry, permission: &str) -> bool {
    registry
        .host_permission_granted(PLUGIN_ID, permission)
        .expect("host permission")
}

fn trusted_granted(registry: &PluginRegistry) -> bool {
    registry
        .list_worker_policy_grants(PLUGIN_ID)
        .expect("policy grants")
        .contains(&PluginWorkerPolicyGrant {
            worker_id: WORKER_ID.to_owned(),
            policy: TRUSTED_POLICY.to_owned(),
        })
}

fn assert_all(user_root: &Path, registry: &PluginRegistry, expected: bool) {
    assert_eq!(
        host_granted(registry, REQUIRED_HOST),
        expected,
        "required host"
    );
    assert_eq!(
        host_granted(registry, OPTIONAL_HOST),
        expected,
        "optional host"
    );
    assert_eq!(trusted_granted(registry), expected, "trusted");
    assert_eq!(
        worker_permission_active(user_root),
        expected,
        "worker permission"
    );
}

#[test]
fn disable_suspends_and_reenable_restores_every_grant() {
    let (root, registry, manifest) = installed();
    assert_all(root.path(), &registry, true);

    suspend_plugin_grants(root.path(), PLUGIN_ID).expect("suspend");
    assert_all(root.path(), &registry, false);

    resume_plugin_grants(root.path(), &manifest).expect("resume");
    assert_all(root.path(), &registry, true);
}

#[test]
fn repeated_disable_cycles_keep_grants_restorable() {
    let (root, registry, manifest) = installed();
    for _ in 0..DISABLE_CYCLES {
        suspend_plugin_grants(root.path(), PLUGIN_ID).expect("suspend");
        suspend_plugin_grants(root.path(), PLUGIN_ID).expect("suspend again");
        resume_plugin_grants(root.path(), &manifest).expect("resume");
        assert_all(root.path(), &registry, true);
    }
}

#[test]
fn grants_the_user_revoked_stay_revoked_after_reenable() {
    let (root, registry, manifest) = installed();
    assert!(registry
        .set_optional_host_permission(PLUGIN_ID, OPTIONAL_HOST, false)
        .expect("revoke optional host"));
    set_worker_permission(root.path(), false);

    suspend_plugin_grants(root.path(), PLUGIN_ID).expect("suspend");
    resume_plugin_grants(root.path(), &manifest).expect("resume");

    assert!(host_granted(&registry, REQUIRED_HOST));
    assert!(trusted_granted(&registry));
    assert!(!host_granted(&registry, OPTIONAL_HOST));
    assert!(!worker_permission_active(root.path()));
}

#[test]
fn reenable_heals_required_host_permission_broken_by_legacy_disable() {
    let (root, registry, manifest) = installed();
    open_user_db(root.path())
        .expect("db")
        .execute(LEGACY_DISABLE_SQL, params![PLUGIN_ID, LEGACY_DISABLED_AT])
        .expect("legacy disable");
    assert_all(root.path(), &registry, false);

    resume_plugin_grants(root.path(), &manifest).expect("resume");

    // 必需宿主权限用户无从撤销，补回；其余旧行分不清来源，保持撤销，由用户在 Worker 页重授。
    assert!(host_granted(&registry, REQUIRED_HOST));
    assert!(!host_granted(&registry, OPTIONAL_HOST));
    assert!(!trusted_granted(&registry));
    assert!(!worker_permission_active(root.path()));
}

#[test]
fn uninstall_voids_suspended_grants_so_reinstall_cannot_resurrect_them() {
    let (root, registry, manifest) = installed();
    suspend_plugin_grants(root.path(), PLUGIN_ID).expect("suspend");
    revoke_plugin_grants(root.path(), PLUGIN_ID).expect("uninstall revoke");

    resume_plugin_grants(root.path(), &manifest).expect("resume");

    assert!(!host_granted(&registry, OPTIONAL_HOST));
    assert!(!trusted_granted(&registry));
    assert!(!worker_permission_active(root.path()));
}
