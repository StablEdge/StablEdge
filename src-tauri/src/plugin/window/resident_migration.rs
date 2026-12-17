//! 旧版随启动设置的一次性迁移（从 `resident.rs` 拆出）：旧版「`open_on_startup` + 已授予
//! `ui.window.autostart`」的已启用插件写进窗口常驻名单（用户 11-14 定）。

use super::main_window::{self, record_windows};
use crate::plugin::manifest::PluginWindowContribution;
use crate::plugin::registry::STATUS_ENABLED;
use crate::plugin::registry_permissions::PERMISSION_UI_WINDOW_AUTOSTART;
use crate::state::AppState;

/// 迁移判定（纯）：已启用，且某个主窗口写了 `open_on_startup`、它锚定的 workspace 已授予
/// `ui.window.autostart`。不是主窗口的 `open_on_startup` 不迁（新规则下只打开主窗口）。
pub(crate) fn migrates_legacy_autostart(
    enabled: bool,
    windows: &[PluginWindowContribution],
    autostart_granted: impl Fn(&str) -> bool,
) -> bool {
    enabled
        && main_window::main_windows(windows).iter().any(|main| {
            windows
                .iter()
                .any(|window| window.id == main.window_id && window.open_on_startup)
                && autostart_granted(main.workspace_id.as_str())
        })
}

/// 把 `ids` 并进名单，保持原顺序、不重复。
pub(crate) fn merge_ids(list: &mut Vec<String>, ids: &[String]) {
    for id in ids {
        if !list.contains(id) {
            list.push(id.clone());
        }
    }
}

fn legacy_autostart_ids(state: &AppState) -> Option<Vec<String>> {
    let records = match state.plugin_manager.registry().list() {
        Ok(records) => records,
        Err(error) => {
            tracing::warn!(
                %error,
                "plugin window autostart migration skipped: registry unavailable"
            );
            return None;
        }
    };
    Some(
        records
            .iter()
            .filter(|record| {
                migrates_legacy_autostart(
                    record.status == STATUS_ENABLED,
                    record_windows(record),
                    |workspace_id| {
                        super::ops::granted(
                            state,
                            &record.plugin_id,
                            workspace_id,
                            PERMISSION_UI_WINDOW_AUTOSTART,
                        )
                    },
                )
            })
            .map(|record| record.plugin_id.clone())
            .collect(),
    )
}

/// 一次性迁移：旧版「`open_on_startup` + 已授予 `ui.window.autostart`」的已启用插件写进窗口
/// 常驻名单，用 `window_autostart_migrated` 保证每个账号只做一次。失败只记日志，下次再试。
pub(super) async fn migrate_legacy_autostart(state: &AppState) {
    if state.user_config.read().await.window_autostart_migrated {
        return;
    }
    let Some(ids) = legacy_autostart_ids(state) else {
        return;
    };
    let mut config = state.user_config.write().await;
    if config.window_autostart_migrated {
        return;
    }
    let previous = config.resident_window_plugin_ids.clone();
    merge_ids(&mut config.resident_window_plugin_ids, &ids);
    config.window_autostart_migrated = true;
    if let Err(error) = config.save(&state.user_root()) {
        config.resident_window_plugin_ids = previous;
        config.window_autostart_migrated = false;
        tracing::warn!(%error, "plugin window autostart migration save failed");
        return;
    }
    tracing::info!(
        migrated = ids.len(),
        "plugin window autostart migrated to resident list"
    );
}

#[cfg(test)]
#[path = "resident_migration_tests.rs"]
mod tests;
