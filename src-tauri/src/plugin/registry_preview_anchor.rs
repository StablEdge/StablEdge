//! 工作室预览在 `plugin_registry` 里的锚点行。
//!
//! 预览数据（`plugin_kv`、`plugin_blob` 等）以保留 id 落库，这些表对注册表有外键，
//! 所以预览期间需要一行同 id 的注册表记录做外键目标。锚点行恒为 `uninstalled`：
//! 所有按 `enabled` 判定的入口（宿主服务、Worker、目录、自启动）都看不到它，
//! 也就不会因为锚点存在而放开任何正式能力。
//!
//! 锚点的 `manifest_json` 只写一份不含任何声明的最小清单，不抄预览工程的清单：
//! 读注册表时宿主权限会按清单里 `worker="host"` 的声明懒初始化授权行，
//! 抄过来就会给保留 id 凭空写出 `plugin_worker_grant`。

use std::collections::BTreeMap;
use std::path::Path;

use crate::storage::db::busy::immediate_with_retry;
use crate::storage::db::user_schema::open_user_db;

use super::layout::STUDIO_PREVIEW_PLUGIN_ID;
use super::manifest::PluginManifest;
use super::registry::{upsert_record_tx, PluginRegistry, STATUS_UNINSTALLED};
use super::trust::TRUST_USER_APPROVED_UNSIGNED;

/// 锚点行的 `source` 列，便于排查时一眼认出预览残留。
pub(crate) const PREVIEW_ANCHOR_SOURCE: &str = "studio_preview";
/// 预览包不进安装目录，没有可登记的包哈希。
const PREVIEW_ANCHOR_PACKAGE_HASH: &str = "";
/// 锚点不承载任何授权。
const PREVIEW_ANCHOR_PERMISSIONS: &[String] = &[];
/// 最小清单的必填字段；只为让 `manifest_json` 能按 [`PluginManifest`] 反序列化。
const PREVIEW_ANCHOR_SCHEMA_VERSION: u32 = 3;
const PREVIEW_ANCHOR_NAME: &str = "studio-preview";
const PREVIEW_ANCHOR_VERSION: &str = "0.0.0";
const PREVIEW_ANCHOR_MINIMUM_APP_VERSION: &str = "0.0.0";
const PREVIEW_ANCHOR_PUBLISHER: &str = "StablEdge Plugin Studio";

/// 锚点行的清单：除反序列化必填字段外一律留空，不声明能力、权限、Worker 或任何贡献点。
pub(crate) fn preview_anchor_manifest() -> PluginManifest {
    PluginManifest {
        schema_version: PREVIEW_ANCHOR_SCHEMA_VERSION,
        plugin_id: STUDIO_PREVIEW_PLUGIN_ID.to_string(),
        name: PREVIEW_ANCHOR_NAME.to_string(),
        display_name: None,
        description: None,
        plugin_type: None,
        icon: None,
        i18n: None,
        version: PREVIEW_ANCHOR_VERSION.to_string(),
        entrypoint: None,
        protocol_version: None,
        minimum_app_version: PREVIEW_ANCHOR_MINIMUM_APP_VERSION.to_string(),
        capabilities: Vec::new(),
        network_domains: Vec::new(),
        resource_limits: None,
        workspaces: Vec::new(),
        agent_integration: None,
        contributions: None,
        workers: Vec::new(),
        triggers: Vec::new(),
        event_channels: Vec::new(),
        credentials: Vec::new(),
        requested_permissions: Vec::new(),
        required_services: Vec::new(),
        ai_runtime: None,
        ui: None,
        platforms: Vec::new(),
        files: BTreeMap::new(),
        publisher: PREVIEW_ANCHOR_PUBLISHER.to_string(),
        publisher_key_id: None,
        signature: None,
    }
}

/// 写入或刷新锚点行。走 `ON CONFLICT DO UPDATE` 而不是 `REPLACE`：
/// `REPLACE` 会先删旧行，在外键生效时级联删掉本次预览已写下的数据。
pub(crate) fn anchor_preview_at(user_root: &Path) -> rusqlite::Result<()> {
    let anchor = preview_anchor_manifest();
    let conn = open_user_db(user_root)?;
    immediate_with_retry(&conn, |tx| {
        upsert_record_tx(
            tx,
            &anchor,
            PREVIEW_ANCHOR_SOURCE,
            STATUS_UNINSTALLED,
            PREVIEW_ANCHOR_PACKAGE_HASH,
            PREVIEW_ANCHOR_PERMISSIONS,
            TRUST_USER_APPROVED_UNSIGNED,
            None,
        )
    })
}

/// 删除锚点行；只删保留 id 且仍是 `uninstalled` 的那一行，不存在时视为成功。
/// 返回是否真的删掉了一行。
pub(crate) fn remove_preview_anchor_at(user_root: &Path) -> rusqlite::Result<bool> {
    let conn = open_user_db(user_root)?;
    Ok(conn.execute(
        "DELETE FROM plugin_registry WHERE plugin_id=?1 AND status=?2",
        rusqlite::params![STUDIO_PREVIEW_PLUGIN_ID, STATUS_UNINSTALLED],
    )? > 0)
}

// 按账号作用域取 user_root 的便捷入口；预览链路用登记里定死的 user_root，生产代码暂不调用。
#[cfg_attr(not(test), allow(dead_code))]
impl PluginRegistry {
    pub(crate) fn anchor_preview(&self) -> rusqlite::Result<()> {
        anchor_preview_at(&self.user_root())
    }

    pub(crate) fn remove_preview_anchor(&self) -> rusqlite::Result<bool> {
        remove_preview_anchor_at(&self.user_root())
    }
}
