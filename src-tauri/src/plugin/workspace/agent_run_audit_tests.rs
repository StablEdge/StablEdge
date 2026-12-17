//! `plugin_agent_run` 的写入与修剪（用户 Q-13：保留 30 天、不限行数）：过期行不分插件、不分
//! 结果都被删；同一插件 30 天内的行不管多少一行不少；rejected 行同样保留、同样过期；修剪走
//! `created_at` 索引；同一 `run_id` 只记第一次；写失败不外抛。

use super::*;
use crate::plugin::generated_workspace_protocol::errors::PLUGIN_WORKSPACE_PERMISSION_DENIED;
use crate::plugin::purge_data::purge_plugin_storage_rows;
use crate::storage::db::open_user_db;
use crate::storage::db::plugin_agent_run_schema::IDX_PLUGIN_AGENT_RUN_CREATED;

const PLUGIN_A: &str = "com.example.a";
const PLUGIN_B: &str = "com.example.b";
const BASE_MS: i64 = 1_800_000_000_000;
/// 同一插件在保留期内写的行数；随便取一个数，只看修剪是否一行不少。
const MANY_ROWS: i64 = 64;
const COUNT_SQL: &str = "SELECT COUNT(*) FROM plugin_agent_run WHERE plugin_id = ?1";
const EXISTS_SQL: &str = "SELECT COUNT(*) > 0 FROM plugin_agent_run WHERE run_id = ?1";
const RESULT_SQL: &str = "SELECT outcome, reject_code FROM plugin_agent_run WHERE run_id = ?1";

fn row(run_id: &str, plugin_id: &str, outcome: &'static str, created_at: i64) -> AgentRunAuditRow {
    let rejected = outcome == OUTCOME_REJECTED;
    let reject_code = rejected.then_some(PLUGIN_WORKSPACE_PERMISSION_DENIED);
    AgentRunAuditRow {
        run_id: run_id.to_owned(),
        plugin_id: plugin_id.to_owned(),
        plugin_version: Some("1.0.0".to_owned()),
        workspace_id: Some("main".to_owned()),
        surface_kind: "workspace".to_owned(),
        thread_id: Some("thread-1".to_owned()),
        model_key: Some("model-1".to_owned()),
        summon: None,
        has_capture: false,
        outcome,
        reject_code,
        created_at,
    }
}

fn write(conn: &Connection, run_id: &str, plugin_id: &str, outcome: &'static str, at: i64) {
    let audit = row(run_id, plugin_id, outcome, at);
    record_and_prune(conn, &audit).expect("write audit");
}

fn count(conn: &Connection, plugin_id: &str) -> i64 {
    conn.query_row(COUNT_SQL, [plugin_id], |row| row.get(0))
        .expect("count")
}

fn exists(conn: &Connection, run_id: &str) -> bool {
    conn.query_row(EXISTS_SQL, [run_id], |row| row.get(0))
        .expect("exists")
}

fn db() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().expect("dir");
    let conn = open_user_db(dir.path()).expect("db");
    (dir, conn)
}

/// 刚好越过保留期的时刻。
fn past_retention(from_ms: i64) -> i64 {
    from_ms + AGENT_RUN_RETENTION_DAYS * MS_PER_DAY + 1
}

#[test]
fn expired_rows_of_every_plugin_and_outcome_are_pruned_on_the_next_write() {
    let (_dir, conn) = db();
    write(&conn, "old-a", PLUGIN_A, OUTCOME_ACCEPTED, BASE_MS);
    write(&conn, "old-b", PLUGIN_B, OUTCOME_REJECTED, BASE_MS);
    write(
        &conn,
        "new",
        PLUGIN_A,
        OUTCOME_ACCEPTED,
        past_retention(BASE_MS),
    );
    assert!(!exists(&conn, "old-a"));
    assert!(!exists(&conn, "old-b"), "expiry covers every plugin");
    assert!(exists(&conn, "new"));
}

/// 不限行数：同一插件保留期内写多少留多少，accepted 与 rejected 一样。
#[test]
fn rows_within_retention_are_all_kept_whatever_the_count() {
    let (_dir, conn) = db();
    for seq in 0..MANY_ROWS {
        let outcome = if seq % 2 == 0 {
            OUTCOME_ACCEPTED
        } else {
            OUTCOME_REJECTED
        };
        write(&conn, &format!("a-{seq}"), PLUGIN_A, outcome, BASE_MS + seq);
    }
    write(
        &conn,
        "b-0",
        PLUGIN_B,
        OUTCOME_ACCEPTED,
        BASE_MS + MANY_ROWS,
    );
    assert_eq!(count(&conn, PLUGIN_A), MANY_ROWS);
    assert_eq!(count(&conn, PLUGIN_B), 1);
}

#[test]
fn rejected_rows_are_kept_and_expire_like_accepted_ones() {
    let (_dir, conn) = db();
    write(&conn, "rejected", PLUGIN_A, OUTCOME_REJECTED, BASE_MS);
    let last_kept_ms = BASE_MS + AGENT_RUN_RETENTION_DAYS * MS_PER_DAY;
    write(&conn, "kept", PLUGIN_B, OUTCOME_ACCEPTED, last_kept_ms);
    let stored: (String, Option<String>) = conn
        .query_row(RESULT_SQL, ["rejected"], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .expect("rejected row");
    let expected_code = Some(PLUGIN_WORKSPACE_PERMISSION_DENIED.to_owned());
    assert_eq!(stored, (OUTCOME_REJECTED.to_owned(), expected_code));
    write(
        &conn,
        "later",
        PLUGIN_B,
        OUTCOME_ACCEPTED,
        past_retention(BASE_MS),
    );
    assert!(!exists(&conn, "rejected"));
}

/// 全表过期修剪按 `created_at` 走索引，不随行数退化成全表扫描。
#[test]
fn pruning_uses_the_created_at_index() {
    let (_dir, conn) = db();
    let plan_sql = format!("EXPLAIN QUERY PLAN {PRUNE_EXPIRED_SQL}");
    let mut statement = conn.prepare(&plan_sql).expect("plan");
    let details = statement
        .query_map([BASE_MS], |row| row.get::<_, String>(3))
        .expect("query plan")
        .collect::<rusqlite::Result<Vec<_>>>()
        .expect("details");
    let indexed = details
        .iter()
        .any(|detail| detail.contains(IDX_PLUGIN_AGENT_RUN_CREATED));
    assert!(indexed, "{details:?}");
}

#[test]
fn a_repeated_run_id_keeps_the_first_row() {
    let (_dir, conn) = db();
    write(&conn, "same", PLUGIN_A, OUTCOME_REJECTED, BASE_MS);
    write(&conn, "same", PLUGIN_A, OUTCOME_ACCEPTED, BASE_MS + 1);
    assert_eq!(count(&conn, PLUGIN_A), 1);
    let stored: (String, Option<String>) = conn
        .query_row(RESULT_SQL, ["same"], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("stored");
    assert_eq!(stored.0, OUTCOME_REJECTED);
}

/// 卸载时勾了「同时删除数据」也不删审计行：审计要能追溯已卸载插件做过什么。
#[test]
fn uninstall_purge_keeps_audit_rows() {
    let (_dir, mut conn) = db();
    write(&conn, "kept", PLUGIN_A, OUTCOME_ACCEPTED, BASE_MS);
    let purged = purge_plugin_storage_rows(&mut conn, PLUGIN_A);
    purged.expect("purge");
    assert!(exists(&conn, "kept"));
}

/// 账号目录不可用（user_root 是个文件）时写审计失败，只告警不外抛。
#[test]
fn audit_write_failures_are_swallowed() {
    let file = tempfile::NamedTempFile::new().expect("file");
    let root = file.path().to_path_buf();
    let service = PluginWorkspaceService::new(root.join("plugin"), root.join("data"), root);
    service.record_agent_run(&row("lost", PLUGIN_A, OUTCOME_ACCEPTED, BASE_MS));
}
