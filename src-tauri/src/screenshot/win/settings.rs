//! 三项截图设置的读写：存在当前账号的 `<user_root>/ui_prefs.db`（`preferences` 表），
//! 不新增存储域。只经 `screenshot_settings_set` 写，因为改快捷键要和系统注册一起成败。

use std::path::Path;

use rusqlite::{params, OptionalExtension};

use super::constants::{
    DEFAULT_AUTO_SEND, DEFAULT_HIDE_WINDOW, DEFAULT_HOTKEY, PREF_AUTO_SEND, PREF_FALSE,
    PREF_HIDE_WINDOW, PREF_HOTKEY, PREF_MOSAIC_BRUSH, PREF_TRUE,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::ui_preferences::{codes as pref_codes, open_db};
use crate::screenshot::engine::tools::Brush;

/// 库里存着的三项（快捷键是存的原值，注册时再解析）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stored {
    pub(crate) hotkey: String,
    pub(crate) hide_window: bool,
    pub(crate) auto_send: bool,
}

fn flag(value: Option<String>, default: bool) -> bool {
    match value.as_deref() {
        Some(PREF_TRUE) => true,
        Some(PREF_FALSE) => false,
        _ => default,
    }
}

fn flag_text(value: bool) -> &'static str {
    if value {
        PREF_TRUE
    } else {
        PREF_FALSE
    }
}

/// 按库里的行拼出设置；没有的行用缺省值（快捷键没有这一行 = 默认键，有这一行且为空 = 不用）。
pub(crate) fn from_rows(
    hotkey: Option<String>,
    hide_window: Option<String>,
    auto_send: Option<String>,
) -> Stored {
    Stored {
        hotkey: hotkey.unwrap_or_else(|| DEFAULT_HOTKEY.to_owned()),
        hide_window: flag(hide_window, DEFAULT_HIDE_WINDOW),
        auto_send: flag(auto_send, DEFAULT_AUTO_SEND),
    }
}

/// 读当前账号的设置。
pub(crate) fn load(user_root: &Path) -> CommandResult<Stored> {
    let conn = open_db(user_root)?;
    let mut stmt = conn
        .prepare("SELECT value FROM preferences WHERE key = ?1")
        .map_err(|e| SerializableError::new(pref_codes::QUERY_FAILED, format!("查询失败: {e}")))?;
    let mut read = |key: &str| {
        stmt.query_row([key], |row| row.get::<_, String>(0))
            .optional()
            .map_err(|e| SerializableError::new(pref_codes::QUERY_FAILED, format!("查询失败: {e}")))
    };
    Ok(from_rows(
        read(PREF_HOTKEY)?,
        read(PREF_HIDE_WINDOW)?,
        read(PREF_AUTO_SEND)?,
    ))
}

/// 读不出来时用缺省值（快捷键触发、账号就绪这些没有调用方可报错的路径用）。
pub(crate) fn load_or_default(user_root: &Path) -> Stored {
    load(user_root).unwrap_or_else(|error| {
        tracing::warn!(code = %error.code, "screenshot settings unreadable; using defaults");
        from_rows(None, None, None)
    })
}

/// 整体写入三项（一个事务）。
pub(crate) fn save(user_root: &Path, stored: &Stored) -> CommandResult<()> {
    let mut conn = open_db(user_root)?;
    let write_failed = |e: rusqlite::Error| {
        SerializableError::new(pref_codes::WRITE_FAILED, format!("写入失败: {e}"))
    };
    let tx = conn.transaction().map_err(write_failed)?;
    for (key, value) in [
        (PREF_HOTKEY, stored.hotkey.as_str()),
        (PREF_HIDE_WINDOW, flag_text(stored.hide_window)),
        (PREF_AUTO_SEND, flag_text(stored.auto_send)),
    ] {
        tx.execute(
            "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
            params![key, value],
        )
        .map_err(write_failed)?;
    }
    tx.commit().map_err(write_failed)
}

/// 原生覆盖层记住的笔触档；没有这一行、值不认识或读不出来都用缺省档（不该为这个让截图开不了）。
pub(crate) fn load_brush(user_root: &Path) -> Brush {
    let stored = open_db(user_root)
        .map_err(|error| error.code.to_string())
        .and_then(|conn| {
            conn.query_row(
                "SELECT value FROM preferences WHERE key = ?1",
                [PREF_MOSAIC_BRUSH],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| error.to_string())
        });
    match stored {
        Ok(value) => value
            .as_deref()
            .and_then(Brush::from_pref)
            .unwrap_or_default(),
        Err(reason) => {
            tracing::debug!(%reason, "screenshot brush unreadable; using the default");
            Brush::default()
        }
    }
}

/// 写笔触档。
pub(crate) fn save_brush(user_root: &Path, brush: Brush) -> CommandResult<()> {
    let conn = open_db(user_root)?;
    conn.execute(
        "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
        params![PREF_MOSAIC_BRUSH, brush.pref()],
    )
    .map(|_| ())
    .map_err(|e| SerializableError::new(pref_codes::WRITE_FAILED, format!("写入失败: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_brush_defaults_to_medium_and_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_brush(dir.path()), Brush::Medium);
        save_brush(dir.path(), Brush::Large).unwrap();
        assert_eq!(load_brush(dir.path()), Brush::Large);
    }

    #[test]
    fn missing_rows_fall_back_to_defaults() {
        assert_eq!(
            from_rows(None, None, None),
            Stored {
                hotkey: DEFAULT_HOTKEY.to_owned(),
                hide_window: false,
                auto_send: false,
            }
        );
    }

    #[test]
    fn empty_hotkey_row_means_disabled_and_flags_parse_strictly() {
        let stored = from_rows(Some(String::new()), Some("true".into()), Some("yes".into()));
        assert_eq!(stored.hotkey, "");
        assert!(stored.hide_window);
        assert!(!stored.auto_send);
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let stored = Stored {
            hotkey: "Ctrl+Shift+X".into(),
            hide_window: true,
            auto_send: true,
        };
        save(dir.path(), &stored).unwrap();
        assert_eq!(load(dir.path()).unwrap(), stored);
    }
}
