//! Q-169：起点只写一次；只有 `agent.context` / `agent.events` 受约束；7c 之前的旧行原样保留、
//! 列为需重新确认，重新授予后不再标记；列表不含 `host` 面、执行 / 服务策略与已撤销的行。

use super::*;
use crate::plugin::host_permissions::{HOST_PERMISSION_NET_FETCH, PERMISSION_STORAGE_KV};
use crate::plugin_worker::grant_suspension::write_worker_permission_grant;

const PLUGIN: &str = "example.agent-grants";
const OTHER_PLUGIN: &str = "example.other";
const WORKER: &str = "main";
const SCOPE: &str = "{}";
/// 7c 之前写下的行：比任何起点都早。
const LEGACY_GRANTED_AT: i64 = 1;

fn insert_row(root: &Path, plugin_id: &str, worker_id: &str, permission: &str) {
    open_user_db(root)
        .expect("db")
        .execute(
            "INSERT INTO plugin_worker_grant (
                 plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
             ) VALUES (?1, ?2, ?3, ?4, 'sandbox', 1, ?5)",
            params![plugin_id, worker_id, permission, SCOPE, LEGACY_GRANTED_AT],
        )
        .expect("insert grant");
}

fn reconfirm_flags(root: &Path, plugin_id: Option<&str>) -> Vec<(String, bool)> {
    list_worker_permission_grants(root, plugin_id)
        .expect("list")
        .into_iter()
        .map(|grant| (grant.permission, grant.needs_reconfirm))
        .collect()
}

fn granted_at(root: &Path, permission: &str) -> i64 {
    open_user_db(root)
        .expect("db")
        .query_row(
            "SELECT granted_at FROM plugin_worker_grant
             WHERE plugin_id=?1 AND worker_id=?2 AND permission=?3",
            params![PLUGIN, WORKER, permission],
            |row| row.get(0),
        )
        .expect("granted_at")
}

#[test]
fn since_is_written_once_and_never_moves() {
    let root = tempfile::tempdir().expect("root");
    let conn = open_user_db(root.path()).expect("db");
    let first = grants_since(&conn).expect("first");
    let second = grants_since(&conn).expect("second");
    assert_eq!(first, second);
    let stored: String = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key=?1",
            [APP_META_KEY_AGENT_GRANTS_SINCE],
            |row| row.get(0),
        )
        .expect("stored");
    assert_eq!(stored, first.to_string());
}

#[test]
fn only_agent_context_and_events_are_gated() {
    let root = tempfile::tempdir().expect("root");
    let conn = open_user_db(root.path()).expect("db");
    let since = grants_since(&conn).expect("since");
    for permission in [PERMISSION_AGENT_CONTEXT, PERMISSION_AGENT_EVENTS] {
        assert!(requires_reconfirm_epoch(permission), "{permission}");
        assert_eq!(min_granted_at(&conn, permission).expect("min"), Some(since));
    }
    for permission in [PERMISSION_STORAGE_KV, HOST_PERMISSION_NET_FETCH] {
        assert!(!requires_reconfirm_epoch(permission), "{permission}");
        assert_eq!(min_granted_at(&conn, permission).expect("min"), None);
    }
}

#[test]
fn legacy_agent_grants_need_reconfirm_until_granted_again() {
    let root = tempfile::tempdir().expect("root");
    for permission in [
        PERMISSION_AGENT_CONTEXT,
        PERMISSION_AGENT_EVENTS,
        PERMISSION_STORAGE_KV,
    ] {
        insert_row(root.path(), PLUGIN, WORKER, permission);
    }
    assert_eq!(
        reconfirm_flags(root.path(), Some(PLUGIN)),
        vec![
            (PERMISSION_AGENT_CONTEXT.to_owned(), true),
            (PERMISSION_AGENT_EVENTS.to_owned(), true),
            (PERMISSION_STORAGE_KV.to_owned(), false),
        ]
    );

    write_worker_permission_grant(
        root.path(),
        PLUGIN,
        WORKER,
        PERMISSION_AGENT_CONTEXT,
        SCOPE,
        true,
    )
    .expect("grant again");
    assert_eq!(
        reconfirm_flags(root.path(), Some(PLUGIN)),
        vec![
            (PERMISSION_AGENT_CONTEXT.to_owned(), false),
            (PERMISSION_AGENT_EVENTS.to_owned(), true),
            (PERMISSION_STORAGE_KV.to_owned(), false),
        ]
    );
    // 不改数据：没重新授予的旧行原样保留。
    assert_eq!(
        granted_at(root.path(), PERMISSION_AGENT_EVENTS),
        LEGACY_GRANTED_AT
    );
    assert_eq!(
        granted_at(root.path(), PERMISSION_STORAGE_KV),
        LEGACY_GRANTED_AT
    );
}

#[test]
fn new_grant_is_never_older_than_since() {
    let root = tempfile::tempdir().expect("root");
    write_worker_permission_grant(
        root.path(),
        PLUGIN,
        WORKER,
        PERMISSION_AGENT_EVENTS,
        SCOPE,
        true,
    )
    .expect("grant");
    let since = grants_since(&open_user_db(root.path()).expect("db")).expect("since");
    assert!(granted_at(root.path(), PERMISSION_AGENT_EVENTS) >= since);
    assert_eq!(
        reconfirm_flags(root.path(), None),
        vec![(PERMISSION_AGENT_EVENTS.to_owned(), false)]
    );
}

#[test]
fn list_skips_host_policy_revoked_and_other_plugin_rows() {
    let root = tempfile::tempdir().expect("root");
    insert_row(
        root.path(),
        PLUGIN,
        HOST_WORKER_ID,
        HOST_PERMISSION_NET_FETCH,
    );
    insert_row(root.path(), PLUGIN, WORKER, EXECUTION_POLICY_PERMISSION);
    insert_row(root.path(), PLUGIN, WORKER, SERVICE_POLICY_PERMISSION);
    insert_row(root.path(), OTHER_PLUGIN, WORKER, PERMISSION_AGENT_CONTEXT);
    write_worker_permission_grant(
        root.path(),
        PLUGIN,
        WORKER,
        PERMISSION_AGENT_EVENTS,
        SCOPE,
        false,
    )
    .expect("revoke");

    assert!(reconfirm_flags(root.path(), Some(PLUGIN)).is_empty());
    assert_eq!(
        reconfirm_flags(root.path(), None),
        vec![(PERMISSION_AGENT_CONTEXT.to_owned(), true)]
    );
}
