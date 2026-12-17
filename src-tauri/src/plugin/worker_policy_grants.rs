//! Worker 执行策略授权：`plugin_worker_grant` 里 `permission='execution_policy'` 的行。
//! 调用方对 unrestricted 全局服务的授权是 `permission='service_policy'`（`scope_id` 为
//! service_id，见 `plugin_worker::broker::service_policy`），重新安装时一并清掉。
//!
//! trusted 只在用户安装时明确确认后写入；本电脑模式（unrestricted）只能由用户在
//! 插件详情里单独授予，重新安装会清掉。唯一例外是已启用的内置插件随应用升级且清单
//! 没有扩权（`manifest_widening`）：这时只去掉新清单已不再允许的授权。安装时与注册表其余
//! 写入同处一个事务，升级失败由事务回滚保留旧授权。

use rusqlite::{params, Transaction};
use serde::Serialize;

use super::manifest::{PluginManifest, PluginWorkerExecutionPolicy, PluginWorkerIsolation};
use super::registry::PluginRegistry;
use crate::plugin_worker::codes::PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH;
use crate::storage::db::user_schema::open_user_db;

/// 当前生效（未撤销）的执行策略授权。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct PluginWorkerPolicyGrant {
    pub worker_id: String,
    pub policy: String,
}

pub(crate) fn manifest_requests_trusted(manifest: &PluginManifest) -> bool {
    manifest
        .workers
        .iter()
        .any(|worker| worker.execution_policy == PluginWorkerExecutionPolicy::Trusted)
}

/// 只能授予 manifest 声明过的放宽：trusted 要求 Worker 申请了 trusted，
/// 本电脑模式要求 Worker 声明 `isolation: "dev_unrestricted"`。
pub(crate) fn ensure_policy_grantable(
    manifest: &PluginManifest,
    worker_id: &str,
    policy: &str,
) -> Result<(), &'static str> {
    let worker = manifest
        .workers
        .iter()
        .find(|worker| worker.id == worker_id)
        .ok_or("PLUGIN_WORKER_NOT_DECLARED")?;
    match policy {
        "sandbox" => Ok(()),
        "trusted" if worker.execution_policy == PluginWorkerExecutionPolicy::Trusted => Ok(()),
        "unrestricted" if worker.isolation == PluginWorkerIsolation::DevUnrestricted => Ok(()),
        "unrestricted" => Err(PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH),
        _ => Err("PLUGIN_WORKER_POLICY_NOT_REQUESTED"),
    }
}

/// 至少有一个 Worker 被授予本电脑模式（unrestricted，含调用 unrestricted 全局服务的授权）的
/// 插件 id，按 id 排序。
///
/// 手机放宽对话安全档前宿主据此拦截（docs/mode/手机安全档契约.md §7.4）。
pub(crate) fn unrestricted_plugin_ids(
    user_root: &std::path::Path,
) -> rusqlite::Result<Vec<String>> {
    let conn = open_user_db(user_root)?;
    let mut statement = conn.prepare(
        "SELECT DISTINCT plugin_id FROM plugin_worker_grant
         WHERE permission IN ('execution_policy', 'service_policy') AND policy='unrestricted'
           AND granted=1 AND revoked_at IS NULL
         ORDER BY plugin_id",
    )?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    rows.collect()
}

impl PluginRegistry {
    pub fn list_worker_policy_grants(
        &self,
        plugin_id: &str,
    ) -> rusqlite::Result<Vec<PluginWorkerPolicyGrant>> {
        let conn = open_user_db(&self.user_root())?;
        let mut statement = conn.prepare(
            "SELECT worker_id, policy FROM plugin_worker_grant
             WHERE plugin_id=?1 AND permission='execution_policy'
               AND granted=1 AND revoked_at IS NULL
             ORDER BY worker_id",
        )?;
        let rows = statement.query_map([plugin_id], |row| {
            Ok(PluginWorkerPolicyGrant {
                worker_id: row.get(0)?,
                policy: row.get(1)?,
            })
        })?;
        rows.collect()
    }

    #[cfg(test)]
    pub fn replace_worker_policy_grants(&self, manifest: &PluginManifest) -> rusqlite::Result<()> {
        use crate::storage::db::busy::immediate_with_retry as retry;
        let conn = open_user_db(&self.user_root())?;
        retry(&conn, |tx| replace_worker_policy_grants_tx(tx, manifest))
    }
}

/// 按 manifest 重建授权：只为申请 trusted 的 Worker 写入 trusted；事务由调用方持有。
pub(super) fn replace_worker_policy_grants_tx(
    tx: &Transaction<'_>,
    manifest: &PluginManifest,
) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM plugin_worker_grant
         WHERE plugin_id=?1 AND permission IN ('execution_policy', 'service_policy')",
        [&manifest.plugin_id],
    )?;
    let now = chrono::Utc::now().timestamp_millis();
    for worker in &manifest.workers {
        if worker.execution_policy == PluginWorkerExecutionPolicy::Trusted {
            tx.execute(
                "INSERT INTO plugin_worker_grant (
                    plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
                 ) VALUES (?1,?2,'execution_policy','',?3,1,?4)",
                params![
                    manifest.plugin_id,
                    worker.id,
                    worker.execution_policy.as_str(),
                    now
                ],
            )?;
        }
    }
    Ok(())
}

/// 内置插件保持启用的升级专用：保留已有授权，只删新清单里 Worker 已不存在、或该策略已不可
/// 授予（判定与用户授予时同一个 [`ensure_policy_grantable`]）的行；事务由调用方持有。
pub(super) fn retain_grantable_worker_policy_grants_tx(
    tx: &Transaction<'_>,
    manifest: &PluginManifest,
) -> rusqlite::Result<()> {
    let mut statement = tx.prepare(
        "SELECT worker_id, policy FROM plugin_worker_grant
         WHERE plugin_id=?1 AND permission='execution_policy'",
    )?;
    let existing = statement
        .query_map([&manifest.plugin_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(statement);
    let stale = existing.into_iter().filter(|(worker_id, policy)| {
        ensure_policy_grantable(manifest, worker_id, policy).is_err()
    });
    for (worker_id, _) in stale {
        tx.execute(
            "DELETE FROM plugin_worker_grant
             WHERE plugin_id=?1 AND worker_id=?2 AND permission='execution_policy'",
            params![manifest.plugin_id, worker_id],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLUGIN_ID: &str = "example.trusted-worker";

    fn manifest(policy: &str) -> PluginManifest {
        serde_json::from_value(serde_json::json!({
            "schema_version": 3,
            "plugin_id": PLUGIN_ID,
            "name": "Trusted Worker",
            "version": "1.0.0",
            "minimum_app_version": "0.3.7",
            "workers": [{
                "id": "main",
                "entrypoint": "payload/workers/main.js",
                "protocol_version": "2.0",
                "isolation": "sandboxed_plugin",
                "activation": "on_demand",
                "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
                "execution_policy": policy
            }],
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Test"
        }))
        .expect("manifest")
    }

    #[test]
    fn only_trusted_workers_need_install_approval() {
        assert!(manifest_requests_trusted(&manifest("trusted")));
        assert!(!manifest_requests_trusted(&manifest("sandbox")));
    }

    #[test]
    fn only_declared_relaxations_can_be_granted() {
        let trusted = manifest("trusted");
        assert!(ensure_policy_grantable(&trusted, "main", "trusted").is_ok());
        assert_eq!(
            ensure_policy_grantable(&trusted, "main", "unrestricted"),
            Err(PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH)
        );
        assert_eq!(
            ensure_policy_grantable(&manifest("sandbox"), "main", "trusted"),
            Err("PLUGIN_WORKER_POLICY_NOT_REQUESTED")
        );
        assert_eq!(
            ensure_policy_grantable(&trusted, "other", "sandbox"),
            Err("PLUGIN_WORKER_NOT_DECLARED")
        );

        let mut local = manifest("sandbox");
        local.workers[0].isolation = PluginWorkerIsolation::DevUnrestricted;
        assert!(ensure_policy_grantable(&local, "main", "unrestricted").is_ok());
    }

    #[test]
    fn replace_rebuilds_trusted_grants_from_the_manifest() {
        let root = tempfile::tempdir().expect("root");
        let registry = PluginRegistry::new(root.path().to_path_buf());
        registry
            .replace_worker_policy_grants(&manifest("trusted"))
            .expect("grant trusted");
        let before = registry.list_worker_policy_grants(PLUGIN_ID).expect("list");
        assert_eq!(
            before,
            vec![PluginWorkerPolicyGrant {
                worker_id: "main".to_owned(),
                policy: "trusted".to_owned(),
            }]
        );

        registry
            .replace_worker_policy_grants(&manifest("sandbox"))
            .expect("upgrade to sandbox");
        assert!(registry
            .list_worker_policy_grants(PLUGIN_ID)
            .expect("list")
            .is_empty());

        registry
            .replace_worker_policy_grants(&manifest("trusted"))
            .expect("grant trusted again");
        assert_eq!(
            registry.list_worker_policy_grants(PLUGIN_ID).expect("list"),
            before
        );
    }
}
