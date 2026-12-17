//! 岛形态下的浏览器工具策略（真相源：`ui_prefs.db` 的 `preferences` 表）。
//!
//! 设置页「浏览器 → Agent 用浏览器」里的「浏览器工具」一节有两档：
//! - `hybrid`（缺省）：agent 既能用自己的后台浏览器，也能只读用户正在看的系统浏览器；
//! - `user_only`：停用后台浏览器，agent 只能读用户自己的浏览器窗口。
//!
//! 只在岛形态生效——工作区形态下 agent 浏览器行为不变（那里的「用户页面」是编辑区内嵌
//! 浏览器，两者本来就并存）。
//!
//! 门禁必须落在宿主：agent 的浏览器动作从 sidecar 经 Security Gateway 进来，拿不到任何
//! 渲染进程状态，所以这里直接读前端写入的同一张偏好表（与 [`crate::terminal::settings`]
//! 同一模式）。键名与 `src/features/island/islandPrefs.ts` 一一对齐。

use crate::commands::window_form::{self, AppForm};
use std::path::Path;

/// 岛浏览器工具模式偏好键。
pub const PREF_KEY_ISLAND_BROWSER_MODE: &str = "island.browserMode";

/// 岛形态下 agent 可用的浏览器表面。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum IslandBrowserMode {
    /// 后台浏览器 + 用户浏览器（缺省）。
    #[default]
    Hybrid,
    /// 只允许读用户自己的浏览器。
    UserOnly,
}

impl IslandBrowserMode {
    fn from_pref_str(raw: &str) -> Option<Self> {
        match raw.trim() {
            "hybrid" => Some(Self::Hybrid),
            "userOnly" => Some(Self::UserOnly),
            _ => None,
        }
    }
}

/// 读取岛浏览器工具模式；读不到（无库 / 无键 / 值非法）按缺省 `Hybrid`。
pub fn read_mode(user_root: Option<&Path>) -> IslandBrowserMode {
    user_root
        .and_then(|root| {
            crate::commands::ui_preferences::read_preference(root, PREF_KEY_ISLAND_BROWSER_MODE)
        })
        .as_deref()
        .and_then(IslandBrowserMode::from_pref_str)
        .unwrap_or_default()
}

/// 形态 + 模式 → 是否停用后台浏览器（纯判定，便于单测）。
pub fn disables_background(form: AppForm, mode: IslandBrowserMode) -> bool {
    form == AppForm::Island && mode == IslandBrowserMode::UserOnly
}

/// 当下是否停用后台 agent 浏览器：岛形态 + `user_only`。
pub fn background_disabled(user_root: Option<&Path>) -> bool {
    disables_background(window_form::current(), read_mode(user_root))
}

/// 停用后台浏览器时给 agent 的可执行说明（不含动作名：调用方自己知道调了什么）。
pub fn background_disabled_message() -> String {
    "后台 agent 浏览器已停用：用户把岛的浏览器工具设成了「只用我的浏览器」。\
     请用 text / screenshot 的 target=\"user\" 只读用户正在看的浏览器页面；\
     确实需要后台浏览器时，请让用户去「设置 → 浏览器 → Agent 用浏览器」的「浏览器工具」一节改回「后台浏览器 + 我的浏览器」"
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};
    use tempfile::tempdir;

    fn write_pref(user_root: &Path, value: &str) {
        let conn = Connection::open(user_root.join("ui_prefs.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
            params![PREF_KEY_ISLAND_BROWSER_MODE, value],
        )
        .unwrap();
    }

    #[test]
    fn missing_pref_falls_back_to_hybrid() {
        let dir = tempdir().unwrap();
        assert_eq!(read_mode(None), IslandBrowserMode::Hybrid);
        assert_eq!(read_mode(Some(dir.path())), IslandBrowserMode::Hybrid);
    }

    #[test]
    fn reads_user_only_and_ignores_garbage() {
        let dir = tempdir().unwrap();
        write_pref(dir.path(), "userOnly");
        assert_eq!(read_mode(Some(dir.path())), IslandBrowserMode::UserOnly);
        write_pref(dir.path(), "whatever");
        assert_eq!(read_mode(Some(dir.path())), IslandBrowserMode::Hybrid);
    }

    #[test]
    fn only_island_plus_user_only_disables_background() {
        assert!(disables_background(
            AppForm::Island,
            IslandBrowserMode::UserOnly
        ));
        // 工作区形态不受该设置影响：那里的「用户页面」是内嵌浏览器，与后台浏览器并存。
        assert!(!disables_background(
            AppForm::Workspace,
            IslandBrowserMode::UserOnly
        ));
        assert!(!disables_background(
            AppForm::Island,
            IslandBrowserMode::Hybrid
        ));
    }

    #[test]
    fn message_points_at_the_user_target() {
        let msg = background_disabled_message();
        assert!(msg.contains("target=\"user\""));
        assert!(msg.contains("浏览器工具"));
        // 与设置页 island.browser.option.* 的 zh-CN 文案一致，用户才能照着找到选项。
        assert!(msg.contains("「只用我的浏览器」"));
        assert!(msg.contains("「后台浏览器 + 我的浏览器」"));
    }
}
