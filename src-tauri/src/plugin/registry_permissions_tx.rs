//! Workspace 授权（`plugin_permission`）在调用方事务里的重建本体。
//!
//! 单独成文件是为了让安装流程把它和注册表其余三张表放进同一个 IMMEDIATE 事务，
//! 同时不撑大 `registry_permissions.rs`。

use std::collections::HashMap;

use rusqlite::{params, Transaction};

use super::manifest::PluginManifest;
use super::registry_permissions::{
    is_workspace_scoped_permission, optional_workspace_permission, records_on_workspace,
    window_appearance::is_window_appearance_permission,
};

/// 写一行 workspace 授权；重建与回滚快照共用。`declined` 列由开库补齐（见
/// `storage::db::plugin_permission_declined`）。
pub(super) const INSERT_WORKSPACE_PERMISSION: &str = "INSERT INTO plugin_permission\
     (plugin_id,permission,scope_id,granted,declined,granted_at) VALUES(?1,?2,?3,?4,?5,?6)";

/// 一键（权限 + workspace）的授权取值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PermissionValue {
    pub granted: bool,
    /// 用户明确选择不授予（设置里撤销，或安装对话框里取消了缺省勾上的窗口外观项）。
    pub declined: bool,
}

const GRANTED: PermissionValue = PermissionValue {
    granted: true,
    declined: false,
};

/// 可选权限重建后的取值（纯判定）。
///
/// - `Some(勾选结果)`（含空列表；目前只来自安装对话框，经 `plugin_install`）：勾了的授予并清标记；
///   没勾的不授予，其中窗口外观五项记 `declined`（对话框里它们缺省勾上，没勾就是用户主动取消），
///   其余沿用旧记录的标记（没有旧记录为 `false`）。
/// - `None`（调用方没给，目前只有内置插件随应用安装 / 升级）：按键沿用旧记录，连同标记。撤销与
///   安装时未勾都会留下 `granted=0` 的行（见 [`replace_workspace_permissions_tx`] 与
///   `set_optional_workspace_permission`），所以没有旧记录只可能是用户从没对它做过选择：窗口外观
///   五项此时缺省授予，其余未授予，都不带标记。
pub(super) fn optional_permission_value(
    capability: &str,
    selected: Option<&[String]>,
    previous: Option<PermissionValue>,
) -> PermissionValue {
    let appearance = is_window_appearance_permission(capability);
    match selected {
        Some(selected) if selected.iter().any(|permission| permission == capability) => GRANTED,
        Some(_) => PermissionValue {
            granted: false,
            declined: appearance || previous.is_some_and(|value| value.declined),
        },
        None => previous.unwrap_or(PermissionValue {
            granted: appearance,
            declined: false,
        }),
    }
}

/// [`super::registry::PluginRegistry::replace_workspace_permissions`] 的写入本体，事务由
/// 调用方持有；先读旧记录再重建，读写必须在同一个 IMMEDIATE 事务里。非可选权限一律授予、不带
/// 标记；可选权限的取值见 [`optional_permission_value`]。
pub(super) fn replace_workspace_permissions_tx(
    tx: &Transaction<'_>,
    manifest: &PluginManifest,
    granted_optional_permissions: Option<&[String]>,
) -> rusqlite::Result<()> {
    let previous = previous_values(tx, &manifest.plugin_id)?;
    tx.execute(
        "DELETE FROM plugin_permission WHERE plugin_id=?1",
        [&manifest.plugin_id],
    )?;
    let now = chrono::Utc::now().timestamp();
    for workspace in manifest.effective_workspaces() {
        for capability in manifest.effective_permissions() {
            if !is_workspace_scoped_permission(&capability)
                || !records_on_workspace(manifest, &capability, &workspace.id)
            {
                continue;
            }
            let value = if optional_workspace_permission(manifest, &capability) {
                let key = (capability.clone(), workspace.id.clone());
                optional_permission_value(
                    &capability,
                    granted_optional_permissions,
                    previous.get(&key).copied(),
                )
            } else {
                GRANTED
            };
            tx.execute(
                INSERT_WORKSPACE_PERMISSION,
                params![
                    manifest.plugin_id,
                    capability,
                    workspace.id,
                    value.granted,
                    value.declined,
                    now
                ],
            )?;
        }
    }
    Ok(())
}

fn previous_values(
    tx: &Transaction<'_>,
    plugin_id: &str,
) -> rusqlite::Result<HashMap<(String, String), PermissionValue>> {
    let mut stmt = tx.prepare(
        "SELECT permission, scope_id, granted, declined FROM plugin_permission \
         WHERE plugin_id=?1",
    )?;
    let rows = stmt.query_map([plugin_id], |row| {
        Ok((
            (row.get::<_, String>(0)?, row.get::<_, String>(1)?),
            PermissionValue {
                granted: row.get::<_, i64>(2)? != 0,
                declined: row.get::<_, i64>(3)? != 0,
            },
        ))
    })?;
    rows.collect()
}
