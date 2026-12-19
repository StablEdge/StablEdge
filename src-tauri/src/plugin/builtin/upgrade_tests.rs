//! 内置插件随应用升级时的启用状态与执行策略授权（Q439=A）。

use super::tests::{
    bundled_source, copy_dir, declare_this_platform, installable_source, read_manifest,
    write_manifest, Fixture, PC_CONTROL,
};
use super::*;
use crate::plugin::registry::STATUS_DISABLED;
use crate::plugin::worker_policy_grants::PluginWorkerPolicyGrant;
use crate::storage::db::user_schema::open_user_db;

const WORKER_ID: &str = "main";
const POLICY_UNRESTRICTED: &str = "unrestricted";
const UPGRADED_VERSION: &str = "99.0.0";

/// 把随包源码复制一份，版本改高；`widen` 为 true 时再多申请一项权限。
/// 本机平台不在随包清单里时（Linux）一并补上，和 `installable_source` 装上的那份一致。
fn upgraded_source(widen: bool) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    copy_dir(&bundled_source(), root.path());
    let mut value = read_manifest(root.path());
    value["version"] = UPGRADED_VERSION.into();
    declare_this_platform(&mut value);
    if widen {
        value["requested_permissions"] = serde_json::json!([
            { "permission": "net.fetch", "worker": WORKER_ID }
        ]);
    }
    write_manifest(root.path(), &value);
    root
}

/// 装上随包版本，按用户在详情里的操作授予本电脑模式；`enabled` 决定是否已启用。
fn installed(enabled: bool) -> Fixture {
    let fixture = Fixture::new();
    sync_one(installable_source().path(), &fixture.roots()).unwrap();
    let conn = open_user_db(&fixture.registry.user_root()).unwrap();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
         ) VALUES (?1, ?2, 'execution_policy', '', ?3, 1, 0)",
        rusqlite::params![PC_CONTROL, WORKER_ID, POLICY_UNRESTRICTED],
    )
    .unwrap();
    if enabled {
        fixture
            .registry
            .set_status(PC_CONTROL, STATUS_ENABLED)
            .unwrap();
    }
    fixture
}

fn upgrade(fixture: &Fixture, widen: bool) {
    let source = upgraded_source(widen);
    assert_eq!(
        sync_one(source.path(), &fixture.roots())
            .unwrap()
            .as_deref(),
        Some(PC_CONTROL)
    );
}

fn status(fixture: &Fixture) -> String {
    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    assert_eq!(record.version, UPGRADED_VERSION);
    record.status
}

fn grants(fixture: &Fixture) -> Vec<PluginWorkerPolicyGrant> {
    fixture
        .registry
        .list_worker_policy_grants(PC_CONTROL)
        .unwrap()
}

#[test]
fn enabled_upgrade_without_widening_stays_enabled_and_keeps_grants() {
    let fixture = installed(true);
    upgrade(&fixture, false);
    assert_eq!(status(&fixture), STATUS_ENABLED);
    assert_eq!(
        grants(&fixture),
        vec![PluginWorkerPolicyGrant {
            worker_id: WORKER_ID.to_owned(),
            policy: POLICY_UNRESTRICTED.to_owned(),
        }]
    );
}

#[test]
fn enabled_upgrade_with_new_permission_is_disabled_and_grants_cleared() {
    let fixture = installed(true);
    upgrade(&fixture, true);
    assert_eq!(status(&fixture), STATUS_DISABLED);
    assert!(grants(&fixture).is_empty());
}

#[test]
fn disabled_upgrade_stays_disabled() {
    let fixture = installed(false);
    upgrade(&fixture, false);
    assert_eq!(status(&fixture), STATUS_DISABLED);
    assert!(grants(&fixture).is_empty());
}

#[test]
fn fresh_install_is_disabled() {
    let fixture = Fixture::new();
    sync_one(installable_source().path(), &fixture.roots()).unwrap();
    let record = fixture.registry.get(PC_CONTROL).unwrap().unwrap();
    assert_eq!(record.status, STATUS_DISABLED);
    assert!(grants(&fixture).is_empty());
}
