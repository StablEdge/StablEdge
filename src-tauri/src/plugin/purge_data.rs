use std::path::Path;

use rusqlite::Connection;

/// 「同时删除数据」要清的插件行（凭据在 [`super::purge_credentials`]）。
/// 卸载只把注册表行改成墓碑、不删，表上的 `ON DELETE CASCADE` 不会触发，所以定时任务和事件通道也得在这里显式删；
/// 收件箱排在通道前面，外键没开时也不留孤行。Worker 的运行状态与依赖解析按 `plugin_id`
/// 删全部版本（含旧版本的 ready 行），这两张表没有外键。
/// 故意不清 `plugin_agent_run` 与 `plugin_worker_audit`：审计要能追溯已卸载插件做过什么
/// （Q459 契约 §7；Worker 调用审计同口径，用户 11-16 定）。
const PURGED_PLUGIN_TABLES: [&str; 8] = [
    "plugin_agent_request",
    "plugin_blob",
    "plugin_kv",
    "plugin_event_inbox",
    "plugin_event_channel",
    "plugin_schedule",
    "plugin_worker_runtime",
    "plugin_worker_resolution",
];

/// 用 IMMEDIATE 事务：新连接第一次碰 FTS5 表（`kb_chunk_fts`）时会先读库，延迟事务里这次读
/// 开了读事务，随后升级写锁不走 `busy_timeout`，别的连接正持写锁就立刻 `database is locked`。
pub(crate) fn purge_plugin_storage_rows(
    conn: &mut Connection,
    plugin_id: &str,
) -> rusqlite::Result<()> {
    crate::storage::db::busy::with_immediate(conn, |transaction| {
        crate::plugin::installer::purge_legacy_knowledge_index(transaction, plugin_id)?;
        for table in PURGED_PLUGIN_TABLES {
            transaction.execute(
                &format!("DELETE FROM {table} WHERE plugin_id=?1"),
                [plugin_id],
            )?;
        }
        crate::thread_safety::store::registry_forget_plugin(
            transaction,
            plugin_id,
            crate::thread_safety::write::now_ms(),
        )?;
        Ok(())
    })
}

pub(crate) fn purge_plugin_data_dir(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection() -> Connection {
        let conn = Connection::open_in_memory().expect("open");
        create_schema(&conn, "CREATE TABLE kb_chunk_fts(chunk_id TEXT);");
        seed_rows(&conn);
        conn
    }

    fn create_schema(conn: &Connection, fts_ddl: &str) {
        conn.execute_batch(fts_ddl).expect("fts table");
        conn.execute_batch(
            "CREATE TABLE plugin_kv(plugin_id TEXT, workspace_id TEXT, key TEXT);
             CREATE TABLE plugin_blob(plugin_id TEXT, workspace_id TEXT, blob_id TEXT);
             CREATE TABLE plugin_agent_request(request_id TEXT, plugin_id TEXT);
             CREATE TABLE plugin_schedule(plugin_id TEXT, trigger_id TEXT);
             CREATE TABLE plugin_event_channel(plugin_id TEXT, channel_id TEXT);
             CREATE TABLE plugin_event_inbox(plugin_id TEXT, channel_id TEXT, event_id TEXT);
             CREATE TABLE plugin_worker_runtime(plugin_id TEXT, plugin_version TEXT, state TEXT);
             CREATE TABLE plugin_worker_resolution(plugin_id TEXT, plugin_version TEXT, service_id TEXT);
             CREATE TABLE plugin_worker_audit(audit_id TEXT, plugin_id TEXT);
             CREATE TABLE kb_document(plugin_id TEXT);
             CREATE TABLE kb_chunk(plugin_id TEXT, chunk_id TEXT);
             CREATE TABLE kb_edge(plugin_id TEXT);",
        )
        .expect("schema");
    }

    fn seed_rows(conn: &Connection) {
        for statement in [
            "INSERT INTO plugin_kv VALUES('demo','main','key')",
            "INSERT INTO plugin_blob VALUES('demo','main','blob')",
            "INSERT INTO plugin_agent_request VALUES('request','demo')",
            "INSERT INTO plugin_schedule VALUES('demo','tick')",
            "INSERT INTO plugin_event_channel VALUES('demo','feed')",
            "INSERT INTO plugin_event_inbox VALUES('demo','feed','event')",
            "INSERT INTO plugin_worker_runtime VALUES('demo','1.0.0','ready')",
            "INSERT INTO plugin_worker_runtime VALUES('demo','0.9.0','ready')",
            "INSERT INTO plugin_worker_resolution VALUES('demo','1.0.0','svc')",
            "INSERT INTO plugin_worker_audit VALUES('audit','demo')",
            "INSERT INTO kb_document VALUES('demo')",
            "INSERT INTO kb_chunk VALUES('demo','chunk')",
            "INSERT INTO kb_edge VALUES('demo')",
            "INSERT INTO kb_chunk_fts VALUES('chunk')",
        ] {
            conn.execute(statement, []).expect("seed");
        }
    }

    /// 回归（preview_sweep_failed: database is locked）：新连接第一次碰 FTS5 表时，xConnect 在
    /// prepare 阶段就读库；延迟事务里这次读开了读事务，随后升级写锁不走 busy_timeout，
    /// 别的连接正持写锁就立刻 BUSY。清理事务必须 IMMEDIATE 开头拿写锁，等对方提交后再做。
    #[test]
    fn purge_on_fresh_connection_waits_for_concurrent_writer() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("purge.db");
        {
            let conn = Connection::open(&path).expect("open");
            conn.pragma_update(None, "journal_mode", "wal")
                .expect("wal");
            create_schema(
                &conn,
                "CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(chunk_id);",
            );
            seed_rows(&conn);
        }
        let holder = Connection::open(&path).expect("holder");
        holder
            .execute_batch("BEGIN IMMEDIATE; INSERT INTO plugin_kv VALUES('other','main','k');")
            .expect("hold write lock");
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            holder.execute_batch("COMMIT").expect("commit");
        });
        let mut fresh = Connection::open(&path).expect("fresh");
        fresh
            .busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
            .expect("busy timeout");
        let purged = purge_plugin_storage_rows(&mut fresh, "demo");
        release.join().expect("release");
        purged.expect("purge waits for the writer instead of failing with BUSY");
        let left: i64 = fresh
            .query_row(
                "SELECT COUNT(*) FROM plugin_kv WHERE plugin_id='demo'",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(left, 0);
    }

    #[test]
    fn purge_removes_workspace_rows_and_is_idempotent() {
        let mut conn = connection();
        purge_plugin_storage_rows(&mut conn, "demo").expect("first purge");
        purge_plugin_storage_rows(&mut conn, "demo").expect("second purge");
        for table in [
            "plugin_kv",
            "plugin_blob",
            "plugin_agent_request",
            "plugin_schedule",
            "plugin_event_channel",
            "plugin_event_inbox",
            "plugin_worker_runtime",
            "plugin_worker_resolution",
            "kb_document",
            "kb_chunk",
            "kb_edge",
            "kb_chunk_fts",
        ] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .expect("count");
            assert_eq!(count, 0, "{table} should be empty");
        }
        let audits: i64 = conn
            .query_row("SELECT COUNT(*) FROM plugin_worker_audit", [], |row| {
                row.get(0)
            })
            .expect("audit count");
        assert_eq!(audits, 1, "Worker 调用审计卸载不删");
    }

    /// P1：定时任务、事件通道和收件箱只删被卸载插件的行，别的插件不受影响。
    #[test]
    fn purge_keeps_rows_of_other_plugins() {
        let mut conn = connection();
        for statement in [
            "INSERT INTO plugin_schedule VALUES('other','tick')",
            "INSERT INTO plugin_event_channel VALUES('other','feed')",
            "INSERT INTO plugin_event_inbox VALUES('other','feed','event')",
            "INSERT INTO plugin_worker_runtime VALUES('other','1.0.0','ready')",
            "INSERT INTO plugin_worker_resolution VALUES('other','1.0.0','svc')",
        ] {
            conn.execute(statement, []).expect("seed other");
        }
        purge_plugin_storage_rows(&mut conn, "demo").expect("purge");
        for table in [
            "plugin_schedule",
            "plugin_event_channel",
            "plugin_event_inbox",
            "plugin_worker_runtime",
            "plugin_worker_resolution",
        ] {
            let remaining: Vec<String> = conn
                .prepare(&format!("SELECT plugin_id FROM {table}"))
                .expect("prepare")
                .query_map([], |row| row.get(0))
                .expect("query")
                .collect::<rusqlite::Result<_>>()
                .expect("rows");
            assert_eq!(remaining, vec!["other".to_owned()], "{table}");
        }
    }

    /// 桌面对话的插件登记只去掉被卸载的插件；去空的行删掉，别的插件和解析不了的行不动。
    #[test]
    fn purge_forgets_plugin_in_thread_registry() {
        let mut conn = connection();
        crate::thread_safety::store::ensure_tables(&conn).expect("thread tables");
        for (thread_id, ids) in [
            ("mixed", r#"["demo","other"]"#),
            ("only", r#"["demo"]"#),
            ("untouched", r#"["other"]"#),
            ("broken", "not json"),
        ] {
            conn.execute(
                "INSERT INTO thread_plugin_registry VALUES(?1, ?2, 1)",
                [thread_id, ids],
            )
            .expect("seed registry");
        }
        purge_plugin_storage_rows(&mut conn, "demo").expect("purge");
        let rows: Vec<(String, String)> = conn
            .prepare("SELECT thread_id, plugin_ids FROM thread_plugin_registry ORDER BY thread_id")
            .expect("prepare")
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("query")
            .collect::<rusqlite::Result<_>>()
            .expect("rows");
        let expected = [
            ("broken", "not json"),
            ("mixed", r#"["other"]"#),
            ("untouched", r#"["other"]"#),
        ];
        let expected: Vec<(String, String)> = expected
            .iter()
            .map(|(id, ids)| ((*id).to_owned(), (*ids).to_owned()))
            .collect();
        assert_eq!(rows, expected);
    }

    #[test]
    fn missing_data_directory_is_already_purged() {
        let path = std::env::temp_dir().join(format!("stabledge-missing-{}", uuid::Uuid::new_v4()));
        purge_plugin_data_dir(&path).expect("missing path is idempotent");
    }
}
