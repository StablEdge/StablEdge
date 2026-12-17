use super::*;
use crate::storage::db::constants::WORKSPACE_KIND_LOCAL;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::{open_user_db, workspace_get, workspace_list, workspace_upsert};
use std::path::PathBuf;
use tempfile::tempdir;

fn row(uuid: &str, opened: &str, pinned: bool, sort_order: Option<i64>) -> WorkspaceRow {
    WorkspaceRow {
        uuid: uuid.into(),
        path: PathBuf::from(format!("/tmp/{uuid}")),
        name: uuid.into(),
        created_at: opened.into(),
        last_opened_at: opened.into(),
        is_pinned: pinned,
        kind: WORKSPACE_KIND_LOCAL.into(),
        ssh_profile_id: None,
        sort_order,
        archived_at: None,
    }
}

fn uuids(rows: &[WorkspaceRow]) -> Vec<&str> {
    rows.iter().map(|row| row.uuid.as_str()).collect()
}

fn owned(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_string()).collect()
}

/// 老库（v58，workspace 表无 sort_order 列）升级后列存在、旧行为 NULL；重复执行不报错。
#[test]
fn migration_adds_nullable_column_to_legacy_table() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta (key, value) VALUES ('schema_version', '58');
         CREATE TABLE workspace (
            uuid TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL,
            created_at TEXT NOT NULL, last_opened_at TEXT NOT NULL,
            is_pinned INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'local',
            ssh_profile_id TEXT);
         INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
            VALUES ('legacy', '/tmp/legacy', 'legacy', 't', 't');",
    )
    .unwrap();
    assert!(!has_sort_order_column(&conn).unwrap());
    migrate_v58_to_v59(&conn).unwrap();
    assert!(has_sort_order_column(&conn).unwrap());
    assert_eq!(read_schema_version(&conn).unwrap(), 59);
    let order: Option<i64> = conn
        .query_row(
            "SELECT sort_order FROM workspace WHERE uuid = 'legacy'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(order, None);
    migrate_v58_to_v59(&conn).unwrap();
}

/// 段内没顺序值的排最前（按最近打开降序），有顺序值的按值升序；置顶段始终在上。
#[test]
fn list_puts_unordered_first_then_manual_order_per_segment() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &row("a", "2026-01-01", false, Some(1))).unwrap();
    workspace_upsert(&conn, &row("b", "2026-01-09", false, Some(0))).unwrap();
    workspace_upsert(&conn, &row("new_old", "2026-01-02", false, None)).unwrap();
    workspace_upsert(&conn, &row("new_recent", "2026-01-05", false, None)).unwrap();
    workspace_upsert(&conn, &row("p1", "2026-01-01", true, Some(5))).unwrap();
    workspace_upsert(&conn, &row("p2", "2026-01-01", true, Some(2))).unwrap();
    let list = workspace_list(&conn).unwrap();
    assert_eq!(
        uuids(&list),
        ["p2", "p1", "new_recent", "new_old", "b", "a"]
    );
}

/// 写顺序按下标落库，不改置顶状态。
#[test]
fn set_order_writes_indexes_without_touching_pins() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &row("p", "2026-01-01", true, None)).unwrap();
    workspace_upsert(&conn, &row("x", "2026-01-02", false, None)).unwrap();
    workspace_upsert(&conn, &row("y", "2026-01-03", false, None)).unwrap();
    workspace_set_order(&conn, &owned(&["p", "x", "y"])).unwrap();
    assert_eq!(uuids(&workspace_list(&conn).unwrap()), ["p", "x", "y"]);
    let pinned = workspace_get(&conn, "p").unwrap().unwrap();
    assert!(pinned.is_pinned);
    assert_eq!(pinned.sort_order, Some(0));
    assert!(!workspace_get(&conn, "y").unwrap().unwrap().is_pinned);
}

/// 含未登记 uuid 时整体回滚；空、重复、空白、超量都按非法请求拒绝。
#[test]
fn set_order_rejects_invalid_requests_atomically() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &row("x", "2026-01-02", false, None)).unwrap();
    let unknown = workspace_set_order(&conn, &owned(&["x", "ghost"]));
    assert!(matches!(unknown, Err(WorkspaceOrderError::Invalid(_))));
    assert_eq!(workspace_get(&conn, "x").unwrap().unwrap().sort_order, None);
    for bad in [owned(&[]), owned(&["x", "x"]), owned(&[" "])] {
        assert!(matches!(
            workspace_set_order(&conn, &bad),
            Err(WorkspaceOrderError::Invalid(_))
        ));
    }
    let too_many = (0..=WORKSPACE_ORDER_MAX_ITEMS)
        .map(|index| format!("w{index}"))
        .collect::<Vec<_>>();
    assert!(matches!(
        workspace_set_order(&conn, &too_many),
        Err(WorkspaceOrderError::Invalid(_))
    ));
}

/// 段内已有顺序时放到最小值之前；段内没人拖过时保持 NULL（随最近打开）。
#[test]
fn place_at_segment_top_follows_segment_state() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    workspace_upsert(&conn, &row("a", "2026-01-01", false, Some(3))).unwrap();
    workspace_upsert(&conn, &row("b", "2026-01-01", false, Some(7))).unwrap();
    workspace_upsert(&conn, &row("fresh", "2026-01-01", false, None)).unwrap();
    workspace_upsert(&conn, &row("pin", "2026-01-01", true, None)).unwrap();
    workspace_place_at_segment_top(&conn, "fresh").unwrap();
    workspace_place_at_segment_top(&conn, "pin").unwrap();
    assert_eq!(
        workspace_get(&conn, "fresh").unwrap().unwrap().sort_order,
        Some(2)
    );
    assert_eq!(
        workspace_get(&conn, "pin").unwrap().unwrap().sort_order,
        None
    );
    assert_eq!(
        uuids(&workspace_list(&conn).unwrap()),
        ["pin", "fresh", "a", "b"]
    );
}

/// 段里有人拖过之后：新登记的项目出现在段首；换段（置顶 / 取消置顶）后落在新段段首。
#[test]
fn register_and_pin_land_at_segment_top_once_segment_is_ordered() {
    use crate::storage::workspace_ops::{
        list_workspaces, register_workspace, set_workspace_pinned,
    };
    let user_root = tempdir().unwrap();
    let dirs = (0..3).map(|_| tempdir().unwrap()).collect::<Vec<_>>();
    let register = |index: usize| {
        register_workspace(user_root.path(), dirs[index].path().to_path_buf(), None)
            .unwrap()
            .uuid
    };
    let (first, second) = (register(0), register(1));
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_set_order(&conn, &[first.clone(), second.clone()]).unwrap();
    let third = register(2);
    let listed = |root: &std::path::Path| {
        list_workspaces(root)
            .unwrap()
            .into_iter()
            .map(|row| row.uuid)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        listed(user_root.path()),
        [third.clone(), first.clone(), second.clone()]
    );
    // 重新打开已排序的项目不改变它的位置。
    register(1);
    assert_eq!(
        listed(user_root.path()),
        [third.clone(), first.clone(), second.clone()]
    );
    set_workspace_pinned(user_root.path(), &second, true).unwrap();
    set_workspace_pinned(user_root.path(), &second, false).unwrap();
    assert_eq!(listed(user_root.path()), [second, third, first]);
}

/// 有顺序值的项目永不截断；没有顺序值的普通项只补足到上限。
#[test]
fn cap_keeps_ordered_rows_and_trims_unordered_only() {
    let max = RECENT_WORKSPACES_MAX as i64;
    let mut rows = vec![row("pin", "t", true, None)];
    rows.extend((0..3).map(|i| row(&format!("legacy{i}"), "t", false, None)));
    rows.extend((0..max).map(|i| row(&format!("ordered{i}"), "t", false, Some(i))));
    cap_recent_workspaces(&mut rows);
    assert_eq!(rows.len(), 1 + RECENT_WORKSPACES_MAX);
    assert!(rows.iter().all(|r| !r.uuid.starts_with("legacy")));

    let mut few = vec![row("ordered", "t", false, Some(0))];
    few.extend((0..max).map(|i| row(&format!("legacy{i}"), "t", false, None)));
    cap_recent_workspaces(&mut few);
    assert_eq!(few.len(), RECENT_WORKSPACES_MAX);
    assert_eq!(few[0].uuid, "ordered");
}

/// 已归档项目总是返回且不占最近名额（0.4.7 项目重定位契约 §2.4）。
#[test]
fn cap_always_keeps_archived_rows_without_spending_budget() {
    let max = RECENT_WORKSPACES_MAX as i64;
    let archived = |uuid: &str, pinned: bool, order: Option<i64>| WorkspaceRow {
        archived_at: Some("2026-11-25T00:00:00Z".into()),
        ..row(uuid, "t", pinned, order)
    };
    let mut rows = vec![archived("arch-pin", true, None)];
    rows.extend((0..max + 3).map(|i| row(&format!("legacy{i}"), "t", false, None)));
    rows.extend((0..3).map(|i| archived(&format!("arch{i}"), false, None)));
    rows.push(archived("arch-ordered", false, Some(0)));
    cap_recent_workspaces(&mut rows);
    let active = rows.iter().filter(|r| r.archived_at.is_none()).count();
    assert_eq!(active, RECENT_WORKSPACES_MAX, "活跃项目照常补足到上限");
    assert_eq!(rows.iter().filter(|r| r.archived_at.is_some()).count(), 5);
    assert!(uuids(&rows).contains(&"arch2"));
}
