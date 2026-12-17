//! Q-49 判定读库用例的持锁夹具：造出「任务库忙」，以及 WAL 下「写着但没提交」的写事务。
//!
//! 任务库默认跑在 WAL 下（`store_wal`）：读不阻塞写、写也不阻塞读，另一个连接 `BEGIN EXCLUSIVE`
//! 只拿写锁，挡不住读方，造不出忙。能让读方真的拿到 `SQLITE_BUSY` 的两种手段：
//! - [`rollback_store`] + [`hold_write_lock`]：把库切回回滚日志模式，模拟切 WAL 失败的降级路径
//!   （生产上确实存在：首开时别的连接占着锁，`store_wal::switch` 只记警告，库留在原模式），
//!   再持 EXCLUSIVE 写锁，读方拿不到 SHARED；
//! - [`hold_wal_exclusive`]：库保持 WAL，持有方设 `locking_mode=EXCLUSIVE` 后开写事务，SQLite 会对
//!   库文件本身上 EXCLUSIVE 锁，别的连接连读也拿不到（与 WAL 恢复、切日志模式时独占库文件同理）。
//!   排它锁模式下 `ROLLBACK` 不放锁，只有关掉持有方连接（`drop`）才释放。
//!
//! 两种手段都要求库上没有别的打开着的连接：切出 WAL 要独占；WAL 连接打开期间一直持着库文件的
//! SHARED 锁，持有方会拿不到 EXCLUSIVE。

use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::store;
use rusqlite::Connection;
use std::path::Path;

const JOURNAL_MODE_PRAGMA: &str = "journal_mode";
const LOCKING_MODE_PRAGMA: &str = "locking_mode";
/// 回滚日志模式（SQLite 默认的 DELETE），即切 WAL 失败时库留下的模式。
pub const ROLLBACK_JOURNAL_MODE: &str = "delete";
pub const WAL_JOURNAL_MODE: &str = "wal";
const EXCLUSIVE_LOCKING_MODE: &str = "exclusive";
const BEGIN_EXCLUSIVE_SQL: &str = "BEGIN EXCLUSIVE";
const BEGIN_IMMEDIATE_SQL: &str = "BEGIN IMMEDIATE";
pub const ROLLBACK_SQL: &str = "ROLLBACK";
const REASSIGN_SQL: &str = "UPDATE issue SET assignee_thread_id = ?2 WHERE id = ?1";

fn raw(root: &Path) -> Connection {
    Connection::open(root.join(ISSUES_DB_FILE)).unwrap()
}

/// 当前日志模式（小写）。
pub fn journal_mode(conn: &Connection) -> String {
    conn.pragma_query_value(None, JOURNAL_MODE_PRAGMA, |row| row.get::<_, String>(0))
        .unwrap()
        .to_ascii_lowercase()
}

fn set_mode(conn: &Connection, pragma: &str, value: &str) -> String {
    conn.pragma_update_and_check(None, pragma, value, |row| row.get::<_, String>(0))
        .unwrap()
        .to_ascii_lowercase()
}

/// 把已建好、已迁移的任务库切回回滚日志模式。切换不改 schema cookie，之后 `store::open` 仍走
/// 已迁移的快路径（只读查模式、不再尝试切 WAL），库就停在降级模式；这里开一次确认。
pub fn rollback_store(root: &Path) {
    let conn = raw(root);
    assert_eq!(
        set_mode(&conn, JOURNAL_MODE_PRAGMA, ROLLBACK_JOURNAL_MODE),
        ROLLBACK_JOURNAL_MODE
    );
    drop(conn);
    let reopened = store::open(root).unwrap();
    assert_eq!(
        journal_mode(&reopened),
        ROLLBACK_JOURNAL_MODE,
        "降级库开库后不应被切回 WAL"
    );
}

/// 回滚日志模式下另开一个连接持 EXCLUSIVE 写锁：读方拿不到 SHARED。
pub fn hold_write_lock(root: &Path) -> Connection {
    let holder = raw(root);
    assert_eq!(journal_mode(&holder), ROLLBACK_JOURNAL_MODE);
    holder.execute_batch(BEGIN_EXCLUSIVE_SQL).unwrap();
    holder
}

/// WAL 下另开一个连接按排它锁模式开写事务：独占库文件，读方也报忙；`drop` 后释放。
pub fn hold_wal_exclusive(root: &Path) -> Connection {
    let holder = raw(root);
    assert_eq!(journal_mode(&holder), WAL_JOURNAL_MODE);
    assert_eq!(
        set_mode(&holder, LOCKING_MODE_PRAGMA, EXCLUSIVE_LOCKING_MODE),
        EXCLUSIVE_LOCKING_MODE
    );
    holder.execute_batch(BEGIN_EXCLUSIVE_SQL).unwrap();
    holder
}

/// WAL 下另开一个连接 `BEGIN IMMEDIATE`，把任务改派给 `thread` 但不提交；调用方用完执行 [`ROLLBACK_SQL`]。
pub fn pending_reassign(root: &Path, issue_id: &str, thread: &str) -> Connection {
    let writer = raw(root);
    assert_eq!(journal_mode(&writer), WAL_JOURNAL_MODE);
    writer.execute_batch(BEGIN_IMMEDIATE_SQL).unwrap();
    let updated = writer.execute(REASSIGN_SQL, [issue_id, thread]).unwrap();
    assert_eq!(updated, 1);
    writer
}
