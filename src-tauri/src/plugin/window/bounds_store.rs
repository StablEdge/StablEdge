//! `remember_bounds`：按账号作用域、按 (plugin_id, window_id) 记位置与尺寸。
//!
//! 复用账号作用域的 UI 偏好库（`ui_preferences`），不新增存储目录。位置是屏幕物理坐标，
//! 尺寸是逻辑像素；恢复时由 `geometry::area_for_saved` 判断是否仍落在某块工作区内。

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::ui_preferences::{codes, open_db, read_preference};

/// 偏好键前缀：`plugin_window.bounds.<plugin_id>.<window_id>`。
const KEY_PREFIX: &str = "plugin_window.bounds.";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct SavedBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

fn key(plugin_id: &str, window_id: &str) -> String {
    format!("{KEY_PREFIX}{plugin_id}.{window_id}")
}

pub(crate) fn load(user_root: &Path, plugin_id: &str, window_id: &str) -> Option<SavedBounds> {
    let raw = read_preference(user_root, &key(plugin_id, window_id))?;
    serde_json::from_str(&raw).ok()
}

pub(crate) fn save(user_root: &Path, plugin_id: &str, window_id: &str, bounds: SavedBounds) {
    let Ok(value) = serde_json::to_string(&bounds) else {
        return;
    };
    let result = open_db(user_root).and_then(|conn| {
        conn.execute(
            "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
            [key(plugin_id, window_id), value],
        )
        .map(|_| ())
        .map_err(|error| SerializableError::internal(codes::WRITE_FAILED, error))
    });
    if let Err(error) = result {
        tracing::debug!(plugin_id, window_id, code = %error.code, "plugin window bounds not saved");
    }
}

/// 删掉插件这些窗口的位置记忆（插件卸载后用）。逐个按精确键删、不按前缀删：插件 id 自带点，
/// `a.b` 是 `a.b.c` 的前缀，`_` / `%` 又是 LIKE 通配符，按前缀删会误删别的插件的记录。
/// 键不存在不算错。
pub(crate) fn forget(user_root: &Path, plugin_id: &str, window_ids: &[&str]) -> CommandResult<()> {
    let conn = open_db(user_root)?;
    for &window_id in window_ids {
        conn.execute(
            "DELETE FROM preferences WHERE key = ?1",
            [key(plugin_id, window_id)],
        )
        .map_err(|error| SerializableError::internal(codes::WRITE_FAILED, error))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_round_trip_per_plugin_window() {
        let dir = tempfile::tempdir().unwrap();
        let bounds = SavedBounds {
            x: -1200,
            y: 40,
            width: 320,
            height: 200,
        };
        save(dir.path(), "com.example.timer", "float", bounds);
        assert_eq!(load(dir.path(), "com.example.timer", "float"), Some(bounds));
        assert_eq!(load(dir.path(), "com.example.timer", "app"), None);
    }

    fn sample() -> SavedBounds {
        SavedBounds {
            x: 10,
            y: 20,
            width: 300,
            height: 200,
        }
    }

    #[test]
    fn forget_clears_saved_bounds() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), "com.example.timer", "float", sample());
        save(dir.path(), "com.example.timer", "app", sample());
        forget(dir.path(), "com.example.timer", &["float", "app"]).unwrap();
        assert_eq!(load(dir.path(), "com.example.timer", "float"), None);
        assert_eq!(load(dir.path(), "com.example.timer", "app"), None);
    }

    #[test]
    fn forget_keeps_plugins_whose_id_extends_the_target() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), "a.b", "w", sample());
        save(dir.path(), "a.b.c", "w", sample());
        forget(dir.path(), "a.b", &["w"]).unwrap();
        assert_eq!(load(dir.path(), "a.b", "w"), None);
        assert_eq!(load(dir.path(), "a.b.c", "w"), Some(sample()));
    }

    #[test]
    fn forget_missing_keys_is_ok() {
        let dir = tempfile::tempdir().unwrap();
        assert!(forget(dir.path(), "com.example.none", &["float"]).is_ok());
        assert!(forget(dir.path(), "com.example.none", &[]).is_ok());
    }

    #[test]
    fn keys_are_namespaced() {
        assert_eq!(key("a.b", "w"), "plugin_window.bounds.a.b.w");
    }
}
