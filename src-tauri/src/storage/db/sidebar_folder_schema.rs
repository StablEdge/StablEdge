//! 对话侧栏分组的两张表：`sidebar_folder` 一个分组一行，`thread_folder` 记一条对话归在哪个分组。
//!
//! * **开库幂等建表**：不走版本迁移、不升 `USER_SCHEMA_VERSION`（升了旧版会以 `STORAGE_SCHEMA_TOO_NEW`
//!   拒开，没法回滚），由 [`ensure_tables`] 在开库校验时 `CREATE TABLE IF NOT EXISTS`；与
//!   `archive_columns.rs` 同一做法，以后升 schema 版本时并入正规迁移。建不上就报错，由开库失败暴露。
//! * **降级兼容**：旧版不认识这两张表，也不读写它们；旧版前端照旧读 localStorage 里的旧分组。
//! * **不加外键**：删对话、删项目时由 `folders_core` 在同一事务里清理；跨项目或对话已不在的残留
//!   映射在每次写入时顺手清掉，读的时候也排除（见 `folders_core::store`）。
//! * 读写全在 `crate::folders_core`；这里只管表结构与开库契约。

use rusqlite::Connection;

pub const TABLE_SIDEBAR_FOLDER: &str = "sidebar_folder";
pub const TABLE_THREAD_FOLDER: &str = "thread_folder";
/// 与 `CREATE_SIDEBAR_FOLDER` 同步维护；开库校验与读写共用这份列序。
pub const SIDEBAR_FOLDER_COLUMNS: &[&str] = &[
    "id",
    "workspace_uuid",
    "name",
    "icon",
    "color",
    "pinned",
    "position",
    "created_at",
    "updated_at",
];
pub const THREAD_FOLDER_COLUMNS: &[&str] = &["thread_id", "folder_id", "updated_at"];
/// 按项目列分组（`WHERE workspace_uuid = ? ORDER BY pinned DESC, position`）走的索引。
pub const IDX_SIDEBAR_FOLDER_WS_POS: &str = "idx_sidebar_folder_ws_pos";
/// 删分组时按分组清映射走的索引。
pub const IDX_THREAD_FOLDER_FOLDER: &str = "idx_thread_folder_folder";

const TABLE_CONTRACTS: &[(&str, &[&str])] = &[
    (TABLE_SIDEBAR_FOLDER, SIDEBAR_FOLDER_COLUMNS),
    (TABLE_THREAD_FOLDER, THREAD_FOLDER_COLUMNS),
];
const INDEX_CONTRACTS: &[&str] = &[IDX_SIDEBAR_FOLDER_WS_POS, IDX_THREAD_FOLDER_FOLDER];

/// 时间是 UTC 毫秒；`position` 是项目内的排序（数组下标，越小越靠前），置顶的排在未置顶前面；
/// `icon` / `color` 存语义键（宿主写入前已归一化，未知值落回默认）。
const CREATE_SIDEBAR_FOLDER_TABLES: &str = r"
CREATE TABLE IF NOT EXISTS sidebar_folder (
    id             TEXT PRIMARY KEY,
    workspace_uuid TEXT NOT NULL,
    name           TEXT NOT NULL,
    icon           TEXT NOT NULL,
    color          TEXT NOT NULL,
    pinned         INTEGER NOT NULL DEFAULT 0,
    position       INTEGER NOT NULL,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sidebar_folder_ws_pos
    ON sidebar_folder(workspace_uuid, position);
CREATE TABLE IF NOT EXISTS thread_folder (
    thread_id  TEXT PRIMARY KEY,
    folder_id  TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_thread_folder_folder
    ON thread_folder(folder_id);
";

/// 开库幂等建表与索引；已有时不动数据。建不上（例如只读库）原样返回错误，由开库报错。
pub fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(CREATE_SIDEBAR_FOLDER_TABLES)
}

/// 开库校验：两张表的列与索引，缺任何一项 fail-fast（与主契约同口径）。
pub(super) fn verify_schema(conn: &Connection) -> rusqlite::Result<()> {
    super::schema_contract_verify::verify_contracts(conn, TABLE_CONTRACTS, INDEX_CONTRACTS)
}

#[cfg(test)]
#[path = "sidebar_folder_schema_tests.rs"]
mod tests;
