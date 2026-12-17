//! `plugin_permission.declined`：用户明确选择不授予某项可选 workspace 权限（用户 11-14 定）。
//!
//! 撤销与安装时没勾都会留下 `granted=0` 的行，分不清；重装 / 升级时安装对话框据这一列决定窗口
//! 外观项要不要预勾，不再把用户撤销过的勾回来。写入规则见 `plugin::registry_permissions_tx`。
//!
//! * **开库幂等补列**：不走版本迁移、不升 `USER_SCHEMA_VERSION`，由 [`ensure_declined_column`] 在
//!   开库校验时补齐（先查 `pragma_table_info`，IMMEDIATE 事务内复查，同进程多次开库、多连接并发
//!   开库都只加一次）。与 `thread_question_mirror.rs` 的 `card_kind` 同一做法，以后升 schema 版本时
//!   应并入正规迁移。
//! * **没有表时跳过**：`plugin_permission` 只在 v12→v13 迁移里建，更高版本起步的部分表旧库往后
//!   迁移不会再建；没有表就没有列可补，开库不应因此失败，读写插件表的 SQL 照旧报 no such table。
//! * **降级兼容**：旧版不认识这一列。它的 INSERT 不写这一列，靠 `DEFAULT 0` 照常成功；它的 SELECT
//!   按列名取，不受影响。旧版重建过的行 `declined=0`，回到「没有标记」的旧行为。

use rusqlite::{Connection, Transaction, TransactionBehavior};

pub const COLUMN_PLUGIN_PERMISSION_DECLINED: &str = "declined";
const TABLE_PLUGIN_PERMISSION: &str = "plugin_permission";
const ADD_DECLINED: &str =
    "ALTER TABLE plugin_permission ADD COLUMN declined INTEGER NOT NULL DEFAULT 0";

fn has_plugin_permission_table(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [TABLE_PLUGIN_PERMISSION],
        |row| row.get(0),
    )
}

fn has_declined_column(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('plugin_permission') WHERE name = ?1",
        [COLUMN_PLUGIN_PERMISSION_DECLINED],
        |row| row.get(0),
    )
}

/// 开库幂等补齐 `declined` 列；已有时只读不写。`plugin_permission` 表不存在时直接返回、不建表：
/// 没有列可补，开库不应因此失败（见模块注释）。表存在而补列失败时原样返回，由开库报错（补不上时
/// 读写这一列的 SQL 都会失败，不如在开库时就暴露）。
pub fn ensure_declined_column(conn: &Connection) -> rusqlite::Result<()> {
    if !has_plugin_permission_table(conn)? {
        return Ok(());
    }
    if has_declined_column(conn)? {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // 拿到写锁后复查：并发开库时另一条连接可能刚加完。
    if !has_declined_column(&tx)? {
        tx.execute_batch(ADD_DECLINED)?;
    }
    tx.commit()
}

#[cfg(test)]
#[path = "plugin_permission_declined_tests.rs"]
mod tests;
