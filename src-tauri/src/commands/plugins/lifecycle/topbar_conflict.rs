//! 启用插件前的顶部栏分区冲突判定（从 `lifecycle.rs` 原样搬出）。

use super::super::registry_error;
use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::manifest::PluginTopbarSide;
use crate::state::AppState;

pub(super) fn topbar_conflicts(state: &AppState, plugin_id: &str) -> CommandResult<Vec<String>> {
    let records = state
        .plugin_manager
        .registry()
        .list()
        .map_err(registry_error)?;
    let target = records
        .iter()
        .find(|record| record.plugin_id == plugin_id)
        .ok_or_else(|| SerializableError::new("PLUGIN_NOT_FOUND", "插件不存在"))?;
    let target_sides = topbar_sides(target);
    if target_sides.is_empty() {
        return Ok(Vec::new());
    }
    Ok(records
        .iter()
        .filter(|record| record.plugin_id != plugin_id && record.status == "enabled")
        .filter(|record| topbar_sides_conflict(&target_sides, &topbar_sides(record)))
        .map(|record| record.plugin_id.clone())
        .collect())
}

fn topbar_sides(
    record: &crate::plugin::registry::PluginRecord,
) -> std::collections::HashSet<PluginTopbarSide> {
    let contributions = record.manifest.contributions.as_ref().into_iter();
    contributions
        .flat_map(|value| value.topbar_items.iter().map(|item| item.side))
        .collect()
}

fn topbar_sides_conflict(
    target: &std::collections::HashSet<PluginTopbarSide>,
    enabled: &std::collections::HashSet<PluginTopbarSide>,
) -> bool {
    target.contains(&PluginTopbarSide::Full)
        || enabled.contains(&PluginTopbarSide::Full)
        || !target.is_disjoint(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sides(values: &[PluginTopbarSide]) -> std::collections::HashSet<PluginTopbarSide> {
        values.iter().copied().collect()
    }

    #[test]
    fn topbar_regions_only_conflict_when_the_same_region_is_enabled() {
        assert!(topbar_sides_conflict(
            &sides(&[PluginTopbarSide::Center]),
            &sides(&[PluginTopbarSide::Center])
        ));
        assert!(!topbar_sides_conflict(
            &sides(&[PluginTopbarSide::Left]),
            &sides(&[PluginTopbarSide::Right])
        ));
    }

    #[test]
    fn full_topbar_conflicts_with_every_region() {
        assert!(topbar_sides_conflict(
            &sides(&[PluginTopbarSide::Full]),
            &sides(&[PluginTopbarSide::Left])
        ));
        assert!(topbar_sides_conflict(
            &sides(&[PluginTopbarSide::Right]),
            &sides(&[PluginTopbarSide::Full])
        ));
    }
}
