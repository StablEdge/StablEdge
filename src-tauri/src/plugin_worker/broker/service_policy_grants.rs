//! 已授权列表（Q-60 界面）：插件 Worker 对 unrestricted（本电脑模式）全局服务的授权，
//! 供插件详情显示与撤销。只读；写入与撤销仍走 `plugin_worker_grant_service_policy`。
//!
//! 列出的是 `plugin_worker_grant` 里未撤销的 `permission='service_policy'` 行。`in_effect`
//! 按授予时同一套校验（[`ensure_service_policy_grantable`]）重新判定：插件已不在注册表、
//! Worker 不再在 `required_services[]` 里声明该服务，或服务已不再声明 unrestricted 时为
//! false。这类行运行时不会放行任何调用（判定见 [`super::decide_service_policy`]），
//! 仍列出来，让用户看得到、也撤得掉。

use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::path::Path;

use rusqlite::params;
use serde::Serialize;

use crate::plugin::manifest::PluginManifest;
use crate::storage::db::user_schema::open_user_db;

use super::{
    ensure_service_policy_grantable, service_declares_unrestricted, SERVICE_POLICY_PERMISSION,
};

/// 一条未撤销的「插件 Worker → unrestricted 服务」授权。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct PluginWorkerServicePolicyGrant {
    pub plugin_id: String,
    pub worker_id: String,
    pub service_id: String,
    /// 授予时刻（Unix 毫秒）。
    pub granted_at: i64,
    /// 按当前插件清单与服务清单这条授权是否仍会放行调用。
    pub in_effect: bool,
}

/// 授权行：插件 id、Worker id、服务 id（`scope_id`）、授予时刻。
type GrantRow = (String, String, String, i64);

/// 读出未撤销的授权行；`plugin_id` 为 `None` 时列出全部插件。按插件、Worker、服务排序。
fn active_rows(user_root: &Path, plugin_id: Option<&str>) -> rusqlite::Result<Vec<GrantRow>> {
    let conn = open_user_db(user_root)?;
    let mut statement = conn.prepare(
        "SELECT plugin_id, worker_id, scope_id, granted_at FROM plugin_worker_grant
         WHERE permission=?1 AND policy='unrestricted' AND granted=1 AND revoked_at IS NULL
           AND (?2 IS NULL OR plugin_id=?2)
         ORDER BY plugin_id, worker_id, scope_id",
    )?;
    let rows = statement.query_map(params![SERVICE_POLICY_PERMISSION, plugin_id], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
    })?;
    rows.collect()
}

/// 列出授权并判定 `in_effect`。`manifest_of` 按插件 id 取注册表里的清单（不在注册表返回
/// `Ok(None)`），由命令层注入，便于测试不经 `PluginManager`。
pub(crate) fn list_service_policy_grants(
    user_root: &Path,
    plugin_id: Option<&str>,
    manifest_of: impl Fn(&str) -> Result<Option<PluginManifest>, String>,
) -> Result<Vec<PluginWorkerServicePolicyGrant>, String> {
    let rows = active_rows(user_root, plugin_id).map_err(|error| error.to_string())?;
    let mut manifests: HashMap<String, Option<PluginManifest>> = HashMap::new();
    let mut declares: HashMap<String, bool> = HashMap::new();
    let mut grants = Vec::with_capacity(rows.len());
    for (plugin_id, worker_id, service_id, granted_at) in rows {
        let manifest = match manifests.entry(plugin_id.clone()) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => entry.insert(manifest_of(&plugin_id)?),
        };
        let declared = match declares.get(&service_id) {
            Some(value) => *value,
            None => {
                let value = service_declares_unrestricted(user_root, &service_id)?;
                declares.insert(service_id.clone(), value);
                value
            }
        };
        let in_effect = manifest.as_ref().is_some_and(|manifest| {
            ensure_service_policy_grantable(manifest, &worker_id, &service_id, declared).is_ok()
        });
        grants.push(PluginWorkerServicePolicyGrant {
            plugin_id,
            worker_id,
            service_id,
            granted_at,
            in_effect,
        });
    }
    Ok(grants)
}

#[cfg(test)]
#[path = "service_policy_grants_tests.rs"]
mod tests;
