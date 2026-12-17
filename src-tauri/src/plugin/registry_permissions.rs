use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::manifest::{PluginEditorMode, PluginManifest};
use super::registry::{PluginRecord, PluginRegistry};
use crate::storage::db::{user_db_pool::with_user_db, user_schema::open_user_db};

pub(crate) mod window_appearance;

/// 打开 manifest 声明的独立窗口。
pub(crate) const PERMISSION_UI_WINDOW: &str = "ui.window";
/// 窗口置顶。
pub(crate) const PERMISSION_UI_WINDOW_ALWAYS_ON_TOP: &str = "ui.window.always_on_top";
/// 窗口不显示任务栏项。
pub(crate) const PERMISSION_UI_WINDOW_HIDE_TASKBAR: &str = "ui.window.hide_taskbar";
/// 无框透明窗口。
pub(crate) const PERMISSION_UI_WINDOW_TRANSPARENT: &str = "ui.window.transparent";
/// 插件自定窗口坐标（运行时 `window.set_position`；manifest 仍只接受预设位置）。
pub(crate) const PERMISSION_UI_WINDOW_POSITION: &str = "ui.window.position";
/// 旧版的随启动权限。现在清单声明了仍接受，但宿主不再用它决定是否随启动（由用户选的「常驻 / 手动」
/// 决定），只在旧版随启动设置的一次性迁移（`resident_migration`）里读取它的已授予状态。
pub(crate) const PERMISSION_UI_WINDOW_AUTOSTART: &str = "ui.window.autostart";
/// 窗口内容为 https 白名单网页（`content.kind = "web_allowlist"`）。
pub(crate) const PERMISSION_UI_WINDOW_WEB: &str = "ui.window.web";
/// 窗口内容为任意公网 https 网页（`content.kind = "web_any"`，敏感）。
pub(crate) const PERMISSION_UI_WINDOW_WEB_ANY: &str = "ui.window.web_any";

/// 插件编辑器把修改写回用户文件。授权只记录在被 `mode=readwrite` 编辑器引用的 workspace 上。
pub(crate) const PERMISSION_EDITOR_WRITE_DOCUMENT: &str = "editor.write_document";

/// 插件界面代用户发一轮 Agent（旧方法，保留兼容）。
pub(crate) const PERMISSION_AGENT_TRIGGER: &str = "agent.trigger";
/// 插件界面发起、查看、停止 Agent Lite 轮次（Q459 契约 §1）。
pub(crate) const PERMISSION_AGENT_LITE: &str = "agent.lite";
/// 读当月额度余额。
pub(crate) const PERMISSION_ACCOUNT_BALANCE: &str = "account.balance";
/// 读当月按模型的用量。
pub(crate) const PERMISSION_ACCOUNT_USAGE_MODELS: &str = "account.usage.models";
/// 读当月用量合计。
pub(crate) const PERMISSION_ACCOUNT_USAGE: &str = "account.usage";

/// 独立窗口相关权限。授权只记录在被 `windows[]` 引用的 workspace 上。
pub(crate) const WINDOW_PERMISSIONS: &[&str] = &[
    PERMISSION_UI_WINDOW,
    PERMISSION_UI_WINDOW_ALWAYS_ON_TOP,
    PERMISSION_UI_WINDOW_HIDE_TASKBAR,
    PERMISSION_UI_WINDOW_TRANSPARENT,
    PERMISSION_UI_WINDOW_POSITION,
    PERMISSION_UI_WINDOW_AUTOSTART,
    PERMISSION_UI_WINDOW_WEB,
    PERMISSION_UI_WINDOW_WEB_ANY,
];

/// Workspace 授权删除和写入必须复用同一清单，避免升级后残留旧授权。
pub(crate) const WORKSPACE_SCOPED_PERMISSIONS: &[&str] = &[
    "ui.workspace",
    "agent.events",
    "agent.context",
    "storage.kv",
    "storage.blob",
    "files.dialog",
    "runtime.ai",
    "ui.open_external",
    PERMISSION_AGENT_TRIGGER,
    "agent.capture",
    PERMISSION_AGENT_LITE,
    PERMISSION_ACCOUNT_BALANCE,
    PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_ACCOUNT_USAGE,
    PERMISSION_UI_WINDOW,
    PERMISSION_UI_WINDOW_ALWAYS_ON_TOP,
    PERMISSION_UI_WINDOW_HIDE_TASKBAR,
    PERMISSION_UI_WINDOW_TRANSPARENT,
    PERMISSION_UI_WINDOW_POSITION,
    PERMISSION_UI_WINDOW_AUTOSTART,
    PERMISSION_UI_WINDOW_WEB,
    PERMISSION_EDITOR_WRITE_DOCUMENT,
    PERMISSION_UI_WINDOW_WEB_ANY,
];

pub(crate) fn is_window_permission(permission: &str) -> bool {
    WINDOW_PERMISSIONS.contains(&permission)
}

/// 窗口权限只授予给窗口的锚点 workspace（普通窗口即它加载的 workspace，网页窗口即
/// `workspace` 字段）；写回权限只授予给可读写编辑器加载的 workspace；其余权限按全部
/// workspace 记录。
pub(super) fn records_on_workspace(
    manifest: &PluginManifest,
    permission: &str,
    workspace_id: &str,
) -> bool {
    let contributions = manifest.contributions.as_ref();
    if permission == PERMISSION_EDITOR_WRITE_DOCUMENT {
        return contributions.is_some_and(|value| {
            value.editors.iter().any(|editor| {
                editor.mode == PluginEditorMode::Readwrite && editor.workspace == workspace_id
            })
        });
    }
    !is_window_permission(permission)
        || contributions.is_some_and(|value| {
            value
                .windows
                .iter()
                .any(|window| window.content().anchor_workspace() == workspace_id)
        })
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub struct PluginWorkspacePermissionGrant {
    pub permission: String,
    pub granted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
pub struct PluginWorkspacePermissionState {
    pub workspace_id: String,
    pub permission: String,
    pub granted: bool,
    /// 用户明确选择不授予（设置里撤销，或安装时取消了缺省勾上的窗口外观项）；界面据此不再预勾。
    /// `default` 让旧快照（回滚用）缺这一项时按未拒绝读入。
    #[serde(default)]
    pub declined: bool,
}

pub(crate) fn is_workspace_scoped_permission(permission: &str) -> bool {
    WORKSPACE_SCOPED_PERMISSIONS.contains(&permission)
}

impl PluginRegistry {
    #[cfg(test)]
    pub fn replace_workspace_permissions(
        &self,
        manifest: &PluginManifest,
        granted_optional_permissions: Option<&[String]>,
    ) -> rusqlite::Result<()> {
        use super::registry_permissions_tx::replace_workspace_permissions_tx as replace;
        let conn = open_user_db(&self.user_root())?;
        crate::storage::db::busy::immediate_with_retry(&conn, |tx| {
            replace(tx, manifest, granted_optional_permissions)
        })
    }

    pub fn workspace_permission_granted(
        &self,
        plugin_id: &str,
        workspace_id: &str,
        permission: &str,
    ) -> rusqlite::Result<bool> {
        with_user_db(&self.user_root(), |conn| {
            Ok(conn
                .query_row(
                    "SELECT granted FROM plugin_permission WHERE plugin_id=?1 \
                     AND permission=?2 AND scope_id=?3",
                    params![plugin_id, permission, workspace_id],
                    |row| row.get::<_, i64>(0),
                )
                .optional()?
                .unwrap_or(0)
                != 0)
        })
    }

    pub fn list_workspace_permissions(
        &self,
        plugin_id: &str,
        workspace_id: &str,
    ) -> rusqlite::Result<Vec<PluginWorkspacePermissionGrant>> {
        with_user_db(&self.user_root(), |conn| {
            let mut stmt = conn.prepare(
                "SELECT permission, granted FROM plugin_permission \
                 WHERE plugin_id=?1 AND scope_id=?2 ORDER BY permission",
            )?;
            let rows = stmt.query_map(params![plugin_id, workspace_id], |row| {
                Ok(PluginWorkspacePermissionGrant {
                    permission: row.get(0)?,
                    granted: row.get::<_, i64>(1)? != 0,
                })
            })?;
            rows.collect()
        })
    }

    pub fn restore_workspace_permission_states(
        &self,
        plugin_id: &str,
        states: &[PluginWorkspacePermissionState],
    ) -> rusqlite::Result<()> {
        let mut conn = open_user_db(&self.user_root())?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM plugin_permission WHERE plugin_id=?1",
            [plugin_id],
        )?;
        let now = chrono::Utc::now().timestamp();
        for state in states {
            tx.execute(
                super::registry_permissions_tx::INSERT_WORKSPACE_PERMISSION,
                params![
                    plugin_id,
                    state.permission,
                    state.workspace_id,
                    state.granted,
                    state.declined,
                    now
                ],
            )?;
        }
        tx.commit()
    }

    pub fn set_optional_workspace_permission(
        &self,
        plugin_id: &str,
        workspace_id: &str,
        permission: &str,
        granted: bool,
    ) -> rusqlite::Result<bool> {
        let Some(record) = self.get(plugin_id)? else {
            return Ok(false);
        };
        if !record
            .manifest
            .effective_workspaces()
            .iter()
            .any(|workspace| workspace.id == workspace_id)
            || !optional_workspace_permission(&record.manifest, permission)
            || !is_workspace_scoped_permission(permission)
        {
            return Ok(false);
        }
        let conn = open_user_db(&self.user_root())?;
        // 撤销即用户明确拒绝，留标记；再授予清掉。
        let changed = conn.execute(
            "UPDATE plugin_permission SET granted=?4, declined=?5, granted_at=?6 \
             WHERE plugin_id=?1 AND permission=?2 AND scope_id=?3",
            params![
                plugin_id,
                permission,
                workspace_id,
                granted,
                !granted,
                chrono::Utc::now().timestamp()
            ],
        )?;
        Ok(changed > 0)
    }
}

pub(super) fn optional_workspace_permission(manifest: &PluginManifest, permission: &str) -> bool {
    let mut declared = false;
    for request in &manifest.requested_permissions {
        if request.permission == permission {
            declared = true;
            if !request.optional {
                return false;
            }
        }
    }
    declared
}

fn workspace_permission_states_with_conn(
    conn: &rusqlite::Connection,
    plugin_id: &str,
) -> rusqlite::Result<Vec<PluginWorkspacePermissionState>> {
    let mut stmt = conn.prepare(
        "SELECT scope_id, permission, granted, declined FROM plugin_permission \
         WHERE plugin_id=?1 ORDER BY scope_id, permission",
    )?;
    let rows = stmt.query_map([plugin_id], |row| {
        Ok(PluginWorkspacePermissionState {
            workspace_id: row.get(0)?,
            permission: row.get(1)?,
            granted: row.get::<_, i64>(2)? != 0,
            declined: row.get::<_, i64>(3)? != 0,
        })
    })?;
    rows.collect()
}

pub(super) fn populate_workspace_permissions(
    conn: &rusqlite::Connection,
    record: &mut PluginRecord,
) -> rusqlite::Result<()> {
    record.workspace_permissions = workspace_permission_states_with_conn(conn, &record.plugin_id)?;
    record.granted_permissions = record
        .workspace_permissions
        .iter()
        .filter(|state| state.granted)
        .map(|state| state.permission.clone())
        .collect();
    record.granted_permissions.sort();
    record.granted_permissions.dedup();
    Ok(())
}
