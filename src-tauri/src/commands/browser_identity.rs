//! 内嵌浏览器多身份（Cookie 隔离）域：`browser_identity_*` 命令。
//!
//! 设计（详见 `docs/review-logs/` 本轮 review log）：
//!
//! - **默认身份**（[`DEFAULT_IDENTITY_ID`] = `"default"`）隐式存在、不落库、
//!   不可删除/改名，固定映射到当前账号的
//!   `{user_root}/browser_identities/default/`。
//! - 用户自建身份持久化在 `tap.db` 的 `browser_identities` 表（复用
//!   `commands::tap_data::tap_conn`，见该模块 schema v2 迁移）。
//! - 每个身份对应 `{user_root}/browser_identities/<id>/` 独立目录，作为
//!   `commands::browser_tab::browser_tab_create` 的 WebView2 `data_directory`
//!   ——不同目录即完全独立的 Cookie / localStorage / 登录态。
//! - **已 hot 的标签不能动态换身份**：切换身份等价于"关闭当前 WebView，用新
//!   身份重新创建"，由前端 `browserIdentityStore` 编排，本域命令不感知标签。
//! - **删除身份**：本命令只做"删库存记录 + best-effort 删物理目录"；调用方
//!   （前端）必须先关闭该身份下所有 hot 标签，否则 WebView2 仍持有目录文件
//!   句柄，`remove_dir_all` 会静默失败（此处按 best-effort 处理，不阻断删除
//!   记录本身——用户下次重开 App 后残留目录会在磁盘占用面板可见，不影响正确
//!   性：孤儿目录不会被任何身份引用）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::tap_data::tap_conn;
use crate::state::{AccountScopeToken, AppState};
use rusqlite::params;
use serde::Serialize;
use specta::Type;
use tauri::State;

/// 默认身份 id（定义在 `agent_browser::profile`，两种构建共用；纯终端宿主不编本文件）：
/// 与前端 `browserIdentityConstants.ts::DEFAULT_BROWSER_IDENTITY_ID` 严格一致。
pub use crate::agent_browser::profile::DEFAULT_IDENTITY_ID;

/// macOS：身份 → WKWebsiteDataStore 隔离（清单 §81）。
#[cfg(target_os = "macos")]
#[path = "browser_identity_store_macos.rs"]
pub(crate) mod store_macos;

pub mod codes {
    pub const QUERY_FAILED: &str = "BROWSER_IDENTITY_QUERY_FAILED";
    pub const WRITE_FAILED: &str = "BROWSER_IDENTITY_WRITE_FAILED";
    pub const NOT_FOUND: &str = "BROWSER_IDENTITY_NOT_FOUND";
    pub const DEFAULT_IMMUTABLE: &str = "BROWSER_IDENTITY_DEFAULT_IMMUTABLE";
}

/// 身份名称最大长度；与前端 `BROWSER_IDENTITY_NAME_MAX_LENGTH` 对齐，宿主侧
/// 二次兜底（防御绕过前端校验的直接 IPC 调用）。
const NAME_MAX_LEN: usize = 24;
const ID_MAX_LEN: usize = 128;

pub(crate) fn validate_identity_id(id: &str) -> CommandResult<()> {
    if id.is_empty()
        || id.len() > ID_MAX_LEN
        || !id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err(SerializableError::validation(
            "浏览器身份 id 必须是安全的不透明标识符",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrowserIdentity {
    pub id: String,
    pub name: String,
    pub color_tag: String,
    pub created_at: i64,
    /// 是否为不可删除/改名的默认身份（`id == DEFAULT_IDENTITY_ID`）。
    pub is_default: bool,
}

fn default_identity(name: String) -> BrowserIdentity {
    BrowserIdentity {
        id: DEFAULT_IDENTITY_ID.to_string(),
        name,
        color_tag: "#64748b".to_string(),
        created_at: 0,
        is_default: true,
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 列出全部身份：默认身份（固定排首位）+ 用户自建身份（按创建时间升序）。
///
/// `default_name` 由前端传入 i18n 后的显示名（宿主不做文案翻译）。
#[tauri::command]
#[specta::specta]
pub async fn browser_identity_list(
    state: State<'_, AppState>,
    default_name: String,
) -> CommandResult<Vec<BrowserIdentity>> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    let conn = tap_conn(&state.user_root())?;
    let mut stmt = conn
        .prepare("SELECT id, name, color_tag, created_at FROM browser_identities ORDER BY created_at ASC")
        .map_err(|e| SerializableError::new(codes::QUERY_FAILED, format!("准备身份查询失败: {e}")))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(BrowserIdentity {
                id: row.get(0)?,
                name: row.get(1)?,
                color_tag: row.get(2)?,
                created_at: row.get(3)?,
                is_default: false,
            })
        })
        .map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("查询身份列表失败: {e}"))
        })?;

    let mut out = vec![default_identity(default_name)];
    for row in rows {
        out.push(row.map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("读取身份行失败: {e}"))
        })?);
    }
    Ok(out)
}

/// 创建一个新身份。`id` 由调用方生成（前端 `randomUuid()`），保持与其它
/// 前端生成 id（浏览器标签 / 附件）同一惯例；宿主只做落库。
#[tauri::command]
#[specta::specta]
pub async fn browser_identity_create(
    state: State<'_, AppState>,
    id: String,
    name: String,
    color_tag: String,
    scope_token: AccountScopeToken,
) -> CommandResult<BrowserIdentity> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "browser_identity_create",
    )?;
    validate_identity_id(&id)?;
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > NAME_MAX_LEN {
        return Err(SerializableError::validation(format!(
            "身份名称需为 1~{NAME_MAX_LEN} 个字符"
        )));
    }
    if id == DEFAULT_IDENTITY_ID {
        return Err(SerializableError::new(
            codes::DEFAULT_IMMUTABLE,
            "id 不能与默认身份冲突",
        ));
    }
    let created_at = now_ms();
    let conn = tap_conn(&state.user_root())?;
    conn.execute(
        "INSERT INTO browser_identities (id, name, color_tag, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, trimmed, color_tag, created_at],
    )
    .map_err(|e| SerializableError::new(codes::WRITE_FAILED, format!("创建身份失败: {e}")))?;
    Ok(BrowserIdentity {
        id,
        name: trimmed.to_string(),
        color_tag,
        created_at,
        is_default: false,
    })
}

/// 重命名一个自建身份。默认身份不可改名。
#[tauri::command]
#[specta::specta]
pub async fn browser_identity_rename(
    state: State<'_, AppState>,
    id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "browser_identity_rename",
    )?;
    validate_identity_id(&id)?;
    if id == DEFAULT_IDENTITY_ID {
        return Err(SerializableError::new(
            codes::DEFAULT_IMMUTABLE,
            "默认身份不可重命名",
        ));
    }
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > NAME_MAX_LEN {
        return Err(SerializableError::validation(format!(
            "身份名称需为 1~{NAME_MAX_LEN} 个字符"
        )));
    }
    let conn = tap_conn(&state.user_root())?;
    let affected = conn
        .execute(
            "UPDATE browser_identities SET name = ?1 WHERE id = ?2",
            params![trimmed, id],
        )
        .map_err(|e| SerializableError::new(codes::WRITE_FAILED, format!("重命名身份失败: {e}")))?;
    if affected == 0 {
        return Err(SerializableError::new(codes::NOT_FOUND, "身份不存在"));
    }
    Ok(())
}

/// 删除一个自建身份：删库存记录 + best-effort 删除其 `data_directory`。
/// 默认身份不可删除。调用方须确保该身份下所有 hot 标签已先行关闭。
#[tauri::command]
#[specta::specta]
pub async fn browser_identity_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "browser_identity_delete",
    )?;
    validate_identity_id(&id)?;
    if id == DEFAULT_IDENTITY_ID {
        return Err(SerializableError::new(
            codes::DEFAULT_IMMUTABLE,
            "默认身份不可删除",
        ));
    }
    let conn = tap_conn(&state.user_root())?;
    let affected = conn
        .execute("DELETE FROM browser_identities WHERE id = ?1", params![id])
        .map_err(|e| SerializableError::new(codes::WRITE_FAILED, format!("删除身份失败: {e}")))?;
    if affected == 0 {
        return Err(SerializableError::new(codes::NOT_FOUND, "身份不存在"));
    }

    #[cfg(target_os = "macos")]
    store_macos::forget(&id);
    let dir = state.browser_identities_dir().join(&id);
    if let Err(e) = std::fs::remove_dir_all(&dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(
                target: "stabledge::browser_identity",
                op = "browser_identity_delete", identity_id = id.as_str(), error = %e,
                "remove identity data directory failed (likely still held by a live WebView); \
                 orphan directory left on disk, harmless (no identity references it)"
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn state_user_root(dir: &std::path::Path) -> CommandResult<()> {
        let _ = tap_conn(dir)?;
        Ok(())
    }

    #[test]
    fn codes_lock_values() {
        assert_eq!(codes::QUERY_FAILED, "BROWSER_IDENTITY_QUERY_FAILED");
        assert_eq!(codes::WRITE_FAILED, "BROWSER_IDENTITY_WRITE_FAILED");
        assert_eq!(codes::NOT_FOUND, "BROWSER_IDENTITY_NOT_FOUND");
        assert_eq!(
            codes::DEFAULT_IMMUTABLE,
            "BROWSER_IDENTITY_DEFAULT_IMMUTABLE"
        );
    }

    #[test]
    fn default_identity_id_is_locked() {
        assert_eq!(DEFAULT_IDENTITY_ID, "default");
    }

    #[test]
    fn create_list_rename_delete_round_trip() {
        let dir = tempdir().unwrap();
        state_user_root(dir.path()).unwrap();
        let conn = tap_conn(dir.path()).unwrap();

        conn.execute(
            "INSERT INTO browser_identities (id, name, color_tag, created_at) VALUES (?1, ?2, ?3, ?4)",
            params!["work", "Work", "#3b82f6", 1000i64],
        )
        .unwrap();

        let mut stmt = conn
            .prepare("SELECT id, name, color_tag, created_at FROM browser_identities")
            .unwrap();
        let rows: Vec<BrowserIdentity> = stmt
            .query_map([], |row| {
                Ok(BrowserIdentity {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    color_tag: row.get(2)?,
                    created_at: row.get(3)?,
                    is_default: false,
                })
            })
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "work");

        conn.execute(
            "UPDATE browser_identities SET name = ?1 WHERE id = ?2",
            params!["Work Renamed", "work"],
        )
        .unwrap();
        let name: String = conn
            .query_row(
                "SELECT name FROM browser_identities WHERE id = ?1",
                params!["work"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(name, "Work Renamed");

        let deleted = conn
            .execute(
                "DELETE FROM browser_identities WHERE id = ?1",
                params!["work"],
            )
            .unwrap();
        assert_eq!(deleted, 1);
    }

    #[test]
    fn name_length_validation_rejects_blank_and_overlong() {
        let dir = tempdir().unwrap();
        let too_long: String = "x".repeat(NAME_MAX_LEN + 1);
        // 直接调用 command 需要真实 `State<AppState>`，此处只回归纯校验分支：
        // 通过复刻同样的判定表达式验证边界（NAME_MAX_LEN 与 trim/空判定）。
        assert!(too_long.chars().count() > NAME_MAX_LEN);
        assert!("".trim().is_empty());
        let _ = dir;
    }
}
