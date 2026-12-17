//! 通用 SQLite 打开与版本化迁移（范式来自 `commands/ui_preferences.rs`）。

use super::constants::{APP_META_KEY_SCHEMA_VERSION, TABLE_APP_META};
use rusqlite::{params, Connection};

pub use super::busy::SQLITE_BUSY_TIMEOUT;
pub use super::migration_open::{open_and_migrate, open_and_migrate_timed};

/// 从 `app_meta` 读取当前 schema 版本；无表或无键时返回 0。
pub fn read_schema_version(conn: &Connection) -> rusqlite::Result<u32> {
    let table_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
        params![TABLE_APP_META],
        |row| row.get::<_, i64>(0).map(|n| n > 0),
    )?;
    if !table_exists {
        return Ok(0);
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT value FROM {TABLE_APP_META} WHERE key = ?1"
    ))?;
    let version: Option<String> = stmt
        .query_row([APP_META_KEY_SCHEMA_VERSION], |row| row.get::<_, String>(0))
        .ok();
    Ok(version.and_then(|s| s.parse::<u32>().ok()).unwrap_or(0))
}

/// 写入 `app_meta` 中的 schema 版本。
pub fn write_schema_version(conn: &Connection, version: u32) -> rusqlite::Result<()> {
    conn.execute(
        &format!("INSERT OR REPLACE INTO {TABLE_APP_META} (key, value) VALUES (?1, ?2)"),
        params![APP_META_KEY_SCHEMA_VERSION, version.to_string()],
    )?;
    Ok(())
}

/// 在一个 IMMEDIATE 事务里执行一个迁移步骤，并在同一事务里把版本号推进到 `version`。
///
/// 版本号存在普通表 `app_meta` 里，随事务一起提交或回滚：步骤中任何语句失败、或进程在
/// 中途被杀，库都停在上一个完整版本，不会留下半截 schema（0.4.4 的 v14→v15 就是这样留下
/// `output_v1_unused` 残表的）。
///
/// 事务开头已持有写锁，先在锁内重读版本号：别的连接（含别的进程）已经推进过这一步就直接
/// 跳过；两个开库方同时迁移时，后到的一方经 `busy_timeout` 排队，拿到锁后不再重做。
///
/// `apply` 内不能再开事务（SQLite 不支持嵌套 BEGIN），自带事务的步骤直接调用、不经过这里；
/// `PRAGMA foreign_keys` / `journal_mode`、`VACUUM` 这类事务内无效或报错的语句也不能放进来。
pub fn migrate_step_atomically(
    conn: &Connection,
    version: u32,
    apply: impl FnOnce(&Connection) -> rusqlite::Result<()>,
) -> rusqlite::Result<()> {
    super::busy::with_immediate(conn, |tx| {
        let conn: &Connection = tx;
        if read_schema_version(conn)? >= version {
            return Ok(());
        }
        apply(conn)?;
        write_schema_version(conn, version)
    })
}

/// `ALTER TABLE <table> ADD COLUMN <column> …` 的关键字位置（按空白切分后的下标）。
const ADD_COLUMN_KEYWORDS: [(usize, &str); 4] =
    [(0, "ALTER"), (1, "TABLE"), (3, "ADD"), (4, "COLUMN")];
const ADD_COLUMN_TABLE_TOKEN: usize = 2;
const ADD_COLUMN_NAME_TOKEN: usize = 5;

/// 把迁移 SQL 按 `;` 切成单条语句（去掉空语句）。只用于字面量、注释里都不含 `;` 的迁移常量。
pub fn split_sql_statements(batch: &str) -> Vec<&str> {
    batch
        .split(';')
        .map(str::trim)
        .filter(|statement| !statement.is_empty())
        .collect()
}

/// 解析 `ALTER TABLE <table> ADD COLUMN <column> …`，返回表名和列名；其他语句返回 `None`。
fn parse_add_column(statement: &str) -> Option<(&str, &str)> {
    let tokens: Vec<&str> = statement.split_whitespace().collect();
    let keywords_match = ADD_COLUMN_KEYWORDS.iter().all(|(index, keyword)| {
        tokens
            .get(*index)
            .is_some_and(|token| token.eq_ignore_ascii_case(keyword))
    });
    keywords_match.then_some(())?;
    Some((
        *tokens.get(ADD_COLUMN_TABLE_TOKEN)?,
        *tokens.get(ADD_COLUMN_NAME_TOKEN)?,
    ))
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name = ?2 COLLATE NOCASE",
        [table, column],
        |row| row.get(0),
    )
}

/// 逐条执行迁移 SQL，`ALTER TABLE … ADD COLUMN` 先经 `pragma_table_info` 探测，列已存在就跳过。
///
/// 0.4.4 及更早的纯 ALTER 步骤不在事务里：加了一部分列（或加完却没写上版本号）就被打断的库，
/// 重跑原 SQL 会报 "duplicate column name" 且永远过不去。跳过的只是已经按同一条语句加上的列，其余语句
/// 原样执行，按序加列，最终 schema 与整批执行原 SQL 完全一致；解析不了的语句也原样执行。
/// 调用方把它放在 [`migrate_step_atomically`] 里，与版本号同一事务。
pub fn execute_batch_skipping_existing_columns(
    conn: &Connection,
    batch: &str,
) -> rusqlite::Result<()> {
    for statement in split_sql_statements(batch) {
        if let Some((table, column)) = parse_add_column(statement) {
            if column_exists(conn, table, column)? {
                continue;
            }
        }
        conn.execute_batch(statement)?;
    }
    Ok(())
}

/// 测试用：按 0.4.4 的非事务实现只执行 `batch` 的前 `statements` 条语句（每条各自
/// autocommit），模拟在第 `statements` 条之后被打断的库。
#[cfg(test)]
pub fn execute_statement_prefix(
    conn: &Connection,
    batch: &str,
    statements: usize,
) -> rusqlite::Result<()> {
    for statement in split_sql_statements(batch).into_iter().take(statements) {
        conn.execute_batch(statement)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use tempfile::tempdir;

    fn ensure_app_meta(conn: &Connection) -> rusqlite::Result<()> {
        conn.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS {TABLE_APP_META} (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );"
        ))
    }

    #[test]
    fn read_schema_version_zero_when_missing() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = Connection::open(&path).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 0);
    }

    #[test]
    fn write_and_read_round_trip() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("test.db");
        let conn = Connection::open(&path).unwrap();
        ensure_app_meta(&conn).unwrap();
        write_schema_version(&conn, 3).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 3);
    }

    #[test]
    fn rejects_database_from_newer_application() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("future.db");
        let conn = Connection::open(&path).unwrap();
        ensure_app_meta(&conn).unwrap();
        write_schema_version(&conn, 99).unwrap();
        drop(conn);

        let error = open_and_migrate(&path, 29, |_, _| Ok(())).expect_err("must reject");
        assert!(error
            .to_string()
            .contains("newer than supported version 29"));
    }

    const STEP_BASE_VERSION: u32 = 3;
    const STEP_TARGET_VERSION: u32 = 4;
    const STEP_TABLE: &str = "step_probe";

    fn table_exists(conn: &Connection, table: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name=?1",
            [table],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn db_at_base_version(path: &Path) -> Connection {
        let conn = Connection::open(path).unwrap();
        ensure_app_meta(&conn).unwrap();
        write_schema_version(&conn, STEP_BASE_VERSION).unwrap();
        conn
    }

    /// 版本号写入与步骤 DDL 同属一个事务：步骤在写完版本号之后才失败，版本号也一起回滚。
    #[test]
    fn failed_step_rolls_back_schema_and_version_together() {
        let dir = tempdir().unwrap();
        let conn = db_at_base_version(&dir.path().join("step.db"));
        let error = migrate_step_atomically(&conn, STEP_TARGET_VERSION, |conn| {
            conn.execute_batch(&format!("CREATE TABLE {STEP_TABLE} (x INTEGER);"))?;
            write_schema_version(conn, STEP_TARGET_VERSION)?;
            conn.execute_batch("INSERT INTO step_probe_missing (x) VALUES (1);")
        })
        .expect_err("injected statement must fail");
        assert!(error.to_string().contains("no such table"), "{error}");
        assert_eq!(read_schema_version(&conn).unwrap(), STEP_BASE_VERSION);
        assert!(!table_exists(&conn, STEP_TABLE));
        assert!(
            conn.is_autocommit(),
            "failed step must not leave a transaction open"
        );

        migrate_step_atomically(&conn, STEP_TARGET_VERSION, |conn| {
            conn.execute_batch(&format!("CREATE TABLE {STEP_TABLE} (x INTEGER);"))
        })
        .unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), STEP_TARGET_VERSION);
        assert!(table_exists(&conn, STEP_TABLE));
    }

    /// 锁内重读版本号：已经推进过的步骤不再执行（另一连接先迁移完的情形）。
    #[test]
    fn step_already_applied_by_another_connection_is_skipped() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("step.db");
        let stale = db_at_base_version(&path);
        let other = Connection::open(&path).unwrap();
        write_schema_version(&other, STEP_TARGET_VERSION).unwrap();
        drop(other);

        let applied = std::cell::Cell::new(false);
        migrate_step_atomically(&stale, STEP_TARGET_VERSION, |_| {
            applied.set(true);
            Ok(())
        })
        .unwrap();
        assert!(
            !applied.get(),
            "step must be skipped once the version is reached"
        );
        assert_eq!(read_schema_version(&stale).unwrap(), STEP_TARGET_VERSION);
    }

    const ADD_COLUMNS_BATCH: &str = "
ALTER TABLE column_probe ADD COLUMN flag INTEGER NOT NULL DEFAULT 0;
alter table column_probe add column note TEXT NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS column_probe_side (x INTEGER);
";
    const CREATE_COLUMN_PROBE: &str = "CREATE TABLE column_probe (id TEXT PRIMARY KEY);";

    fn schema_sql(conn: &Connection) -> Vec<(String, Option<String>)> {
        let mut statement = conn
            .prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
            .unwrap();
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
    }

    /// 每个语句前缀已执行过的库，再跑一遍得到的 schema 与整批执行原 SQL 的库逐字一致。
    #[test]
    fn skipping_existing_columns_matches_original_batch_for_every_prefix() {
        let reference = Connection::open_in_memory().unwrap();
        reference.execute_batch(CREATE_COLUMN_PROBE).unwrap();
        reference.execute_batch(ADD_COLUMNS_BATCH).unwrap();
        let statements = split_sql_statements(ADD_COLUMNS_BATCH).len();
        for applied in 0..=statements {
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch(CREATE_COLUMN_PROBE).unwrap();
            execute_statement_prefix(&conn, ADD_COLUMNS_BATCH, applied).unwrap();
            execute_batch_skipping_existing_columns(&conn, ADD_COLUMNS_BATCH)
                .unwrap_or_else(|error| panic!("prefix {applied}: {error}"));
            assert_eq!(
                schema_sql(&conn),
                schema_sql(&reference),
                "prefix {applied}"
            );
        }
    }

    #[test]
    fn parse_add_column_only_matches_add_column_statements() {
        assert_eq!(
            parse_add_column("ALTER TABLE t ADD COLUMN c TEXT"),
            Some(("t", "c"))
        );
        assert_eq!(parse_add_column("ALTER TABLE t RENAME TO u"), None);
        assert_eq!(parse_add_column("CREATE TABLE t (c TEXT)"), None);
    }

    #[test]
    fn opened_connections_wait_for_bounded_lock_contention() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("busy.db");
        let conn = open_and_migrate(&path, 0, |_, _| Ok(())).unwrap();
        let busy_timeout_ms: i64 = conn
            .pragma_query_value(None, "busy_timeout", |row| row.get(0))
            .unwrap();
        assert_eq!(busy_timeout_ms, SQLITE_BUSY_TIMEOUT.as_millis() as i64);
    }
}
