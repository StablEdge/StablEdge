//! 工作区行的增改查与排序。

use super::*;

/// v9：workspace 新列存在且旧行默认 kind='local'。
#[test]
fn workspace_kind_defaults_to_local() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
         VALUES ('legacy', '/tmp/x', 'x', 't', 't')",
        [],
    )
    .unwrap();
    let got = workspace_get(&conn, "legacy").unwrap().expect("exists");
    assert_eq!(
        got.kind,
        crate::storage::db::constants::WORKSPACE_KIND_LOCAL
    );
    assert!(got.ssh_profile_id.is_none());
}

/// 历史行里的 `\\?\` verbatim 前缀读出时剥掉，前端拿到的是普通盘符路径。
#[cfg(target_os = "windows")]
#[test]
fn workspace_path_drops_verbatim_prefix_on_read() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
         VALUES ('verbatim', '\\\\?\\D:\\产品介绍', 'p', 't', 't')",
        [],
    )
    .unwrap();
    let got = workspace_get(&conn, "verbatim").unwrap().expect("exists");
    assert_eq!(got.path, std::path::PathBuf::from(r"D:\产品介绍"));
}

/// 远程工作区 kind / ssh_profile_id 可写可读。
#[test]
fn workspace_remote_roundtrip() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let mut row = mk_row("remote1", dir.path());
    row.kind = crate::storage::db::constants::WORKSPACE_KIND_SSH.to_string();
    row.ssh_profile_id = Some("profile-1".to_string());
    workspace_upsert(&conn, &row).unwrap();
    let got = workspace_get(&conn, "remote1").unwrap().expect("exists");
    assert_eq!(got.kind, crate::storage::db::constants::WORKSPACE_KIND_SSH);
    assert_eq!(got.ssh_profile_id.as_deref(), Some("profile-1"));
}

#[test]
fn workspace_upsert_and_list() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &mk_row("u1", dir.path())).unwrap();
    let list = workspace_list(&conn).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].uuid, "u1");
    assert!(!list[0].is_pinned);
}

#[test]
fn workspace_rename_and_pin() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &mk_row("u1", dir.path())).unwrap();
    workspace_rename(&conn, "u1", "renamed").unwrap();
    workspace_set_pinned(&conn, "u1", true).unwrap();
    let got = workspace_get(&conn, "u1").unwrap().expect("exists");
    assert_eq!(got.name, "renamed");
    assert!(got.is_pinned);
}

/// 归档只在状态真的变化时写：再归档不改时间、再恢复不动库，不存在的 uuid 返回 false。
#[test]
fn workspace_set_archived_at_only_writes_real_changes() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &mk_row("u1", dir.path())).unwrap();
    let first = "2026-11-25T00:00:00+00:00";
    assert!(workspace_set_archived_at(&conn, "u1", Some(first)).unwrap());
    assert!(!workspace_set_archived_at(&conn, "u1", Some("2027-01-01T00:00:00+00:00")).unwrap());
    let got = workspace_get(&conn, "u1").unwrap().expect("exists");
    assert_eq!(got.archived_at.as_deref(), Some(first));
    assert!(workspace_set_archived_at(&conn, "u1", None).unwrap());
    assert!(!workspace_set_archived_at(&conn, "u1", None).unwrap());
    assert!(workspace_get(&conn, "u1")
        .unwrap()
        .unwrap()
        .archived_at
        .is_none());
    assert!(!workspace_set_archived_at(&conn, "missing", Some(first)).unwrap());
}

/// 新版 `workspace_upsert`（INSERT OR REPLACE）把行里的 `archived_at` 原样写回，刷新打开时间不丢归档。
#[test]
fn workspace_upsert_keeps_archived_at_from_the_row() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &mk_row("u1", dir.path())).unwrap();
    workspace_set_archived_at(&conn, "u1", Some("2026-11-25T00:00:00+00:00")).unwrap();
    let mut row = workspace_get(&conn, "u1").unwrap().expect("exists");
    row.last_opened_at = Utc::now().to_rfc3339();
    workspace_upsert(&conn, &row).unwrap();
    let got = workspace_get(&conn, "u1").unwrap().expect("exists");
    assert_eq!(
        got.archived_at.as_deref(),
        Some("2026-11-25T00:00:00+00:00")
    );
    assert!(workspace_list(&conn).unwrap()[0].archived_at.is_some());
}

/// v58 老库（workspace 无 sort_order 列）走正式开库升级：列补上、旧行为 NULL、仍按最近打开排序。
#[test]
fn v59_upgrade_adds_sort_order_to_existing_workspaces() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join(crate::storage::db::constants::USER_DB_FILE);
    let conn = Connection::open(&db_path).unwrap();
    migrate_user_db(&conn, 0, 58).unwrap();
    assert!(conn.prepare("SELECT sort_order FROM workspace").is_err());
    for (uuid, opened) in [("older", "2026-01-01"), ("newer", "2026-02-01")] {
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES (?1, ?2, ?1, ?3, ?3)",
            params![uuid, format!("/tmp/{uuid}"), opened],
        )
        .unwrap();
    }
    drop(conn);
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    let list = workspace_list(&conn).unwrap();
    let uuids = list.iter().map(|row| row.uuid.as_str()).collect::<Vec<_>>();
    assert_eq!(uuids, ["newer", "older"]);
    assert!(list.iter().all(|row| row.sort_order.is_none()));
}

/// 置顶项目应排在未置顶之前，即便后者 last_opened_at 更新。
#[test]
fn workspace_list_pinned_first() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &mk_row("old_pinned", dir.path())).unwrap();
    // u2 后插入 → last_opened_at 更晚，但未置顶。
    std::thread::sleep(std::time::Duration::from_millis(5));
    workspace_upsert(&conn, &mk_row("new_unpinned", dir.path())).unwrap();
    workspace_set_pinned(&conn, "old_pinned", true).unwrap();
    let list = workspace_list(&conn).unwrap();
    assert_eq!(list[0].uuid, "old_pinned", "pinned must come first");
}
