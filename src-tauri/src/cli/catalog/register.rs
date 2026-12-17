//! 一键安装后的登记（§A3、§2.3 第 3 步）：`source` 不改（新条目是 `manual`，扫描来的保留 `scanned`），
//! 只写 `catalog_id`、`enabled`，用途说明为空时补目录的预置用途。
//!
//! 读改写走 [`service::mutate`]（同一把写锁、写后同步 shim 并广播 `cli_catalog_changed`）。

use super::super::codes::CliResult;
use super::super::events;
use super::super::service::{self, Notify};
use super::super::store;
use super::super::types::CliToolEntry;
use super::types::CliCatalogEntry;
use std::path::Path;

/// 登记表里属于这个目录条目的条目：`catalog_id` 指向它的优先，其次同名。
pub fn bound<'a>(entries: &'a [CliToolEntry], entry: &CliCatalogEntry) -> Option<&'a CliToolEntry> {
    entries
        .iter()
        .find(|tool| tool.catalog_id.as_deref() == Some(entry.id.as_str()))
        .or_else(|| entries.iter().find(|tool| tool.name == entry.bin))
}

/// 把条目和目录条目绑上，并设启用状态。
pub fn apply_binding(tool: &mut CliToolEntry, entry: &CliCatalogEntry, enabled: bool) {
    tool.catalog_id = Some(entry.id.clone());
    tool.enabled = enabled;
    if tool.summary.trim().is_empty() {
        tool.summary = entry.preset_summary.clone();
    }
}

pub async fn bind(
    user_root: &Path,
    entry: &CliCatalogEntry,
    enabled: bool,
    notify: &impl Notify,
) -> CliResult<CliToolEntry> {
    let name = entry.bin.as_str();
    let entries = service::mutate(user_root, notify, |entries| {
        apply_binding(store::find_mut(entries, name)?, entry, enabled);
        Ok(events::payload(name, 0, 1, 0))
    })
    .await?;
    store::find_mut(&mut entries.clone(), name).map(|tool| tool.clone())
}
