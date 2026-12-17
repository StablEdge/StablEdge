//! 已授权列表：只列未撤销的 service_policy 行；越权的行（服务不是 unrestricted、Worker 没在
//! `required_services[]` 里声明该服务、插件不在注册表）照样列出、`in_effect=false`。

use std::path::Path;

use super::*;
use crate::plugin::registry::PluginRegistry;
use crate::plugin_worker::broker::service_policy::tests::{
    install_plugin, install_service, PLUGIN_A, PLUGIN_B, SERVICE_ID,
};
use crate::plugin_worker::broker::service_policy::write_service_policy_grant;

fn list(root: &Path, plugin_id: Option<&str>) -> Vec<PluginWorkerServicePolicyGrant> {
    let registry = PluginRegistry::new(root.to_path_buf());
    list_service_policy_grants(root, plugin_id, |id| {
        registry
            .get(id)
            .map(|record| record.map(|record| record.manifest))
            .map_err(|error| error.to_string())
    })
    .unwrap()
}

/// (plugin_id, worker_id, service_id, in_effect)，不比较授予时刻。
fn summary(grants: &[PluginWorkerServicePolicyGrant]) -> Vec<(&str, &str, &str, bool)> {
    grants
        .iter()
        .map(|grant| {
            (
                grant.plugin_id.as_str(),
                grant.worker_id.as_str(),
                grant.service_id.as_str(),
                grant.in_effect,
            )
        })
        .collect()
}

#[test]
fn declared_grant_on_unrestricted_service_is_in_effect() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "main");
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();

    let grants = list(root.path(), Some(PLUGIN_A));
    assert_eq!(summary(&grants), vec![(PLUGIN_A, "main", SERVICE_ID, true)]);
    assert!(grants[0].granted_at > 0);
}

/// 越权一：服务不再声明 unrestricted（trusted / 缺省 sandbox），授权行不会放行任何调用。
#[test]
fn grant_on_a_service_that_is_not_unrestricted_is_not_in_effect() {
    for declared in [Some("trusted"), None] {
        let root = tempfile::tempdir().unwrap();
        install_service(root.path(), declared);
        install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "main");
        write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();

        assert_eq!(
            summary(&list(root.path(), Some(PLUGIN_A))),
            vec![(PLUGIN_A, "main", SERVICE_ID, false)],
            "{declared:?}"
        );
    }
}

/// 越权二：Worker 没在 `required_services[]` 里声明该服务；插件不在注册表也一样。
#[test]
fn grant_for_a_worker_that_does_not_declare_the_service_is_not_in_effect() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    // required_services 把服务登记在 `aux` 名下，授权却给了 `main`。
    install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "aux");
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
    write_service_policy_grant(root.path(), PLUGIN_A, "main", "example.undeclared", true).unwrap();
    write_service_policy_grant(root.path(), PLUGIN_B, "main", SERVICE_ID, true).unwrap();

    assert_eq!(
        summary(&list(root.path(), None)),
        vec![
            // 按 plugin_id、worker_id、service_id 排序：example.other（B）在 example.plugin（A）前。
            (PLUGIN_B, "main", SERVICE_ID, false),
            (PLUGIN_A, "main", SERVICE_ID, false),
            (PLUGIN_A, "main", "example.undeclared", false),
        ]
    );
}

/// 撤销的行、别的插件的行、Worker 自己的 execution_policy 行都不进列表。
#[test]
fn list_skips_revoked_rows_other_plugins_and_execution_policy_rows() {
    let root = tempfile::tempdir().unwrap();
    install_service(root.path(), Some("unrestricted"));
    install_plugin(root.path(), PLUGIN_A, "sandboxed_plugin", "main");
    install_plugin(root.path(), PLUGIN_B, "sandboxed_plugin", "main");
    write_service_policy_grant(root.path(), PLUGIN_A, "main", SERVICE_ID, true).unwrap();
    write_service_policy_grant(root.path(), PLUGIN_B, "main", SERVICE_ID, true).unwrap();
    write_service_policy_grant(root.path(), PLUGIN_B, "main", SERVICE_ID, false).unwrap();
    open_user_db(root.path())
        .unwrap()
        .execute(
            "INSERT INTO plugin_worker_grant (
                plugin_id, worker_id, permission, scope_id, policy, granted, granted_at, revoked_at
             ) VALUES (?1, 'main', 'execution_policy', '', 'unrestricted', 1, 1, NULL)",
            [PLUGIN_A],
        )
        .unwrap();

    assert_eq!(
        summary(&list(root.path(), None)),
        vec![(PLUGIN_A, "main", SERVICE_ID, true)]
    );
    assert!(list(root.path(), Some(PLUGIN_B)).is_empty());
}
