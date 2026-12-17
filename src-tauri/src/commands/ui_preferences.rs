//! UI 偏好设置的宿主侧 command。
//!
//! 本文件是 P1-1 模板首个落地样本：
//! - 命名遵循 `<domain>_<action>`（domain = `ui_pref`）。
//! - 返回 [`CommandResult<T>`] 而非 `Result<T, String>`。
//! - 错误带稳定 `code`（见 [`codes`] 子模块）、人类可读 `message`、明确 `retryable`。
//! - 遵循 `docs/工程化落地标准.md` §2.5 "常量与魔法值硬约束"：
//!   所有 `SerializableError.code` 字面量**只**在本文件 [`codes`] 子模块中定义一次，
//!   业务函数**必须**通过 `codes::XXX` 引用，禁止旁路字面量。
//!
//! **P4-2 SQLite schema 基线**（`docs/工程化落地标准.md §5.2`）：
//!
//! 本文件是宿主目前唯一的 `rusqlite` 消费点，因此把"schema 版本号 +
//! 幂等迁移入口"也建在这里。约束：
//!
//! - `app_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)` 与 `preferences`
//!   一同建立；`app_meta['schema_version']` 是当前 SQLite schema 版本，
//!   v1 = "preferences 表存在 + app_meta 存在"。
//! - 升级路径只能新增 migration 函数（[`migrate_v0_to_v1`] 等），不允许
//!   散落 `CREATE TABLE` / `ALTER TABLE` 在业务 command 内。
//! - 所有 migration 必须**幂等**：旧库（只有 `preferences`）启动后只补
//!   `app_meta`，不破坏 / 重建已有数据；空库启动时一次性建齐两张表。
//! - [`migrate`] 单点驱动，`open_db` 顺序为 "open → migrate → 返回连接"，
//!   不允许在外部跳过 `migrate`。
//!
//! **历史记录**：P1-1 最初同文件保留过 `get_ui_preference` /
//! `set_ui_preference` / `get_all_ui_preferences` 三条 `#[deprecated]` 兼容
//! shim；P1-1b 第 6 步（2026-04-20）确认前端 `UI_PREF_*_LEGACY` 消费方全部
//! 清零后，shim、`generate_handler!` 注册、前端 `CMD.*_LEGACY` 常量已一并
//! 删除。当前本文件不再携带任何兼容层，`ui_pref_*` 是**唯一**入口。

use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard_sync;
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};
use rusqlite::{params, Connection};
use std::path::Path;
#[cfg(feature = "gui")]
use tauri::State;

/// `ui_pref` 域的 `SerializableError.code` 常量。
///
/// 与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.UI_PREF_*` 必须一一对齐。
pub mod codes {
    pub const DB_OPEN_FAILED: &str = "UI_PREF_DB_OPEN_FAILED";
    /// **已弃用**：P4-2 把"建表"折叠进 schema migration，错误来源不再
    /// 区分"初次建表"与"增量迁移"——任何 SQL 执行失败一律走
    /// [`SCHEMA_MIGRATION_FAILED`]。本常量保留是因为前端
    /// `src/platform/errorCodes.ts` 仍把它列在白名单里（外部消费者把
    /// 错误码当稳定 wire 值），删除会破坏 §2.5 的"常量只增不删"。
    #[allow(dead_code)]
    pub const SCHEMA_INIT_FAILED: &str = "UI_PREF_SCHEMA_INIT_FAILED";
    pub const SCHEMA_MIGRATION_FAILED: &str = "UI_PREF_SCHEMA_MIGRATION_FAILED";
    pub const QUERY_FAILED: &str = "UI_PREF_QUERY_FAILED";
    pub const WRITE_FAILED: &str = "UI_PREF_WRITE_FAILED";
}

/// 当前 SQLite schema 版本号。任何破坏性结构变化都需要：
///
/// 1. 写一条新 `migrate_vN_to_vN+1`；
/// 2. 在 [`migrate`] 里把它接到 `(N, N+1)` 分支；
/// 3. 同步把本常量 +1。
pub(crate) const CURRENT_SCHEMA_VERSION: u32 = 1;
pub(crate) const UI_PREFS_DB_FILE: &str = "ui_prefs.db";

const APP_META_KEY_SCHEMA_VERSION: &str = "schema_version";

fn read_schema_version(conn: &Connection) -> rusqlite::Result<u32> {
    // `app_meta` 表存在且有 `schema_version` 行 → 旧版本号；
    // `app_meta` 表不存在 → v0（pre-P4-2 旧库，可能或可能不带 `preferences` 表）。
    let table_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='app_meta'",
        [],
        |row| row.get::<_, i64>(0).map(|n| n > 0),
    )?;
    if !table_exists {
        return Ok(0);
    }
    let mut stmt = conn.prepare("SELECT value FROM app_meta WHERE key = ?1")?;
    let version: Option<String> = stmt
        .query_row([APP_META_KEY_SCHEMA_VERSION], |row| row.get::<_, String>(0))
        .ok();
    Ok(version.and_then(|s| s.parse::<u32>().ok()).unwrap_or(0))
}

fn write_schema_version(conn: &Connection, v: u32) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![APP_META_KEY_SCHEMA_VERSION, v.to_string()],
    )?;
    Ok(())
}

/// v0 (旧库 / 空库) → v1：建立 `app_meta`，补齐 `preferences`，记录版本号。
///
/// **幂等保证**：
///
/// - `CREATE TABLE IF NOT EXISTS` 同时覆盖两张表，旧库（只有 preferences）
///   不会重建已有数据；
/// - `INSERT OR REPLACE INTO app_meta` 幂等。
fn migrate_v0_to_v1(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_meta (\n             key   TEXT PRIMARY KEY,\n             value TEXT NOT NULL\n         );\n         CREATE TABLE IF NOT EXISTS preferences (\n             key   TEXT PRIMARY KEY,\n             value TEXT NOT NULL\n         );",
    )?;
    write_schema_version(conn, 1)?;
    Ok(())
}

/// 全量 migration 入口：根据当前 schema_version 顺序应用增量。
///
/// 调用方约定：[`open_db`] 内部调一次即可；外部业务路径**不**直接调本函数。
fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let current = read_schema_version(conn)?;
    if current > CURRENT_SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }

    // 显式枚举所有 hop。每条 hop 必须幂等——同一 hop 被调两次行为一致。
    if current < 1 {
        migrate_v0_to_v1(conn)?;
    }

    // 终态校验：迁移完成后 schema_version 必须等于 CURRENT_SCHEMA_VERSION，
    // 否则说明上面 hop 链漏接了某一档，立即报错——与 §5.2 "schema_version
    // 必须可读"对齐。
    let final_version = read_schema_version(conn)?;
    debug_assert_eq!(final_version, CURRENT_SCHEMA_VERSION);

    Ok(())
}

pub(crate) fn open_db(user_root: &Path) -> CommandResult<Connection> {
    let db_path = user_root.join(UI_PREFS_DB_FILE);
    let conn = Connection::open(&db_path).map_err(|e| {
        SerializableError::retryable(
            codes::DB_OPEN_FAILED,
            format!("打开 UI 偏好数据库失败: {e}"),
        )
    })?;
    conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(|e| {
            SerializableError::retryable(
                codes::DB_OPEN_FAILED,
                format!("设置 UI 偏好数据库等待失败: {e}"),
            )
        })?;
    migrate(&conn).map_err(|e| {
        // 启动失败页「只重置界面偏好」拿不到 AppState，只认这里记下的路径（首条为准）。
        crate::diag::startup_recovery::record_ui_prefs_db_path(&db_path);
        SerializableError::new(
            codes::SCHEMA_MIGRATION_FAILED,
            format!("UI 偏好 schema 迁移失败: {e}"),
        )
    })?;
    Ok(conn)
}

/// **进程内只读**单个 UI 偏好（best-effort）：供宿主其它子系统（如 agent
/// 终端默认 shell 解析，见 [`crate::terminal::settings`]）在没有 Tauri
/// `State` 的路径上复用同一张 `preferences` 表，避免 SQL / 表名字面量散落。
///
/// 与 [`ui_pref_get`] 的差异：本函数把"打开 / 查询失败"统一吞成 `None`（调用
/// 方据此回退到内置默认），不返回 `CommandResult`；命令入口仍保留显式错误。
pub(crate) fn read_preference(user_root: &Path, key: &str) -> Option<String> {
    let conn = open_db(user_root).ok()?;
    let mut stmt = conn
        .prepare("SELECT value FROM preferences WHERE key = ?1")
        .ok()?;
    stmt.query_row([key], |row| row.get::<_, String>(0)).ok()
}

/// 写入或覆盖单个 UI 偏好（两种构建都编）：[`ui_pref_set`] 与终端 `ui_locale.set`、`settings.ui_pref.set` 共用。
/// 账号写入守卫由调用方先拿。
pub(crate) fn write_preference(user_root: &Path, key: &str, value: &str) -> CommandResult<()> {
    let conn = open_db(user_root)?;
    conn.execute(
        "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
        [key, value],
    )
    .map_err(|e| SerializableError::new(codes::WRITE_FAILED, format!("写入失败: {e}")))?;
    Ok(())
}

/// `ui_pref_changed` 的字段名（`docs/events.md` §2.71）。
const UI_PREF_EVENT_FIELD_KEY: &str = "key";
const UI_PREF_EVENT_FIELD_VALUE: &str = "value";
const UI_PREF_LOG_TARGET: &str = "ui_preferences";

/// `ui_pref_changed` 的载荷：`{key, value}`（偏好表里的键和原值）。
pub(crate) fn ui_pref_changed_payload(key: &str, value: &str) -> serde_json::Value {
    serde_json::json!({ UI_PREF_EVENT_FIELD_KEY: key, UI_PREF_EVENT_FIELD_VALUE: value })
}

/// 宿主侧（终端桥）写成一项 UI 偏好后调：推 `ui_pref_changed`（`docs/events.md` §2.71）给图形版窗口与宿主内
/// 订阅方，图形版的 ui_prefs 镜像据此更新。图形版自己经 `ui_pref_set` 写的不推（前端已就地更新）。
/// 发不出去（纯终端宿主没有窗口、上下文还没注册）只记 debug，不影响已经落盘的写入。
pub(crate) fn publish_ui_pref_changed(key: &str, value: &str) {
    let payload = ui_pref_changed_payload(key, value);
    if let Err(error) = crate::host::emit(crate::ipc::constants::events::UI_PREF_CHANGED, payload) {
        tracing::debug!(target: UI_PREF_LOG_TARGET, key, %error, "ui_pref_changed not emitted");
    }
}

/// 读取单个 UI 偏好；不存在返回 `None`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn ui_pref_get(state: State<'_, AppState>, key: String) -> CommandResult<Option<String>> {
    let conn = open_db(&state.user_root())?;
    let mut stmt = conn
        .prepare("SELECT value FROM preferences WHERE key = ?1")
        .map_err(|e| SerializableError::new(codes::QUERY_FAILED, format!("查询失败: {e}")))?;
    let result = stmt.query_row([&key], |row| row.get::<_, String>(0)).ok();
    Ok(result)
}

/// 写入或覆盖单个 UI 偏好。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn ui_pref_set(
    state: State<'_, AppState>,
    key: String,
    value: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard_sync(&state, &scope_token, "ui_pref_set")?;
    write_preference(&state.user_root(), &key, &value)?;
    // 图形版改界面语言时通知终端（只认 `ui.locale`，其余键无操作）。
    crate::tui_bridge::locale::on_preference_set(&key, &value);
    // 「展开所有执行过程」同理（只认 `chat.expandProcessFolds`）。
    crate::tui_bridge::ui_prefs::on_preference_set(&key, &value);
    // 默认终端的三个键：发 `settings_changed{section: "default_shell"}`（其余键无操作）。
    crate::terminal::default_shell_core::on_preference_set(
        &key,
        crate::settings_core::SettingsInitiator::Desktop,
    );
    Ok(())
}

/// 列出全部 UI 偏好键值对。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn ui_pref_list(state: State<'_, AppState>) -> CommandResult<Vec<(String, String)>> {
    let conn = open_db(&state.user_root())?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM preferences")
        .map_err(|e| SerializableError::new(codes::QUERY_FAILED, format!("查询失败: {e}")))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| SerializableError::new(codes::QUERY_FAILED, format!("遍历失败: {e}")))?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| {
            SerializableError::new(codes::QUERY_FAILED, format!("读取行失败: {e}"))
        })?);
    }
    Ok(result)
}

#[cfg(test)]
#[path = "ui_preferences_tests.rs"]
mod tests;
