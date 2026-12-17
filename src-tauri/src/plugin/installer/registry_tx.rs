//! 安装时的注册表写入：注册表行、执行策略授权、宿主授权、workspace 授权四张表放进同一个
//! IMMEDIATE 事务。
//!
//! 以前每张表各开一次库、各开一个 DEFERRED 事务，而且先读后写。在 WAL 下，只要别的连接中途
//! 提交过，就会返回 `SQLITE_BUSY_SNAPSHOT`，这个错误不走 busy_timeout 等待；写到一半失败时，
//! 还要靠事后补偿去恢复前几张表。现在事务一开始就拿写锁，争用时会排队等待；任何一步失败，
//! 四张表一起回滚，不需要补偿。

use super::{ensure_publisher_continuity, InstallError, PluginInstallGrantSelection};
use crate::plugin::host_permissions::{replace_host_permissions_tx, HOST_WORKER_ID};
use crate::plugin::manifest::PluginManifest;
use crate::plugin::manifest_widening::builtin_upgrade_keeps_enabled;
use crate::plugin::registry::{
    query_record, upsert_record_tx, PluginRegistry, STATUS_DISABLED, STATUS_ENABLED,
};
use crate::plugin::registry_log::{log_registry_error, ops};
use crate::plugin::registry_permissions_tx::replace_workspace_permissions_tx;
use crate::plugin::trust::PluginInstallAttribution;
use crate::plugin::worker_policy_grants::{
    replace_worker_policy_grants_tx, retain_grantable_worker_policy_grants_tx,
};
use crate::storage::db::busy::immediate_with_retry_as;
use crate::storage::db::user_schema::open_user_db;
use rusqlite::Transaction;

/// 一次安装要写进注册表的全部内容。
pub(super) struct RegistryWrite<'a> {
    pub manifest: &'a PluginManifest,
    pub source: &'a str,
    pub trust_level: &'a str,
    pub package_hash: &'a str,
    pub permissions: &'a [String],
    pub installed_by: Option<&'a PluginInstallAttribution>,
    pub granted_optional_permissions: Option<&'a [PluginInstallGrantSelection]>,
}

/// 在一个 IMMEDIATE 事务里写完四张表；失败时整体回滚，并以 [`ops::INSTALL_TX`] 记一条
/// 已脱敏的诊断日志（包括开库失败和提交失败）。
pub(super) fn commit(
    registry: &PluginRegistry,
    write: &RegistryWrite<'_>,
) -> Result<(), InstallError> {
    let result = open_user_db(&registry.user_root())
        .map_err(InstallError::Registry)
        .and_then(|conn| {
            immediate_with_retry_as(&conn, |tx| write_all(tx, write), InstallError::Registry)
        });
    if let Err(InstallError::Registry(error)) = &result {
        log_registry_error(ops::INSTALL_TX, &write.manifest.plugin_id, error);
    }
    result
}

fn write_all(tx: &Transaction<'_>, write: &RegistryWrite<'_>) -> Result<(), InstallError> {
    let manifest = write.manifest;
    // 解包前已经校验过一次；这里在写锁内重读，防止期间被并发安装改掉发布者或安装人。
    let previous = query_record(tx, &manifest.plugin_id)?;
    ensure_publisher_continuity(previous.as_ref(), manifest, write.installed_by)?;
    // 包安装后一律先停用，等 plugin_enable 提交后才启用。唯一例外：已启用的内置插件随应用升级、
    // 且新清单没有扩权，用户同意过的范围没变，保持启用并保留执行策略授权。
    let keep_enabled = builtin_upgrade_keeps_enabled(write.source, previous.as_ref(), manifest);
    let status = if keep_enabled {
        STATUS_ENABLED
    } else {
        STATUS_DISABLED
    };
    upsert_record_tx(
        tx,
        manifest,
        write.source,
        status,
        write.package_hash,
        write.permissions,
        write.trust_level,
        write.installed_by,
    )?;
    let (selected_workspace, selected_host) = (
        selected(write.granted_optional_permissions, false),
        selected(write.granted_optional_permissions, true),
    );
    if keep_enabled {
        retain_grantable_worker_policy_grants_tx(tx, manifest)?;
    } else {
        replace_worker_policy_grants_tx(tx, manifest)?;
    }
    replace_host_permissions_tx(tx, manifest, selected_host.as_deref())?;
    replace_workspace_permissions_tx(tx, manifest, selected_workspace.as_deref())?;
    Ok(())
}

/// 根据是否指向宿主 worker，把可选授权分成宿主授权和 workspace 授权。
fn selected(items: Option<&[PluginInstallGrantSelection]>, host: bool) -> Option<Vec<String>> {
    items.map(|items| {
        items
            .iter()
            .filter(|item| (item.worker.as_deref() == Some(HOST_WORKER_ID)) == host)
            .map(|item| item.permission.clone())
            .collect()
    })
}
