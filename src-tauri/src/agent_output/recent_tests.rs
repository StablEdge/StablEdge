use super::constants::{codes, MAX_RECENT_GROUP_BOUNDARIES, SOURCE_GENERATED};
use super::recent::list_page;
use super::repository::{self, NewAgentOutput};
use super::{AgentOutputRecentQuery, AgentOutputService};
use crate::storage::db::user_schema::open_user_db;
use rusqlite::Connection;
use tempfile::tempdir;

const HERE: &str = "thread-here";
const OTHER: &str = "thread-other";

fn insert(conn: &Connection, id: &str, thread_id: &str, created_at: i64) {
    let item = NewAgentOutput {
        id,
        idempotency_key: id,
        workspace_uuid: None,
        thread_id,
        turn_id: "",
        stream_id: None,
        tool_call_id: None,
        file_name: id,
        stored_path: id,
        file_size: 1,
        mime_type: "",
        title: "",
        description: "",
        source: SOURCE_GENERATED,
        primary: true,
        created_at,
    };
    repository::insert_idempotent(conn, &item).unwrap();
}

/// 本对话 6 条（created_at 10/40/70/100/130/160），夹在其他对话的 200 条里：
/// 全局倒序前几页全是别的对话。
fn seed_interleaved(conn: &Connection) {
    for index in 0..200 {
        insert(conn, &format!("o{index:03}"), OTHER, 1_000 + index);
    }
    for index in 0..6 {
        insert(conn, &format!("h{index}"), HERE, 10 + index * 30);
    }
}

fn ids(page: &super::AgentOutputRecentPage) -> Vec<&str> {
    page.items.iter().map(|item| item.id.as_str()).collect()
}

#[test]
fn recent_cursor_is_stable_for_equal_timestamps() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for id in ["a", "b", "c"] {
        insert(&conn, id, "thread", 100);
    }
    let first_query = AgentOutputRecentQuery {
        limit: Some(2),
        ..Default::default()
    };
    let first = list_page(&conn, &first_query).unwrap();
    assert_eq!(ids(&first), vec!["c", "b"]);
    let cursor = first.next_cursor.clone().unwrap();
    let second_query = AgentOutputRecentQuery {
        cursor: Some(&cursor),
        ..first_query
    };
    let second = list_page(&conn, &second_query).unwrap();
    assert_eq!(ids(&second), vec!["a"]);
}

#[test]
fn thread_filter_pages_only_that_thread_with_own_cursor_and_total() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_interleaved(&conn);

    let first_query = AgentOutputRecentQuery {
        limit: Some(4),
        thread_id: Some(HERE),
        ..Default::default()
    };
    let first = list_page(&conn, &first_query).unwrap();
    assert_eq!(ids(&first), vec!["h5", "h4", "h3", "h2"]);
    assert_eq!(first.total, 6);
    assert!(first.group_counts.is_empty());

    let cursor = first.next_cursor.clone().unwrap();
    let second = list_page(
        &conn,
        &AgentOutputRecentQuery {
            cursor: Some(&cursor),
            ..first_query
        },
    )
    .unwrap();
    assert_eq!(ids(&second), vec!["h1", "h0"]);
    assert_eq!(second.total, 6);
    assert!(second.next_cursor.is_none());
}

#[test]
fn unfiltered_page_keeps_global_order_and_reports_global_total() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_interleaved(&conn);

    let page = list_page(
        &conn,
        &AgentOutputRecentQuery {
            limit: Some(3),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(ids(&page), vec!["o199", "o198", "o197"]);
    assert_eq!(page.total, 206);
    assert!(page.next_cursor.is_some());
}

#[test]
fn group_counts_cover_whole_filtered_set_not_just_loaded_page() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_interleaved(&conn);

    // 组：[100, ∞) → h3 h4 h5；[40, 100) → h1 h2；[40, 40) 空；早于 40 → h0。
    let boundaries = [100, 40, 40];
    let page = list_page(
        &conn,
        &AgentOutputRecentQuery {
            limit: Some(1),
            thread_id: Some(HERE),
            group_boundaries: &boundaries,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(ids(&page), vec!["h5"]);
    assert_eq!(page.total, 6);
    assert_eq!(page.group_counts, vec![3, 2, 0, 1]);
}

#[test]
fn group_counts_on_empty_thread_are_all_zero() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_interleaved(&conn);

    let page = list_page(
        &conn,
        &AgentOutputRecentQuery {
            thread_id: Some("thread-missing"),
            group_boundaries: &[100, 40],
            ..Default::default()
        },
    )
    .unwrap();
    assert!(page.items.is_empty());
    assert_eq!(page.total, 0);
    assert_eq!(page.group_counts, vec![0, 0, 0]);
}

#[test]
fn invalid_group_boundaries_and_thread_id_are_rejected() {
    let dir = tempdir().unwrap();
    let service = AgentOutputService::new(dir.path().to_path_buf(), dir.path().join("c"));
    let ascending = [10, 20];
    let too_many = [0; MAX_RECENT_GROUP_BOUNDARIES + 1];
    for boundaries in [&ascending[..], &too_many[..]] {
        let error = service
            .list_recent(AgentOutputRecentQuery {
                group_boundaries: boundaries,
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(error.code(), codes::VALIDATION_FAILED);
    }
    let error = service
        .list_recent(AgentOutputRecentQuery {
            thread_id: Some("  "),
            ..Default::default()
        })
        .unwrap_err();
    assert_eq!(error.code(), codes::VALIDATION_FAILED);
}
